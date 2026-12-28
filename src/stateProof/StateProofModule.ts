import { Finality } from "./Finality";
import { IncomingProofs } from "./IncomingProofs";
import { ProofBuilder, type MaintainedProof } from "./ProofBuilder";
import { ProofStore, type ProofStores } from "./ProofStore";
import { ProofView } from "./ProofView";
import {
    type AcceptedBlock,
    BlockPosition,
    MergeOutcome,
    ProofScope,
    ReRootOutcome,
    type AdmissionViolation,
    type BuiltStateProof,
    type ForkInstall,
    type HeldPoint,
    type MergeResult,
    type ProofGrowthLimits,
    type ProofGrowthTriggers,
    type ProofWalk
} from "./types";
import { Block, BlockCoordinates, StateSnapshot } from "@/models";
import { isHigher } from "@/types/channelHeight";
import {
    Address,
    BlockHeight,
    Bytes,
    ChannelId,
    ForkId,
    Hash,
    Timestamp
} from "@/types/types";
import { DetachedPromises } from "@/utils/DetachedPromises";
import type { MessageBlockStruct } from "@typechain-types/contracts/V1/types/DataTypes";
import type { StateProofStruct } from "@typechain-types/contracts/V1/types/ProofTypes";
import cloneDeep from "lodash.clonedeep";

export * from "./types";

/**
 * The single owner of each fork's state proof: the minimal proof from the
 * on-chain anchor through the latest final point to the tip, with the
 * blocks, snapshots and full states it keeps. Callers never see storage.
 *
 * Every method is synchronous. A change loads the fork's stored proof,
 * changes it in memory and ends in `settle`: finality, compaction,
 * pruning, the growth triggers and the write back. Full states are kept
 * for the latest final point and the tail. A received proof is input
 * only: its blocks may be invalid.
 *
 * The canonical module runs over Storage. A detached module (`detached`,
 * `copy`) runs over its own in-memory stores: a sync verifies and dry-runs
 * a received proof on it, and only `merge` brings it into the canonical
 * one.
 */
export class StateProofModule {
    /** each held fork's proofs and growth, maintained at every write: a read only fetches them */
    private readonly maintained = new Map<ForkId, MaintainedProof>();
    /** proof storage and the state references it holds */
    private readonly store: ProofStore;
    /** required signers, proven finality, compaction and re-rooting */
    private readonly finality: Finality;
    /** proof construction and signature trimming */
    private readonly builder: ProofBuilder;
    /** received proofs: admission, installed starts, conflicts and signature merges */
    private readonly incoming: IncomingProofs;
    /** a sync dry run's commits, in order, once it records them (`startRecordingAccepted`) */
    private acceptedBlocks?: AcceptedBlock[];
    /** a sync dry run's proof before its first block past the milestone bound */
    private progressAtBound?: StateProofModule;

    constructor(
        /** the proof's stores: Storage for the canonical module */
        stores: ProofStores,
        private readonly limits: ProofGrowthLimits,
        /** the growth's side actions; each resolves its owner when called */
        private readonly triggers: ProofGrowthTriggers,
        /** the channel is set after construction, so it is read on use */
        private readonly getChannelId: () => ChannelId
    ) {
        this.store = new ProofStore(stores);
        this.finality = new Finality(stores.inboundMessages);
        this.builder = new ProofBuilder(this.finality);
        this.incoming = new IncomingProofs(
            this.store,
            this.finality,
            limits,
            getChannelId
        );
    }

    // ====================================
    // PROOFS AND HELD POINTS
    // ====================================

    /**
     * The proof of a held fork with the walk evidence, through the tip (the
     * last milestone's run is the final block and the tail), for a dispute
     * upload, or of the latest final point alone. Undefined for a fork not
     * held, while the held signatures do not prove the milestones (after a
     * sync install, until the replay appends the blocks that carry the
     * final milestone's required signers), and for the final point while no
     * milestone is above the start. The proof is the one maintained at the
     * fork's last change: the read returns a copy.
     */
    getProof(
        forkId: ForkId,
        scope: ProofScope = ProofScope.Tip
    ): BuiltStateProof | undefined {
        const maintained = this.maintained.get(forkId);
        // a copy: reads never change the maintained proof
        return maintained && cloneDeep(maintained[scope]);
    }

