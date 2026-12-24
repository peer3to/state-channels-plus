import { Block, StateSnapshot } from "@/models";
import type EventSyncService from "@/stateManager/eventSync/EventSyncService";
import {
    ProofScope,
    type StateProofEvidence,
    type StateProofModule
} from "@/stateProof/StateProofModule";
import Storage from "@/storage";
import { ReduceData } from "@/types";
import { isHigher } from "@/types/channelHeight";
import { ChannelId, ForkId, Hash } from "@/types/types";
import { Codec, Logger, Type } from "@/utils";
import { LoggerUtils } from "@/utils/LoggerUtils";
import { StateChannelManagerInterface } from "@typechain-types";
import type {
    ProofWalkInputStruct,
    ProofWalkResultStructOutput
} from "@typechain-types/contracts/V1/StateChannelManagerInterface";

import type { StateSnapshotStruct } from "@typechain-types/contracts/V1/types/DataTypes";
import {
    DisputeConfirmationStruct,
    DisputeStruct,
    ReduceOutputStruct
} from "@typechain-types/contracts/V1/types/DisputeTypes";
import { StateProofStruct } from "@typechain-types/contracts/V1/types/ProofTypes";

export type { StateProofEvidence } from "@/stateProof/StateProofModule";

/** The trusted starts a proof is verified from, in order. */
export enum ProofTier {
    /** the latest locally finalized state in storage */
    LocalFinalized = "localFinalized",
    /** the chain's anchor */
    Chain = "chain"
}

/** One tier's walk of a proof. */
export type ProofTierWalk = {
    tier: ProofTier;
    /** the trusted start the tier walked from: the anchor, else the fork genesis */
    start: StateSnapshot;
    valid: boolean;
    /** a supplied milestone snapshot is not the one its block commits to */
    snapshotMismatch: boolean;
    /** the walk's final point: the start or the last threshold-proven snapshot */
    finalizedSnapshot: StateSnapshot;
    /** the last milestone's unfinalized tail starts here; its length means no tail */
    replayBlockIndex: number;
    /** when not valid: the milestone whose walk step failed */
    failedMilestoneIndex: number;
    /** when not valid and that step failed on a per-block rule: the block of that milestone */
    failedBlockIndex?: number;
};

/** The chain's snapshot and whether its own fork is disputed, from one chain state. */
export type ChainSnapshotAndForkDispute = {
    snapshot: StateSnapshot;
    isForkDisputed: boolean;
};

/**
 * AgreementManager verifies state proofs from the latest trusted start: this
 * node's latest final point, then the chain's anchor. The proofs this node
 * keeps are the state-proof module's. It also
 * interprets storage for the other agreement reads.
 */
class AgreementManager {
    constructor(
        private storage: Storage,
        private eventSyncService: EventSyncService,
        private logger: Logger,
        /** the channel is set after construction, so it is read on use */
        private readonly getChannelId: () => ChannelId,
        private readonly stateChannelManagerContract: StateChannelManagerInterface,
        private readonly stateProof: StateProofModule
    ) {
        this.logger = logger.child({ component: "AgreementManager" });
    }

    /**
     * This peer's proof of its latest final state as a walk input, with that
     * final point: the counters that rest on this peer's own final state
     * submit it. Undefined when no hop is above the start, or the fork's
     * proof is not held or not provable yet.
     */
    public getFinalProof(forkId: ForkId):
        | {
              finalProof: ProofWalkInputStruct;
              finalizedSnapshot: StateSnapshot;
          }
        | undefined {
        const built = this.stateProof.getProof(forkId, ProofScope.Final);
        return (
            built && {
                finalProof: this.toWalkInput(
                    forkId,
                    built.stateProof,
                    built.evidence
                ),
                finalizedSnapshot: built.finalizedSnapshot
            }
        );
    }

