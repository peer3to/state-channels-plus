import { ForkId, Hash } from "@/types/types";

/**
 * The audit results of each fork: snapshots of audited disputes' latest
 * states a reduction may select, by hash (the snapshots live in the
 * snapshot storage, their full states in the state-machine state storage).
 * Kept until the fork's reduction is final on chain.
 */
export class AuditResultStorage {
    private snapshotHashesByFork = new Map<ForkId, Set<Hash>>();

    add(forkId: ForkId, snapshotHash: Hash): void {
        const hashes = this.snapshotHashesByFork.get(forkId) ?? new Set();
        hashes.add(snapshotHash);
        this.snapshotHashesByFork.set(forkId, hashes);
    }

    getSnapshotHashes(forkId: ForkId): Hash[] {
        return [...(this.snapshotHashesByFork.get(forkId) ?? [])];
    }

    deleteFork(forkId: ForkId): void {
        this.snapshotHashesByFork.delete(forkId);
    }
}
