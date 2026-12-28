import DisputeBuilder, {
    type BuiltDispute,
    type MergedDispute
} from "./DisputeBuilder";
import DisputeBundleSender, {
    type BundleOutcome,
    type DisputeBundle,
    type RefusedCalls
} from "./DisputeBundleSender";
import { interpretUploadRefusal, type UploadRefusal } from "./UploadRefusal";
import {
    Address,
    Bytes,
    ForkId,
    Hash,
    Signature,
    Timestamp
} from "../types/types";
import Clock from "@/Clock";
import { Block, StateSnapshot } from "@/models";
import type DisputeAgreementService from "@/rpc/network/services/disputeAgreement/DisputeAgreementService";
import type { FinalDispute } from "@/rpc/network/services/disputeAgreement/DisputeAgreementService";
import { TIMEOUT_RECHECK_DELAY_MS } from "@/stateManager/chainFallback/ParticipantTimeoutService";
import DisputeFraudProofService from "@/stateManager/dispute/DisputeFraudProofService";
import DisputeTimeoutAudit from "@/stateManager/dispute/DisputeTimeoutAudit";
import DisputeValidationService from "@/stateManager/dispute/DisputeValidationService";
import type StateManager from "@/stateManager/StateManager";
import { DisputeFraudProofStorage } from "@/storage/DisputeFraudProofStorage";
import { chainPointTimestamp } from "@/types";
import { isHigher } from "@/types/channelHeight";
import { isKillPeriodOver, type KillPeriod } from "@/types/disputes";
import { isCommittedParticipantStatus } from "@/types/flags";
import {
    DebugProxy,
    DetachedPromises,
    hash,
    Codec,
    Type,
    Mutex,
    Logger,
    getChecksumAddress,
    SignatureUtils
} from "@/utils";
import { config } from "@/utils/config";
import { LoggerUtils } from "@/utils/LoggerUtils";
import { reportFatal } from "@/utils/reportFatal";
import {
    DisputeAuditingDataStruct,
    DisputeConfirmationStruct,
    DisputeStruct,
    TimeoutStruct
} from "@typechain-types/contracts/V1/types/DisputeTypes";
import {
    DisputeFraudProofStruct,
    FraudProofStruct
} from "@typechain-types/contracts/V1/types/ProofTypes";
import { ethers } from "ethers";

/** The chain's kill period of a window with the timestamp of the block it was read at. */
type KillPeriodRead = KillPeriod & { blockTimestamp: bigint };

/**
 * What is left of a kill on chain: `outstandingProof` is the stored kill
 * proof while the window is open and the proof can still kill the dispute or
 * add a slash.
 */
type KillState = {
    killPeriod: KillPeriodRead;
    outstandingProof?: DisputeFraudProofStruct;
};

/**
 * A committed dispute our audit found invalid, with the auditing data it was
 * committed with. `evidencePeriodEnd` is its window's, from its creation.
 */
export type KillEvidence = {
    dispute: DisputeStruct;
    auditingData?: DisputeAuditingDataStruct;
    evidencePeriodEnd: Timestamp;
};

/**
 * What our dispute of the fork is for: `kill` a committed dispute our audit
 * found invalid, join the window of a `standing` one as evidence while
 * its evidence period (ending at `evidencePeriodEnd`) is open, or force our
 * pending join in (`isForceJoin`).
 */
export type DisputeOptions =
    | { kill: KillEvidence; standing?: never; isForceJoin?: never }
    | {
          standing: DisputeStruct;
          evidencePeriodEnd: Timestamp;
          kill?: never;
          isForceJoin?: never;
      }
    | { isForceJoin: true; kill?: never; standing?: never };

/** Task label of an upload the chain takes only later. */
export const DELAYED_UPLOAD_REASON = "delayedDisputeUpload";

/**
 * One upload attempt of our dispute: `kill` makes it required (it must upload
 * our dispute) and `killProof` goes with it while outstanding; `isForceJoin`
 * makes it required while our join is in progress; a retry
 * carries the inbound head its refusal named and the calls the chain refused.
 */
type AttemptOptions = {
    kill?: KillEvidence;
    isForceJoin?: boolean;
    killProof?: DisputeFraudProofStruct;
    refusedInboundHead?: Hash;
    refusedCalls?: RefusedCalls;
};

/**
 * Whether the evidence period that ends at `evidencePeriodEnd` closed at the
 * block `killPeriod` was read at, or the window is gone: no evidence lands.
 */
function isEvidencePeriodClosed(
    killPeriod: KillPeriodRead,
    evidencePeriodEnd: Timestamp
): boolean {
    return (
        isKillPeriodOver(killPeriod) ||
        killPeriod.blockTimestamp >= BigInt(evidencePeriodEnd)
    );
}

/** How one upload attempt under the dispute mutex ended. */
type UploadAttempt =
    /** our dispute of the fork was accepted before: nothing uploaded */
    | { kind: "accepted" }
    /** the chain does not list us yet and would refuse our dispute: nothing signed */
    | { kind: "ineligible" }
    /** no dispute of ours is due: nothing uploaded */
    | { kind: "notDue" }
    /** a final dispute every required member signed settled the fork: nothing of ours uploaded */
    | { kind: "settled" }
    /** sent: our dispute landed unless `refusal` says why not */
    | {
          kind: "sent";
          outcome: BundleOutcome;
          refusal?: UploadRefusal;
          dispute: DisputeStruct;
          /** the slashes our dispute was built with: seen on chain, or made by its proofs */
          countedSlashes: Address[];
          latestStateTimestamp: number;
      };

/**
 * This peer's part in the dispute game: uploads its own dispute (with the
 * kill and the fraud proofs that go with it), retries a refused upload,
 * sends a kill alone once our dispute is accepted or the evidence period
 * closed, never once the kill period is over, sends new slashes alone once
 * our dispute is accepted, and audits a killed dispute again after each
 * chain-state race that refused the kill. The dispute is built by
 * `DisputeBuilder`, sent by `DisputeBundleSender` and its refusal is
 * interpreted by `interpretUploadRefusal`.
 */
