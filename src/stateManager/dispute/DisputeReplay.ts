import type DisputeFraudProofService from "./DisputeFraudProofService";
import type InvalidStateProofCounter from "./InvalidStateProofCounter";
import type StateManager from "../StateManager";
import DisputeValidationStrategy from "../validationStrategy/DisputeValidationStrategy";
import {
    ProofTier,
    type ProofTierWalk,
    type StateProofEvidence
} from "@/agreementManager/AgreementManager";
import { Block, StateSnapshot } from "@/models";
import {
    BlockPosition,
    type HeldPoint,
    type StateProofModule
} from "@/stateProof/StateProofModule";
import type { DisputeFraudProofStorage } from "@/storage/DisputeFraudProofStorage";
import { isHigher, type ChannelHeight } from "@/types/channelHeight";
import { Bytes, ForkId, Hash } from "@/types/types";
import { hash, Logger } from "@/utils";
import { LoggerUtils } from "@/utils/LoggerUtils";
import {
    BlockConfirmationStruct,
    MessageBlockStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import {
    DisputeAuditingDataStruct,
    DisputeStruct
} from "@typechain-types/contracts/V1/types/DisputeTypes";

/** Whether a tier accepts the dispute, with its latest state when it was derived. */
type TailReplay = { isValid: boolean; latest?: HeldPoint };

/** An accepted audit: the walk, the chain's snapshot it was made against, and the dispute's latest state when it was derived. */
export type AuditedDispute = {
    walk: ProofTierWalk;
    chainSnapshot: StateSnapshot;
    /** undefined for a dispute proven unable to win: its state is not reconstructed */
    latest?: HeldPoint;
};

/**
 * Verifies a dispute's state proof and replays its last milestone's tail on
 * a detached proof: this node's proof and live state machine are never
 * changed.
 */
export default class DisputeReplay {
    constructor(
        private readonly stateManager: StateManager,
        private readonly disputeFraudProofService: DisputeFraudProofService,
        private readonly disputeFraudProofs: DisputeFraudProofStorage,
        private readonly invalidStateProofCounter: InvalidStateProofCounter,
        private readonly logger: Logger
    ) {}

    /**
     * Walks the proof and replays the last milestone's unfinalized tail tier
     * by tier. The first tier whose walk and replay both succeed is accepted:
     * the latest state is then proved, so its posted outbound run is judged
     * (`verifyOutboundRun`) and its verified part persisted. A failure
     * at a lower tier falls through; at the chain tier it stores the counter
     * (false). The chain's anchor of a disputed fork does not move: the
     * contract refuses a snapshot post on it.
     */
    public async replay(
        dispute: DisputeStruct,
        evidence: StateProofEvidence,
        data?: DisputeAuditingDataStruct
    ): Promise<AuditedDispute | false> {
        const { forkId, stateProof } = dispute.input;
        const chainSnapshot =
            await this.stateManager.agreementManager.readChainSnapshot();
        const localFinalized =
            this.stateManager.agreementManager.getLocalFinalizedSnapshot(
                forkId,
                chainSnapshot
            );
        for await (const walk of this.stateManager.agreementManager.walkStateProofTiers(
            forkId,
            stateProof,
            evidence,
            localFinalized
        )) {
            const isChain = walk.tier === ProofTier.Chain;
            if (!walk.valid) {
                if (isChain)
                    return this.invalidStateProofCounter.reject(
                        dispute,
                        evidence,
                        data,
                        walk
                    );
                continue;
            }
            // a walked proof is never empty: at the fork genesis it holds block zero
            const proofLatestBlock =
                this.stateManager.agreementManager.getLatestBlockFromStateProof(
                    stateProof
                );
            if (!proofLatestBlock)
                throw new Error("Dispute audit: a walked state proof is empty");
            const replay = await this.replayLastMilestoneTail(
                dispute,
                walk,
                proofLatestBlock,
                data
            );
            if (replay.isValid) {
                // a forged latest state never reaches this check: the walk or
                // the replay already stored its counter
                const outboundRun = data
                    ? await this.verifyOutboundRun(dispute, data)
                    : [];
                if (!outboundRun) return false;
                this.persistOutboundRun(outboundRun);
                return { walk, chainSnapshot, latest: replay.latest };
            }
            if (isChain) return false;
        }
        throw new Error("Dispute audit: the chain tier did not answer");
    }

    /**
     * Replays the last milestone's tail on the dispute's own chain from its
     * replay start (`getReplayStart`), each block judged from the result of
     * the block before it. The results stay with the replay: the last one is
     * the dispute's latest state. A dispute proven unable to win is not
     * reconstructed: its proven final block is below our final point, and it
     * either ends below that point too (inbound height first) or has no
     * replay start. Its timeout is checked before the replay.
     * Not valid when a block fails; only the chain tier establishes a fault and
     * stores its counter.
     */
    private async replayLastMilestoneTail(
        dispute: DisputeStruct,
        walk: ProofTierWalk,
        latestBlock: Block,
        data: DisputeAuditingDataStruct | undefined
    ): Promise<TailReplay> {
        const { forkId, stateProof } = dispute.input;
        const doesEstablishFault = walk.tier === ProofTier.Chain;
        // the proof lies wholly below the walk's start, so the walk checked
        // none of it
        if (latestBlock.height < walk.start.blockHeight) {
            if (doesEstablishFault)
                throw new Error(
                    "Dispute replay: the proof ends below the chain's anchor, but the below-anchor check passed"
                );
            // Reduction ranks the dispute by its last milestone's final block:
            // omitted data proves that block (the audit checked the
            // omission), posted data does not, so the chain tier walks it. A
            // lower height with more inbound is no losing view
            return !data && isHigher(walk.start.channelHeight, latestBlock)
                ? {
                      isValid: true,
                      latest: this.getHeldLatestState(dispute, latestBlock)
                  }
                : { isValid: false };
        }
        // a proven proof that ends below this peer's final point: a losing
        // view, not replayed backward
        if (
            doesEstablishFault &&
            this.isBelowFinalPoint(forkId, latestBlock) &&
            this.isProvenLosing(forkId, walk.finalizedSnapshot.channelHeight)
        )
            return {
                isValid: true,
                latest: this.getHeldLatestState(dispute, latestBlock)
            };
        const tail = stateProof.milestones.at(-1)?.blockConfirmations ?? [];
        const start = this.getReplayStart(dispute, walk, data);
        if (!start) {
            if (
                this.isProvenLosing(
                    forkId,
                    walk.finalizedSnapshot.channelHeight
                )
            )
                return { isValid: true };
            // a lower tier without the state falls through; the chain tier must have it
            if (!doesEstablishFault) return { isValid: false };
            throw new Error(
                `Dispute replay: the full state of the finalized snapshot ${walk.finalizedSnapshot.hash} is neither held nor posted`
            );
        }
        // the dispute's own chain, apart from this node's proof: each
        // block runs from the replayed tip, as a sync's dry run does
        const genesis = this.stateManager.stateProof.getGenesis(forkId);
        if (!genesis)
            throw new Error(
                `Dispute replay: the genesis of fork ${forkId} is not held`
            );
        const replay = this.stateManager.stateProof.detached();
        replay.installFork({
            genesis,
            finalState: start.base.state,
            synced: { point: start.base.snapshot, block: start.base.block }
        });
        const result = await this.replayTail(
            dispute,
            walk,
            tail,
            start.blockIndex,
            replay
        );
        // the replayed blocks' outbound message blocks go to the canonical
        // store: the dispute's reduction can need them. A replay that threw
        // stores nothing
        this.stateManager.stateProof.keepOutboundMessageBlocks(replay);
        return result;
    }

    /** The dispute's latest state when this peer holds it without a replay. */
    private getHeldLatestState(
        dispute: DisputeStruct,
        latestBlock: Block
    ): HeldPoint | undefined {
        const held = this.stateManager.stateProof.getReductionState(
            dispute.input.forkId,
            dispute.input.latestStateSnapshotHash as Hash
        );
        return held && { block: latestBlock, ...held };
    }

    /**
     * Where the tail replay starts, with the verified state it starts from:
     * after the latest tail block that is this peer's retained block with a
     * held state (its blocks up to there are this peer's validated history),
     * else after the walk's final point (block zero at the fork genesis) with
     * its state held by this peer's proof or posted and bound to the
     * snapshot. Undefined when no such state is available: a snapshot
     * commitment is no substitute for it.
     */
    private getReplayStart(
        dispute: DisputeStruct,
        walk: ProofTierWalk,
        data?: DisputeAuditingDataStruct
    ): { blockIndex: number; base: HeldPoint } | undefined {
        const { forkId } = dispute.input;
        const tail =
            dispute.input.stateProof.milestones.at(-1)?.blockConfirmations ??
            [];
        for (
            let index = tail.length - 1;
            index >= walk.replayBlockIndex - 1;
            index--
        ) {
            const block = this.stateManager.stateProof.getBlock(
                Block.fromBlockConfirmation(tail[index]).hash
            );
            const held =
                block &&
                this.stateManager.stateProof.getReductionState(
                    forkId,
                    block.stateSnapshotHash
                );
            if (held)
                return { blockIndex: index + 1, base: { block, ...held } };
        }
        const block = Block.fromBlockConfirmation(
            tail[walk.replayBlockIndex - 1]
        );
        const snapshot = walk.finalizedSnapshot;
        const posted = data?.latestFinalizedStateStateMachineState as
            | Bytes
            | undefined;
        const state =
            this.stateManager.stateProof.getReductionState(
                forkId,
                snapshot.hash
            )?.state ??
            (posted !== undefined &&
            hash(posted) === snapshot.stateMachineStateHash
                ? posted
                : undefined);
        return state === undefined
            ? undefined
            : {
                  blockIndex: walk.replayBlockIndex,
                  base: { block, snapshot, state }
              };
    }

    /**
     * A reduction first selects the highest final block of all views (inbound
     * height, then block height), then only among tails that hold it. Asked
     * only for a dispute that does not hold this peer's final block (it ends
     * below it, or has no replay start): when the final point its walk proves
     * is below this peer's, this peer's own dispute ranks above it.
     */
    private isProvenLosing(
        forkId: ForkId,
        disputeFinal: ChannelHeight
    ): boolean {
        const final = this.stateManager.stateProof.getFinalPoint(forkId);
        return !!final && isHigher(final.snapshot.channelHeight, disputeFinal);
    }

    /** Whether `block` is below this peer's final point in block height and in progress order: its run cannot hold that point. */
    private isBelowFinalPoint(forkId: ForkId, block: Block): boolean {
        const final = this.stateManager.stateProof.getFinalPoint(forkId);
        return (
            !!final &&
            block.height < final.snapshot.blockHeight &&
            isHigher(final.snapshot.channelHeight, block)
        );
    }

    /** Runs the tail from `start` on the detached `replay` proof. */
    private async replayTail(
        dispute: DisputeStruct,
        walk: ProofTierWalk,
        tail: BlockConfirmationStruct[],
        fromIndex: number,
        replay: StateProofModule
    ): Promise<TailReplay> {
        const { forkId } = dispute.input;
        const doesEstablishFault = walk.tier === ProofTier.Chain;
        for (
            let blockIndex = fromIndex;
            blockIndex < tail.length;
            blockIndex++
        ) {
            const strategy = new DisputeValidationStrategy(
                this.stateManager,
                this.disputeFraudProofService,
                dispute,
                blockIndex,
                doesEstablishFault
            );
            const isOk =
                await this.stateManager.blockIngestService.onBlockConfirmationStruct(
                    tail[blockIndex],
                    { validationStrategy: strategy, stateProof: replay }
                );
            if (!isOk) {
                if (
                    doesEstablishFault &&
                    !this.disputeFraudProofs.getDisputeFraudProofForDispute(
                        dispute
                    )
                )
                    throw new Error(
                        `Dispute replay refused block ${blockIndex} without a dispute fraud proof`
                    );
                this.logger.warn("Replayed block is invalid", {
                    tier: walk.tier,
                    dispute: LoggerUtils.getDisputeMetadata(dispute),
                    block: LoggerUtils.getBlockConfirmationStructMetadata(
                        tail[blockIndex]
                    )
                });
                return { isValid: false };
            }
            // held: appended, or below the tip where no other block is
            // held (compacted)
            const position = replay.locateBlock(
                Block.fromBlockConfirmation(tail[blockIndex])
            );
            if (
                position !== BlockPosition.Retained &&
                position !== BlockPosition.Pruned
            )
                throw new Error(
                    `Replayed block ${blockIndex} was not appended`
                );
        }
        return { isValid: true, latest: replay.getTip(forkId) };
    }

    /**
     * The posted outbound run above the chain's anchor, verified up to the
     * dispute's latest state, which the walk and the replay proved
     * (`verifyOutboundRunAboveAnchor`): the part this peer persists for a
     * later snapshot post and its withdrawals. A run that
     * does not verify stores `DisputeInvalidOutboundRun` once the chain
     * accepts it (undefined). The run is cut at the channel's snapshot on any
     * fork: a finished reduction of the disputed fork moves it while a slow
     * audit still runs. The chain then refuses the counter, and the run is
     * judged again from the new snapshot. A refusal from the same snapshot is
     * a bug.
     */
    private async verifyOutboundRun(
        dispute: DisputeStruct,
        data: DisputeAuditingDataStruct
    ): Promise<MessageBlockStruct[] | undefined> {
        const readAnchor = () =>
            this.stateManager.agreementManager.readChainSnapshot();
        const anchor = await readAnchor();
        const run = data.outboundMessageBlocks;
        const { isValid, aboveAnchor } =
            await this.stateManager.diamondStateMachine.localDisputeExecutor.verifyOutboundRunAboveAnchor.staticCall(
                run,
                anchor.snapshotData,
                data.latestStateSnapshot.snapshotData
            );
        // the part above the anchor is a suffix of the posted run
        if (isValid) return run.slice(run.length - aboveAnchor.length);
        const proof = { auditingData: data };
        if (
            !(await this.stateManager.stateChannelManagerContract.isDisputeOutboundRunInvalid.staticCall(
                dispute,
                proof
            ))
        ) {
            if ((await readAnchor()).hash === anchor.hash)
                throw new Error(
                    "Dispute audit: the chain rejects the invalid-outbound-run counter from the anchor it was judged on"
                );
            // the channel moved to a later fork while this audit ran: judge from its snapshot
            return this.verifyOutboundRun(dispute, data);
        }
        this.logger.warn(
            "Dispute outbound run does not link the chain anchor to its latest state",
            {
                dispute: LoggerUtils.getDisputeMetadata(dispute),
                anchor: LoggerUtils.getSnapshotMetadata(anchor)
            }
        );
        this.disputeFraudProofService.createDisputeInvalidOutboundRun(
            dispute,
            proof
        );
        return undefined;
    }

    /**
     * Stores the verified outbound run above the chain anchor
     * (`verifyOutboundRun`): a later snapshot post and its withdrawals read
     * it. The posted inbound run is not stored: only inbound messages
     * verified against the chain are canonical. The proof, its blocks and
     * states are not touched.
     */
    private persistOutboundRun(outboundRun: MessageBlockStruct[]): void {
        for (const messageBlock of outboundRun) {
            this.stateManager.storage.outboundMessages.store(messageBlock, {
                justPersist: true
            });
        }
    }
}