    /**
     * The proof of a fork not held yet (a computed successor), from its
     * genesis snapshot: block zero alone. Throws for a snapshot that is not
     * a fork genesis.
     */
    getGenesisProof(genesis: StateSnapshot): BuiltStateProof | undefined {
        if (!genesis.isGenesis)
            throw new Error(
                `StateProofModule - getGenesisProof takes a fork genesis, not snapshot ${genesis.hash}`
            );
        return this.builder.buildIfProven(
            ProofView.fromStart(this.getChannelId(), genesis, genesis),
            ProofScope.Tip
        );
    }

    /** The latest final point (block zero at the fork genesis) with its snapshot and full state. */
    getFinalPoint(forkId: ForkId): HeldPoint | undefined {
        const block = this.store.getFinalBlock(forkId);
        return block && this.store.resolve(block);
    }

    /** The tip: the latest block (block zero at the fork genesis), its snapshot and full state. */
    getTip(forkId: ForkId): HeldPoint | undefined {
        const block = this.store.getTipBlock(forkId);
        return block && this.store.resolve(block);
    }

    /** Whether this node holds a proof of the fork. */
    hasProof(forkId: ForkId): boolean {
        return this.store.hasProof(forkId);
    }

    /** Whether this node keeps anything of the fork until its cleanup boundary: its proof or audit results. */
    holdsFork(forkId: ForkId): boolean {
        return this.hasProof(forkId) || this.store.hasAuditResults(forkId);
    }

    /** The fork's stored genesis snapshot. */
    getGenesis(forkId: ForkId): StateSnapshot | undefined {
        return this.store.getGenesis(forkId);
    }

    /** A stored snapshot by its hash: a fork genesis, a held point's or an audit result's. */
    getSnapshot(hash: Hash): StateSnapshot | undefined {
        return this.store.getSnapshot(hash);
    }

    /** A stored full state by its hash. */
    getFullState(hash: Hash): Bytes | undefined {
        return this.store.getState(hash);
    }

    /** A state a reduction of `forkId` may select: the proof's final point or a tail point, or a kept audit result. */
    getReductionState(
        forkId: ForkId,
        snapshotHash: Hash
    ): { snapshot: StateSnapshot; state: Bytes } | undefined {
        const isHeld =
            this.store.isAuditResult(forkId, snapshotHash) ||
            this.store.isHeldPoint(forkId, snapshotHash);
        if (!isHeld) return undefined;
        const snapshot = this.store.getStoredSnapshot(snapshotHash);
        const state = this.getFullState(snapshot.stateMachineStateHash);
        if (state === undefined)
            throw new Error(
                `StateProofModule - the full state of held point ${snapshotHash} of fork ${forkId} is not held`
            );
        return { snapshot, state };
    }

    // ====================================
    // RETAINED BLOCKS
    // ====================================

    /** [OVERLOAD 1] A retained block by hash */
    getBlock(blockHash: Hash): Block | undefined;

    /** [OVERLOAD 2] A retained block by coordinates */
    getBlock(forkId: ForkId, height: BlockHeight): Block | undefined;

    getBlock(
        hashOrForkId: Hash | ForkId,
        height?: BlockHeight
    ): Block | undefined {
        return height === undefined
            ? this.store.getBlock(hashOrForkId as Hash)
            : this.store.getBlockAt(hashOrForkId as ForkId, height);
    }

    /** Where `block` stands against the retained history of its fork. */
    locateBlock(block: Block): BlockPosition {
        const held = this.getBlock(block.forkId, block.height);
        if (held)
            return held.hash === block.hash
                ? BlockPosition.Retained
                : BlockPosition.Conflicting;
        return block.height < this.getNextBlockHeight(block.forkId)
            ? BlockPosition.Pruned
            : BlockPosition.Ahead;
    }

    /** The height after the tip; 0 for a fork not held. */
    getNextBlockHeight(forkId: ForkId): BlockHeight {
        return this.store.getNextBlockHeight(forkId);
    }