class DisputeManager {
    self = config.DEBUG_DISPUTE_HANDLER ? DebugProxy.createProxy(this) : this;
    private readonly mutex: Mutex;
    private readonly logger: Logger;
    readonly disputeBuilder: DisputeBuilder;
    private readonly bundleSender: DisputeBundleSender;

    constructor(
        private readonly stateManager: StateManager,
        /** the chain's cap on `signedDispute.encodedDispute` */
        private readonly maxEncodedDisputeBytes: number,
        logger: Logger
    ) {
        this.logger = logger.child({ component: "DisputeManager" });
        this.mutex = new Mutex(
            this.logger.child({ component: "DisputeManager:Mutex" })
        );
        this.disputeBuilder = new DisputeBuilder(stateManager, this.logger);
        this.bundleSender = new DisputeBundleSender(stateManager, this.logger);
        return this.self;
    }

    /**
     * Uploads this peer's dispute of `forkId` once; the proof is frozen at the
     * signing barrier. Without a window the members first negotiate a final
     * dispute (`DisputeAgreementService`), except when our own leave is the
     * only reason; in a window our dispute goes first and the negotiation
     * runs alongside. The stored proofs that still slash go with
     * it, before it, as independent calls: each landed proof stays, and a
     * refused upload is retried with the outstanding work only, where its
     * refusal calls for it. `kill` (a dispute our audit found invalid) is
     * sent only while the kill period is open; the chain ignores one that
     * lands later. It goes alone once our dispute is accepted or no evidence
     * lands any more, before that with our dispute, which is then required: an attempt that
     * cannot upload it is fatal, as is a retry of it that cannot upload, a
     * refusal after which our dispute cannot be submitted, a dispute above
     * the size cap and any failure no handler covers. An upload the evidence
     * period closed on is fatal when the window's reduction would miss our
     * view. It ends quietly when it went with a kill or for a force join,
     * when the standing disputes together decide the same without it, when no
     * readable dispute stands, or once this node lost its role or the fork. Each chain-state race that refuses the
     * kill has the killed dispute audited again against current chain state,
     * and the fresh verdict acts; a next attempt that would repeat a call the
     * chain refused is fatal before it is sent. Our dispute joins the window
     * of a `standing` dispute when it adds evidence, by the same rule once
     * the evidence period closed before the upload. A force-join dispute is
     * required while the join is in progress; it then ends quietly only when
     * the fork was left, the evidence period closed first or the chain
     * dropped the join. A retry keeps the requirement of the attempt it
     * retries. An attempt stops quietly once this node holds neither
     * participant role.
     */
    public async dispute(
        forkId: ForkId,
        options?: DisputeOptions
    ): Promise<void> {
        if (options?.standing) {
            await this.addEvidence(
                forkId,
                options.standing,
                options.evidencePeriodEnd
            );
            return;
        }
        const kill = options?.kill;
        if (!kill) {
            await this.attempt(forkId, { isForceJoin: options?.isForceJoin });
            return;
        }
        let refusedCalls: RefusedCalls | undefined;
        for (;;) {
            refusedCalls = await this.sendKill(forkId, kill, { refusedCalls });
            if (!refusedCalls) return;
            // the kill's premise moved: a fresh audit decides what goes next
            this.stateManager.storage.disputeFraudProofs.deleteFraudProof(
                kill.dispute
            );
            const isValid =
                await this.stateManager.disputeValidationService.audit(
                    kill.dispute,
                    kill.auditingData
                );
            if (isValid !== false) return;
        }
    }

    /**
     * A fraud proof was stored: dispute with it, or send it alone when our
     * dispute was already accepted. The attempt runs detached: a caller under
     * the validation mutex returns first, and the attempt's signing barrier
     * takes the mutex after it.
     */
    public requestDispute(forkId: ForkId): void {
        DetachedPromises.observeFatal(this.dispute(forkId));
    }

    /**
     * Whether the chain accepted our dispute of `forkId`, or a final one we
     * uploaded or waited for. The answer waits for an attempt in flight.
     */
    public async hasAcceptedDispute(forkId: ForkId): Promise<boolean> {
        await this.mutex.lock({ taskName: "own dispute check" });
        this.mutex.unlock();
        return this.stateManager.storage.disputes.isOwnDisputeAccepted(forkId);
    }

