import { Block, StateSnapshot } from "@/models";
import { BlockValidationResult, Signature } from "@/types";
import type { BlockRun } from "@/types/blockRun";
import { Address } from "@/types/types";
import {
    BlockConfirmationStruct,
    MessageBlockStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import { ConflictingHistoriesProofStruct } from "@typechain-types/contracts/V1/types/FraudProofTypes";

export default abstract class AValidationStrategy {
    public get name(): string {
        return this.constructor.name;
    }

    /**
     * Whether this pipeline enforces the live fork/ordering gates - the
     * disputed-fork, future-block and missing-old-block checks. Live gossip,
     * spectate, and calldata pipelines validate in-order blocks and enforce
     * all three. Dispute replay audits a fixed proof out of live order on an
     * already-disputed fork, so it skips these gates (and never pays for the
     * disputed-fork lookup). When false, `blockForkIsDisputed` and
     * `blockIsNotNextAndIsInTheFuture` are never called.
     */
    public abstract get enforcesLiveForkAndOrderingGates(): boolean;

    public abstract interpretFinalValidationResult(
        blockValidationResult: BlockValidationResult
    ): Promise<boolean>;

    public abstract authenticateBlockFailed(
        block: BlockConfirmationStruct
    ): Promise<BlockValidationResult>;

    public abstract wrongChannel(block: Block): Promise<BlockValidationResult>;

    public abstract channelNotOpened(
        run: BlockRun
    ): Promise<BlockValidationResult>;

    /** Unrecoverable confirmation values; each pipeline owns their consequence. */
    public abstract malformedConfirmationSignatures(
        run: BlockRun,
        signatures: Set<Signature>
    ): Promise<BlockValidationResult>;

    /**
     * Signatures on the block recover to addresses outside the block's
     * previous/resulting participant union. `resultingSnapshot` is the
     * snapshot the pipeline just executed, when it executed the block. The strategy owns the side effects
     * (filtering, disconnecting the byzantine senders, fraud proofs); SUCCESS
     * means the block should continue through the pipeline with the stray
     * signatures removed. The suppliers of the stray signatures resolve from
     * the entry's per-source contribution map. Signers are derivable O(1) via
     * `run.entry.block.signatureToAddress` (cached).
     */
    public abstract notAllSingersAreParticipants(
        run: BlockRun,
        unexpectedSignatures: Set<Signature>,
        resultingSnapshot?: StateSnapshot
    ): Promise<BlockValidationResult>;

    public abstract noNewSignaturesOnExistingBlock(
        block: Block
    ): Promise<BlockValidationResult>;

    /** `union`: the block's participant union, read before the merge */
    public abstract goodNewSignaturesOnExistingBlock(
        block: Block,
        union: readonly Address[]
    ): Promise<BlockValidationResult>;

    public abstract blockAuthorIsNotParticipant(
        run: BlockRun
    ): Promise<BlockValidationResult>;

    public abstract doubleSignDetected(
        conflictingBlock: Block,
        block: Block
    ): Promise<BlockValidationResult>;

    /**
     * `block` conflicts with the block this peer retains at its height, and
     * signers support both histories: `historiesProof` (this peer's retained run
     * against `block`) slashes `slashes`, as the chain verified. SUCCESS
     * continues the conflict checks.
     */
    public abstract conflictingHistoriesDetected(
        block: Block,
        historiesProof: ConflictingHistoriesProofStruct,
        slashes: Address[]
    ): Promise<BlockValidationResult>;

    /** Takes the run: the fraud proof reads the predecessor from the proof the run is on. */
    public abstract invalidStateTransitionDetected(
        run: BlockRun
    ): Promise<BlockValidationResult>;

    public abstract forgedInboundMessageBlockDetected(
        block: Block,
        messageBlock: MessageBlockStruct
    ): Promise<BlockValidationResult>;

    /**
     * A block one that doesn't link to block zero of the fork's genesis.
     * Takes the run (not just the block) so strategies can attribute the
     * block to its source peers when the genesis snapshot is missing
     * entirely — that case can't produce a fraud proof.
     */
    public abstract wrongGenesisDetected(
        run: BlockRun
    ): Promise<BlockValidationResult>;

    public abstract conflictingButNotLinkedBlockDetected(
        run: BlockRun
    ): Promise<BlockValidationResult>;

    public abstract blockForkIsDisputed(
        run: BlockRun
    ): Promise<BlockValidationResult>;

    public abstract blockIsNotNextAndIsInTheFuture(
        run: BlockRun
    ): Promise<BlockValidationResult>;

    public abstract blockIsNotLinkedAndIsNotFirstBlock(
        run: BlockRun
    ): Promise<BlockValidationResult>;

    /** Takes the run: the fraud proof reads the previous block from the proof the run is on. */
    public abstract objectiveInvalidTimestampDetected(
        run: BlockRun
    ): Promise<BlockValidationResult>;

    /**
     * The block's signed timestamp is valid, but its calldata was posted
     * after the author's deadline. No fraud proof covers a late post.
     */
    public abstract latePostDetected(
        run: BlockRun
    ): Promise<BlockValidationResult>;

    public abstract subjectiveInvalidTimestampDetected(
        block: Block
    ): Promise<BlockValidationResult>;
}
