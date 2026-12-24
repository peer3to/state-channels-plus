import { ProofView, type ProofReferences } from "./ProofView";
import type { HeldPoint } from "./types";
import { Block, BlockCoordinates, StateSnapshot } from "@/models";
import type Storage from "@/storage";
import { AuditResultStorage } from "@/storage/AuditResultStorage";
import { DisputeStorage } from "@/storage/DisputeStorage";
import { MessageBlockStorage } from "@/storage/MessageBlockStorage";
import {
    StateMachineStateStorage,
    type StateOwner
} from "@/storage/StateMachineStateStorage";
import {
    StateProofStorage,
    type StateProofData
} from "@/storage/StateProofStorage";
import { StateSnapshotStorage } from "@/storage/StateSnapshotStorage";
import {
    Address,
    BlockHeight,
    Bytes,
    ForkId,
    Hash,
    Signature,
    Timestamp
} from "@/types/types";
import { deepCopyProxy } from "@/utils/DeepCopyProxy";
import { getParticipantsUnion } from "@/utils/participantUtils";
import type { MessageBlockStruct } from "@typechain-types/contracts/V1/types/DataTypes";

/**
 * The stores a state proof runs over. The canonical module runs over
 * Storage's own; a detached module over fresh in-memory ones
 * (`createDetachedStores`).
 */
export type ProofStores = Pick<
    Storage,
    | "stateProof"
    | "stateSnapshots"
    | "stateMachineStates"
    | "auditResults"
    | "outboundMessages"
    | "inboundMessages"
    | "disputes"
>;

/**
 * The state proof's storage and the state references it holds: each held
 * fork's stored proof with its blocks, the snapshots (fork genesis
 * included), the full states and the audit results. The only owner of
 * these stores: it reads a fork's proof into memory (`loadView`), stores
 * what enters it, writes it back (`write`) and drops what it no longer
 * refers to. Narrow reads select their data inside the stores, so only
 * that data is copied out. It also keeps the outbound message blocks the
 * proof's blocks produced.
 */
export class ProofStore {
    constructor(
        /** the proof's stores: Storage's, or a detached module's own */
        private readonly stores: ProofStores
    ) {}

    /**
     * Fresh in-memory stores for a detached module. They share only the
     * inbound message blocks (chain data the hops read); their dispute
     * store stays empty, so a detached proof is never frozen.
     */
    createDetachedStores(): ProofStores {
        return {
            stateProof: deepCopyProxy(new StateProofStorage()),
            stateSnapshots: deepCopyProxy(new StateSnapshotStorage()),
            stateMachineStates: deepCopyProxy(new StateMachineStateStorage()),
            auditResults: deepCopyProxy(new AuditResultStorage()),
            outboundMessages: deepCopyProxy(new MessageBlockStorage()),
            inboundMessages: this.stores.inboundMessages,
            disputes: deepCopyProxy(new DisputeStorage())
        };
    }

    // ====================================
    // READS
    // ====================================

    /**
     * Reads the fork's stored proof into memory: the start run (the start's
     * block and the tail) while nothing is final above the start, else the
     * finalized milestones, the last one followed by the tail.
     */
    loadView(forkId: ForkId): ProofView | undefined {
        const stored = this.stores.stateProof.getProof(forkId);
        return stored && this.buildView(stored);
    }

    /** Whether the fork's proof is stored. */
    hasProof(forkId: ForkId): boolean {
        return this.stores.stateProof.hasProof(forkId);
    }

    /** A retained block by hash. */
    getBlock(blockHash: Hash): Block | undefined {
        return this.stores.stateProof.getBlock(blockHash);
    }

    /** The retained block at `coordinates`. */
    getBlockAt(forkId: ForkId, height: BlockHeight): Block | undefined {
        return this.stores.stateProof.getBlock(forkId, height);
    }

    /** The tip's block: the last block of the stored proof. */
    getTipBlock(forkId: ForkId): Block | undefined {
        return this.stores.stateProof.getLatestBlock(forkId);
    }

    /** The latest final point's block: the first block of the stored proof's last milestone. */
    getFinalBlock(forkId: ForkId): Block | undefined {
        return this.stores.stateProof.getFinalBlock(forkId);
    }