    /**
     * The last check of a merged dispute before our signature on it, then the
     * freeze: refused when the chain would not take it now, or when we could
     * not settle the fork alone. The chain is read first; under the
     * validation mutex only local facts decide, so no block in work is signed
     * between the check and the freeze. The outcome is stored with the
     * freeze, and the timeout our own dispute would then carry. A refusal
     * over a block of ours the merged dispute lacks carries our newer view;
     * `isRetryDue` when only a block committed during the check refused it.
     */
    public async commitToMerged({
        dispute,
        encodedDispute
    }: MergedDispute): Promise<
        | { reason: string; newerView?: BuiltDispute; isRetryDue?: boolean }
        | undefined
    > {
        if (ethers.dataLength(encodedDispute) > this.maxEncodedDisputeBytes)
            return { reason: "it is above the chain's size cap" };
        const sm = this.stateManager;
        const { input } = dispute;
        const forkId = input.forkId as ForkId;
        const outcome = dispute.outputSnapshotDataHash as Hash;
        const [chainSnapshot, inbound, killPeriod] = await Promise.all([
            sm.agreementManager.readChainSnapshot(),
            sm.stateChannelManagerContract.getChannelBalance(sm.channelId),
            this.readKillPeriod(forkId)
        ]);
        const latest = sm.stateProof.getReductionState(
            forkId,
            input.latestStateSnapshotHash as Hash
        );
        if (!latest) return { reason: "its latest state is not held" };
        if (
            chainSnapshot.forkID === forkId &&
            chainSnapshot.blockHeight > latest.snapshot.blockHeight
        )
            return { reason: "the chain holds a newer snapshot" };
        if (
            inbound.latestInboundMessageBlockHash !==
            input.latestInboundMessageBlockHash
        )
            return { reason: "its inbound head is not the chain's" };
        if (
            input.timeout.participant !== ethers.ZeroAddress &&
            !(await this.isMergedTimeoutCertain(dispute, latest))
        )
            return { reason: "its timeout is not certain" };
        // what we would upload alone if the signatures stay incomplete, with
        // a plain timeout: an ordinary dispute is forced only after a refusal
        const ours = await this.disputeBuilder.constructDispute(forkId, {
            timeout: { ...input.timeout, isForced: false }
        });
        if (!ours) return { reason: "our own dispute cannot be built" };
        if (
            !killPeriod.windowExists &&
            ours.dispute.input.requireExistingDisputeWindow
        )
            return { reason: "no reason in it is ours and no window is open" };
        return sm.withMutex(
            () => {
                const { disputes, timeout } = sm.storage;
                if (
                    !sm.isActiveFork(forkId) ||
                    !isCommittedParticipantStatus(sm.status)
                )
                    return { reason: "the fork was left" };
                const signedOutcome = disputes.getSignedOutcome(forkId);
                if (signedOutcome && signedOutcome !== outcome)
                    return { reason: "we signed another outcome" };
                if (
                    sm.stateProof.getTip(forkId)?.snapshot.hash !==
                    ours.dispute.input.latestStateSnapshotHash
                )
                    return {
                        reason: "our own view moved during the check",
                        isRetryDue: true
                    };
                if (!this.holdsLatestSignedBlock(dispute))
                    return {
                        reason: "it lacks a block we signed",
                        newerView: ours
                    };
                disputes.storeSignedDispute(forkId, outcome);
                // one we froze for stays: our upload can have rebuilt it meanwhile
                const own = ours.dispute.input.timeout;
                const stored = timeout.getTimeout(forkId);
                if (
                    own.participant !== ethers.ZeroAddress &&
                    (!stored ||
                        BigInt(stored.blockHeight) !== BigInt(own.blockHeight))
                )
                    timeout.storeTimeout(forkId, own);
                this.scheduleChainPoint(forkId, dispute);
                return undefined;
            },
            { taskName: "merged dispute signing barrier" }
        );
    }

    /**
     * Uploads a final dispute with the fraud proofs its slashes need: at once
     * when it names us, else only if none is on chain two blocks later. True
     * when a final dispute settled the fork. A refused one is never sent
     * again: false, and our own dispute is due.
     */
    public async uploadFinal({
        dispute,
        confirmation
    }: FinalDispute): Promise<boolean> {
        const sm = this.stateManager;
        const { input } = dispute;
        const forkId = input.forkId as ForkId;
        if (input.disputer !== sm.signerAddress)
            await this.agreement.waitForFinalOnChain(
                forkId,
                Clock.getBlockSpanMs(2)
            );
        if (await this.isSettled(forkId)) return this.settle(forkId);
        const proofs = await this.disputeBuilder.getFraudProofsFor(
            input.onChainSlashes.map(String)
        );
        const refusal = await this.findFinalRefusal(
            { dispute, confirmation },
            proofs
        );
        if (refusal) {
            this.logger.info(`final dispute not sent: ${refusal}`, { forkId });
            return false;
        }
        const sent = await this.bundleSender.send({
            forkId,
            proofs,
            uploadCall:
                sm.stateChannelManagerContract.interface.encodeFunctionData(
                    "uploadDispute",
                    [confirmation]
                )
        });
        if (sent.tx) this.notifyInitiatingDispute(dispute);
        const { uploadRefusal } = await this.bundleSender.readOutcome(sent);
        if (!uploadRefusal || (await this.isSettled(forkId)))
            return this.settle(forkId);
        this.logger.info("the chain refused the final dispute", {
            forkId,
            refusal: uploadRefusal.message
        });
        return false;
    }

    /** After a kill or a committed reduced result of `forkId`. */
    public clearCache(forkId: ForkId): void {
        this.disputeBuilder.clearCache(forkId);
    }

    /**
     * The chain refused a dispute action of ours with
     * ErrorCantParticipateInDispute (`ineligible`). The refusal alone does
     * not prove our exit: an exit snapshot can land after the leave
     * watchdog's check, so the chain decides. A committed participant still
     * listed on chain is fatal: its dispute action is required. Its exit
     * landed: the normal leave ends once, also when its snapshot event comes
     * later. A join in flight is not listed yet: its join service ends that
     * membership. A participant the local state still seats has not left: an
     * off-chain insertion is not on chain until its snapshot is posted, and
     * a removal by a state this node has not installed ends with its event.
     */
    public async endIneligible(ineligible: Error): Promise<void> {
        if (!isCommittedParticipantStatus(this.stateManager.status)) return;
        const membership = this.stateManager.membershipService;
        if (await membership.isSignerOnChain()) throw reportFatal(ineligible);
        if (await membership.isSignerInLocalState()) return;
        if (!this.stateManager.channelJoinService.isJoinInProgress())
            membership.dropMembership();
    }

    /**
     * Whether only an off-chain insertion seats this node: the chain lists it
     * once the snapshot is posted and refuses its dispute until then, so it
     * signs none.
     */
    private async isUnpublishedMember({
        chainParticipants
    }: BuiltDispute): Promise<boolean> {
        const membership = this.stateManager.membershipService;
        return (
            !membership.includesSigner(chainParticipants) &&
            (await membership.isSignerInLocalState()) &&
            !(await membership.isSignerOnChain())
        );
    }

    private get agreement(): DisputeAgreementService {
        return this.stateManager.p2pManager.localRpc.disputeAgreementService;
    }

    /** Whether the fork's dispute is over: a final dispute or a reduced result is on chain, or this node left it. */
    private async isSettled(forkId: ForkId): Promise<boolean> {
        const sm = this.stateManager;
        if (!sm.isActiveFork(forkId) || this.agreement.isFinalOnChain(forkId))
            return true;
        const { reducedForkId } =
            await sm.stateChannelManagerContract.getReducedResult(
                sm.channelId,
                forkId
            );
        return reducedForkId !== ethers.ZeroHash;
    }