    /**
     * Walks `stateProof` from each trusted start in order: the latest locally
     * finalized state (`localFinalized`, read with
     * `getLocalFinalizedSnapshot`), then the chain's anchor. A tier without a
     * start is skipped. The caller stops at the first tier it accepts. Any
     * read error throws: it is no verdict.
     */
    public async *walkStateProofTiers(
        forkId: ForkId,
        stateProof: StateProofStruct,
        evidence: StateProofEvidence,
        localFinalized: StateSnapshot | undefined
    ): AsyncGenerator<ProofTierWalk> {
        if (localFinalized)
            yield this.toTierWalk(
                ProofTier.LocalFinalized,
                await this.stateChannelManagerContract.verifyMilestonesFromTrustedStart.staticCall(
                    this.toWalkInput(forkId, stateProof, evidence),
                    localFinalized.toStruct()
                )
            );
        yield await this.walkFromChainAnchor(forkId, stateProof, evidence);
    }

    /** The chain tier's walk alone (`walkStateProofTiers`). */
    public async walkFromChainAnchor(
        forkId: ForkId,
        stateProof: StateProofStruct,
        evidence: StateProofEvidence
    ): Promise<ProofTierWalk> {
        const contract = this.stateChannelManagerContract;
        const result = await contract.verifyMilestones.staticCall(
            this.toWalkInput(forkId, stateProof, evidence)
        );
        return this.toTierWalk(ProofTier.Chain, result);
    }

    /**
     * The first tier whose walk accepts the proof; the chain's walk when none
     * does. `localFinalized` is read with
     * `getLocalFinalizedSnapshot`. A local tier's walk that skips the whole
     * proof (its last block is below the start) accepts it only when the
     * start is higher in progress order (inbound height first): a proof
     * with more inbound progress falls through to the chain tier.
     */
    public async verifyStateProof(
        forkId: ForkId,
        stateProof: StateProofStruct,
        evidence: StateProofEvidence,
        localFinalized: StateSnapshot | undefined
    ): Promise<ProofTierWalk> {
        let walk: ProofTierWalk | undefined;
        for await (walk of this.walkStateProofTiers(
            forkId,
            stateProof,
            evidence,
            localFinalized
        ))
            if (walk.valid && !this.hasSkippedProgress(walk, stateProof))
                return walk;
        return walk!;
    }

    /**
     * The walk evidence for a proof this peer did not build: the fork
     * genesis and each milestone's snapshot from storage by its first block's
     * commitment. An entry the walk never reads (a dropped or anchor-holding
     * run) is filled with the genesis when storage lacks it; a read entry
     * that is missing makes that walk report a snapshot mismatch.
     */
    public getStoredEvidence(
        forkId: ForkId,
        stateProof: StateProofStruct
    ): StateProofEvidence {
        const genesis = this.getGenesisSnapshot(forkId);
        return {
            genesisStateSnapshotData: genesis.snapshotData,
            milestoneSnapshots: stateProof.milestones.map(
                ({ blockConfirmations: [first] }) => {
                    const block =
                        first && Block.tryFromBlockConfirmation(first);
                    const snapshot =
                        block &&
                        this.stateProof.getSnapshot(block.stateSnapshotHash);
                    return (snapshot ?? genesis).toStruct();
                }
            )
        };
    }

    /** The same-fork snapshot the chain holds (a posted anchor or the fork genesis), else undefined. */
    public async getChainAnchor(
        forkId: ForkId
    ): Promise<StateSnapshot | undefined> {
        const { canUseOnChainSnapshot, onChainSnapshot } =
            await this.stateChannelManagerContract.getAnchorSnapshot.staticCall(
                this.channelId,
                forkId
            );
        return canUseOnChainSnapshot
            ? StateSnapshot.from(onChainSnapshot)
            : undefined;
    }