    /**
     * The retained block below `coordinates` (block zero below block one)
     * and the snapshot it commits to, when held. Neither when that block is
     * pruned.
     */
    getPrevious(coordinates: BlockCoordinates): {
        block?: Block;
        snapshot?: StateSnapshot;
    } {
        const block = this.store.getBlockAt(
            coordinates.forkId,
            coordinates.height - 1
        );
        return {
            block,
            snapshot: block && this.store.getSnapshot(block.stateSnapshotHash)
        };
    }

    /**
     * The retained block `child` extends (`child.previousBlockHash`; block
     * zero at the fork genesis) as a replay predecessor: with the snapshot
     * it results in and that snapshot's full state. Undefined when the block
     * is pruned or its snapshot or full state is not held.
     */
    getReplayPredecessor(child: Block): HeldPoint | undefined {
        const block = this.store.getBlock(child.previousBlockHash);
        return block && this.store.findPoint(block);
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
        return this.store.getParticipantsUnion(
            coordinates,
            resultingStateSnapshotHash
        );
    }

    /**
     * The blocks the fork's proof holds, ascending by height, each with
     * every signature retained (no trimming). Empty for a fork not held.
     */
    getSignedBlocks(forkId: ForkId): Block[] {
        const view = this.store.loadView(forkId);
        return view
            ? [...view.blocks.values()].sort((a, b) => a.height - b.height)
            : [];
    }

    /**
     * Whether the fork's last milestone (its first block, the final block
     * or the start's, and the executed tail) holds the chain's block bound:
     * the fork takes no further block, except in a sync's dry run, which
     * checks its whole tail (`append`). False for a fork not held.
     */
    isAtMilestoneBound(forkId: ForkId): boolean {
        const growth = this.maintained.get(forkId)?.growth;
        return (
            growth !== undefined &&
            1 + growth.tailBlocks >= this.limits.maxMilestoneBlocks
        );
    }

    /**
     * Whether the fork's proof through the tip is provable: `getProof`
     * returns a proof.
     */
    isProvable(forkId: ForkId): boolean {
        return this.maintained.get(forkId)?.[ProofScope.Tip] !== undefined;
    }

    /**
     * Whether the fork's proof is fixed for the dispute game: this node
     * disputes the fork or signed a merged dispute of it (set under the
     * validation mutex). No appends, signature merges, finality or
     * compaction; a newer anchor still prunes it (`reRoot`).
     */
    isFrozen(forkId: ForkId): boolean {
        return this.store.isFrozen(forkId);
    }

    // ====================================
    // RECEIVED PROOFS
    // ====================================

    /**
     * Why a received proof is refused before any verification: a milestone,
     * the last included, above the chain's block bound (judged first), a
     * whole proof above the sync's byte limit, or a block above the block
     * limit. Undefined when it is within all of them.
     */
    findAdmissionViolation(
        stateProof: StateProofStruct
    ): AdmissionViolation | undefined {
        return this.incoming.findAdmissionViolation(stateProof);
    }

    /**
     * The first milestone, the last included, above the chain's block
     * bound, without the sync's byte limit. Undefined when there is none.
     */
    findMilestoneAboveBound(
        stateProof: StateProofStruct
    ): AdmissionViolation | undefined {
        return this.incoming.findMilestoneAboveBound(stateProof);
    }

    /**
     * Why an encoded block, or a sync answer's encoded start snapshot, is
     * refused for its size alone (`IncomingProofs.findSizeViolation`).
     */
    findSizeViolation(encoded: Bytes): AdmissionViolation | undefined {
        return this.incoming.findSizeViolation(encoded);
    }

    /**
     * The different blocks a received proof holds at one height of one fork,
     * a group per such height (`IncomingProofs.findConflictingBlocks`).
     */
    findConflictingBlocks(stateProof: StateProofStruct): Block[][] {
        return this.incoming.findConflictingBlocks(stateProof);
    }

    /**
     * The blocks of a received proof a sync judges as one incoming history
     * (`IncomingProofs.getIncomingBlocks`): the walk-verified blocks and the
     * unfinalized tail, ascending by height.
     */
    getIncomingBlocks(
        stateProof: StateProofStruct,
        walk: ProofWalk,
        tail: Block[]
    ): Block[] {
        return this.incoming.getIncomingBlocks(stateProof, walk, tail);
    }