    /** A settled fork needs no dispute of ours any more. */
    private settle(forkId: ForkId): true {
        if (this.stateManager.isActiveFork(forkId))
            this.stateManager.storage.disputes.storeAcceptedDispute(forkId);
        return true;
    }

    /** Why the complete final dispute is not sent; undefined when the chain takes it as final. */
    private async findFinalRefusal(
        { dispute, confirmation }: FinalDispute,
        proofs: FraudProofStruct[]
    ): Promise<string | undefined> {
        const sm = this.stateManager;
        const forkId = dispute.input.forkId as ForkId;
        const [chainSnapshot, members] = await Promise.all([
            sm.agreementManager.readChainSnapshot(),
            sm.stateChannelManagerContract.getOnChainThresholdSet(sm.channelId)
        ]);
        const latest = sm.stateProof.getReductionState(
            forkId,
            dispute.input.latestStateSnapshotHash as Hash
        );
        if (
            !latest ||
            (chainSnapshot.forkID === forkId &&
                chainSnapshot.blockHeight > latest.snapshot.blockHeight)
        )
            return "a newer snapshot is on chain";
        // without every signature the chain takes it as an ordinary dispute
        // of its disputer
        const covered = new Set([
            ...[
                confirmation.signedDispute.signature,
                ...confirmation.signatures
            ].map((signature) =>
                SignatureUtils.getSignerAddress(
                    confirmation.signedDispute.encodedDispute as Bytes,
                    signature as Signature
                )
            ),
            ...proofs.flatMap(({ slashes }) => slashes.map(String))
        ]);
        return members.every((member) => covered.has(member))
            ? undefined
            : "a required member's signature is missing";
    }

    /** Whether `dispute` proves the latest block this node signed, or a final block above it. */
    private holdsLatestSignedBlock({ input }: DisputeStruct): boolean {
        const { stateProof, signerAddress } = this.stateManager;
        const signed = stateProof
            .getSignedBlocks(input.forkId as ForkId)
            .filter((block) => block.findSignature(signerAddress))
            .at(-1);
        if (!signed) return true;
        const run = (
            input.stateProof.milestones.at(-1)?.blockConfirmations ?? []
        ).map((confirmation) => Block.fromBlockConfirmation(confirmation));
        return (
            run.some(({ hash }) => hash === signed.hash) ||
            (run.length > 0 && isHigher(run[0], signed))
        );
    }

    /**
     * A frozen member writes no block. As the next writer after the latest
     * block of `dispute`, which it froze for, it gives the fork a window or
     * its final dispute from its chain point on, so no timeout of it counts.
     */
    private scheduleChainPoint(forkId: ForkId, dispute: DisputeStruct): void {
        const sm = this.stateManager;
        const { input } = dispute;
        const last = input.stateProof.milestones
            .at(-1)
            ?.blockConfirmations.at(-1);
        const latest = sm.stateProof.getReductionState(
            forkId,
            input.latestStateSnapshotHash as Hash
        );
        if (!last || !latest) return;
        const decoded = Block.fromBlockConfirmation(last);
        // the retained copy carries the on-chain timestamp
        const block = sm.stateProof.getBlock(decoded.hash) ?? decoded;
        const chainPoint = chainPointTimestamp(
            sm.timeConfig,
            block.height + 1,
            block.getRelevantTimestamp(sm.signerAddress)
        );
        sm.timeoutManager.scheduleTask(
            async () => {
                if (
                    (await sm.diamondStateMachine.peekNextToWrite(
                        latest.state
                    )) !== sm.signerAddress
                )
                    return;
                await this.uploadAtChainPoint(forkId);
            },
            Math.max(0, chainPoint - Clock.getTimeInSeconds()) * 1000,
            `frozen writer's chain point - fork ${forkId} - block ${block.height + 1}`
        );
    }

    private async uploadAtChainPoint(forkId: ForkId): Promise<void> {
        const { storage, stateChannelManagerContract, channelId } =
            this.stateManager;
        if (
            !this.stateManager.isActiveFork(forkId) ||
            !storage.disputes.didIDispute(forkId)
        )
            return;
        // a window at or before the deadline refuses a timeout of ours, and a
        // settled fork had one
        if (
            (await stateChannelManagerContract.getDisputeWindowCreationTimestamp(
                channelId,
                forkId
            )) !== 0n
        )
            return;
        this.logger.info("frozen writer's chain point: our upload is due", {
            forkId
        });
        this.agreement.onChainPoint(forkId);
        // a complete final dispute is on its way
        if (this.agreement.hasFinal(forkId)) return;
        await this.dispute(forkId);
    }

    /**
     * Whether no post of the writer can refute the timeout of a merged
     * dispute. A post in its slot is judged here: the view's audit can have
     * read the slot before it came.
     */
    private async isMergedTimeoutCertain(
        dispute: DisputeStruct,
        latest: { snapshot: StateSnapshot; state: Bytes }
    ): Promise<boolean> {
        const sm = this.stateManager;
        const { timeout } = dispute.input;
        const forkId = dispute.input.forkId as ForkId;
        const { participantTimeoutService: service } = sm;
        if (
            await service.isTimeoutCertain(forkId, {
                ...timeout,
                isForced: false
            })
        )
            return true;
        const latestBlock = Block.tryFromBlockConfirmation(
            dispute.input.stateProof.milestones
                .at(-1)!
                .blockConfirmations.at(-1)!
        );
        return (
            latestBlock !== null &&
            (await service.isTimeoutCertain(forkId, timeout)) &&
            (await new DisputeTimeoutAudit(
                sm,
                new DisputeFraudProofService(
                    new DisputeFraudProofStorage(),
                    this.logger
                ),
                this.logger,
                true
            ).check(
                dispute,
                // the retained copy carries the on-chain timestamp
                sm.stateProof.getBlock(latestBlock.hash) ?? latestBlock,
                latest.snapshot,
                latest.state
            ))
        );
    }

