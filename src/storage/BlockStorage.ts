import { coordinateKey, CoordinateKey } from "./keys";
import { Block, BlockCoordinates } from "@/models";
import { Hash, ForkId, BlockHeight, Timestamp } from "@/types/types";
type StoreOptions = {
    hash?: Hash;
    coordinates?: BlockCoordinates;
};

/**
 * The blocks of dispute proofs an audit replayed. The executed blocks of the
 * active fork are in the stored proof only (`StateProofModule`).
 */
export class BlockStorage {
    // ====================================
    // STORAGE MAPS
    // ====================================
    private hashToBlockMap: Map<Hash, Block>;
    private coordinatesToBlockMap: Map<CoordinateKey, Block>;

    constructor() {
        this.hashToBlockMap = new Map();
        this.coordinatesToBlockMap = new Map();
    }

    // ====================================
    // CREATE
    // ====================================

    /**
     * Stores the block, or merges its signatures into the same block stored
     * before. A different block at taken coordinates is found by its hash
     * only: the first one keeps the coordinates.
     */
    storeBlock(block: Block, options?: StoreOptions): Hash {
        // Determine hash - use provided or compute
        const blockHash = options?.hash ?? block.hash;

        // Determine coordinates - use provided or compute
        const coordinates = options?.coordinates ?? block.coordinates;

        // Store the block entry
        const coordinateKey = this.coordinatesToKey(coordinates);
        const existingBlock = this.hashToBlockMap.get(blockHash);

        if (!existingBlock) {
            // Store new block entry
            this.hashToBlockMap.set(blockHash, block);
            if (!this.coordinatesToBlockMap.has(coordinateKey))
                this.coordinatesToBlockMap.set(coordinateKey, block);

            return blockHash;
        }

        // They are equal => merge signatures
        existingBlock.mergeFrom(block);

        // Return the hash (same object in both maps)
        return blockHash;
    }

    // ====================================
    // READ
    // ====================================

    /*────────────────────────────────────────────────────────────────────────────
      OVERLOAD SIGNATURES
    ────────────────────────────────────────────────────────────────────────────*/

    /** [OVERLOAD 1] Get block entry by hash */
    getBlock(blockHash: Hash): Block | undefined;

    /** [OVERLOAD 2] Get block entry by coordinates */
    getBlock(forkId: ForkId, height: BlockHeight): Block | undefined;

    /*────────────────────────────────────────────────────────────────────────────
      IMPLEMENTATION
    ────────────────────────────────────────────────────────────────────────────*/
    getBlock(
        hashOrForkId: Hash | ForkId,
        height?: BlockHeight
    ): Block | undefined {
        if (height === undefined) {
            // ┌─ ROUTES TO: [OVERLOAD 1] - by hash
            return this.hashToBlockMap.get(hashOrForkId as Hash);
        }
        // ┌─ ROUTES TO: [OVERLOAD 2] - by coordinates
        const coordinateKey = this.coordinatesToKey({
            forkId: hashOrForkId as ForkId,
            height
        });
        return this.coordinatesToBlockMap.get(coordinateKey);
    }

    // ====================================
    // UPDATE - On-chain timestamp
    // ====================================

    /*────────────────────────────────────────────────────────────────────────────
      SET ON-CHAIN TIMESTAMP - OVERLOAD SIGNATURES
    ────────────────────────────────────────────────────────────────────────────*/

    /** [OVERLOAD 1] Set on-chain timestamp by hash */
    setOnChainTimestamp(blockHash: Hash, timestamp: Timestamp): boolean;

    /** [OVERLOAD 2] Set on-chain timestamp by coordinates */
    setOnChainTimestamp(
        forkId: ForkId,
        height: BlockHeight,
        timestamp: Timestamp
    ): boolean;

    /*────────────────────────────────────────────────────────────────────────────
      IMPLEMENTATION
    ────────────────────────────────────────────────────────────────────────────*/
    setOnChainTimestamp(
        hashOrForkId: Hash | ForkId,
        timestampOrHeight: Timestamp | BlockHeight,
        timestamp?: Timestamp
    ): boolean {
        let block: Block | undefined;
        let onChainTimestamp: Timestamp;
        if (timestamp === undefined) {
            // ┌─ ROUTES TO: [OVERLOAD 1] - by hash
            block = this.getBlock(hashOrForkId);
            onChainTimestamp = timestampOrHeight;
        } else {
            // ┌─ ROUTES TO: [OVERLOAD 2] - by coordinates
            block = this.getBlock(hashOrForkId, timestampOrHeight);
            onChainTimestamp = timestamp;
        }
        if (!block) return false;
        block.onChainTimestamp = onChainTimestamp;
        return true;
    }

    // ====================================
    // DELETE
    // ====================================

    /*────────────────────────────────────────────────────────────────────────────
      OVERLOAD SIGNATURES
    ────────────────────────────────────────────────────────────────────────────*/

    /** [OVERLOAD 1] Delete block entry by hash */
    deleteBlock(blockHash: Hash): boolean;

    /** [OVERLOAD 2] Delete block entry by coordinates */
    deleteBlock(forkId: ForkId, height: BlockHeight): boolean;

    /*────────────────────────────────────────────────────────────────────────────
      IMPLEMENTATION
    ────────────────────────────────────────────────────────────────────────────*/
    deleteBlock(hashOrForkId: Hash | ForkId, height?: BlockHeight): boolean {
        if (height === undefined) {
            // ┌─ ROUTES TO: [OVERLOAD 1] - delete by hash
            const block = this.hashToBlockMap.get(hashOrForkId as Hash);
            if (!block) return false;

            // Need to find and delete from coordinates map too
            const coordinateKey = this.coordinatesToKey(block.coordinates);

            this.hashToBlockMap.delete(hashOrForkId as Hash);
            // the coordinates can belong to a different block
            if (this.coordinatesToBlockMap.get(coordinateKey) === block)
                this.coordinatesToBlockMap.delete(coordinateKey);

            return true;
        }

        // ┌─ ROUTES TO: [OVERLOAD 2] - delete by coordinates
        const forkId = hashOrForkId as ForkId;
        const coordinateKey = this.coordinatesToKey({
            forkId: forkId,
            height
        });
        const block = this.coordinatesToBlockMap.get(coordinateKey);
        if (!block) return false;

        // Need to find and delete from hash map too
        const blockHash = block.hash;

        this.coordinatesToBlockMap.delete(coordinateKey);
        this.hashToBlockMap.delete(blockHash);

        return true;
    }

    /**
     * Deletes every stored block of `forkId`. Returns their state snapshot
     * hashes.
     */
    deleteFork(forkId: ForkId): Hash[] {
        const snapshotHashes: Hash[] = [];
        for (const [blockHash, block] of this.hashToBlockMap) {
            if (block.forkId !== forkId) continue;
            this.deleteBlock(blockHash);
            snapshotHashes.push(block.stateSnapshotHash);
        }
        return snapshotHashes;
    }

    /** The state snapshot hashes of the stored blocks of `forkId`. */
    getStateSnapshotHashes(forkId: ForkId): Hash[] {
        return [...this.hashToBlockMap.values()]
            .filter((block) => block.forkId === forkId)
            .map((block) => block.stateSnapshotHash);
    }

    // ====================================
    // PRIVATE HELPERS
    // ====================================

    private coordinatesToKey(coordinates: BlockCoordinates): CoordinateKey {
        return coordinateKey(coordinates.forkId, coordinates.height);
    }
}