    /** The height after the tip; 0 for a fork not held. */
    getNextBlockHeight(forkId: ForkId): BlockHeight {
        return this.stores.stateProof.getNextBlockHeight(forkId);
    }

    /** Whether `snapshotHash` is a held point's: the latest final point's or an executed tail block's. */
    isHeldPoint(forkId: ForkId, snapshotHash: Hash): boolean {
        return this.stores.stateProof.isHeldPoint(forkId, snapshotHash);
    }

    /** The fork's stored genesis snapshot. */
    getGenesis(forkId: ForkId): StateSnapshot | undefined {
        return this.stores.stateSnapshots.getGenesisSnapshotByForkId(forkId);
    }

    /** A stored snapshot by its hash. */
    getSnapshot(hash: Hash): StateSnapshot | undefined {
        return this.stores.stateSnapshots.getStateSnapshotByHash(hash);
    }

    /** A snapshot the proof refers to; its absence is an internal failure. */
    getStoredSnapshot(hash: Hash): StateSnapshot {
        const snapshot = this.getSnapshot(hash);
        if (!snapshot)
            throw new Error(`StateProofModule - snapshot ${hash} is not held`);
        return snapshot;
    }

    /** A stored full state by its hash. */
    getState(hash: Hash): Bytes | undefined {
        return this.stores.stateMachineStates.getStateMachineState(hash);
    }

    /** A held point's snapshot and full state; their absence is an internal failure. */
    resolve(block: Block): HeldPoint {
        const point = this.findPoint(block);
        if (!point)
            throw new Error(
                `StateProofModule - the snapshot or full state of point ${block.height} of fork ${block.forkId} is not held`
            );
        return point;
    }

    /** `block` with the snapshot it results in and that snapshot's full state, when both are held. */
    findPoint(block: Block): HeldPoint | undefined {
        const snapshot = this.getSnapshot(block.stateSnapshotHash);
        const state = snapshot && this.getState(snapshot.stateMachineStateHash);
        if (!snapshot || state === undefined) return undefined;
        return { block, snapshot, state };
    }

    /**
     * The previous and resulting participants of the block at `coordinates`,
     * from the held snapshots (a block whose predecessor is pruned, a final
     * point, counts its own snapshot's participants).
     */
    getParticipantsUnion(
        coordinates: BlockCoordinates,
        resultingStateSnapshotHash?: Hash
    ): Address[] {
        return getParticipantsUnion(
            this.getSnapshotAt(coordinates.forkId, coordinates.height - 1),
            resultingStateSnapshotHash
                ? this.getSnapshot(resultingStateSnapshotHash)
                : this.getSnapshotAt(coordinates.forkId, coordinates.height)
        );
    }

    /**
     * Whether the fork's proof is fixed for the dispute game: this node
     * casts its view of the fork (the own-upload marker).
     */
    isFrozen(forkId: ForkId): boolean {
        return this.stores.disputes.didIDispute(forkId);
    }

    /** Whether the fork keeps audit results. */
    hasAuditResults(forkId: ForkId): boolean {
        return this.stores.auditResults.getSnapshotHashes(forkId).length > 0;
    }

    /** Whether `snapshotHash` is a kept audit result of the fork. */
    isAuditResult(forkId: ForkId, snapshotHash: Hash): boolean {
        return this.stores.auditResults
            .getSnapshotHashes(forkId)
            .includes(snapshotHash);
    }

    /** Every kept outbound message block. */
    getOutboundMessageBlocks(): MessageBlockStruct[] {
        return this.stores.outboundMessages.getMessageBlocks();
    }

    // ====================================
    // WRITES
    // ====================================

    /**
     * Stores a newly installed proof with what it refers to: its blocks, the
     * genesis and the view's snapshots, and the final point's full state.
     * The fork's previous proof must be released first.
     */
    storeInstalled(view: ProofView, finalState: Bytes): void {
        for (const hash of view.getReferences().blocks)
            this.stores.stateProof.storeBlock(view.blocks.get(hash)!);
        for (const snapshot of [view.genesis, ...view.snapshots.values()])
            this.stores.stateSnapshots.storeStateSnapshot(snapshot);
        this.retainState(
            view.forkId,
            view.getSnapshot(view.getFinalHash()).stateMachineStateHash,
            finalState
        );
        this.storeProof(view);
    }