    /**
     * A post filled a slot our refused timeout names: the timeout we froze
     * for stays our reason in the form the chain takes now, unless the audit
     * finds the writer's post in time.
     * Returns the delay of the next upload when the chain takes the timeout
     * only later: a post of the predecessor moved the deadline, or the slots
     * changed back.
     */
    private async rebuildTimeout(
        forkId: ForkId,
        refused: TimeoutStruct
    ): Promise<number | undefined> {
        const { participantTimeoutService, storage } = this.stateManager;
        const { timeout: rebuilt, remainingSeconds } =
            await participantTimeoutService.withCurrentPosts(forkId, refused);
        storage.timeout.storeTimeout(forkId, rebuilt);
        // the slots are again as the refused timeout states: the same upload is due
        if (
            rebuilt.isForced === refused.isForced &&
            rebuilt.previousBlockProducerPostedCalldata ===
                refused.previousBlockProducerPostedCalldata &&
            BigInt(rebuilt.minTimeStamp) === BigInt(refused.minTimeStamp)
        )
            return TIMEOUT_RECHECK_DELAY_MS;
        if (
            remainingSeconds > 0 &&
            !(await this.readKillPeriod(forkId)).windowExists
        )
            return remainingSeconds * 1000;
        const ours = await this.disputeBuilder.constructDispute(forkId);
        if (
            ours &&
            (await participantTimeoutService.isTimeoutCertain(
                forkId,
                rebuilt
            )) &&
            (await new DisputeValidationService(
                this.stateManager,
                new DisputeFraudProofStorage()
            ).audit(ours.dispute, ours.auditingData)) === true
        )
            return undefined;
        this.logger.info("the refused timeout holds in no form: dropped", {
            forkId
        });
        storage.timeout.removeTimeout(forkId);
        return undefined;
    }

    /**
     * Uploads our dispute of `forkId` as evidence in the window of the
     * standing `dispute` when ours adds evidence. The check waits for an
     * attempt in flight: a landed upload adds nothing, a failed one is
     * checked again here. Once the evidence period closed (`evidencePeriodEnd`
     * at the block the kill period is read at) or the window is gone, no
     * evidence lands and nothing is uploaded: fatal when the window's
     * reduction would miss our view, as for an upload refused then.
     */
    private async addEvidence(
        forkId: ForkId,
        dispute: DisputeStruct,
        evidencePeriodEnd: Timestamp
    ): Promise<void> {
        // our dispute of the fork has committed its evidence
        if (await this.hasAcceptedDispute(forkId)) return;
        if (
            isEvidencePeriodClosed(
                await this.readKillPeriod(forkId),
                evidencePeriodEnd
            )
        ) {
            const ours = await this.disputeBuilder.constructDispute(forkId);
            this.endWithoutUpload(
                forkId,
                ours !== undefined &&
                    (await this.isMissingInWindow(forkId, ours.dispute)),
                "the evidence period closed before our evidence was sent"
            );
            return;
        }
        if (await this.disputeBuilder.canAddEvidence(forkId, dispute))
            await this.attempt(forkId, {});
    }

    /**
     * Sends what is left of the kill of `kill.dispute`: alone once the
     * evidence period closed (our dispute can no longer land), else with our
     * dispute of `forkId`. The calls the chain refused are returned when a
     * race refused the kill: the caller audits the dispute again.
     */
    private async sendKill(
        forkId: ForkId,
        kill: KillEvidence,
        retry: Pick<AttemptOptions, "refusedCalls" | "refusedInboundHead">
    ): Promise<RefusedCalls | undefined> {
        const { killPeriod, outstandingProof } = await this.readKillState(
            forkId,
            kill.dispute
        );
        if (isEvidencePeriodClosed(killPeriod, kill.evidencePeriodEnd))
            return this.sendKillAlone(
                forkId,
                outstandingProof,
                retry.refusedCalls
            );
        return this.attempt(forkId, {
            ...retry,
            kill,
            killProof: outstandingProof
        });
    }

    /**
     * Sends `killProof`, if one is outstanding, without our dispute; returns
     * as `sendKill`. A proof goes alone whatever our role is: only our
     * dispute needs one.
     */
    private async sendKillAlone(
        forkId: ForkId,
        killProof: DisputeFraudProofStruct | undefined,
        refusedCalls: RefusedCalls | undefined
    ): Promise<RefusedCalls | undefined> {
        if (!killProof) {
            this.logger.info("no kill: nothing of it is outstanding", {
                forkId
            });
            return undefined;
        }
        const outcome = await this.sendAlone({
            forkId,
            proofs: [killProof],
            refusedCalls
        });
        return outcome.isKillRaced ? outcome.refusedCalls : undefined;
    }

    private async sendAlone(bundle: DisputeBundle): Promise<BundleOutcome> {
        return this.bundleSender.readOutcome(
            await this.bundleSender.send(bundle)
        );
    }

    /** The chain's kill period of the window of `forkId`, at `latest`. */
    private readKillPeriod(forkId: ForkId): Promise<KillPeriodRead> {
        return this.stateManager.stateChannelManagerContract.isKillPeriodExpired(
            this.stateManager.channelId,
            forkId
        );
    }