    public getLatestSnapshotFromStateProof(
        stateProof: StateProofStruct,
        forkId: ForkId,
        postedLatestSnapshot?: StateSnapshotStruct
    ): StateSnapshot | undefined {
        // a proof is never empty: at the fork genesis its latest block is block zero
        const latestBlock = this.getLatestBlockFromStateProof(stateProof);
        if (!latestBlock)
            throw new Error(`Empty state proof of fork ${forkId}`);
        // posted auditing data carries the latest snapshot: an auditor need
        // not hold it, auditing leaves its proof unchanged
        const posted =
            postedLatestSnapshot && StateSnapshot.from(postedLatestSnapshot);
        if (posted?.hash === latestBlock.stateSnapshotHash) return posted;

        // undefined when the snapshot is neither posted nor held
        return this.stateProof.getSnapshot(latestBlock.stateSnapshotHash);
    }

    /** The proof's last block: the last block of its last milestone. */
    public getLatestBlockFromStateProof(
        stateProof: StateProofStruct
    ): Block | undefined {
        const last = stateProof.milestones.at(-1)?.blockConfirmations.at(-1);
        return last && Block.fromBlockConfirmation(last);
    }

    public getForkDisputeConfirmations(
        disputeCommitments: readonly Hash[]
    ): DisputeConfirmationStruct[] {
        return disputeCommitments.map((commitment) => {
            const disputeConfirmation =
                this.storage.disputes.getDisputeConfirmation(commitment);
            if (!disputeConfirmation) {
                throw new Error(
                    `Missing Dispute Confirmation in storage for dispute commitment ${commitment}`
                );
            }
            return disputeConfirmation;
        });
    }

    public getForkDisputes(
        disputeCommitments: readonly Hash[]
    ): DisputeStruct[] {
        return this.decodeDisputes(
            this.getForkDisputeConfirmations(disputeCommitments)
        );
    }

    /** The disputes `disputeConfirmations` sign, in their order. */
    public decodeDisputes(
        disputeConfirmations: readonly DisputeConfirmationStruct[]
    ): DisputeStruct[] {
        return disputeConfirmations.map((disputeConfirmation) =>
            Codec.decode(
                disputeConfirmation.signedDispute.encodedDispute,
                Type.Dispute
            )
        );
    }

    /**
     * The reduce data for `reducedOutput`. Its start is the state the reduced
     * latest block commits (block zero: the genesis): this node's frozen
     * view or an audited dispute's kept result.
     */
    public async getReduceData(
        forkId: ForkId,
        reducedOutput: ReduceOutputStruct
    ): Promise<ReduceData | undefined> {
        // reducedOutput latestStateSnapshot
        this.logger.debug(
            "ReduceOutput",
            LoggerUtils.getReducedOutputMetadata(reducedOutput)
        );
        const selected = this.stateProof.getReductionState(
            forkId,
            reducedOutput.latestBlock.stateSnapshotHash as Hash
        );
        if (!selected) {
            this.logger.warn("No reduce data: reduced head state not held", {
                forkId,
                reducedOutput:
                    LoggerUtils.getReducedOutputMetadata(reducedOutput)
            });
            return undefined;
        }
        const reducedLatestStateSnapshot = selected.snapshot;
        const reducedLatestEncodedStateMachineState = selected.state;

        // the run the chain applied in its reduce. we cannot invent blocks whose
        // log never reached us, even after recovery -> no reduce data
        const inboundMessageBlocksAppliedInReduce =
            await this.eventSyncService.loadSynchronizedInboundRun(
                reducedOutput.latestInboundMessageBlockHash as Hash,
                reducedLatestStateSnapshot.latestInboundMessageBlockHash,
                reducedLatestStateSnapshot.timestamp
            );
        if (!inboundMessageBlocksAppliedInReduce) {
            this.logger.warn("No reduce data: inbound run unavailable", {
                forkId,
                reducedOutput:
                    LoggerUtils.getReducedOutputMetadata(reducedOutput),
                snapshotInboundHash: String(
                    reducedLatestStateSnapshot.latestInboundMessageBlockHash
                )
            });
            return undefined;
        }
        return {
            forkId: forkId,
            reducedOutput: reducedOutput,
            latestStateSnapshot: reducedLatestStateSnapshot.toStruct(),
            encodedStateMachineState: reducedLatestEncodedStateMachineState,
            inboundMessageBlocks: inboundMessageBlocksAppliedInReduce
        };
    }