    /** Stores a block appended at the tip with its snapshot and full state. */
    storeAppended(block: Block, snapshot: StateSnapshot, state: Bytes): void {
        this.stores.stateProof.storeBlock(block);
        this.stores.stateSnapshots.storeStateSnapshot(snapshot);
        this.retainState(block.forkId, snapshot.stateMachineStateHash, state);
    }

    /** Keeps an outbound message block a block of the proof produced. */
    storeOutboundMessageBlock(messageBlock: MessageBlockStruct): void {
        this.stores.outboundMessages.store(messageBlock);
    }

    /**
     * Copies the fork's stored proof into `target`, which holds no proof of
     * the fork: the proof with its blocks, the genesis and the snapshots it
     * refers to, and the full states it keeps. Throws for a fork not held.
     */
    copyFork(forkId: ForkId, target: ProofStore): void {
        const stored = this.stores.stateProof.getProof(forkId);
        if (!stored)
            throw new Error(`StateProofModule - no proof for fork ${forkId}`);
        const view = this.buildView(stored);
        // the view holds every block and snapshot it refers to
        const references = view.getReferences();
        for (const hash of references.blocks)
            target.stores.stateProof.storeBlock(view.blocks.get(hash)!);
        for (const hash of references.snapshots)
            target.storeSnapshot(view.snapshots.get(hash)!);
        target.storeSnapshot(view.genesis);
        for (const hash of references.states)
            target.retainState(forkId, hash, this.getState(hash)!);
        target.stores.stateProof.setProof(stored);
    }

    /** Stores a snapshot that enters the proof (a newer anchor). */
    storeSnapshot(snapshot: StateSnapshot): void {
        this.stores.stateSnapshots.storeStateSnapshot(snapshot);
    }

    /** Stores `block` in place of the stored copy with its hash (a copy whose signatures were reduced). */
    replaceBlock(block: Block): void {
        this.stores.stateProof.deleteBlocks([block.hash]);
        this.stores.stateProof.storeBlock(block);
    }

    /** Adds signatures to a retained block; whether it took one it did not hold. */
    addSignatures(blockHash: Hash, signatures: Signature[]): boolean {
        return this.stores.stateProof.addSignatures(blockHash, signatures);
    }

    /** Records a retained block's on-chain timestamp (posted calldata). */
    setOnChainTimestamp(blockHash: Hash, timestamp: Timestamp): void {
        this.stores.stateProof.setOnChainTimestamp(blockHash, timestamp);
    }

    /**
     * Writes the proof back as its one stored representation, then drops
     * from storage what it no longer refers to. New blocks, snapshots and
     * states are stored where they enter the proof.
     */
    write(view: ProofView): void {
        const stored = this.loadView(view.forkId)!.getReferences();
        this.storeProof(view);
        this.release(view.forkId, stored, view.getReferences());
    }

    /**
     * Deletes the fork's stored proof with everything it refers to (its
     * audit results stay), before another proof of the fork is installed:
     * the new one may hold other blocks at its heights.
     */
    releaseProof(forkId: ForkId): void {
        this.release(forkId, this.loadView(forkId)!.getReferences(), {
            blocks: new Set(),
            snapshots: new Set(),
            states: new Set()
        });
        this.stores.stateProof.deleteProof(forkId);
    }

    /**
     * Keeps an audited dispute's latest state apart from the active proof
     * until the fork is deleted.
     */
    keepAuditResult(snapshot: StateSnapshot, state: Bytes): void {
        this.stores.stateSnapshots.storeStateSnapshot(snapshot);
        this.stores.stateMachineStates.retain(
            reductionOwner(snapshot.forkID),
            snapshot.stateMachineStateHash,
            state
        );
        this.stores.auditResults.add(snapshot.forkID, snapshot.hash);
    }