    /**
     * The runs of `blocks` (one fork's, ascending by height) that start at a
     * block differing from the block this node retains at its height, each
     * linked upward, ascending; empty when every block both hold is the
     * same.
     */
    findConflictingRuns(forkId: ForkId, blocks: Block[]): Block[][] {
        return this.incoming.findRetainedConflicts(forkId, blocks);
    }

    // ====================================
    // DETACHED PROOFS
    // ====================================

    /**
     * An empty detached module: the same proof over fresh in-memory stores,
     * never frozen and with no growth trigger. A sync starts it with
     * `installFork` and dry-runs its tail on it (the block pipeline with
     * this module as the entry's proof).
     */
    detached(): StateProofModule {
        return new StateProofModule(
            this.store.createDetachedStores(),
            this.limits,
            DETACHED_TRIGGERS,
            this.getChannelId
        );
    }

    /**
     * A detached deep copy of a held fork (`detached`): its proof, blocks,
     * snapshots (genesis included) and retained full states. What changes
     * in the copy never reaches this module. Throws for a fork not held.
     */
    copy(forkId: ForkId): StateProofModule {
        const copy = this.detached();
        this.store.copyFork(forkId, copy.store);
        copy.maintain(copy.store.loadView(forkId)!);
        return copy;
    }

    /**
     * Makes this detached module record the blocks a sync's dry run commits
     * into it (`recordAccepted`): the sync's merge applies their live
     * effects once they are canonical. Such a module also grows past the
     * milestone bound, which limits only what the merge takes
     * (`getProgressWithinBound`). Other detached runs (a dispute replay)
     * record nothing and stay within the bound.
     */
    startRecordingAccepted(): void {
        this.acceptedBlocks ??= [];
    }

    /** Whether this module records the blocks committed into it (`startRecordingAccepted`). */
    isRecordingAccepted(): boolean {
        return this.acceptedBlocks !== undefined;
    }

    /**
     * Records a block a sync's dry run committed into this detached module,
     * with what its commit derived from the held snapshots. Only while
     * recording (`isRecordingAccepted`).
     */
    recordAccepted(accepted: AcceptedBlock): void {
        if (!this.acceptedBlocks)
            throw new Error(
                "StateProofModule - a block was recorded by a module that does not record accepted blocks"
            );
        this.acceptedBlocks.push(accepted);
    }

    /**
     * What a sync's merge can take of this dry-run proof: a copy of it from
     * before the first block its full last milestone had no slot for, with
     * the accepted blocks and outbound message blocks up to there; this
     * module when no block passed the bound.
     */
    getProgressWithinBound(): StateProofModule {
        return this.progressAtBound ?? this;
    }

    /** The dry-run commits `recordAccepted` recorded, in order. */
    getAcceptedBlocks(): readonly AcceptedBlock[] {
        return this.acceptedBlocks ?? [];
    }

    /**
     * Brings a detached proof of `forkId` into this module after its dry run
     * passed. The caller holds the validation mutex, so the check sees every
     * block accepted since the dry run started.
     * - `Frozen`: the fork is frozen here; nothing is taken.
     * - `Conflict`: this module retains another block at the height of a
     *   detached block: nothing is taken, whichever proof is longer. Each
     *   detached run from such a height and a copy of the retained proof
     *   are the caller's evidence.
     * - `Install`: the detached tip is further than this module's tip of
     *   the fork (`isHigher`) and its final point is not behind
     *   this module's, or the fork is not held. Nothing changes here: the
     *   tip moves, so the VM, the active fork and the status move with it.
     *   The caller installs `detached.toInstall(forkId)` through the state
     *   lifecycle (`StateApplicationService.installLatestState`); its
     *   `installFork` replaces the fork's proof
     *   with the detached one, which then follows this proof's start (a
     *   newer chain anchor) and keeps its admitted signatures.
     * - `Merged`: the retained blocks take the detached signatures
     *   (`mergeSignatures` rules) and the proof settles (an advance of its
     *   final point is reported). A further final point held here stays:
     *   finality only grows with the signatures. The detached outbound
     *   message blocks are the caller's (`keepOutboundMessageBlocks`).
     */
    merge(detached: StateProofModule, forkId: ForkId): MergeResult {
        if (this.isFrozen(forkId)) return { outcome: MergeOutcome.Frozen };
        const detachedBlocks = detached.getSignedBlocks(forkId);
        const conflictingRuns = this.findConflictingRuns(
            forkId,
            detachedBlocks
        );
        if (conflictingRuns.length > 0)
            return {
                outcome: MergeOutcome.Conflict,
                conflictingRuns,
                retained: this.copy(forkId)
            };
        const own = this.store.loadView(forkId);
        if (!own || this.isFurtherThan(detached, own))
            return { outcome: MergeOutcome.Install };
        this.settleForks(this.incoming.mergeBlocks(detachedBlocks));
        return { outcome: MergeOutcome.Merged };
    }