    /** The channel's snapshot on chain: a posted anchor of any fork, or the channel's first genesis. */
    public async readChainSnapshot(
        channelId: ChannelId = this.getChannelId()
    ): Promise<StateSnapshot> {
        return StateSnapshot.from(
            await this.stateChannelManagerContract.getStateSnapshot(channelId)
        );
    }

    /**
     * The channel's snapshot on chain and whether its own fork is disputed:
     * the start of every walk over the channel's reductions, read in one
     * call so both describe one chain state.
     */
    public async readChainSnapshotAndOwnForkDispute(
        channelId: ChannelId = this.getChannelId()
    ): Promise<ChainSnapshotAndForkDispute> {
        const { snapshot, isDisputed: isForkDisputed } =
            await this.stateChannelManagerContract.getStateSnapshotAndForkDispute(
                channelId
            );
        return { snapshot: StateSnapshot.from(snapshot), isForkDisputed };
    }

    /**
     * The latest final point of this node's proof of `forkId` above the
     * chain's snapshot (`chainSnapshot`, the caller's read); undefined when
     * nothing above it is final (the chain tier walks from the anchor
     * itself).
     */
    public getLocalFinalizedSnapshot(
        forkId: ForkId,
        chainSnapshot: StateSnapshot
    ): StateSnapshot | undefined {
        const final = this.stateProof.getFinalPoint(forkId);
        if (!final || final.snapshot.isGenesis) return undefined;
        return chainSnapshot.forkID === forkId &&
            chainSnapshot.blockHeight >= final.snapshot.blockHeight
            ? undefined
            : final.snapshot;
    }

    // PRIVATE

    private get channelId(): ChannelId {
        return this.getChannelId();
    }

    private toWalkInput(
        forkId: ForkId,
        stateProof: StateProofStruct,
        evidence: StateProofEvidence
    ): ProofWalkInputStruct {
        return {
            channelId: this.channelId,
            forkId,
            stateProof,
            genesisStateSnapshotData: evidence.genesisStateSnapshotData,
            milestoneSnapshots: evidence.milestoneSnapshots
        };
    }

    private toTierWalk(
        tier: ProofTier,
        result: ProofWalkResultStructOutput
    ): ProofTierWalk {
        return {
            tier,
            start: StateSnapshot.from(result.startSnapshot),
            valid: result.valid,
            snapshotMismatch: result.snapshotMismatch,
            finalizedSnapshot: StateSnapshot.from(result.finalizedSnapshot),
            replayBlockIndex: Number(result.replayBlockIndex),
            failedMilestoneIndex: Number(result.failedMilestoneIndex),
            failedBlockIndex: result.isBlockFault
                ? Number(result.failedBlockIndex)
                : undefined
        };
    }

    /**
     * Whether a valid local tier's walk skipped the whole proof (its last
     * block is below the start) while the proof is higher in progress order
     * (inbound height first): the walk did not establish that progress.
     */
    private hasSkippedProgress(
        walk: ProofTierWalk,
        stateProof: StateProofStruct
    ): boolean {
        // a valid walk decoded the last block
        const latestBlock = this.getLatestBlockFromStateProof(stateProof)!;
        return (
            walk.tier === ProofTier.LocalFinalized &&
            latestBlock.height < walk.start.blockHeight &&
            !isHigher(walk.start.channelHeight, latestBlock)
        );
    }

    private getGenesisSnapshot(forkId: ForkId): StateSnapshot {
        const genesis = this.stateProof.getGenesis(forkId);
        if (!genesis)
            throw new Error(`Fork not found: no genesis for ${forkId}`);
        return genesis;
    }
}

export default AgreementManager;
