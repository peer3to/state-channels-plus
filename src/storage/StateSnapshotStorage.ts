import StateSnapshot from "@/models/StateSnapshot";
import { Hash, ForkId } from "@/types/types";

type StateSnapshotHash = Hash;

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

    storeStateSnapshot(snapshot: StateSnapshot): StateSnapshotHash {
        const hash = snapshot.hash;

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

    // ====================================
    // DELETE
    // ====================================

    /** A fork's genesis identity stays until the fork itself is deleted. */
    deleteStateSnapshot(snapshotHash: StateSnapshotHash): void {
        const snapshot = this.snapshotsByHash.get(snapshotHash);
        if (!snapshot || snapshot.isGenesis) return;
        this.snapshotsByHash.delete(snapshotHash);
    }

    deleteGenesis(forkId: ForkId): void {
        const genesis = this.genesisSnapshotByForkId.get(forkId);
        if (!genesis) return;
        this.genesisSnapshotByForkId.delete(forkId);
        this.snapshotsByHash.delete(genesis.hash);
    }
}