    /**
     * Whether `install` still replaces the fork's held proof: a detached
     * proof (`toInstall`) is checked against the proof held now as `merge`
     * checks it, with the newer anchor and the signatures the held proof
     * took since. Changes nothing. Any other install, and a fork not held,
     * is installable.
     */
    isInstallable(install: ForkInstall): boolean {
        const synced = install.synced;
        if (!synced || !("detached" in synced)) return true;
        const own = this.store.loadView(install.genesis.forkID);
        return !own || this.isFurtherThan(synced.detached, own);
    }

    /**
     * The install of this module's proof of `forkId` as a whole (`merge`):
     * the fork genesis and the tip's full state. Throws for a fork not
     * held.
     */
    toInstall(forkId: ForkId): ForkInstall {
        const genesis = this.getGenesis(forkId);
        const tip = this.getTip(forkId);
        if (!genesis || !tip)
            throw new Error(`StateProofModule - no proof for fork ${forkId}`);
        return { genesis, finalState: tip.state, synced: { detached: this } };
    }

    // ====================================
    // CHANGES
    // ====================================

    /**
     * Starts a fork's proof: at its genesis, from a verified sync with no
     * block above its final block (the replay appends the tail; until it
     * appends the final milestone's required signers, the proof is not
     * provable), or as a copy of a detached proof (`toInstall`,
     * `installDetached`; its outbound message blocks are the caller's). A
     * previous proof of the fork is replaced, its audit results kept, and
     * an advance of its final point is reported; the first proof of a fork
     * reports its final point once when it is above the fork genesis. Replacing a frozen proof is an internal failure: it is
     * refused before the previous proof is released. The caller checks a
     * detached proof right before (`isInstallable`).
     */
    installFork(install: ForkInstall): void {
        const forkId = install.genesis.forkID;
        const previous = this.store.loadView(forkId);
        // a frozen proof is the fork's fixed view for the dispute game
        if (previous && this.isFrozen(forkId))
            throw new Error(
                `StateProofModule - fork ${forkId} is frozen: it is not reinstalled`
            );
        // the previous proof goes first: the new one may hold other blocks
        // at its heights
        if (previous) this.store.releaseProof(forkId);
        const { synced } = install;
        this.settleReporting(
            synced && "detached" in synced
                ? this.installDetached(synced.detached, forkId, previous)
                : this.incoming.install({ ...install, synced }),
            previous ? previous.getHeight(previous.getFinalHash()) : 0
        );
    }

    /**
     * Appends a committed block at the tip with its snapshot and full state
     * (its consumed inbound run is stored). A block on a frozen fork or at
     * the milestone bound is an internal failure: block work checks both
     * under the validation mutex. A sync's dry run keeps its progress before
     * its first block past the bound (`getProgressWithinBound`).
     */
    append(block: Block, snapshot: StateSnapshot, state: Bytes): void {
        if (this.isFrozen(block.forkId))
            throw new Error(
                `StateProofModule - block ${block.height} of fork ${block.forkId} appended to a frozen proof`
            );
        const view = this.store.loadView(block.forkId);
        if (!view)
            throw new Error(
                `StateProofModule - no proof for fork ${block.forkId}`
            );
        const tipHash = view.getTipHash();
        if (
            block.height !== view.getHeight(tipHash) + 1 ||
            block.previousBlockHash !== tipHash
        )
            throw new Error(
                `StateProofModule - block ${block.height} of fork ${block.forkId} does not extend the tip of fork ${view.forkId}`
            );
        if (this.isAtMilestoneBound(block.forkId)) {
            if (!this.isRecordingAccepted())
                throw new Error(
                    `StateProofModule - block ${block.height} of fork ${block.forkId} would take the last milestone above the chain's block bound`
                );
            this.progressAtBound ??= this.copyDryRun(block.forkId);
        }
        const previousFinalHeight = view.getHeight(view.getFinalHash());
        this.store.storeAppended(block, snapshot, state);
        view.append(this.store.getBlock(block.hash)!, snapshot);
        this.settleReporting(view, previousFinalHeight);
    }

