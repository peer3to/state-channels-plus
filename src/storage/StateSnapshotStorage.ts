import StateSnapshot from "@/models/StateSnapshot";
import { Hash, ForkId } from "@/types/types";

export type StateSnapshotHash = Hash;

type StoreOptions = {
    hash?: StateSnapshotHash;
};

export class StateSnapshotStorage {
    private snapshotsByHash: Map<StateSnapshotHash, StateSnapshot>;
    // Store genesis SnapshotData by forkId (forkId = hash(snapshotData)
    private genesisSnapshotByForkId: Map<ForkId, StateSnapshot>;

    constructor() {
        this.snapshotsByHash = new Map();
        this.genesisSnapshotByForkId = new Map();
    }

    // ====================================
    // CREATE
    // ====================================

    storeStateSnapshot(
        snapshot: StateSnapshot,
        options?: StoreOptions
    ): StateSnapshotHash {
        const hash = options?.hash ?? snapshot.hash;

        this.snapshotsByHash.set(hash, snapshot);

        if (snapshot.isGenesis) {
            this.genesisSnapshotByForkId.set(snapshot.forkID, snapshot);
        }

        return hash;
    }

    // ====================================
    // READ
    // ====================================

    /**
     * Get a state snapshot by its hash
     */
    getStateSnapshotByHash(
        snapshotHash: StateSnapshotHash
    ): StateSnapshot | undefined {
        return this.snapshotsByHash.get(snapshotHash);
    }

    getGenesisSnapshotByForkId(forkId: ForkId): StateSnapshot | undefined {
        return this.genesisSnapshotByForkId.get(forkId);
    }

    /** The state hashes the held snapshots reference, except those of `excludedSnapshotHashes`. */
    getReferencedStateHashes(
        excludedSnapshotHashes: ReadonlySet<StateSnapshotHash> = new Set()
    ): Set<Hash> {
        const stateHashes = new Set<Hash>();
        for (const [snapshotHash, snapshot] of this.snapshotsByHash)
            if (!excludedSnapshotHashes.has(snapshotHash))
                stateHashes.add(snapshot.stateMachineStateHash);
        return stateHashes;
    }

    // ====================================
    // DELETE
    // ====================================

    /**
     * Deletes the snapshots of `forkId` that are not in `keptHashes`.
     * Returns the state hashes they referenced.
     */
    deleteSnapshotsExcept(
        forkId: ForkId,
        keptHashes: ReadonlySet<StateSnapshotHash>
    ): Hash[] {
        return this.deleteSnapshots(
            (snapshot, snapshotHash) =>
                snapshot.forkID === forkId && !keptHashes.has(snapshotHash)
        );
    }

    /**
     * Deletes every snapshot of `forkId`, its genesis too. Returns the state
     * hashes they referenced.
     */
    deleteFork(forkId: ForkId): Hash[] {
        this.genesisSnapshotByForkId.delete(forkId);
        return this.deleteSnapshots((snapshot) => snapshot.forkID === forkId);
    }

    private deleteSnapshots(
        isDeleted: (
            snapshot: StateSnapshot,
            snapshotHash: StateSnapshotHash
        ) => boolean
    ): Hash[] {
        const stateHashes: Hash[] = [];
        for (const [snapshotHash, snapshot] of this.snapshotsByHash) {
            if (!isDeleted(snapshot, snapshotHash)) continue;
            this.snapshotsByHash.delete(snapshotHash);
            stateHashes.push(snapshot.stateMachineStateHash);
        }
        return stateHashes;
    }
}
