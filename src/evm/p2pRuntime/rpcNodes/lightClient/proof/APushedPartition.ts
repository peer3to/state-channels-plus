import type {
    AccountStateRead,
    BlockEnvironment,
    ProvenAccountState,
    ProvenBlock
} from "./AProvenStateReader";
import type { LightClientStages } from "../lightClientWire";

/** What a partition decides of reads at its block. */
export type PartitionDecision = {
    /** The parts of the reads the held proof decides, each with what it proves. */
    decided: { read: AccountStateRead; proven: ProvenAccountState }[];
    /** The parts the held proof does not reach: a node must prove them. */
    undecided: AccountStateRead[];
};

/**
 * The state a partition held at one block. It stays as it is when the
 * partition takes its next block, so a call reads it for as long as it runs.
 */
export type PartitionView = {
    readonly block: ProvenBlock;
    /** What the proof held at {@link block} decides of `reads`. */
    decide(reads: AccountStateRead[]): PartitionDecision;
};

/** A pushed block a partition took. */
export type AcceptedBlock = {
    block: ProvenBlock;
    sync: boolean;
    /** Keys whose value the message carried. */
    values: number;
    /** Proof nodes the message added. */
    newNodes: number;
    /** Proof nodes the partition holds now. */
    heldNodes: number;
    /** The stages the node gives for the block and the message. */
    stages: LightClientStages;
};

/**
 * A pushed block that does not follow the one the partition holds, as after a
 * reorg to a lower block, or the genesis block, which no read can be made at.
 * It proves nothing false: the node syncs the subscription again.
 */
export class PushedOrderError extends Error {}

/**
 * The state a node pushes to one light client subscription, kept verified:
 * the values of the partition's keys at the last accepted block, and the proof
 * nodes that prove them under that block's state root. Each node kind pushes
 * its own proof representation: one subclass per representation.
 */
export default abstract class APushedPartition {
    /** The block whose state the partition holds; undefined before a sync or after a refusal. */
    abstract get block(): ProvenBlock | undefined;

    /** The state held at {@link block}, the same object until the next accepted block. */
    abstract get view(): PartitionView | undefined;

    /** The block values a call reads, of {@link block}. */
    abstract get environment(): BlockEnvironment | undefined;

    /**
     * Takes the next message the node pushed to the subscription; undefined
     * when it changes the block already held, which is ignored. Throws
     * {@link PushedOrderError} when it changes a partition that was never
     * synced, is of an earlier block than the one held or is the genesis
     * block, and {@link StorageProofError} when it is no such message or when
     * the proof the partition then holds does not decide every held key as
     * pushed; the partition then holds nothing until the next sync. A block of
     * the same height as the held one, as a reorg pushes, is taken.
     */
    abstract accept(message: unknown): AcceptedBlock | undefined;
}