    /**
     * Merges late signatures into a retained block. Only signers of the
     * block's participant union (previous and resulting participants, from
     * the held snapshots) or of the required set of a hop whose run holds
     * the block are kept. Signatures are discarded while the fork is
     * frozen; an on-chain timestamp is kept. An advance of the final point
     * is reported. Whether the stored block took a signature it did not
     * hold.
     */
    mergeSignatures(block: Block): boolean {
        const changed = this.incoming.mergeBlocks([block]);
        this.settleForks(changed);
        return changed.length > 0;
    }

    /** Merges the signatures of a verified received proof into the blocks this proof retains. */
    mergeProof(stateProof: StateProofStruct): void {
        this.settleForks(this.incoming.mergeProof(stateProof));
    }

    /**
     * Keeps an outbound message block a committed block produced: Storage
     * keeps the canonical module's; a detached module keeps its own until
     * `merge`.
     */
    storeOutboundMessageBlock(messageBlock: MessageBlockStruct): void {
        this.store.storeOutboundMessageBlock(messageBlock);
    }

    /** Stores the outbound message blocks a detached module kept. */
    keepOutboundMessageBlocks(detached: StateProofModule): void {
        for (const messageBlock of detached.store.getOutboundMessageBlocks())
            this.store.storeOutboundMessageBlock(messageBlock);
    }

    /** Records a retained block's on-chain timestamp (posted calldata); kept also while frozen. */
    setOnChainTimestamp(blockHash: Hash, timestamp: Timestamp): void {
        this.store.setOnChainTimestamp(blockHash, timestamp);
    }

    /**
     * Re-roots the fork's proof at a newer on-chain anchor and prunes what is
     * at or below it. Ignored for a fork not held, a genesis, the start and
     * an anchor below it; Ahead above the tip. Conflict (nothing written)
     * for another snapshot at the start's height or at a retained block's
     * height, or when the proof no longer verifies from the anchor. A
     * frozen proof takes the anchor too, pruned but not compacted. An
     * adopted anchor runs the growth triggers and reports an advance of the
     * final point once; a re-root without an advance reports nothing.
     */
    reRoot(anchor: StateSnapshot): ReRootOutcome {
        const forkId = anchor.forkID;
        const previousFinal = this.store.getFinalBlock(forkId);
        const outcome = this.adoptAnchor(anchor);
        if (outcome !== ReRootOutcome.Adopted) return outcome;
        this.recheckGrowth(forkId);
        // an adopted anchor re-rooted a held fork: its final block existed
        this.reportFinalityAdvance(
            this.store.loadView(forkId)!,
            previousFinal!.height
        );
        return outcome;
    }

    /**
     * Requests the fork's dispute when its last milestone is held full at
     * the chain's block bound (`isAtMilestoneBound`); the leave service
     * ignores a repeat while its forced exit is live. A fork not held,
     * below the bound, or frozen, asks nothing.
     */
    requestBoundDispute(forkId: ForkId): void {
        if (this.isAtMilestoneBound(forkId) && !this.isFrozen(forkId))
            this.triggers.forceExit(forkId);
    }

    /**
     * Runs the growth triggers on the fork's held proof again
     * (`checkGrowth`: the post or early dispute at the byte threshold, the
     * dispute at the milestone bound): after a status change that lets this
     * node post or dispute what the last change could not. A fork not held
     * or frozen asks nothing.
     */
    recheckGrowth(forkId: ForkId): void {
        const view = this.store.loadView(forkId);
        if (view && !this.isFrozen(forkId)) this.checkGrowth(view);
    }

