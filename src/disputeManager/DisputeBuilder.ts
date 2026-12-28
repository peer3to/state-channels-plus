import { STALE_FRAUD_PROOF_RACES } from "./DisputeBundleSender";
import { StateSnapshot } from "../models";
import { Address, Bytes, ForkId, Hash } from "../types/types";
import type StateManager from "@/stateManager/StateManager";
import {
    ProofScope,
    type BuiltStateProof
} from "@/stateProof/StateProofModule";
import { Status } from "@/types/flags";
import { FraudProofType, toSolidityFraudProofType } from "@/types/sol-enums";
import {
    hash,
    intersection,
    Codec,
    Type,
    SignatureUtils,
    getChecksumAddress,
    Logger,
    tryDecodeCustomError
} from "@/utils";
import { compareAddresses } from "@/utils/address";
import { LoggerUtils } from "@/utils/LoggerUtils";
import {
    MessageBlockStruct,
    SnapshotDataStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import {
    DisputeConfirmationStruct,
    DisputeStruct,
    DisputeAuditingDataStruct,
    DisputeInputStruct,
    ReduceOutputStructOutput,
    TimeoutStruct
} from "@typechain-types/contracts/V1/types/DisputeTypes";
import {
    FraudProofStruct,
    StateProofStruct
} from "@typechain-types/contracts/V1/types/ProofTypes";
import { ethers, AddressLike, BytesLike } from "ethers";
import { isEqual } from "lodash";

/** Our dispute as built, before it is signed. */
export type BuiltDispute = {
    dispute: DisputeStruct;
    auditingData: DisputeAuditingDataStruct;
    fraudProofsToApply: FraudProofStruct[];
    observedOnChainSlashes: Address[];
    /** the participants of the chain's snapshot it was built against */
    chainParticipants: Address[];
};

/** The merged dispute the members sign, as every member builds it on its own. */
export type MergedDispute = {
    dispute: DisputeStruct;
    encodedDispute: Bytes;
    disputeHash: Hash;
};

/** What a dispute is built from; equal inputs build an equal dispute. */
type DisputeInputs = {
    fraudProofsToApply: FraudProofStruct[];
    builtStateProof: BuiltStateProof;
    latestStateSnapshot: StateSnapshot;
    latestStateMachineState: BytesLike;
    /** the full state at the proof's final point, read with the proof: a finality move during construction prunes it */
    finalizedState: BytesLike;
    onChainSlashes: Address[];
    observedOnChainSlashes: Address[];
    timeout: TimeoutStruct;
    selfRemovals: Address[];
    inboundHead: { hash: Hash; height: number };
    /** the chain's anchor when the inputs were read */
    onChainSnapshot: StateSnapshot;
};

/**
 * What a reduction takes from its disputes alone. Slashes and the inbound head
 * come from the chain, and a self-removal continues without the dispute. The
 * timeout's other fields only prove it: two honest timeouts of one writer can
 * differ in them.
 */
function getDecision({ latestBlock, timeout }: ReduceOutputStructOutput) {
    return {
        latestBlock,
        timedOutParticipant: timeout.participant,
        timedOutBlockHeight: timeout.blockHeight
    };
}

/** The addresses of all `lists`, once each, in ascending order. */
function sortedUnion(lists: readonly AddressLike[][]): Address[] {
    return [...new Set(lists.flat().map(String))].sort(compareAddresses);
}

/** Two reads of a fork's inputs with the same fingerprint build the same dispute. */
function fingerprintOf({
    builtStateProof,
    finalizedState: _finalizedState,
    onChainSnapshot,
    ...inputs
}: DisputeInputs): string {
    return ethers.id(
        JSON.stringify(
            {
                ...inputs,
                onChainSnapshot: onChainSnapshot.hash,
                stateProof: hash(
                    Codec.encode(builtStateProof.stateProof, Type.StateProof)
                )
            },
            (_key, value: unknown) =>
                typeof value === "bigint" ? value.toString() : value
        )
    );
}

/**
 * Builds this peer's dispute of a fork and decides whether it adds evidence to
 * another peer's dispute. The dispute it uploads is always built from
 * current storage. For the comparisons the inputs are its fingerprint: while
 * a fork's inputs are unchanged, the dispute built from them is reused,
 * unless it omits its auditing data and the chain no longer allows that.
 */
export default class DisputeBuilder {
    private readonly built = new Map<
        ForkId,
        { fingerprint: string; dispute: DisputeStruct }
    >();

    constructor(
        private readonly stateManager: StateManager,
        private readonly logger: Logger
    ) {}

    /**
     * Whether this node should add its own dispute to the window of `forkId`
     * next to the audited `dispute`, when it has not disputed the fork yet. A leaving node (the force-exit flag) answers yes
     * at once, without a comparison: any dispute makes it submit its
     * self-removal dispute. Otherwise each audited dispute is compared on its
     * own: another dispute that outranks ours can still be killed, so an
     * answer against one dispute says nothing about the next. A dispute our
     * audit skips as proven losing always answers yes: our view ranks above
     * it, and reduction needs it.
     */
    public canAddEvidence(
        forkId: ForkId,
        dispute: DisputeStruct
    ): Promise<boolean> {
        if (this.stateManager.storage.forceExit.getForceExit())
            return Promise.resolve(true);
        return this.hasMoreEvidence(forkId, dispute);
    }

    /**
     * Whether the window's reduction reaches another latest block or times out
     * another writer without `ourDispute`, which came too late, next to the `standing`
     * ones.
     */
    public async isViewMissing(
        ourDispute: DisputeStruct,
        standing: DisputeStruct[]
    ): Promise<boolean> {
        return !isEqual(
            getDecision(await this.reduce(standing)),
            getDecision(await this.reduce([...standing, ourDispute]))
        );
    }

    /** Drops the fork's dispute built for comparisons: after a kill or the fork's committed reduced result. */
    public clearCache(forkId: ForkId): void {
        this.built.delete(forkId);
    }

    /**
     * This peer's dispute of `forkId` from its maintained proof through the
     * tip (frozen while we dispute). `expectedSlashes` are slashes a kill in
     * the same bundle is mined first. `timeout` is an audited timeout of a
     * merged dispute, taken when we hold none of our own. undefined when this
     * node keeps no proof of the fork or its proof is not provable yet.
     */
    public async constructDispute(
        forkId: ForkId,
        options?: { expectedSlashes?: Address[]; timeout?: TimeoutStruct }
    ): Promise<BuiltDispute | undefined> {
        const inputs = await this.readInputs(forkId, options);
        if (!inputs) return undefined;
        return this.build(forkId, inputs);
    }

    /** Whether our own leave is the only reason of `built`. */
    public async isLeaveOnlyReason({
        dispute,
        auditingData
    }: BuiltDispute): Promise<boolean> {
        const { input } = dispute;
        return (
            input.selfRemovals.length > 0 &&
            !(await this.stateManager.diamondStateMachine.localUtilityChecks.hasDisputeReason(
                { ...input, selfRemovals: [] },
                auditingData.latestStateSnapshot
            ))
        );
    }

    /**
     * The merged dispute of the valid `views` of `forkId`, by one fixed rule:
     * members that hold the same views build the same bytes.
     * - the views of slashed members count only when they are `committed`
     *   disputes of the window, which every member sees.
     * - the base is the view of the lowest address at the latest block
     *   reduction selects; its other fields are copied, its author is the
     *   disputer.
     * - the inbound head is the newest one of the counted views: a join can
     *   reach the chain after the base's author shared its view.
     * - the slashes are the union, limited to participants of the base state.
     * - the leaves are the union without the slashed members.
     * - the timeout is the one reduction applies to the same views, as the
     *   lowest address that has it states it. It is always forced: each signer audited that no post came in time, so a
     *   later post in the writer's slot cannot refuse the final dispute.
     *   A slash that takes effect cancels it.
     * undefined when no view counts, when this node does not hold the base's
     * latest state, or when reduction applies a timeout below the base's
     * latest block: a dispute cannot state it, so the window decides.
     */
    public async buildMerged(
        forkId: ForkId,
        views: readonly DisputeStruct[],
        committed: readonly DisputeStruct[]
    ): Promise<MergedDispute | undefined> {
        const slashes = sortedUnion(
            [...views, ...committed].map(({ input }) => input.onChainSlashes)
        );
        const counted = [
            ...views.filter(
                ({ input }) => !slashes.includes(input.disputer as Address)
            ),
            ...committed.filter(({ input }) =>
                slashes.includes(input.disputer as Address)
            )
        ].sort((a, b) =>
            compareAddresses(String(a.input.disputer), String(b.input.disputer))
        );
        if (counted.length === 0) return undefined;
        const { latestBlock, timeout: reduced } = await this.reduce(counted);
        const encodedLatestBlock = Codec.encode(latestBlock, Type.Block);
        const base = counted.find(
            ({ input }) =>
                input.stateProof.milestones.at(-1)?.blockConfirmations.at(-1)
                    ?.signedBlock.encodedBlock === encodedLatestBlock
        );
        const latest =
            base &&
            this.stateManager.stateProof.getReductionState(
                forkId,
                base.input.latestStateSnapshotHash as Hash
            );
        if (!latest) return undefined;
        const onChainSlashes = slashes.filter((address) =>
            latest.snapshot.snapshotData.participants.includes(address)
        );
        const timeout = counted
            .map(({ input }) => input.timeout)
            .find(
                ({ participant, blockHeight }) =>
                    participant !== ethers.ZeroAddress &&
                    participant === reduced.participant &&
                    BigInt(blockHeight) === reduced.blockHeight
            );
        const isTimeoutNext =
            reduced.blockHeight === BigInt(latest.snapshot.blockHeight + 1);
        // a slash that takes effect cancels every timeout
        const isTimedOut = timeout && onChainSlashes.length === 0;
        if (isTimedOut && !isTimeoutNext) return undefined;
        const { latestInboundMessageBlockHash, lastInboundMessageBlockHeight } =
            counted
                .map(({ input }) => input)
                .reduce((newest, input) =>
                    BigInt(input.lastInboundMessageBlockHeight) >
                    BigInt(newest.lastInboundMessageBlockHeight)
                        ? input
                        : newest
                );
        const inboundMessageBlocks =
            await this.stateManager.eventSyncService.loadSynchronizedInboundRun(
                latestInboundMessageBlockHash as Hash,
                latest.snapshot.latestInboundMessageBlockHash,
                latest.snapshot.timestamp,
                this.stateManager.channelId
            );
        if (!inboundMessageBlocks) return undefined;
        const dispute = await this.complete(
            {
                ...base.input,
                latestInboundMessageBlockHash,
                lastInboundMessageBlockHeight,
                onChainSlashes,
                timeout: isTimedOut
                    ? { ...timeout, isForced: true }
                    : this.getEmptyTimeoutStruct(),
                selfRemovals: sortedUnion(
                    counted.map(({ input }) => input.selfRemovals)
                ).filter((address) => !slashes.includes(address)),
                requireExistingDisputeWindow: false
            },
            latest,
            inboundMessageBlocks,
            false
        );
        const encodedDispute = Codec.encode(dispute, Type.Dispute);
        return { dispute, encodedDispute, disputeHash: hash(encodedDispute) };
    }

    /** The stored fraud proofs of those in `slashes` that are not slashed on chain yet. */
    public async getFraudProofsFor(
        slashes: Address[]
    ): Promise<FraudProofStruct[]> {
        const slashedOnChain =
            await this.stateManager.stateChannelManagerContract.getOnChainSlashedParticipants(
                this.stateManager.channelId
            );
        return this.selectFraudProofs(
            new Set(slashes),
            new Set(slashedOnChain)
        );
    }

    /**
     * Whether the chain accepts `fraudProof` now: simulated alone before it
     * goes into a submission or is taken from a peer's view. The chain answers
     * an invalid proof by slashing the sender instead, so the proof is
     * accepted only when it slashes every address it names and we are none of
     * them. The chain judges no proof whose addresses are all slashed already.
     */
    public async isFraudProofAccepted(
        fraudProof: FraudProofStruct
    ): Promise<boolean> {
        const slashes = fraudProof.slashes.map((address) =>
            getChecksumAddress(String(address))
        );
        if (this.stateManager.membershipService.includesSigner(slashes))
            return false;
        const manager = this.stateManager.stateChannelManagerContract;
        const readSlashed = manager.interface.encodeFunctionData(
            "getOnChainSlashedParticipants",
            [this.stateManager.channelId]
        );
        let results: string[];
        try {
            results = await manager.multicall.staticCall([
                readSlashed,
                manager.interface.encodeFunctionData("applyFraudProofs", [
                    [fraudProof],
                    { channelId: this.stateManager.channelId }
                ]),
                readSlashed
            ]);
        } catch (error) {
            // anything but a known refusal of the proof is an internal failure
            const refusal = tryDecodeCustomError(error)?.name;
            if (
                refusal &&
                (STALE_FRAUD_PROOF_RACES.includes(refusal) ||
                    refusal === "RaceConditionDisputeKillPeriodNotExpired")
            )
                return false;
            throw error;
        }
        const [before, after] = [results[0], results[2]].map(
            (result) =>
                new Set<Address>(
                    (
                        manager.interface.decodeFunctionResult(
                            "getOnChainSlashedParticipants",
                            result
                        )[0] as string[]
                    ).map(getChecksumAddress)
                )
        );
        return (
            slashes.some((address) => !before.has(address)) &&
            slashes.every((address) => after.has(address))
        );
    }

    /** Our signed `dispute`, ready to submit: only the submitted dispute is signed. */
    public async sign(
        dispute: DisputeStruct
    ): Promise<DisputeConfirmationStruct> {
        const signedDispute = await SignatureUtils.signDispute(
            dispute,
            this.stateManager.signer
        );
        return {
            signedDispute: {
                encodedDispute: signedDispute.encoded,
                signature: signedDispute.signature as BytesLike
            },
            signatures: []
        };
    }

    /**
     * The stored fraud proofs that add a participant of `forkId`'s tip to the
     * on-chain slash set, for sending alone after our dispute.
     */
    public async getUnappliedFraudProofs(
        forkId: ForkId
    ): Promise<FraudProofStruct[]> {
        const { participants, onChainSlashes } = await this.readSlashInputs(
            forkId,
            this.stateManager.stateProof.getNextBlockHeight(forkId) - 1
        );
        return this.selectFraudProofs(participants, new Set(onChainSlashes));
    }

    /**
     * Our unsigned dispute of `forkId` for an evidence comparison: reused
     * while the fork's inputs are unchanged (`fingerprintOf`).
     */
    private async getComparisonDispute(
        forkId: ForkId
    ): Promise<DisputeStruct | undefined> {
        const inputs = await this.readInputs(forkId);
        if (!inputs) return undefined;
        const fingerprint = fingerprintOf(inputs);
        const built = this.built.get(forkId);
        if (
            built?.fingerprint === fingerprint &&
            (await this.isReusable(built.dispute))
        )
            return built.dispute;
        const { dispute } = await this.build(forkId, inputs);
        this.built.set(forkId, { fingerprint, dispute });
        return dispute;
    }

    /**
     * Whether a built dispute still holds on chain. Posted auditing data stays
     * valid. An omission holds only while the chain still allows it: a moved
     * anchor or threshold set can take it back. Only the chain answers.
     */
    private async isReusable(dispute: DisputeStruct): Promise<boolean> {
        return (
            dispute.postedAuditingData ||
            (await this.stateManager.stateChannelManagerContract.isAuditingDataOmissionAllowed.staticCall(
                dispute
            ))
        );
    }

    private async hasMoreEvidence(
        forkId: ForkId,
        dispute: DisputeStruct
    ): Promise<boolean> {
        const ourDispute = await this.getComparisonDispute(forkId);
        if (!ourDispute) return false;

        this.logger.verbose("Constructed our own dispute for comparison", {
            ourDispute: LoggerUtils.getDisputeMetadata(ourDispute),
            theirDispute: LoggerUtils.getDisputeMetadata(dispute)
        });

        const isEvidenceAdded = !isEqual(
            await this.reduce([dispute]),
            await this.reduce([ourDispute, dispute])
        );
        this.logger.debug(`hasMoreEvidence=${isEvidenceAdded}`);
        return isEvidenceAdded;
    }

    /** The chain's reduction of `disputes`. */
    private async reduce(
        disputes: DisputeStruct[]
    ): Promise<ReduceOutputStructOutput> {
        try {
            return await this.stateManager.stateChannelManagerContract.reduce.staticCall(
                disputes
            );
        } catch (error) {
            const custom = tryDecodeCustomError(error);
            this.logger.error("Error during dispute reduction comparison", {
                errors: error,
                custom
            });
            throw error;
        }
    }

    /** The dispute's inputs; undefined while the fork's proof is not held or not provable. */
    private async readInputs(
        forkId: ForkId,
        {
            expectedSlashes = [],
            timeout: candidateTimeout
        }: { expectedSlashes?: Address[]; timeout?: TimeoutStruct } = {}
    ): Promise<DisputeInputs | undefined> {
        // the tip and its proof are read together, with no await between
        // them: one consistent view, the executed one (the proof through the
        // tip ends at the tip)
        const builtStateProof = this.stateManager.stateProof.getProof(
            forkId,
            ProofScope.Dispute
        );
        if (!builtStateProof) return undefined;
        const tip = this.stateManager.stateProof.getTip(forkId)!;
        const finalizedState =
            this.stateManager.stateProof.getFinalPoint(forkId)!.state;
        const latestBlockHeight = tip.block.height;
        const latestStateSnapshot = tip.snapshot;
        const latestStateMachineState = tip.state;
        const { participants, onChainSlashes: _onChainSlashes } =
            await this.readSlashInputs(forkId, latestBlockHeight);

        // a view behind the chain's anchor (a leaver whose exit snapshot
        // the remaining participants posted) is no dispute
        const onChainSnapshot =
            await this.stateManager.agreementManager.readChainSnapshot();
        if (
            onChainSnapshot.forkID === forkId &&
            onChainSnapshot.blockHeight > latestBlockHeight
        )
            return undefined;

        // Construction uses the local observation. The kill in the same
        // bundle lands `expectedSlashes` first.
        const slashedOnChain = new Set<Address>([
            ..._onChainSlashes,
            ...expectedSlashes
        ]);
        const fraudProofsToApply = await this.selectFraudProofs(
            participants,
            slashedOnChain
        );
        // Only participants of the latest state may be listed: a slash of
        // anyone else, e.g. a participant an ancestor fork already removed,
        // makes the dispute provably invalid (InvalidDisputeReason).
        const onChainSlashes = intersection(
            slashedOnChain,
            new Set<Address>(
                latestStateSnapshot.snapshotData.participants.map(
                    getChecksumAddress
                )
            )
        );

        // timeout: it links only at the height right after the proof's latest
        // block. A lower one names a height this node passed (block accepted
        // or later state installed) -> drop it. A higher one was stored after
        // a later block landed during construction -> keep it, not attached.
        const storedTimeout =
            this.stateManager.storage.timeout.getTimeout(forkId);
        const nextHeight = BigInt(latestBlockHeight + 1);
        if (storedTimeout && BigInt(storedTimeout.blockHeight) < nextHeight)
            this.stateManager.storage.timeout.removeTimeout(forkId);
        // a pending joiner cannot exclude a block the participants hide from
        // it: it never names a timeout in its own dispute
        const timeoutStruct =
            [storedTimeout, candidateTimeout].find(
                (timeout) =>
                    timeout &&
                    timeout.participant !== ethers.ZeroAddress &&
                    BigInt(timeout.blockHeight) === nextHeight &&
                    this.stateManager.status !== Status.PENDING_PARTICIPANT
            ) ?? this.getEmptyTimeoutStruct();

        // latestStateSnapshot proves its own inbound head -> naming anything
        // below it is objective fraud against ourselves
        const inboundHead =
            this.stateManager.storage.inboundMessages.headNotBehind(
                latestStateSnapshot.latestInboundMessageBlockHash,
                latestStateSnapshot.latestInboundMessageBlockHeight
            );

        return {
            builtStateProof,
            latestStateSnapshot,
            latestStateMachineState,
            finalizedState,
            fraudProofsToApply,
            onChainSlashes: Array.from(onChainSlashes),
            observedOnChainSlashes: Array.from(_onChainSlashes),
            timeout: timeoutStruct,
            selfRemovals: this.stateManager.storage.forceExit.getForceExit()
                ? [this.stateManager.signerAddress]
                : [],
            inboundHead,
            onChainSnapshot
        };
    }

    /**
     * The participant union of `forkId` at `tipHeight`, captured before the
     * chain read, and the chain's slash set: what fraud proofs are selected
     * against.
     */
    private async readSlashInputs(
        forkId: ForkId,
        tipHeight: number
    ): Promise<{ participants: Set<Address>; onChainSlashes: Address[] }> {
        const participants = new Set<Address>(
            this.stateManager.stateProof.getParticipantsUnion({
                forkId,
                height: tipHeight
            })
        );
        const onChainSlashes =
            await this.stateManager.stateChannelManagerContract.getOnChainSlashedParticipants(
                this.stateManager.channelId
            );
        return { participants, onChainSlashes };
    }

    /**
     * The stored proofs that slash a participant in `participants` not in
     * `slashed`; `slashed` grows by what they slash. A proof the chain no
     * longer judges makes no slash our dispute could list, so it is left out.
     */
    private async selectFraudProofs(
        participants: Set<Address>,
        slashed: Set<Address>
    ): Promise<FraudProofStruct[]> {
        const fraudProofsToApply: FraudProofStruct[] = [];
        for (const participant of participants) {
            // slashed on chain, or by a proof picked for another participant
            if (slashed.has(participant)) continue;
            for (const fraudProof of this.stateManager.storage.fraudProofs.getFraudProofsForParticipant(
                participant
            )) {
                // a forged-inbound proof the chain no longer judges -> try the next proof
                if (
                    Number(fraudProof.proofType) ===
                        toSolidityFraudProofType(
                            FraudProofType.ForgedInboundMessageBlock
                        ) &&
                    !(await this.stateManager.stateChannelManagerContract.isUncommittedInboundMessageBlock(
                        this.stateManager.channelId,
                        Codec.decode(
                            fraudProof.encodedProof,
                            FraudProofType.ForgedInboundMessageBlock
                        ).forgedInboundMessageBlock
                    ))
                )
                    continue;
                // a WrongGenesis proof the chain refuses now is dropped, not
                // kept for a later retry
                if (
                    Number(fraudProof.proofType) ===
                        toSolidityFraudProofType(FraudProofType.WrongGenesis) &&
                    !(await this.isFraudProofAccepted(fraudProof))
                ) {
                    this.stateManager.storage.fraudProofs.deleteFraudProof(
                        fraudProof
                    );
                    continue;
                }
                fraudProofsToApply.push(fraudProof);
                // one proof can slash several participants
                for (const address of fraudProof.slashes)
                    slashed.add(getChecksumAddress(String(address)));
                break;
            }
        }
        return fraudProofsToApply;
    }

    private async build(
        forkId: ForkId,
        {
            builtStateProof,
            latestStateSnapshot,
            latestStateMachineState,
            finalizedState,
            fraudProofsToApply,
            onChainSlashes,
            observedOnChainSlashes,
            timeout: timeoutStruct,
            selfRemovals,
            inboundHead,
            onChainSnapshot
        }: DisputeInputs
    ): Promise<BuiltDispute> {
        // the bound every auditor recomputes with
        const fullAuditingData = await this.buildAuditingData(
            forkId,
            builtStateProof,
            finalizedState,
            latestStateSnapshot,
            inboundHead.hash,
            onChainSnapshot
        );
        const toInput = (
            stateProof: StateProofStruct,
            auditingData: DisputeAuditingDataStruct
        ): DisputeInputStruct => ({
            channelId: this.stateManager.channelId,
            forkId: forkId,
            latestStateSnapshotHash: latestStateSnapshot.hash,
            stateProof,
            onChainSlashes,
            disputeAuditingDataHash: hash(
                Codec.encode(auditingData, Type.DisputeAuditingData)
            ),
            disputer: this.stateManager.signerAddress,
            timeout: timeoutStruct,
            selfRemovals,
            requireExistingDisputeWindow: false,
            latestInboundMessageBlockHash: inboundHead.hash,
            lastInboundMessageBlockHeight: inboundHead.height
        });

        // An omitted-data dispute carries only its last milestone: auditors
        // need not hold the snapshots of earlier hops. Omission is judged on
        // the last milestone alone.
        const lastMilestoneAuditingData: DisputeAuditingDataStruct = {
            ...fullAuditingData,
            milestoneSnapshots: fullAuditingData.milestoneSnapshots.slice(-1)
        };
        const lastMilestoneInput = toInput(
            { milestones: builtStateProof.stateProof.milestones.slice(-1) },
            lastMilestoneAuditingData
        );
        const postedAuditingData =
            !(await this.stateManager.stateChannelManagerContract.isAuditingDataOmissionAllowed.staticCall(
                {
                    input: lastMilestoneInput,
                    outputSnapshotDataHash: ethers.ZeroHash,
                    postedAuditingData: false
                }
            ));
        const [disputeInput, auditingData] = postedAuditingData
            ? [
                  toInput(builtStateProof.stateProof, fullAuditingData),
                  fullAuditingData
              ]
            : [lastMilestoneInput, lastMilestoneAuditingData];

        const dispute = await this.complete(
            disputeInput,
            { snapshot: latestStateSnapshot, state: latestStateMachineState },
            auditingData.inboundMessageBlocks,
            postedAuditingData
        );

        // ****** TODO - run auditing as a sanity check *******

        // TODO - Dispute model (like block), so it's easy doing operations on it

        this.logger.debug("CONSTRUCTED DISPUTE:", {
            dispute: LoggerUtils.getDisputeMetadata(dispute),
            auditingData: LoggerUtils.getAuditingMetadata(auditingData)
        });
        return {
            dispute,
            auditingData,
            fraudProofsToApply,
            observedOnChainSlashes,
            chainParticipants: onChainSnapshot.snapshotData
                .participants as Address[]
        };
    }

    /**
     * The dispute of `input` with its derived fields: the window requirement
     * of a dispute without a reason of its own, and the output of the latest
     * state.
     */
    private async complete(
        input: DisputeInputStruct,
        latest: { snapshot: StateSnapshot; state: BytesLike },
        inboundMessageBlocks: MessageBlockStruct[],
        postedAuditingData: boolean
    ): Promise<DisputeStruct> {
        const latestStateSnapshot = latest.snapshot.toStruct();
        const disputeInput = { ...input };
        disputeInput.requireExistingDisputeWindow =
            !(await this.stateManager.diamondStateMachine.localUtilityChecks.hasDisputeReason(
                disputeInput,
                latestStateSnapshot
            ));
        let outputSnapshotData: SnapshotDataStruct;
        try {
            outputSnapshotData =
                await this.stateManager.diamondStateMachine.localDisputeExecutor.computeDisputeOutputSnapshotData.staticCall(
                    disputeInput,
                    latestStateSnapshot,
                    latest.state,
                    inboundMessageBlocks
                );
        } catch (error) {
            const custom = tryDecodeCustomError(error);
            this.logger.error("Error computing dispute output snapshot data", {
                forkId: disputeInput.forkId,
                channelId: this.stateManager.channelId,
                disputeInput: LoggerUtils.getDisputeInputMetadata(disputeInput),
                custom,
                error
            });

            throw error;
        }

        return {
            input: disputeInput,
            outputSnapshotDataHash: hash(
                Codec.encode(outputSnapshotData, Type.SnapshotData)
            ),
            postedAuditingData
        };
    }

    /**
     * The auditing data of our own proof: the walk evidence, the latest
     * state, the state of the proof's final point, the inbound run, and the
     * outbound run above the on-chain anchor. Missing local data throws: this
     * peer holds what it signed.
     */
    private async buildAuditingData(
        forkId: ForkId,
        built: BuiltStateProof,
        latestFinalizedStateStateMachineState: BytesLike,
        latestStateSnapshot: StateSnapshot,
        disputeLatestInboundMessageBlockHash: Hash,
        /** read with the inputs: a later anchor only shortens the run */
        onChainSnapshot: StateSnapshot
    ): Promise<DisputeAuditingDataStruct> {
        const inboundMessageBlocks =
            await this.stateManager.eventSyncService.loadSynchronizedInboundRun(
                disputeLatestInboundMessageBlockHash,
                latestStateSnapshot.snapshotData
                    .latestInboundMessageBlockHash as Hash,
                latestStateSnapshot.timestamp,
                this.stateManager.channelId
            );
        if (!inboundMessageBlocks)
            throw new Error(
                "buildAuditingData - the inbound run is unavailable after event recovery"
            );
        // only the run above the chain's anchor serves a later snapshot post;
        // the anchor only moves forward, so this run keeps covering it.
        // An anchor at or above the latest head leaves nothing to carry.
        const outboundMessageBlocks =
            onChainSnapshot.latestOutboundMessageBlockHeight >=
            latestStateSnapshot.latestOutboundMessageBlockHeight
                ? []
                : this.stateManager.storage.outboundMessages.getMessageBlocksInRange(
                      {
                          upperBlockHash:
                              latestStateSnapshot.latestOutboundMessageBlockHash,
                          lowerBlockHash:
                              onChainSnapshot.latestOutboundMessageBlockHash
                      }
                  );

        const auditingData: DisputeAuditingDataStruct = {
            genesisStateSnapshotData: built.evidence.genesisStateSnapshotData,
            latestStateSnapshot: latestStateSnapshot.toStruct(),
            latestFinalizedStateStateMachineState,
            milestoneSnapshots: built.evidence.milestoneSnapshots,
            inboundMessageBlocks,
            outboundMessageBlocks
        };
        this.logger.verbose("Constructed auditing data for dispute", {
            forkId,
            channelId: this.stateManager.channelId,
            auditingData: LoggerUtils.getAuditingMetadata(auditingData)
        });
        return auditingData;
    }

    /** The empty timeout input of a dispute that claims no timeout. */
    private getEmptyTimeoutStruct(): TimeoutStruct {
        return {
            participant: ethers.ZeroAddress,
            blockHeight: 0,
            minTimeStamp: 0,
            isForced: false,
            previousBlockProducer: ethers.ZeroAddress,
            previousBlockProducerPostedCalldata: false,
            participantSignatureOnPreviousBlock: "0x"
        };
    }
}