    /**
     * Deletes a fork's proof with every block, snapshot and state it kept,
     * and its audit results.
     */
    deleteFork(forkId: ForkId): void {
        const auditHashes = this.stores.auditResults.getSnapshotHashes(forkId);
        // the audit results' states are released before their snapshots go
        for (const hash of auditHashes)
            this.stores.stateMachineStates.release(
                reductionOwner(forkId),
                this.getStoredSnapshot(hash).stateMachineStateHash
            );
        this.stores.auditResults.deleteFork(forkId);
        if (this.stores.stateProof.hasProof(forkId)) this.releaseProof(forkId);
        for (const hash of auditHashes)
            this.stores.stateSnapshots.deleteStateSnapshot(hash);
        this.stores.stateSnapshots.deleteGenesis(forkId);
    }

    // ====================================
    // PRIVATE
    // ====================================

    /** The stored proof read into memory (`loadView`). */
    private buildView(stored: StateProofData): ProofView {
        const blocks = this.stores.stateProof.getBlocks(
            stored.milestones.flat()
        );
        const start = this.getStoredSnapshot(stored.startSnapshotHash);
        const lists = stored.milestones;
        const isStartRun =
            blocks.get(lists[0][0])!.stateSnapshotHash === start.hash;
        const last = lists.at(-1)!;
        const view = new ProofView({
            genesis: this.stores.stateSnapshots.getGenesisSnapshotByForkId(
                stored.forkId
            )!,
            start,
            startBlockHash: isStartRun ? lists[0][0] : undefined,
            milestones: isStartRun
                ? []
                : lists.map((list) => ({
                      blockHash: list[0],
                      runHashes: list
                  })),
            tail: last.slice(1),
            blocks,
            snapshots: new Map([[start.hash, start]])
        });
        // the snapshots the proof refers to: its milestones' and its
        // tail's (the final point is the start or the last milestone)
        for (const hash of [
            ...view.milestones.map((milestone) => milestone.blockHash),
            ...view.tail
        ]) {
            const snapshotHash = blocks.get(hash)!.stateSnapshotHash;
            view.snapshots.set(
                snapshotHash,
                this.getStoredSnapshot(snapshotHash)
            );
        }
        return view;
    }

    /** Stores the proof as its one stored representation. */
    private storeProof(view: ProofView): void {
        const finalBlock = view.getFinalHash();
        this.stores.stateProof.setProof({
            forkId: view.forkId,
            startSnapshotHash: view.start.hash,
            milestones:
                view.milestones.length === 0
                    ? [[view.startBlockHash!, ...view.tail]]
                    : view.milestones.map((milestone) =>
                          milestone.blockHash === finalBlock
                              ? [milestone.blockHash, ...view.tail]
                              : milestone.runHashes
                      )
        } satisfies StateProofData);
    }

    /** Drops from storage what `stored` held and `kept` no longer refers to. */
    private release(
        forkId: ForkId,
        stored: ProofReferences,
        kept: ProofReferences
    ): void {
        this.stores.stateProof.deleteBlocks(
            [...stored.blocks].filter((hash) => !kept.blocks.has(hash))
        );
        // an audit result can share a snapshot with a dropped point
        const audited = new Set(
            this.stores.auditResults.getSnapshotHashes(forkId)
        );
        for (const hash of stored.snapshots)
            if (!kept.snapshots.has(hash) && !audited.has(hash))
                this.stores.stateSnapshots.deleteStateSnapshot(hash);
        for (const hash of stored.states)
            if (!kept.states.has(hash))
                this.stores.stateMachineStates.release(
                    proofOwner(forkId),
                    hash
                );
    }

    /** Keeps the full state of a point of the fork's proof. */
    private retainState(forkId: ForkId, stateHash: Hash, state: Bytes): void {
        this.stores.stateMachineStates.retain(
            proofOwner(forkId),
            stateHash,
            state
        );
    }

    /** The snapshot the retained block at these coordinates commits to; none when pruned. */
    private getSnapshotAt(
        forkId: ForkId,
        height: BlockHeight
    ): StateSnapshot | undefined {
        const block = this.stores.stateProof.getBlock(forkId, height);
        return block && this.getSnapshot(block.stateSnapshotHash);
    }
}

function proofOwner(forkId: ForkId): StateOwner {
    return `proof:${forkId}`;
}

function reductionOwner(forkId: ForkId): StateOwner {
    return `reduction:${forkId}`;
}
