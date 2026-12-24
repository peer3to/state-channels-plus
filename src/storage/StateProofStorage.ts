import { coordinateKey, CoordinateKey } from "./keys";
import { Block } from "@/models";
import { BlockHeight, ForkId, Hash, Signature, Timestamp } from "@/types/types";

/**
 * One fork's state proof, persisted once, in the contract's shape: the
 * start (the on-chain anchor of the fork, else its genesis) and the
 * milestones, each the hashes of its block confirmations. The last
 * milestone is the latest final block followed by the unfinalized tail to
 * the tip; while nothing is final above the start, it is the start's block
 * followed by the tail. Blocks are kept apart, once each, by hash; their
 * snapshots live in the snapshot storage. Only the state-proof module
 * writes and interprets it.
 */
export type StateProofData = {
    forkId: ForkId;
    /** the start's snapshot: the anchor's block need not be held */
    startSnapshotHash: Hash;
    milestones: Hash[][];
};

/**
 * The state proof of each fork the node holds (the active fork's, and an old
 * fork's frozen one until its reduction is final on chain) and the blocks
 * they retain. Signatures only grow: a merge is a set union on one block,
 * so merges commute and need no ordering.
 */
export class StateProofStorage {
    private proofs = new Map<ForkId, StateProofData>();
    private hashToBlockMap = new Map<Hash, Block>();
    private coordinatesToBlockMap = new Map<CoordinateKey, Block>();

    // ====================================
    // PROOF
    // ====================================

    getProof(forkId: ForkId): StateProofData | undefined {
        return this.proofs.get(forkId);
    }

    setProof(proof: StateProofData): void {
        this.proofs.set(proof.forkId, proof);
    }

    deleteProof(forkId: ForkId): void {
        this.proofs.delete(forkId);
    }

    hasProof(forkId: ForkId): boolean {
        return this.proofs.has(forkId);
    }

    // ====================================
    // BLOCKS
    // ====================================

    /** Stores a block; an equal block merges its signatures. Throws when another block holds its coordinates. */
    storeBlock(block: Block): void {
        const key = coordinateKey(block.forkId, block.height);
        const existing = this.coordinatesToBlockMap.get(key);
        if (existing && !block.equals(existing))
            throw new Error(
                `StateProofStorage - block ${block.height} of fork ${block.forkId} conflicts with a retained block`
            );
        if (existing) {
            existing.mergeFrom(block);
            return;
        }
        this.hashToBlockMap.set(block.hash, block);
        this.coordinatesToBlockMap.set(key, block);
    }

    /** Adds signatures to a stored block; whether it took one it did not hold (false for a block not stored). */
    addSignatures(blockHash: Hash, signatures: Signature[]): boolean {
        const block = this.hashToBlockMap.get(blockHash);
        if (!block) return false;
        const before = block.confirmationSignatures.size;
        block.expandSignatures(signatures);
        return block.confirmationSignatures.size > before;
    }

    deleteBlocks(blockHashes: Iterable<Hash>): void {
        for (const hash of blockHashes) {
            const block = this.hashToBlockMap.get(hash);
            if (!block) continue;
            this.hashToBlockMap.delete(hash);
            this.coordinatesToBlockMap.delete(
                coordinateKey(block.forkId, block.height)
            );
        }
    }

    /** [OVERLOAD 1] Get a retained block by hash */
    getBlock(blockHash: Hash): Block | undefined;

    /** [OVERLOAD 2] Get a retained block by coordinates */
    getBlock(forkId: ForkId, height: BlockHeight): Block | undefined;

    getBlock(
        hashOrForkId: Hash | ForkId,
        height?: BlockHeight
    ): Block | undefined {
        if (height === undefined)
            return this.hashToBlockMap.get(hashOrForkId as Hash);
        return this.coordinatesToBlockMap.get(
            coordinateKey(hashOrForkId as ForkId, height)
        );
    }

    /** The retained blocks of `blockHashes`, by hash. */
    getBlocks(blockHashes: Iterable<Hash>): Map<Hash, Block> {
        const blocks = new Map<Hash, Block>();
        for (const hash of blockHashes) {
            const block = this.hashToBlockMap.get(hash);
            if (block) blocks.set(hash, block);
        }
        return blocks;
    }

    /** The tip: the last block of the last milestone. */
    getLatestBlock(forkId: ForkId): Block | undefined {
        const tipHash = this.proofs.get(forkId)?.milestones.at(-1)?.at(-1);
        return tipHash === undefined
            ? undefined
            : this.hashToBlockMap.get(tipHash);
    }

    /** The latest final point's block: the first block of the last milestone. */
    getFinalBlock(forkId: ForkId): Block | undefined {
        const finalHash = this.proofs.get(forkId)?.milestones.at(-1)?.[0];
        return finalHash === undefined
            ? undefined
            : this.hashToBlockMap.get(finalHash);
    }

    /**
     * Whether `snapshotHash` is a held point's: the latest final point's or
     * an executed tail block's (the last milestone's blocks).
     */
    isHeldPoint(forkId: ForkId, snapshotHash: Hash): boolean {
        return (
            this.proofs
                .get(forkId)
                ?.milestones.at(-1)
                ?.some(
                    (hash) =>
                        this.hashToBlockMap.get(hash)?.stateSnapshotHash ===
                        snapshotHash
                ) ?? false
        );
    }

    // a held fork keeps at least its start's block; 0 for a fork not held
    getNextBlockHeight(forkId: ForkId): BlockHeight {
        return (this.getLatestBlock(forkId)?.height ?? -1) + 1;
    }

    /** Records a retained block's on-chain timestamp (posted calldata); the same timestamp again writes nothing. */
    setOnChainTimestamp(blockHash: Hash, timestamp: Timestamp): void {
        const block = this.hashToBlockMap.get(blockHash);
        if (block && block.onChainTimestamp !== timestamp)
            block.onChainTimestamp = timestamp;
    }
}
