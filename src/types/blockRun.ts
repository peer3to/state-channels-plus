import type {
    HeldPoint,
    StateProofModule
} from "@/stateProof/StateProofModule";
import type { QueuedBlockEntry } from "@/storage/QueueStorage";

/**
 * One run of a block through the validation pipeline, in memory only. Its
 * `entry` is the queue's pure data and the only part that crosses the
 * storage boundary (a restore puts it back). A detached run (a sync's dry
 * run, a dispute replay) also carries the runtime references it runs on;
 * they are never stored.
 */
export type BlockRun = {
    entry: QueuedBlockEntry;
    /**
     * A detached run's proof (`StateManager.getStateProof`); the canonical
     * proof when absent. Such a run never enters the queue.
     */
    stateProof?: StateProofModule;
};

/**
 * What a detached run's block is judged from: the detached proof's tip
 * (block zero at the fork genesis), with its snapshot and full state.
 * Undefined for a live run, which reads the history below the block.
 */
export function getRunPredecessor(run: BlockRun): HeldPoint | undefined {
    return run.stateProof?.getTip(run.entry.block.forkId);
}