    /**
     * What is left of the kill of `dispute` in the window of `forkId`, from
     * one chain state at `latest`. Its proof is outstanding inside the kill
     * period while the dispute is not killed or a slash it names is not on
     * chain; none is stored once its genesis was lost.
     */
    private async readKillState(
        forkId: ForkId,
        dispute: DisputeStruct
    ): Promise<KillState> {
        const { stateChannelManagerContract: contract, channelId } =
            this.stateManager;
        const [windowsResult, killPeriodResult, slashesResult] =
            await contract.multicall.staticCall([
                contract.interface.encodeFunctionData("getDisputeWindows", [
                    channelId,
                    [forkId]
                ]),
                contract.interface.encodeFunctionData("isKillPeriodExpired", [
                    channelId,
                    forkId
                ]),
                contract.interface.encodeFunctionData(
                    "getOnChainSlashedParticipants",
                    [channelId]
                )
            ]);
        const [[window]] = contract.interface.decodeFunctionResult(
            "getDisputeWindows",
            windowsResult
        );
        const [windowExists, isExpired, killPeriodEnd, blockTimestamp] =
            contract.interface.decodeFunctionResult(
                "isKillPeriodExpired",
                killPeriodResult
            );
        const killPeriod: KillPeriodRead = {
            windowExists,
            isExpired,
            killPeriodEnd,
            blockTimestamp
        };
        if (isKillPeriodOver(killPeriod)) return { killPeriod };
        const [slashedOnChain] = contract.interface.decodeFunctionResult(
            "getOnChainSlashedParticipants",
            slashesResult
        );
        const slashed = new Set(
            (slashedOnChain as string[]).map(getChecksumAddress)
        );
        const commitment = hash(Codec.encode(dispute, Type.Dispute));
        const index = (
            window.evidence.disputeCommitments as string[]
        ).findIndex(
            (submitted) => submitted.toLowerCase() === commitment.toLowerCase()
        );
        const isKilled = index >= 0 && Boolean(window.evidence.isKilled[index]);
        const proof =
            this.stateManager.storage.disputeFraudProofs.getDisputeFraudProofForDispute(
                dispute
            );
        const isOutstanding =
            !isKilled ||
            proof?.slashes.some(
                (address) => !slashed.has(getChecksumAddress(String(address)))
            );
        return {
            killPeriod,
            outstandingProof: isOutstanding ? proof : undefined
        };
    }

    /**
     * One attempt of our dispute of `forkId` and, after a refusal, its retry
     * with what is still outstanding. Returns as `sendKill`.
     */
    private async attempt(
        forkId: ForkId,
        options: AttemptOptions
    ): Promise<RefusedCalls | undefined> {
        const { kill, isForceJoin } = options;
        let attempt: UploadAttempt;
        await this.mutex.lock({ taskName: "dispute" });
        try {
            attempt = await this.upload(forkId, options);
        } finally {
            this.mutex.unlock();
        }
        if (attempt.kind === "accepted" || attempt.kind === "ineligible") {
            if (kill) {
                const { outstandingProof } = await this.readKillState(
                    forkId,
                    kill.dispute
                );
                const raced = await this.sendKillAlone(
                    forkId,
                    outstandingProof,
                    options.refusedCalls
                );
                if (raced) return raced;
            }
            await this.sendUnappliedFraudProofs(forkId);
            return undefined;
        }
        // the final dispute can lack a proof that came after our signature
        if (attempt.kind === "settled")
            await this.sendUnappliedFraudProofs(forkId);
        if (attempt.kind !== "sent") return undefined;
        const { outcome, refusal } = attempt;
        const raced = outcome.isKillRaced ? outcome.refusedCalls : undefined;
        if (!refusal) {
            // a refused proof left the selection: another stored proof can
            // still make its slash
            if (!raced && outcome.refusedCalls.length > 0)
                await this.sendUnappliedFraudProofs(forkId);
            return raced;
        }
        // The proof stays frozen: our signature is out, and the other members
        // can still complete the refused dispute to a final one.
        if (refusal.ineligible) {
            await this.endIneligible(refusal.ineligible);
            this.logger.info("no dispute: this node no longer participates", {
                forkId,
                channelId: this.stateManager.channelId
            });
            return undefined;
        }
        // the fork was left during the upload: our dispute of it is not due
        // any more. A raced kill is still audited again
        if (!this.stateManager.isActiveFork(forkId)) return raced;
        if (refusal.inboundRetry) {
            const run =
                await this.stateManager.eventSyncService.loadSynchronizedInboundRun(
                    refusal.inboundRetry.chainHead,
                    refusal.inboundRetry.anchor,
                    attempt.latestStateTimestamp,
                    this.stateManager.channelId
                );
            if (!run)
                throw reportFatal(
                    new Error(
                        "dispute - the inbound run up to the chain's head is unavailable"
                    )
                );
        }
        let { retryDelayMs } = refusal;
        if (refusal.refusedTimeout) {
            if (refusal.isTimeoutRebuildable)
                retryDelayMs = await this.rebuildTimeout(
                    forkId,
                    refusal.refusedTimeout
                );
            // before its first valid second the timeout waits for it, unless
            // an older window already excludes it
            else if (
                retryDelayMs === undefined ||
                (await this.readKillPeriod(forkId)).windowExists
            ) {
                retryDelayMs = undefined;
                this.stateManager.storage.timeout.deleteTimeout(
                    forkId,
                    refusal.refusedTimeout
                );
            }
        }
        const hasMissedDeadline =
            refusal.hasMissedDeadline ||
            (refusal.shouldRefreshSlashes &&
                !(await this.stateManager.eventSyncService.recoverOnChainSlashes(
                    this.stateManager.channelId,
                    attempt.countedSlashes
                )));
        // the fresh audit decides the kill, and with it the next attempt
        if (raced) return raced;
        if (hasMissedDeadline) {
            // The evidence period closed, or the window is not open and no
            // missing on-chain slash explains it: our upload is not retried.
            // A kill sent with it landed on its own, and the join service
            // forces a missed join on the next fork.
            const isRequired =
                !kill &&
                !isForceJoin &&
                !(await this.isSettled(forkId)) &&
                (await this.isMissingInWindow(forkId, attempt.dispute));
            this.endWithoutUpload(
                forkId,
                isRequired,
                refusal.hasMissedDeadline
                    ? "the evidence period closed before our evidence landed"
                    : "the dispute window is not open and no missing on-chain slash explains it"
            );
            return undefined;
        }
        if (retryDelayMs !== undefined) {
            this.stateManager.timeoutManager.scheduleTask(
                () => {
                    if (kill) return this.dispute(forkId, { kill });
                    return this.dispute(
                        forkId,
                        isForceJoin ? { isForceJoin } : undefined
                    );
                },
                retryDelayMs,
                `${DELAYED_UPLOAD_REASON} - fork ${forkId}`
            );
            return undefined;
        }
        const retry = {
            refusedCalls: outcome.refusedCalls,
            refusedInboundHead: refusal.inboundRetry?.chainHead
        };
        return kill
            ? this.sendKill(forkId, kill, retry)
            : this.attempt(forkId, { ...retry, isForceJoin });
    }

