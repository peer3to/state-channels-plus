import { Block, StateSnapshot } from "@/models";
import { BlockHeight, ChannelId, ForkId, Hash } from "@/types/types";

/** A finalized milestone in memory: its final block and the linked run from it that collects its required signers. */
export type Milestone = { blockHash: Hash; runHashes: Hash[] };

/** What a proof refers to: its blocks, snapshots and full states. */
export type ProofReferences = {
    blocks: Set<Hash>;
    snapshots: Set<Hash>;
    states: Set<Hash>;
};

/** The fields of a proof in memory. */
type ProofViewFields = Pick<
    ProofView,
    | "genesis"
    | "start"
    | "startBlockHash"
    | "milestones"
    | "tail"
    | "blocks"
    | "snapshots"
>;

/**
 * A fork's proof in memory, read from its one stored representation: the
 * start, the finalized milestones and the tail above the last one, with the
 * blocks and snapshots they refer to. Every logic runs on it; the store
 * writes the result back.
 */
export class ProofView {
    genesis!: StateSnapshot;
    start!: StateSnapshot;
    /** the start's block, held while no milestone is above it */
    startBlockHash?: Hash;
    milestones!: Milestone[];
    /** the executed blocks above the latest final point, ascending to the tip */
    tail!: Hash[];
    /** the proof's blocks */
    blocks!: Map<Hash, Block>;
    snapshots!: Map<Hash, StateSnapshot>;

    constructor(fields: ProofViewFields) {
        Object.assign(this, fields);
    }

    get forkId(): ForkId {
        return this.genesis.forkID;
    }

    /**
     * A proof in memory from `start` alone: its block and snapshot. Block
     * zero is always derived, never taken from a served run.
     */
    static fromStart(
        channelId: ChannelId,
        genesis: StateSnapshot,
        start: StateSnapshot,
        anchorBlock?: Block
    ): ProofView {
        const startBlock = start.isGenesis
            ? Block.genesis(channelId, genesis)
            : anchorBlock;
        return new ProofView({
            genesis,
            start,
            startBlockHash: startBlock?.hash,
            milestones: [],
            tail: [],
            blocks: new Map(startBlock ? [[startBlock.hash, startBlock]] : []),
            snapshots: new Map([[start.hash, start]])
        });
    }

    /** The latest final point's block: the last milestone's, else the start's. */
    getFinalHash(): Hash {
        const hash = this.milestones.at(-1)?.blockHash ?? this.startBlockHash;
        if (!hash)
            throw new Error(
                `StateProofModule - fork ${this.forkId} holds neither its start block nor a milestone above it`
            );
        return hash;
    }

    /** The tip's block: the last tail block, else the final point's. */
    getTipHash(): Hash {
        return this.tail.at(-1) ?? this.getFinalHash();
    }

    /** The height of a held block. */
    getHeight(blockHash: Hash): BlockHeight {
        return this.blocks.get(blockHash)!.height;
    }

    /** The snapshot `blockHash` commits to (loaded with the proof). */
    getSnapshot(blockHash: Hash): StateSnapshot {
        return this.snapshots.get(
            this.blocks.get(blockHash)!.stateSnapshotHash
        )!;
    }

    /** What the proof refers to: its blocks, the snapshots of its start, milestones and tail, and the full states of its final point and tail. */
    getReferences(): ProofReferences {
        const blocks = new Set<Hash>();
        if (this.milestones.length === 0) blocks.add(this.startBlockHash!);
        for (const milestone of this.milestones)
            for (const hash of milestone.runHashes) blocks.add(hash);
        for (const hash of this.tail) blocks.add(hash);
        const points = [
            ...this.milestones.map((milestone) => milestone.blockHash),
            ...this.tail
        ];
        const snapshots = new Set([
            this.start.hash,
            ...points.map((hash) => this.blocks.get(hash)!.stateSnapshotHash)
        ]);
        const states = new Set(
            [this.getFinalHash(), ...this.tail].map(
                (hash) => this.getSnapshot(hash).stateMachineStateHash
            )
        );
        return { blocks, snapshots, states };
    }

    /** Appends a committed block at the tip with the snapshot it results in. */
    append(block: Block, snapshot: StateSnapshot): void {
        this.blocks.set(block.hash, block);
        this.snapshots.set(snapshot.hash, snapshot);
        this.tail.push(block.hash);
    }

    /** The last milestone's run reaches into the tail: its signers are on the final block and the tail. */
    getRunWithTail(milestone: Milestone): Hash[] {
        return milestone === this.milestones.at(-1)
            ? [...new Set([...milestone.runHashes, ...this.tail])]
            : milestone.runHashes;
    }

    /** The loaded blocks by the hash of the block they follow, to walk runs forward (a proof is one linear chain). */
    getChildren(): Map<Hash, Block> {
        return new Map(
            [...this.blocks.values()].map((block) => [
                block.previousBlockHash,
                block
            ])
        );
    }

    /**
     * Moves the start to a newer on-chain anchor: what is at or below it
     * goes, the milestones and tail above it stay, so the final point never
     * moves back. `startBlockHash`: the anchor's held block.
     */
    reRoot(anchor: StateSnapshot, startBlockHash: Hash | undefined): void {
        const isAbove = (hash: Hash) =>
            this.getHeight(hash) > anchor.blockHeight;
        this.start = anchor;
        this.snapshots.set(anchor.hash, anchor);
        this.startBlockHash = startBlockHash;
        this.milestones = this.milestones.filter((milestone) =>
            isAbove(milestone.blockHash)
        );
        this.tail = this.tail.filter(isAbove);
    }
}