    /**
     * Keeps an audited dispute's latest state, which a reduction of the fork
     * may select, apart from the active proof until the fork is deleted.
     */
    keepReductionState(snapshot: StateSnapshot, state: Bytes): void {
        this.store.keepAuditResult(snapshot, state);
    }

    /**
     * Deletes a fork's proof with every block, snapshot and state it kept,
     * and its audit results: at the on-chain cleanup boundary of an old
     * fork.
     */
    deleteFork(forkId: ForkId): void {
        this.maintained.delete(forkId);
        this.store.deleteFork(forkId);
    }

    // ====================================
    // PRIVATE
    // ====================================

    /** A copy of this dry-run proof with its accepted and outbound message blocks. */
    private copyDryRun(forkId: ForkId): StateProofModule {
        const copy = this.copy(forkId);
        copy.keepOutboundMessageBlocks(this);
        copy.acceptedBlocks = [...this.getAcceptedBlocks()];
        return copy;
    }

    /**
     * `reconcile`, then the growth triggers, after any change. A frozen
     * proof runs no trigger.
     */
    private settle(view: ProofView): void {
        this.reconcile(view);
        if (!this.isFrozen(view.forkId)) this.checkGrowth(view);
    }

    /**
     * Finality, compaction and pruning, then writes the proof back. A
     * frozen proof is written as it is.
     */
    private reconcile(view: ProofView): void {
        if (!this.isFrozen(view.forkId)) this.finality.compact(view);
        this.write(view);
    }

    /**
     * `settle`, then the finality trigger when the fork's final point is
     * above `previousFinalHeight`: once per change, however many points it
     * passed.
     */
    private settleReporting(
        view: ProofView,
        previousFinalHeight: BlockHeight
    ): void {
        this.settle(view);
        this.reportFinalityAdvance(view, previousFinalHeight);
    }

    /** The finality trigger, once, when the fork's final point is above `previousFinalHeight`. */
    private reportFinalityAdvance(
        view: ProofView,
        previousFinalHeight: BlockHeight
    ): void {
        if (view.getHeight(view.getFinalHash()) > previousFinalHeight)
            this.triggers.finalityAdvanced(view.forkId);
    }

    /**
     * Whether a detached proof of the fork `own` holds replaces it: its tip
     * is further (`isHigher`), and as the install would hold it
     * (`adoptHeld`: following `own`'s start, a newer chain anchor, and
     * keeping `own`'s admitted signatures) its final point is not behind
     * `own`'s. Judged on a copy: the detached proof does not change.
     */
    private isFurtherThan(detached: StateProofModule, own: ProofView): boolean {
        const forkId = own.forkId;
        const detachedTip = detached.store.getTipBlock(forkId);
        const ownTip = own.blocks.get(own.getTipHash())!;
        const ownFinal = own.blocks.get(own.getFinalHash())!;
        if (!detachedTip || !isHigher(detachedTip, ownTip)) return false;
        // no maintained proofs for the copy: the re-root or the reconcile
        // below builds them
        const replacement = detached.detached();
        detached.store.copyFork(forkId, replacement.store);
        if (replacement.adoptHeld(own) === ReRootOutcome.Conflict) return false;
        replacement.reconcile(replacement.store.loadView(forkId)!);
        const replacementFinal = replacement.store.getFinalBlock(forkId);
        return (
            replacementFinal !== undefined &&
            !isHigher(ownFinal, replacementFinal)
        );
    }

    /**
     * Copies the detached proof of `forkId` into the released stores and
     * makes it the replacement of the
     * released proof (`previous`, `adoptHeld`) as `isInstallable` judged
     * it right before. The copy in memory, for the caller to settle.
     */
    private installDetached(
        detached: StateProofModule,
        forkId: ForkId,
        previous: ProofView | undefined
    ): ProofView {
        detached.store.copyFork(forkId, this.store);
        if (previous && this.adoptHeld(previous) === ReRootOutcome.Conflict)
            throw new Error(
                `StateProofModule - the detached proof of fork ${forkId} no longer follows the start of the held one`
            );
        return this.store.loadView(forkId)!;
    }