    /**
     * Whether the window of `forkId` is reduced without the view of our
     * `dispute`, which came too late (`DisputeBuilder.isViewMissing`). A dispute whose log
     * is not found yet can carry it: no answer of ours then. Role and fork
     * are read last: they can change during the comparison.
     */
    private async isMissingInWindow(
        forkId: ForkId,
        dispute: DisputeStruct
    ): Promise<boolean> {
        const { eventSyncService, channelId, agreementManager } =
            this.stateManager;
        const window = await eventSyncService.loadSynchronizedWindow(
            channelId,
            forkId
        );
        if (!window) return false;
        // the recovery of a missing log audits its dispute and can kill it
        const standing = await eventSyncService.readSurvivingCommitments(
            channelId,
            forkId
        );
        if (standing.length === 0) return false;
        const isViewMissing = await this.disputeBuilder.isViewMissing(
            dispute,
            agreementManager.getForkDisputes(standing)
        );
        return (
            isViewMissing &&
            isCommittedParticipantStatus(this.stateManager.status) &&
            this.stateManager.isActiveFork(forkId)
        );
    }

    /**
     * One upload attempt of our dispute of `forkId`, under the dispute mutex.
     * No upload is due when this node no longer participates (a join
     * refusal returned it to SYNCED), our dispute was already accepted, the
     * fork is no longer active, this node keeps no provable proof of it, or
     * our dispute has no reason and no window to join. A fork is left only
     * after its window expired, so an attempt with a kill ends quietly then
     * and fatally on a missing proof. A force-join
     * attempt ends fatally on a missing proof or reason while the join is in
     * progress, and quietly once the fork was left: the join service decides
     * on the active fork.
     * Every attempt that lost both participant roles ends quietly: the
     * leave service completes the leave.
     */
    private async upload(
        forkId: ForkId,
        options: AttemptOptions
    ): Promise<UploadAttempt> {
        const { kill, killProof, isForceJoin } = options;
        // Drain admitted block work before closing admission. Construction
        // and submission run outside the validation mutex; the freeze keeps
        // this peer from signing newer state and fixes the proof. It is
        // permanent once we sign a dispute of the fork.
        const admission = await this.stateManager.withMutex(
            () => {
                // only a committed participant disputes
                if (!isCommittedParticipantStatus(this.stateManager.status))
                    return "notParticipating";
                if (
                    this.stateManager.storage.disputes.isOwnDisputeAccepted(
                        forkId
                    )
                )
                    return "alreadyAccepted";
                if (!this.stateManager.isActiveFork(forkId))
                    return "inactiveFork";
                const isFrozen =
                    this.stateManager.storage.disputes.didIDispute(forkId);
                this.stateManager.storage.disputes.storeDisputedFork(
                    forkId,
                    true
                );
                return isFrozen ? "frozenBefore" : "admitted";
            },
            { taskName: "dispute signing barrier" }
        );
        if (admission === "notParticipating")
            return this.endWithoutUpload(
                forkId,
                false,
                "this node no longer participates"
            );
        if (admission === "alreadyAccepted") {
            this.logger.info(
                `Already initiated dispute for forkId ${forkId}, skipping dispute attempt.`
            );
            return { kind: "accepted" };
        }
        if (admission === "inactiveFork")
            return this.endWithoutUpload(
                forkId,
                false,
                "the fork is no longer active"
            );

        // never uploaded: a failure is fatal at once, our attempt stays as it is
        const construct = (expectedSlashes?: string[]) =>
            this.disputeBuilder
                .constructDispute(forkId, { expectedSlashes })
                .catch((error: unknown) => {
                    throw this.stateManager.toFatal(error);
                });
        let constructed = await construct(killProof?.slashes.map(String));
        // every upload needs a reason: its own, or a known window that
        // our view joins as evidence (the killed dispute's window)
        const isWindowKnown = () =>
            kill !== undefined ||
            this.stateManager.storage.disputes.hasDispute(forkId);
        const hasReason = (built: BuiltDispute | undefined) =>
            built !== undefined &&
            (!built.dispute.input.requireExistingDisputeWindow ||
                isWindowKnown());
        if (constructed && hasReason(constructed)) {
            if (await this.isUnpublishedMember(constructed)) {
                this.logger.info(
                    "dispute: signer cannot participate in dispute",
                    { forkId, channelId: this.stateManager.channelId }
                );
                await this.releaseFreeze(forkId);
                return { kind: "ineligible" };
            }
            // a retry has the chain point of the attempt that froze the proof
            if (admission === "admitted")
                this.scheduleChainPoint(forkId, constructed.dispute);
            if (
                !isWindowKnown() &&
                !(await this.disputeBuilder.isLeaveOnlyReason(constructed)) &&
                !(await this.readKillPeriod(forkId)).windowExists
            ) {
                if (await this.agreement.negotiate(forkId, constructed))
                    return { kind: "settled" };
                // the round can bring fraud proofs and a timeout; our frozen
                // proof builds again
                constructed = await construct();
            }
        }
        if (constructed && hasReason(constructed)) {
            const sent = await this.submit(forkId, constructed, options);
            // our view stands in the window: a final dispute can end it early
            if (!sent.refusal) await this.agreement.share(forkId, constructed);
            return sent;
        }
        // the join can end while the dispute is constructed
        const isJoinRequired =
            isForceJoin === true &&
            this.stateManager.channelJoinService.isJoinInProgress();
        const ended = this.endWithoutUpload(
            forkId,
            kill !== undefined || isJoinRequired,
            constructed
                ? "it has no reason"
                : "no provable proof of this fork is kept, or this view is behind the chain's anchor"
        );
        await this.releaseFreeze(forkId);
        return ended;
    }

