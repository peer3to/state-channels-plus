import DisputeBuilder, { type BuiltDispute } from "./DisputeBuilder";
import DisputeBundleSender, {
    type BundleOutcome,
    type DisputeBundle,
    type RefusedCalls
} from "./DisputeBundleSender";
import { interpretUploadRefusal, type UploadRefusal } from "./UploadRefusal";
import { Address, ForkId, Hash, Timestamp } from "../types/types";
import Clock from "@/Clock";
import type StateManager from "@/stateManager/StateManager";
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
    getChecksumAddress
} from "@/utils";
import { config } from "@/utils/config";
import { LoggerUtils } from "@/utils/LoggerUtils";
import { reportFatal } from "@/utils/reportFatal";
import {
    DisputeAuditingDataStruct,
    DisputeConfirmationStruct,
    DisputeStruct
} from "@typechain-types/contracts/V1/types/DisputeTypes";
import { DisputeFraudProofStruct } from "@typechain-types/contracts/V1/types/ProofTypes";
import { ethers } from "ethers";

/** The chain's kill period of a window with the timestamp of the block it was read at. */
type KillPeriodRead = KillPeriod & { blockTimestamp: bigint };

/**
 * What is left of a kill on chain: `isOutstanding` while the window exists
 * and the stored kill proof can still kill the dispute or add a slash;
 * `outstandingProof` is that proof while the kill period is open.
 */
