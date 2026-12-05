// @spec-test-coverage-ignore: fixture support; executable evidence belongs to its calling test declarations.
import Block from "@/models/Block";
import StateSnapshot from "@/models/StateSnapshot";
import type { StatePoint } from "@/stateProof/types";
import type { StoredProofStorage } from "@/storage/StoredProofStorage";
import type { StoredProof } from "@/types/disputes";
import type { BlockHeight, Bytes, ForkId, Hash } from "@/types/types";
import type { BlockConfirmationStruct } from "@typechain-types/contracts/V1/types/DataTypes";

/**
 * Every block a peer executed, with each signature it stored: what the peer
 * itself drops once the final point passes it. Tests read it to forge and
 * compare; it is no part of the node. Fed by each write of the stored proof.
 */
export class ExecutedHistoryArchive {
    private readonly blocksByFork = new Map<ForkId, Map<BlockHeight, Block>>();
    private readonly pointsByFork = new Map<ForkId, Map<Hash, StatePoint>>();
    private readonly membersByFork = new Map<
        ForkId,
        Map<BlockHeight, string>
    >();
    private readonly replaced = new Set<Hash>();
    private readonly recorded = new WeakSet<BlockConfirmationStruct>();

    constructor(storedProofs: StoredProofStorage) {
        const set = storedProofs.set.bind(storedProofs);
        storedProofs.set = (forkId, proof) => {
            set(forkId, proof);
            this.record(forkId, proof);
        };
    }

    /** The block this peer executed at `forkId:height`, or the one of that hash. */
    getBlock(forkId: ForkId, at: BlockHeight | Hash): Block | undefined {
        const blocks = this.blocksByFork.get(forkId);
        return typeof at === "number"
            ? blocks?.get(at)
            : [...(blocks?.values() ?? [])].find((block) => block.hash === at);
    }

    /** The executed blocks of `forkId` from `height` up, in order, and every head this peer had on it. */
    getHistoryFrom(
        forkId: ForkId,
        height: BlockHeight
    ): { blocks: Block[]; points: StatePoint[] } {
        const blocks = [...(this.blocksByFork.get(forkId)?.values() ?? [])];
        return {
            blocks: blocks
                .filter((block) => block.height >= height)
                .sort((a, b) => a.height - b.height),
            points: [...(this.pointsByFork.get(forkId)?.values() ?? [])]
        };
    }

    /** The snapshot after `block`, with its state, when it was a head of this peer. */
    getPointOf(block: Block): StatePoint | undefined {
        return this.pointsByFork
            .get(block.forkId)
            ?.get(block.stateSnapshotHash);
    }

    /** The snapshot with `snapshotHash`, with its state, when it was a head of this peer. */
    getPoint(snapshotHash: Hash): StatePoint | undefined {
        for (const points of this.pointsByFork.values()) {
            const point = points.get(snapshotHash);
            if (point) return point;
        }
        return undefined;
    }

    /** The state with `stateHash`, when it was the state of a head of this peer. */
    getState(stateHash: Hash): Bytes | undefined {
        for (const points of this.pointsByFork.values())
            for (const { snapshot, encodedState } of points.values())
                if (snapshot.stateMachineStateHash === stateHash)
                    return encodedState;
        return undefined;
    }

    /** The participant set at each point of `forkId` this peer proved or executed, from the lowest up. */
    getMembership(forkId: ForkId): { height: BlockHeight; members: string }[] {
        return [...(this.membersByFork.get(forkId)?.entries() ?? [])]
            .map(([height, members]) => ({ height, members }))
            .sort((a, b) => a.height - b.height);
    }

    /** Replaces the recorded block of the same coordinates. */
    replaceBlock(block: Block): void {
        this.blocksByFork.get(block.forkId)?.set(block.height, block);
        this.replaced.add(block.hash);
    }

    /** Whether the block with `blockHash` was replaced by `replaceBlock`. */
    isReplaced(blockHash: Hash): boolean {
        return this.replaced.has(blockHash);
    }

    /** Forgets the blocks of `forkId` above `height`. */
    forgetAbove(forkId: ForkId, height: BlockHeight): void {
        const blocks = this.blocksByFork.get(forkId);
        for (const blockHeight of [...(blocks?.keys() ?? [])])
            if (blockHeight > height) blocks!.delete(blockHeight);
    }

    private record(forkId: ForkId, proof: StoredProof): void {
        const { blockHeight } = proof.latestSnapshot;
        const points = this.pointsByFork.get(forkId) ?? new Map();
        this.pointsByFork.set(forkId, points);
        const snapshot = StateSnapshot.from(proof.latestSnapshot);
        points.set(snapshot.hash, {
            snapshot,
            encodedState: proof.encodedLatestState
        });
        const members =
            this.membersByFork.get(forkId) ?? new Map<BlockHeight, string>();
        this.membersByFork.set(forkId, members);
        for (const struct of [
            proof.anchorSnapshot,
            ...proof.hops.map((hop) => hop.snapshot),
            proof.latestSnapshot
        ]) {
            const point = StateSnapshot.from(struct);
            members.set(
                point.isGenesis ? -1 : point.blockHeight,
                [...point.snapshotData.participants].sort().join()
            );
        }
        for (const confirmation of [
            ...proof.hops.flatMap(
                ({ milestone }) => milestone.blockConfirmations
            ),
            ...proof.tail
        ])
            this.recordBlock(forkId, confirmation, Number(blockHeight));
    }

    private recordBlock(
        forkId: ForkId,
        confirmation: BlockConfirmationStruct,
        headHeight: BlockHeight
    ): void {
        if (this.recorded.has(confirmation)) return;
        const block = Block.fromBlockConfirmation(confirmation);
        // a run can end above the head: those blocks are not executed yet
        if (block.height > headHeight) return;
        this.recorded.add(confirmation);
        const blocks = this.blocksByFork.get(forkId) ?? new Map();
        this.blocksByFork.set(forkId, blocks);
        const known = blocks.get(block.height);
        if (!known) blocks.set(block.height, block);
        else if (known.hash === block.hash && !this.replaced.has(block.hash))
            known.expandSignatures(block.confirmationSignatures);
    }
}