    /**
     * Makes this module's proof of the fork `previous` holds its
     * replacement: it follows `previous`'s start (a newer chain anchor,
     * `adoptAnchor`), and each block both hold keeps the signatures
     * `previous` admitted first, taking only eligible missing signatures
     * and the posting time from this proof's copy
     * (`IncomingProofs.keepAdmitted`). Does not reconcile the kept
     * signatures and runs no growth trigger: the install settles the
     * completed replacement once, and `isFurtherThan` reconciles its copy.
     * The re-root's outcome; a conflict changes no signature.
     */
    private adoptHeld(previous: ProofView): ReRootOutcome {
        const outcome = this.adoptAnchor(previous.start);
        if (outcome === ReRootOutcome.Conflict) return outcome;
        this.incoming.keepAdmitted(previous);
        return outcome;
    }

    /**
     * `reRoot` without the growth triggers: the anchor adopted and the
     * proof reconciled (`reconcile`).
     */
    private adoptAnchor(anchor: StateSnapshot): ReRootOutcome {
        const view = this.store.loadView(anchor.forkID);
        if (!view || anchor.isGenesis) return ReRootOutcome.Ignored;
        if (anchor.isLower(view.start)) return ReRootOutcome.Ignored;
        const anchorHeight = anchor.blockHeight;
        // a synced start can be a served point the chain never held
        if (anchorHeight === view.start.blockHeight)
            return anchor.hash === view.start.hash
                ? ReRootOutcome.Ignored
                : ReRootOutcome.Conflict;
        if (anchorHeight > view.getHeight(view.getTipHash()))
            return ReRootOutcome.Ahead;
        const retainedAtHeight = this.store.getBlockAt(
            anchor.forkID,
            anchorHeight
        );
        if (
            retainedAtHeight &&
            retainedAtHeight.stateSnapshotHash !== anchor.hash
        )
            return ReRootOutcome.Conflict;
        if (!this.finality.reRoot(view, anchor, retainedAtHeight?.hash))
            return ReRootOutcome.Conflict;
        this.store.storeSnapshot(anchor);
        this.reconcile(view);
        return ReRootOutcome.Adopted;
    }

    /** Settles each fork a merge changed, from its stored proof, reporting an advance of its final point. */
    private settleForks(forkIds: ForkId[]): void {
        for (const forkId of forkIds) {
            const view = this.store.loadView(forkId)!;
            this.settleReporting(view, view.getHeight(view.getFinalHash()));
        }
    }

    /** Stores the proof and maintains its built proofs and growth. */
    private write(view: ProofView): void {
        this.store.write(view);
        this.maintain(view);
    }

    /** Builds the fork's maintained proofs and growth from `view` as stored. */
    private maintain(view: ProofView): void {
        this.maintained.set(view.forkId, this.builder.buildMaintained(view));
    }

    /**
     * The growth triggers on the tracked growth, at every change. The whole
     * proof at the byte threshold posts the final snapshot when a final
     * point is above the start, so the post advances the anchor and prunes;
     * with none, no post can advance it and the node disputes early. The
     * last milestone full at the chain's block bound disputes as well.
     */
    private checkGrowth(view: ProofView): void {
        const forkId = view.forkId;
        const { growth } = this.maintained.get(forkId)!;
        const isAtByteThreshold =
            growth.proofBytes >= this.limits.snapshotPostProofBytes;
        const canPostAdvance = view.milestones.length > 0;
        if (isAtByteThreshold && canPostAdvance) this.requestPost(forkId);
        if (
            (isAtByteThreshold && !canPostAdvance) ||
            this.isAtMilestoneBound(forkId)
        )
            this.triggers.forceExit(forkId);
    }

    /**
     * The post trigger, detached; its failure is fatal. A request while a
     * post of the fork is in flight shares that post (snapshot update
     * service).
     */
    private requestPost(forkId: ForkId): void {
        const post = this.triggers.postSnapshot(forkId);
        if (post) DetachedPromises.observeFatal(post);
    }
}

/** A detached module requests no post and no exit and reports no finality: its proof is not this node's yet. */
const DETACHED_TRIGGERS: ProofGrowthTriggers = {
    postSnapshot: () => undefined,
    forceExit: () => undefined,
    finalityAdvanced: () => undefined
};