type KillState = {
    killPeriod: KillPeriodRead;
    isOutstanding: boolean;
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

/**
 * One upload attempt of our dispute: `kill` makes it required (it must upload
 * our dispute) and `killProof` goes with it while outstanding; `isForceJoin`
 * makes it required while our join is in progress; a retry
 * carries the inbound head its refusal named and the calls the chain refused.
 */
type AttemptOptions = {
    kill?: KillEvidence;
    isForceJoin?: boolean;
    /** with `isForceJoin`: every attempt joined into it is a force join */
    isEveryForceJoin?: boolean;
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

/** The one waiting resend of a fork's refused upload, with the joined requirements. */
type WaitingUpload = {
    options: AttemptOptions;
    resend: Promise<RefusedCalls | undefined>;
};

/** How one upload attempt under the dispute mutex ended. */
type UploadAttempt =
    /** our dispute of the fork was accepted before: nothing uploaded */
    | { kind: "accepted" }
    /** no dispute of ours is due: nothing uploaded */
    | { kind: "notDue" }
    /** the fork's evidence period closed before the send: nothing uploaded */
    | { kind: "missedDeadline"; dispute: DisputeStruct }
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
    private readonly disputeBuilder: DisputeBuilder;
    private readonly bundleSender: DisputeBundleSender;
    /**
     * The one waiting resend of each fork's upload the node refused at
     * submission, with the options it runs with: a later attempt of the fork
     * joins it and adds its requirement. A kill goes with its own.
     */
    private readonly waitingUploads = new Map<ForkId, WaitingUpload>();
    /** The one waiting resend of each fork's lone fraud proofs the node refused. */
    private readonly waitingProofs = new Map<ForkId, Promise<void>>();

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
     * Uploads this peer's dispute of `forkId` once; the own-upload marker is
     * set at the signing barrier. The stored proofs that still slash go with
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
     * view. Without a kill, an upload whose evidence period closed by the
     * chain-adjusted clock is not sent; the fraud proofs it would carry go
     * alone. It ends quietly when it went with a kill or for force joins only,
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
     * retries. An upload, a kill or a lone fraud proof the node refuses at
     * submission (e.g. the sender cannot pay its fee) lands nothing and is
     * sent again on the next block, inside the evidence and kill periods
     * that `chainFallbackTime` would outlast, one waiting resend per fork for
     * uploads and one for lone fraud proofs, which later attempts join; a
     * kill resend whose kill period ends before the next block sends nothing,
     * and logs an error while anything of the kill is outstanding. An attempt
     * stops quietly once this node holds neither participant role.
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
     * Whether the chain accepted our dispute of `forkId`. An attempt in
     * flight holds the own-upload marker until it lands or fails, so the
     * answer waits for it.
     */
    public async hasAcceptedDispute(forkId: ForkId): Promise<boolean> {
        await this.mutex.lock({ taskName: "own dispute check" });
        this.mutex.unlock();
        return this.stateManager.storage.disputes.didIDispute(forkId);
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
        retry: Pick<AttemptOptions, "refusedCalls" | "refusedInboundHead"> & {
            /** a resend of a kill the node refused at submission */
            isResend?: boolean;
        }
    ): Promise<RefusedCalls | undefined> {
        const { killPeriod, isOutstanding, outstandingProof } =
            await this.readKillState(forkId, kill.dispute);
        // the chain reads expiry at the latest block; the resend lands in
        // the next one, one measured block span later (rounded up: block
        // timestamps are whole seconds)
        const nextBlockTimestamp =
            killPeriod.blockTimestamp +
            BigInt(Math.ceil(Clock.getBlockSpanMs(1) / 1000));
        if (
            retry.isResend &&
            isOutstanding &&
            (killPeriod.isExpired ||
                killPeriod.killPeriodEnd <= nextBlockTimestamp)
        ) {
            this.logger.error(
                "dispute: the kill period ended while the node refused the kill",
                {
                    forkId,
                    killPeriodEnd: Number(killPeriod.killPeriodEnd),
                    blockTimestamp: Number(killPeriod.blockTimestamp)
                }
            );
            return undefined;
        }
        if (isEvidencePeriodClosed(killPeriod, kill.evidencePeriodEnd))
            return this.sendKillAlone(
                forkId,
                kill,
                outstandingProof,
                retry.refusedCalls
            );
        const { refusedCalls, refusedInboundHead } = retry;
        return this.attempt(forkId, {
            refusedCalls,
            refusedInboundHead,
            kill,
            killProof: outstandingProof
        });
    }

    /**
     * Sends `killProof` of `kill`, if one is outstanding, without our
     * dispute; returns as `sendKill`. A proof goes alone whatever our role
     * is: only our dispute needs one. One the node refuses at submission is
     * sent again by `sendKill` on the next block.
     */
    private async sendKillAlone(
        forkId: ForkId,
        kill: KillEvidence,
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
        if (outcome.isRefusedAtSubmission) {
            await this.nextBlock();
            return this.sendKill(forkId, kill, {
                refusedCalls,
                isResend: true
            });
        }
        return outcome.isKillRaced ? outcome.refusedCalls : undefined;
    }

    private async sendAlone(bundle: DisputeBundle): Promise<BundleOutcome> {
        return this.bundleSender.readOutcome(
            await this.bundleSender.send(bundle)
        );
    }

    /** Resolves after one block time; never after disposal (a send frozen at the cut). */
    private nextBlock(): Promise<void> {
        return new Promise((resolve) =>
            this.stateManager.timeoutManager.scheduleTask(
                resolve,
                Clock.getBlockSpanMs(1),
                "dispute resend"
            )
        );
    }

    /**
     * Joins the waiting resend of our upload of `forkId`, or starts it: one
     * block later it runs once with the joined requirements and the calls
     * the chain refused in any of them.
     */
    private joinUploadResend(
        forkId: ForkId,
        options: AttemptOptions
    ): Promise<RefusedCalls | undefined> {
        const isEveryForceJoin =
            options.isEveryForceJoin ?? options.isForceJoin === true;
        const waiting = this.waitingUploads.get(forkId);
        if (waiting) {
            const joined = waiting.options;
            joined.isForceJoin ||= options.isForceJoin;
            joined.isEveryForceJoin &&= isEveryForceJoin;
            joined.refusedInboundHead =
                options.refusedInboundHead ?? joined.refusedInboundHead;
            joined.refusedCalls = [
                ...new Set([
                    ...(joined.refusedCalls ?? []),
                    ...(options.refusedCalls ?? [])
                ])
            ];
            return waiting.resend;
        }
        const pending: WaitingUpload = {
            options: {
                refusedCalls: options.refusedCalls,
                refusedInboundHead: options.refusedInboundHead,
                isForceJoin: options.isForceJoin,
                isEveryForceJoin
            },
            resend: this.nextBlock().then(() => {
                this.waitingUploads.delete(forkId);
                return this.attempt(forkId, pending.options);
            })
        };
        this.waitingUploads.set(forkId, pending);
        return pending.resend;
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
     * one chain state at `latest`. Its stored proof is outstanding while the
     * window exists and the dispute is not killed or a slash it names is not
     * on chain, and is sent only inside the kill period; none is stored once
     * its genesis was lost.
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
        if (!windowExists) return { killPeriod, isOutstanding: false };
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
            proof !== undefined &&
            (!isKilled ||
                proof.slashes.some(
                    (address) =>
                        !slashed.has(getChecksumAddress(String(address)))
                ));
        return {
            killPeriod,
            isOutstanding,
            outstandingProof: isOutstanding && !isExpired ? proof : undefined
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
        if (!kill && this.waitingUploads.has(forkId))
            return this.joinUploadResend(forkId, options);
        let attempt: UploadAttempt;
        await this.mutex.lock({ taskName: "dispute" });
        try {
            attempt = await this.upload(forkId, options);
        } finally {
            this.mutex.unlock();
        }
        if (attempt.kind === "accepted") {
            if (kill) {
                const { outstandingProof } = await this.readKillState(
                    forkId,
                    kill.dispute
                );
                const raced = await this.sendKillAlone(
                    forkId,
                    kill,
                    outstandingProof,
                    options.refusedCalls
                );
                if (raced) return raced;
            }
            await this.sendUnappliedFraudProofs(forkId);
            return undefined;
        }
        if (attempt.kind === "notDue") return undefined;
        if (attempt.kind === "missedDeadline") {
            // the record outlived a kill whose log this node missed: with no
            // surviving dispute the chain admits a dispute with its own reason
            const { eventSyncService, channelId } = this.stateManager;
            if (
                (
                    await eventSyncService.readSurvivingCommitments(
                        channelId,
                        forkId
                    )
                ).length === 0
            ) {
                this.stateManager.storage.disputes.dropWindowCreation(forkId);
                return this.attempt(forkId, options);
            }
            // the fraud proofs it would have carried still slash
            await this.sendUnappliedFraudProofs(forkId);
            // read outside the mutex: the window's recovery can audit a dispute
            this.endWithoutUpload(
                forkId,
                await this.isMissedDeadlineRequired(
                    forkId,
                    options,
                    attempt.dispute
                ),
                "the evidence period closed before our evidence was sent"
            );
            return undefined;
        }
        const { outcome, refusal } = attempt;
        // nothing landed and the chain refused nothing: the same attempt
        // goes again on the next block
        if (outcome.isRefusedAtSubmission) {
            if (!kill) return this.joinUploadResend(forkId, options);
            await this.nextBlock();
            return this.sendKill(forkId, kill, {
                refusedCalls: options.refusedCalls,
                refusedInboundHead: options.refusedInboundHead,
                isResend: true
            });
        }
        const raced = outcome.isKillRaced ? outcome.refusedCalls : undefined;
        if (!refusal) {
            // a refused proof left the selection: another stored proof can
            // still make its slash
            if (!raced && outcome.refusedCalls.length > 0)
                await this.sendUnappliedFraudProofs(forkId);
            return raced;
        }
        // The failed upload has released the own-upload marker and the dispute
        // mutex. The timeout's own flow rechecks a refused timeout; the retry
        // below builds from storage without it.
        if (refusal.timeoutRecheck && refusal.refusedTimeout)
            this.stateManager.participantTimeoutService.scheduleCheck(
                forkId,
                Number(refusal.refusedTimeout.blockHeight),
                refusal.refusedTimeout.participant,
                refusal.timeoutRecheck.delayMs,
                refusal.timeoutRecheck.reason
            );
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
            this.endWithoutUpload(
                forkId,
                await this.isMissedDeadlineRequired(
                    forkId,
                    options,
                    attempt.dispute
                ),
                refusal.hasMissedDeadline
                    ? "the evidence period closed before our evidence landed"
                    : "the dispute window is not open and no missing on-chain slash explains it"
            );
            return undefined;
        }
        const retry = {
            refusedCalls: outcome.refusedCalls,
            refusedInboundHead: refusal.inboundRetry?.chainHead
        };
        return kill
            ? this.sendKill(forkId, kill, retry)
            : this.attempt(forkId, {
                  ...retry,
                  isForceJoin,
                  isEveryForceJoin: options.isEveryForceJoin
              });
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
        // and submission run outside the validation mutex; the marker keeps
        // this peer from signing newer state and fixes the proof until the
        // upload fails or settles.
        const admission = await this.stateManager.withMutex(
            () => {
                // only a committed participant disputes
                if (!isCommittedParticipantStatus(this.stateManager.status))
                    return "notParticipating";
                if (this.stateManager.storage.disputes.didIDispute(forkId))
                    return "alreadyAccepted";
                if (!this.stateManager.isActiveFork(forkId))
                    return "inactiveFork";
                this.stateManager.storage.disputes.storeDisputedFork(
                    forkId,
                    true
                );
                return "admitted";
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

        let constructed: BuiltDispute | undefined;
        try {
            constructed = await this.disputeBuilder.constructDispute(forkId, {
                expectedSlashes: killProof?.slashes.map(String)
            });
        } catch (error) {
            // never uploaded: fatal at once, our attempt stays as it is
            throw this.stateManager.toFatal(error);
        }
        // every upload needs a reason: its own, or a known window that
        // our view joins as evidence (the killed dispute's window)
        if (
            constructed &&
            (!constructed.dispute.input.requireExistingDisputeWindow ||
                kill ||
                this.stateManager.storage.disputes.hasDispute(forkId))
        ) {
            // the chain admits a bundle whose upload missed the period: its
            // independent calls go on without it
            if (!kill && this.isEvidencePeriodClosedLocally(forkId)) {
                this.releaseMarker(forkId);
                return {
                    kind: "missedDeadline",
                    dispute: constructed.dispute
                };
            }
            return this.submit(forkId, constructed, options);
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
        this.releaseMarker(forkId);
        return ended;
    }

    /**
     * Sends our constructed dispute of `forkId` after its kill proof and
     * fraud proofs. A failure before the transaction is sent is internal and
     * fatal. A refused upload drops its refused timeout and releases the
     * marker for the retry, as does a transaction the node refused at
     * submission.
     */
    private async submit(
        forkId: ForkId,
        constructed: BuiltDispute,
        { killProof, refusedCalls, refusedInboundHead }: AttemptOptions
    ): Promise<UploadAttempt> {
        const { dispute, auditingData, fraudProofsToApply } = constructed;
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
        // TODO - revisit postedAuditingData under early finalization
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
        if (refusal?.refusedTimeout)
            this.stateManager.storage.timeout.deleteTimeout(
                forkId,
                refusal.refusedTimeout
            );
        if (refusal || outcome.isRefusedAtSubmission)
            this.releaseMarker(forkId);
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
     * Whether the evidence period of the fork's dispute window, as event sync
     * holds it, closed by the chain-adjusted clock. No window record: false.
     */
    private isEvidencePeriodClosedLocally(forkId: ForkId): boolean {
        const created =
            this.stateManager.storage.disputes.getWindowCreation(forkId);
        return (
            created !== undefined &&
            Clock.getTimeInSeconds() >=
                created + this.stateManager.timeConfig.evidenceTime
        );
    }

    /**
     * Whether our dispute that missed the evidence period is fatal: the
     * window's reduction misses our view, and the attempt went with no kill
     * proof and is not made only of force joins.
     */
    private async isMissedDeadlineRequired(
        forkId: ForkId,
        { killProof, isForceJoin, isEveryForceJoin }: AttemptOptions,
        dispute: DisputeStruct
    ): Promise<boolean> {
        if (killProof) return false;
        if (isEveryForceJoin ?? isForceJoin) return false;
        return this.isMissingInWindow(forkId, dispute);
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
     * Drops the own-upload marker after a failed or abandoned upload: the
     * proof unfreezes and the fork's paused queue resumes.
     */
    private releaseMarker(forkId: ForkId): void {
        this.stateManager.storage.disputes.storeDisputedFork(forkId, false);
        this.stateManager.blockQueueManager.restartAfterFreeze(forkId);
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
     * A send the node refused at submission goes again on the next block,
     * with the selection read again.
     */
    private async sendUnappliedFraudProofs(forkId: ForkId): Promise<void> {
        const waiting = this.waitingProofs.get(forkId);
        if (waiting) return waiting;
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
            const outcome = await this.sendAlone({
                forkId,
                proofs: fraudProofs
            });
            if (outcome.isRefusedAtSubmission) {
                // one waiting resend per fork: a later call joins it
                const joined = this.waitingProofs.get(forkId);
                if (joined) return joined;
                const resend = this.nextBlock().then(() => {
                    this.waitingProofs.delete(forkId);
                    return this.sendUnappliedFraudProofs(forkId);
                });
                this.waitingProofs.set(forkId, resend);
                return resend;
            }
        }
    }
}

export default DisputeManager;