    /**
     * Sends our constructed dispute of `forkId` after its kill proof and
     * fraud proofs. A failure before the transaction is sent is internal and
     * fatal. The freeze is permanent from our signature on, also after a
     * refusal.
     */
    private async submit(
        forkId: ForkId,
        constructed: BuiltDispute,
        { killProof, refusedCalls, refusedInboundHead }: AttemptOptions
    ): Promise<Extract<UploadAttempt, { kind: "sent" }>> {
        const { dispute, auditingData, fraudProofsToApply } = constructed;
        const { disputes } = this.stateManager.storage;
        disputes.storeSignedDispute(forkId);
        const disputeConfirmation = await this.disputeBuilder
            .sign(dispute)
            .catch((error: unknown) => {
                throw this.stateManager.toFatal(error);
            });
        this.assertWithinSizeCap(dispute, disputeConfirmation);
        LoggerUtils.logDisputeInitiated(
            this.logger,
            dispute,
            fraudProofsToApply
        );
        const { interface: manager } =
            this.stateManager.stateChannelManagerContract;
        const uploadCall = dispute.postedAuditingData
            ? manager.encodeFunctionData("uploadDisputeWithCalldata", [
                  disputeConfirmation,
                  auditingData
              ])
            : manager.encodeFunctionData("uploadDispute", [
                  disputeConfirmation
              ]);
        // the kill first: our dispute counts the slashes of both
        const proofs = [
            ...(killProof ? [killProof] : []),
            ...fraudProofsToApply
        ];
        const sent = await this.bundleSender.send({
            forkId,
            proofs,
            uploadCall,
            refusedCalls
        });
        if (sent.tx) this.notifyInitiatingDispute(dispute);
        const outcome = await this.bundleSender.readOutcome(sent);
        const refusal =
            outcome.uploadRefusal &&
            interpretUploadRefusal(outcome.uploadRefusal, {
                forkId,
                channelId: this.stateManager.channelId,
                logger: this.logger,
                submittedTimeout: dispute.input.timeout,
                refusedInboundHead
            });
        if (!refusal) disputes.storeAcceptedDispute(forkId);
        return {
            kind: "sent",
            outcome,
            refusal,
            dispute,
            countedSlashes: [
                ...constructed.observedOnChainSlashes,
                ...proofs.flatMap(({ slashes }) =>
                    slashes.map((address) =>
                        getChecksumAddress(String(address))
                    )
                )
            ],
            latestStateTimestamp: Number(
                auditingData.latestStateSnapshot.timestamp
            )
        };
    }

    /** The application hook of our sent upload; its failure is internal and fatal. */
    private notifyInitiatingDispute(dispute: DisputeStruct): void {
        try {
            this.stateManager.p2pEventHooks.onInitiatingDispute?.(
                hash(Codec.encode(dispute, Type.Dispute)),
                dispute
            );
        } catch (error) {
            throw reportFatal(error);
        }
    }

    /**
     * Our attempt uploads nothing (`reason`). For a required attempt our
     * dispute cannot be submitted: fatal.
     */
    private endWithoutUpload(
        forkId: ForkId,
        isRequired: boolean,
        reason: string
    ): UploadAttempt {
        if (isRequired)
            throw reportFatal(
                new Error(
                    `dispute - our required dispute of fork ${forkId} cannot be submitted: ${reason}`
                )
            );
        this.logger.info(`no dispute: ${reason}`, {
            forkId,
            channelId: this.stateManager.channelId
        });
        return { kind: "notDue" };
    }

    /**
     * Ends the freeze of an abandoned upload while we signed no dispute of
     * the fork: the proof opens and the fork's paused queue resumes. A signed
     * dispute is public and keeps the freeze.
     */
    private async releaseFreeze(forkId: ForkId): Promise<void> {
        await this.stateManager.withMutex(
            () => {
                const { disputes } = this.stateManager.storage;
                disputes.storeDisputedFork(forkId, false);
                if (!disputes.didIDispute(forkId))
                    this.stateManager.blockQueueManager.restartAfterFreeze(
                        forkId
                    );
            },
            { taskName: "dispute freeze release" }
        );
    }

    /**
     * Reports and throws a fatal internal error when our dispute exceeds the chain's cap
     * on `signedDispute.encodedDispute`, or a milestone of its state proof
     * the chain's block bound: it is never uploaded.
     */
    private assertWithinSizeCap(
        dispute: DisputeStruct,
        disputeConfirmation: DisputeConfirmationStruct
    ): void {
        const size = ethers.dataLength(
            disputeConfirmation.signedDispute.encodedDispute
        );
        if (size > this.maxEncodedDisputeBytes)
            throw reportFatal(
                new Error(
                    `dispute - our encoded dispute is ${size} bytes, above the chain's cap of ${this.maxEncodedDisputeBytes}`
                )
            );
        // the sync's byte limit does not bind our own dispute
        const violation = this.stateManager.stateProof.findMilestoneAboveBound(
            dispute.input.stateProof
        );
        if (violation)
            throw reportFatal(
                new Error(`dispute - our state proof: ${violation}`)
            );
    }

    /**
     * Sends alone the stored fraud proofs that still add a slash. A landed
     * transaction does not show which slashes it made (a stale proof makes
     * none): after each send the
     * selection is read again from the chain's slash set and sent, until it
     * is empty or the selection just sent: the slash set only grows and a
     * stale proof leaves the selection, so no earlier selection comes back.
     */
    private async sendUnappliedFraudProofs(forkId: ForkId): Promise<void> {
        let sent: string | undefined;
        for (;;) {
            // the chain admits slashes of the current participants: those of
            // the active fork, also for proofs found on an older one
            const fraudProofs =
                await this.disputeBuilder.getUnappliedFraudProofs(
                    this.stateManager.forkId
                );
            // a proof's identity is the hash of its encoded proof, as stored
            const selection = fraudProofs
                .map((fraudProof) => hash(fraudProof.encodedProof))
                .join();
            if (fraudProofs.length === 0 || selection === sent) return;
            sent = selection;
            await this.sendAlone({ forkId, proofs: fraudProofs });
        }
    }
}

export default DisputeManager;
