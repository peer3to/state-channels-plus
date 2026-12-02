import { getHopSigners } from "./hopSigners";
import {
    getGenesisSnapshot,
    isAboveStart,
    readAnchor,
    selectReceivedHops,
    toWalkInput
} from "./proofHelpers";
import {
    filterBlocksForMilestoneThreshold,
    toProvenHistory,
    toStoredProof
} from "./storedTail";
import {
    type BuiltStateProof,
    type FinalHistory,
    type ProofStart,
    ProofTier,
    type ProofTierWalk,
    type StatePoint,
    type StateProofEvidence,
    type UnsafeReplay
} from "./types";
import { Block, BlockCoordinates, StateProof, StateSnapshot } from "@/models";
import type EventSyncService from "@/stateManager/eventSync/EventSyncService";
import type Storage from "@/storage";
import type { BlockPredecessor } from "@/storage/QueueStorage";

import type {
    ProofHead,
    ProvenHistory,
    StoredProof,
    StoredProofHop
} from "@/types/disputes";
import {
    Address,
    BlockHeight,
    BlockOrSnapshot,
    Bytes,
    ChannelId,
    ForkId,
    Hash,
    Signature,
    Timestamp
} from "@/types/types";
import { difference, Logger } from "@/utils";
import { errorMessage } from "@/utils/errorMessage";
import type { LocalDiamondContract } from "@/utils/localDiamond";
import { LoggerUtils } from "@/utils/LoggerUtils";
import { StateChannelManagerInterface } from "@typechain-types";
import type {
    ProofWalkInputStruct,
    ProofWalkResultStructOutput
} from "@typechain-types/contracts/V1/StateChannelManagerInterface";
import {
    BlockConfirmationStruct,
    StateSnapshotStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import {
    MilestoneProofStruct,
    StateProofStruct
} from "@typechain-types/contracts/V1/types/ProofTypes";

// a walk this long without a final point makes the proof grow with the fork
const UNPROVEN_RUN_WARNING_LENGTH = 32;

/** The hash of a tail block. */
type TailBlockHash = Hash;

/** A stored proof as its readers use it, decoded once. */
type StoredProofView = {
    /** the stored proof it was decoded from */
    stored: StoredProof;
    latest: StateSnapshot;
    finalized: StateSnapshot;
    finalizedHash: Hash;
    /** the height of the next block: 0 at the genesis */
    nextHeight: BlockHeight;
    /** the height of the first tail block; that of the next block without a tail */
    tailStart: BlockHeight;
    /** the first height above the final point */
    firstOpenHeight: BlockHeight;
};

/**
 * StateProofModule owns the one state proof this node keeps, for its active
 * fork: it advances, re-roots and resets it, and builds every proof this node
 * gives out from it. It also holds the executed tail above the final point
 * and the state at its head. No other module writes a hop, the final point,
 * a tail block or the head. The executed blocks of the active fork are held
 * here only; a block only a dispute audit replayed is in `storage.blocks`.
 */
class StateProofModule {
    // every async write of the stored proof runs here in order; readers
    // wait for the writes queued before them
    private storedProofWrites: Promise<void> = Promise.resolve();
    // the queued advance that has not started yet: a later request joins it
    private queuedAdvance?: { forkId: ForkId; done: Promise<void> };
    // the stored proof last read, decoded; a write replaces the stored proof
    private view?: StoredProofView;
    // decoded blocks of the stored proof; they are handed out as copies only
    private readonly decodedBlocks = new WeakMap<
        BlockConfirmationStruct,
        Block
    >();
    // hashes of the stored proof's snapshots
    private readonly snapshotHashes = new WeakMap<StateSnapshotStruct, Hash>();
    // the on-chain timestamps of posted tail blocks: dropped with their block
    private readonly onChainTimestamps = new Map<TailBlockHash, Timestamp>();
    // forks already reported by `warnUnprovenRun`: one warning per fork
    private unprovenRunForkIds = new Set<ForkId>();

    constructor(
        private storage: Storage,
        private eventSyncService: EventSyncService,
        private logger: Logger,
        /** the channel is set after construction, so it is read on use */
        private readonly getChannelId: () => ChannelId,
        /** the fork this node executes: only its stored proof advances */
        private readonly getActiveForkId: () => ForkId,
        private readonly localDiamondContract: LocalDiamondContract,
        private readonly stateChannelManagerContract: StateChannelManagerInterface,
        private readonly unsafeReplay: UnsafeReplay
    ) {
        this.logger = logger.child({ component: "StateProofModule" });
    }

    /**
     * The proof of `forkId` through `blockHeight` (default: the head when the
     * stored proof is read) from the stored proof: its
     * hops in order while they fit below `blockHeight`, then the unfinalized
     * tail from the stored proof. The tail extends
     * the last hop, or starts at the local diamond's anchor block (block 0 at
     * the genesis). Hops wholly below that anchor are left out: the walk
     * skips them. `blockHeight` -1 is the empty proof (the genesis).
     * `finalizedOnly` drops the tail (a snapshot update proves the final point only).
     * Missing or unlinked tail blocks throw: an incomplete proof is never
     * returned.
     */
    public async buildStateProof(
        forkId: ForkId,
        blockHeight?: BlockHeight,
        options?: { finalizedOnly?: boolean }
    ): Promise<BuiltStateProof> {
        const built = await this.tryBuildStateProof(
            forkId,
            blockHeight,
            options
        );
        if (built) return built;
        if (!this.storage.storedProofs.get(forkId))
            throw new Error(
                `Cannot build a state proof for fork ${forkId} at height ${blockHeight ?? "latest"}: no stored proof`
            );
        if (this.isReplayPending(forkId))
            throw new Error(
                `Cannot build a state proof for fork ${forkId} at height ${blockHeight ?? "latest"}: the run that proves its final point is not replayed to its end`
            );
        throw await this.belowAnchorError(
            forkId,
            blockHeight ?? this.nextHeight(forkId) - 1
        );
    }

    /**
     * `buildStateProof`, but undefined when its height is below the anchor
     * (this view is behind the chain) or no proof is stored. Also undefined,
     * instead of throwing, when a block of the run at its height is not held
     * (pruned), with `heldTailOnly` or while the replay of a synced run is
     * not finished: that run proves the state only at its end.
     */
    public async tryBuildStateProof(
        forkId: ForkId,
        requestedHeight?: BlockHeight,
        options?: { finalizedOnly?: boolean; heldTailOnly?: boolean }
    ): Promise<BuiltStateProof | undefined> {
        const start = await this.getConstructionStart(forkId);
        const startHeight = this.getStartHeight(start);
        const stored = await this.readStoredProof(forkId);
        if (!stored) return undefined;
        // a write moves the head and prunes: all is read in this one step
        const blockHeight = requestedHeight ?? this.nextHeight(forkId) - 1;
        const encodedStartState =
            this.storage.stateMachineStates.getStateMachineState(
                start.snapshot.stateMachineStateHash
            );
        if (blockHeight === -1)
            return this.completeStateProof(forkId, blockHeight, start, []);
        if (blockHeight < startHeight) return undefined;
        const hops: StoredProofHop[] = this.getHopsFromStart(
            toProvenHistory(stored).hops.filter(
                ({ milestone }) =>
                    this.getLastBlockFromMilestone(milestone)!.height <=
                    blockHeight
            ),
            start
        ).map((hop) => ({
            milestone: {
                blockConfirmations: [...hop.milestone.blockConfirmations]
            },
            snapshot: hop.snapshot
        }));
        if (!options?.finalizedOnly) {
            const last = hops.at(-1)?.milestone;
            const lastBlock = last && this.getLastBlockFromMilestone(last)!;
            const tailStart = lastBlock ? lastBlock.height + 1 : startHeight;
            if (
                (options?.heldTailOnly || this.isReplayPending(forkId)) &&
                !this.isRunHeld(forkId, tailStart, blockHeight)
            )
                return undefined;
            const tail = this.collectLinkedRun(
                forkId,
                tailStart,
                blockHeight,
                lastBlock
            ).map((block) => block.blockConfirmationStruct);
            if (last)
                last.blockConfirmations = [...last.blockConfirmations, ...tail];
            else {
                const milestone = { blockConfirmations: tail };
                hops.push({
                    milestone,
                    snapshot: this.getRequiredMilestoneSnapshot(
                        forkId,
                        milestone,
                        start
                    )
                });
            }
        }
        const built = await this.completeStateProof(
            forkId,
            blockHeight,
            start,
            hops
        );
        const finalizedHash = built.finalizedSnapshot.hash;
        if (finalizedHash === StateSnapshot.from(stored.finalizedSnapshot).hash)
            return {
                ...built,
                encodedFinalizedState: stored.encodedFinalizedState
            };
        return finalizedHash === start.snapshot.hash
            ? { ...built, encodedFinalizedState: encodedStartState }
            : built;
    }

    /**
     * Brings the stored proof of `forkId` up to this node's own final point
     * over its tail. Each new final point is appended,
     * and the result is brought to its minimal form (`tryMinimize`). It is
     * written only when it verifies from its anchor and nothing else wrote
     * its points meanwhile; a block appended meanwhile is kept. Called for
     * the active fork only; never by the dispute audit.
     */
    public advanceStoredProof(forkId: ForkId): Promise<void> {
        if (this.queuedAdvance?.forkId === forkId)
            return this.queuedAdvance.done;
        const done = this.enqueueStoredProofWrite(async () => {
            if (this.queuedAdvance?.done === done)
                this.queuedAdvance = undefined;
            await this.tryAdvanceStoredProof(forkId);
        });
        this.queuedAdvance = { forkId, done };
        return done;
    }

    /**
     * Re-roots the stored proof at a newer anchor of its fork: hops at or
     * below `anchor` are dropped and the rest is kept, in its minimal form,
     * when it verifies from `anchor`. Otherwise the stored proof restarts at
     * `anchor`, when that is its final point or the point of a tail block,
     * and advances over its tail. Any other `anchor` keeps the stored proof.
     */
    public reRootStoredProof(anchor: StateSnapshot): Promise<void> {
        return this.enqueueStoredProofWrite(() =>
            this.tryReRootStoredProof(anchor)
        );
    }

    /**
     * The stored proof of the fork whose genesis is installed: the genesis
     * alone with its state. A stored proof of that fork that holds a block is
     * kept; one that holds none restarts at `genesis`, which can be the same
     * fork opened at another time. Called in the install's synchronous step.
     */
    public resetStoredProof(genesis: StateSnapshot, encodedState: Bytes): void {
        const forkId = genesis.forkID;
        const stored = this.storage.storedProofs.get(forkId);
        if (
            !genesis.isGenesis ||
            (stored && stored.tail.length + stored.hops.length > 0)
        )
            return;
        this.writeStoredProof(
            forkId,
            this.startProof(genesis, encodedState),
            this.toHead(genesis, encodedState)
        );
    }

    /**
     * Appends an executed `block` to the tail, with the `snapshot` and the
     * encoded state after it. Called in the commit's synchronous step. False
     * when nothing is written: no stored proof of its fork, or a block that
     * is not at `nextHeight`, does not link to the head or does not commit
     * to `snapshot` and its state.
     */
    public appendBlock(block: Block, after: StatePoint): boolean {
        const { forkId } = block;
        const view = this.getView(forkId);
        if (
            !view ||
            block.height !== view.nextHeight ||
            !this.isLinkedToHead(block, view) ||
            block.stateSnapshotHash !== after.snapshot.hash ||
            !after.snapshot.commitsToState(after.encodedState)
        ) {
            this.logger.warn("Block not appended to the stored proof", {
                block: LoggerUtils.getBlockMetadata(block),
                nextHeight: view?.nextHeight
            });
            return false;
        }
        this.writeStoredProof(forkId, toProvenHistory(view.stored), {
            tail: [...view.stored.tail, block.blockConfirmationStruct],
            ...this.toHeadPoint(after.snapshot, after.encodedState)
        });
        if (block.onChainTimestamp !== undefined)
            this.setOnChainTimestamp(
                forkId,
                block.hash,
                block.onChainTimestamp
            );
        return true;
    }

    /**
     * Adds admitted `signatures` to the tail block of `forkId` with
     * `blockHash`; an advance can then move the final point. False when that
     * is no tail block (it is past or unknown) or none of them is new.
     */
    public addSignatures(
        forkId: ForkId,
        blockHash: Hash,
        signatures: Iterable<Signature>
    ): boolean {
        const view = this.getView(forkId);
        const index = view ? this.findTailIndex(view, blockHash) : -1;
        if (!view || index === -1) return false;
        const block = this.copyOf(this.decode(view.stored.tail[index]));
        const heldCount = block.confirmationSignatures.size;
        block.expandSignatures([...signatures]);
        if (
            block.height < view.firstOpenHeight ||
            block.confirmationSignatures.size === heldCount
        )
            return false;
        const tail = [...view.stored.tail];
        tail[index] = block.blockConfirmationStruct;
        this.storage.storedProofs.set(forkId, { ...view.stored, tail });
        return true;
    }

    /**
     * Records when the block with `blockHash` was posted on chain: a tail
     * block of `forkId`, else one a dispute audit replayed. False when it is
     * neither.
     */
    public setOnChainTimestamp(
        forkId: ForkId,
        blockHash: Hash,
        timestamp: Timestamp
    ): boolean {
        const view = this.getView(forkId);
        const isTailBlock =
            !!view && this.findTailIndex(view, blockHash) !== -1;
        if (isTailBlock) this.onChainTimestamps.set(blockHash, timestamp);
        return (
            this.storage.blocks.setOnChainTimestamp(blockHash, timestamp) ||
            isTailBlock
        );
    }

    /**
     * The executed head of `forkId`: the snapshot there, its block (none at
     * the genesis) and its state. Undefined without a stored proof of it.
     */
    public latest(
        forkId: ForkId
    ): (StatePoint & { block?: Block }) | undefined {
        const view = this.getView(forkId);
        return (
            view && {
                snapshot: view.latest,
                block: this.executedBlock(forkId, view.nextHeight - 1),
                encodedState: view.stored.encodedLatestState
            }
        );
    }

    /** The height of the next block of `forkId`: 0 at its genesis, and without a stored proof of it. */
    public nextHeight(forkId: ForkId): BlockHeight {
        return this.getView(forkId)?.nextHeight ?? 0;
    }

    /** The block of the stored tail of `forkId`, above its final point, at a height or with a hash. */
    public tailBlock(
        forkId: ForkId,
        at: BlockHeight | Hash
    ): Block | undefined {
        const view = this.getView(forkId);
        const block = this.executedBlock(forkId, at);
        return view && block && block.height >= view.firstOpenHeight
            ? block
            : undefined;
    }

    /**
     * The block of `forkId` the stored proof holds at a height or with a
     * hash: a tail block, else one of a run its hops prove.
     */
    public executedBlock(
        forkId: ForkId,
        at: BlockHeight | Hash
    ): Block | undefined {
        const view = this.getView(forkId);
        const block = view && this.findBlock(view, at);
        // a run can end above the head: those blocks are not executed yet
        if (!view || !block || block.height >= view.nextHeight)
            return undefined;
        const copy = this.copyOf(block);
        copy.onChainTimestamp =
            this.onChainTimestamps.get(block.hash) ??
            // the final block left the tail: the calldata mirror still has it
            (block.height < view.firstOpenHeight
                ? this.storage.blockCalldata.getMatchingBlockCalldata(block)
                      ?.onChainTimestamp
                : undefined);
        return copy;
    }

    /** `executedBlock`, else the block a dispute audit replayed there. */
    public heldBlock(
        forkId: ForkId,
        at: BlockHeight | Hash
    ): Block | undefined {
        return (
            this.executedBlock(forkId, at) ??
            (typeof at === "number"
                ? this.storage.blocks.getBlock(forkId, at)
                : this.storage.blocks.getBlock(at))
        );
    }

    /**
     * The snapshot after the block at `coordinates` (below height 0: the
     * fork genesis): of the stored proof's head or final point, else that of
     * the block held there.
     */
    public snapshotAt(
        coordinates: BlockCoordinates
    ): StateSnapshot | undefined {
        const { forkId, height } = coordinates;
        if (height < 0)
            return this.storage.stateSnapshots.getGenesisSnapshotByForkId(
                forkId
            );
        const view = this.getView(forkId);
        if (view && height === view.nextHeight - 1) return view.latest;
        if (view && height === view.firstOpenHeight - 1) return view.finalized;
        const block = this.heldBlock(forkId, height);
        return (
            block &&
            this.storage.stateSnapshots.getStateSnapshotByHash(
                block.stateSnapshotHash
            )
        );
    }

    /**
     * The block below `coordinates` (none at height 0) and the snapshot it
     * results in (the fork genesis at height 0).
     */
    public previous(coordinates: BlockCoordinates): {
        block?: Block;
        snapshot?: StateSnapshot;
    } {
        const { forkId, height } = coordinates;
        return {
            block: height > 0 ? this.heldBlock(forkId, height - 1) : undefined,
            snapshot: this.snapshotAt({ forkId, height: height - 1 })
        };
    }

    /** The block below `coordinates` (when held), else at height 0 the fork genesis. */
    public getPreviousBlockOrSnapshot(
        coordinates: BlockCoordinates
    ): BlockOrSnapshot {
        const { block, snapshot } = this.previous(coordinates);
        return coordinates.height > 0 ? { block } : { stateSnapshot: snapshot };
    }

    /**
     * The timestamp `participantAddress`'s turn at `coordinates` counts from:
     * that of the block below, else of the fork genesis at height 0.
     * Undefined when the block below is not held (pruned).
     */
    public getPreviousRelevantTimestamp(
        coordinates: BlockCoordinates,
        participantAddress: Address
    ): Timestamp | undefined {
        const previousBlockOrSnapshot =
            this.getPreviousBlockOrSnapshot(coordinates);

        if (previousBlockOrSnapshot.block) {
            return previousBlockOrSnapshot.block.getRelevantTimestamp(
                participantAddress
            );
        }

        return previousBlockOrSnapshot.stateSnapshot?.timestamp;
    }

    /**
     * `block` (none: the fork genesis) as a replay predecessor: with the
     * snapshot it results in and that snapshot's state, when both are held.
     */
    public getPredecessor(
        forkId: ForkId,
        block?: Block
    ): BlockPredecessor | undefined {
        const snapshot = block
            ? this.storage.stateSnapshots.getStateSnapshotByHash(
                  block.stateSnapshotHash
              )
            : this.storage.stateSnapshots.getGenesisSnapshotByForkId(forkId);
        const state =
            snapshot &&
            this.storage.stateMachineStates.getStateMachineState(
                snapshot.stateMachineStateHash
            );
        if (!snapshot || state === undefined) return undefined;
        return { block, snapshot, state };
    }

    /** The predecessor `block` names, its snapshot and state (`getPredecessor`). */
    public getPredecessorOf(block: Block): BlockPredecessor | undefined {
        const { forkId, height, previousBlockHash } = block;
        if (height === 0) return this.getPredecessor(forkId);
        const previousBlock = this.heldBlock(forkId, previousBlockHash);
        return previousBlock && this.getPredecessor(forkId, previousBlock);
    }

    /**
     * The participants before and after the block at `coordinates`; the
     * resulting snapshot is that of `resultingStateSnapshotHash` when given,
     * else that of the block held there. The block below the final block can
     * be gone: the signers of the hop that proves the final point include
     * its participants.
     */
    public getParticipantsUnion(
        coordinates: BlockCoordinates,
        resultingStateSnapshotHash?: Hash
    ): Address[] {
        const { forkId, height } = coordinates;
        const previous = this.previous(coordinates).snapshot;
        const union = this.storage.getParticipantsUnionFromSnapshots(
            previous,
            resultingStateSnapshotHash
                ? this.storage.stateSnapshots.getStateSnapshotByHash(
                      resultingStateSnapshotHash
                  )
                : this.snapshotAt(coordinates)
        );
        const view = this.getView(forkId);
        if (previous || !view || height !== view.firstOpenHeight - 1)
            return union;
        return [...new Set([...union, ...view.stored.lastRunSigners])];
    }

    /** The executed blocks of `forkId` the stored proof holds, from its head down. */
    public executedBlocksDown(forkId: ForkId): Block[] {
        const view = this.getView(forkId);
        if (!view) return [];
        const { tail, hops } = view.stored;
        const heights = new Set<BlockHeight>(
            [
                ...tail,
                ...hops.flatMap(({ milestone }) => milestone.blockConfirmations)
            ].map((confirmation) => this.decode(confirmation).height)
        );
        return [...heights]
            .sort((a, b) => b - a)
            .flatMap((height) => this.executedBlock(forkId, height) ?? []);
    }

    /**
     * Whether `snapshot` is a point this node holds or is already past: held
     * by hash, below the final point of its own fork (a block held there
     * must result in it), or on another fork whose genesis is held.
     */
    public knowsPoint(snapshot: StateSnapshot): boolean {
        if (this.storage.stateSnapshots.getStateSnapshotByHash(snapshot.hash))
            return true;
        const { forkID, blockHeight } = snapshot;
        const view = this.getView(forkID);
        if (!view)
            return !!this.storage.stateSnapshots.getGenesisSnapshotByForkId(
                forkID
            );
        return (
            !snapshot.isGenesis &&
            blockHeight < view.firstOpenHeight - 1 &&
            !this.executedBlock(forkID, blockHeight)
        );
    }

    /**
     * Holds again the snapshot and state after every tail block of `forkId`,
     * replayed from its final point. They are a cache of what the stored
     * proof determines, lost on a restart. The caller holds the mutex. False
     * when nothing was replayed: no stored proof, or a tail that does not
     * execute to its own head.
     */
    public async unsafeRebuildTailPoints(forkId: ForkId): Promise<boolean> {
        const view = this.getView(forkId);
        if (!view) return false;
        const points = await this.unsafeReplay(
            {
                snapshot: view.finalized,
                encodedState: view.stored.encodedFinalizedState
            },
            this.getOpenTail(view)
        );
        if (!points) return false;
        for (const { snapshot, encodedState } of points) {
            this.storage.stateSnapshots.storeStateSnapshot(snapshot);
            this.storage.stateMachineStates.storeStateMachineState(
                encodedState,
                { hash: snapshot.stateMachineStateHash }
            );
        }
        return true;
    }

    /**
     * The stored proof a verified sync proof gives, for `write` to store in
     * the install's synchronous step. From this node's own final point it is
     * the stored hops plus the received hops above it, in the minimal form an
     * own advance gives; from an anchor (or the genesis) the received hops
     * alone. `write` stores only a later final point than the one then
     * stored. `isStale` is true when a proof that extends the stored one
     * finds the stored proof changed since: the install then aborts, so it
     * never commits without its proof. `encodedFinalizedState` is the state
     * at the walk's final point. `genesis` is the
     * proof's fork genesis, which the install may store. Undefined, and
     * nothing to install, when the received proof gives no stored proof: its
     * last run cannot be cut (the consumed inbound run is not held), the
     * stored final point moved, or a final point without a hop has no block.
     */
    public async stageSyncedStoredProof(
        stateProof: StateProofStruct,
        evidence: StateProofEvidence,
        walk: ProofTierWalk,
        genesis: StateSnapshot,
        encodedFinalizedState: Bytes
    ): Promise<{ isStale: () => boolean; write: () => void } | undefined> {
        const finalized = walk.finalizedSnapshot;
        if (!finalized.commitsToState(encodedFinalizedState)) return undefined;
        await this.storedProofWrites;
        const forkId = finalized.forkID;
        const isKept = (current: StoredProof | undefined) =>
            !!current && !this.isLaterFinalPoint(finalized, current);
        const read = this.storage.storedProofs.get(forkId);
        // a final point that is not later than the stored one changes nothing
        if (isKept(read))
            return {
                isStale: () => !isKept(this.storage.storedProofs.get(forkId)),
                write: () => {}
            };
        const extendsStored = walk.tier === ProofTier.LocalFinalized;
        if (
            extendsStored &&
            (!read ||
                walk.localFinalized?.hash !==
                    StateSnapshot.from(read.finalizedSnapshot).hash)
        )
            return undefined;
        const held = extendsStored ? toProvenHistory(read!) : undefined;
        const start = held
            ? StateSnapshot.from(held.finalizedSnapshot)
            : (walk.start ?? genesis);
        const received = await this.getReceivedHops(
            stateProof,
            evidence,
            walk,
            start
        );
        if (!received) return undefined;
        const appended: ProvenHistory = {
            anchorSnapshot: held?.anchorSnapshot ?? start.toStruct(),
            hops: [...(held?.hops ?? []), ...received],
            finalizedSnapshot: finalized.toStruct(),
            encodedFinalizedState
        };
        // an extension is brought to its minimal form like an own advance.
        // The plain append is the fallback when that does not verify
        const candidate =
            (extendsStored && (await this.tryMinimize(appended))) || appended;
        // no hop holds the block at this final point: the tail starts with it
        const pointBlock =
            candidate.hops.length > 0 || finalized.isGenesis
                ? []
                : (stateProof.milestones
                      .at(-1)
                      ?.blockConfirmations.slice(
                          walk.replayBlockIndex - 1,
                          walk.replayBlockIndex
                      ) ?? []);
        if (
            candidate.hops.length === 0 &&
            !finalized.isGenesis &&
            (pointBlock.length === 0 ||
                Block.fromBlockConfirmation(pointBlock[0]).stateSnapshotHash !==
                    finalized.hash)
        )
            return undefined;
        // what is executed above this final point stays above it
        const getHeldHead = () =>
            this.getHeadAbove(finalized, forkId, candidate);
        return {
            isStale: () => {
                const current = this.storage.storedProofs.get(forkId);
                if (isKept(current)) return false;
                if (extendsStored && !this.isSamePoints(current, read))
                    return true;
                // executed past this final point, on blocks that skip it
                return (
                    this.nextHeight(forkId) > finalized.blockHeight &&
                    !!current &&
                    !getHeldHead()
                );
            },
            write: () => {
                if (isKept(this.storage.storedProofs.get(forkId))) return;
                // the install of this final point: no executed block above it
                this.writeStoredProof(
                    forkId,
                    candidate,
                    getHeldHead() ?? {
                        ...this.toHead(finalized, encodedFinalizedState),
                        tail: pointBlock
                    }
                );
            }
        };
    }

    /**
     * This peer's proof of its latest final state on `forkId` through
     * `blockHeight` (default: its head) as a walk input, with
     * that final point: the stored proof's hops that fit below `blockHeight`,
     * without the tail (`buildStateProof`). The counters that rest on this
     * peer's own final state submit it.
     */
    public async buildFinalProof(
        forkId: ForkId,
        blockHeight?: BlockHeight
    ): Promise<{
        finalProof: ProofWalkInputStruct;
        finalizedSnapshot: StateSnapshot;
    }> {
        const built = await this.buildStateProof(forkId, blockHeight, {
            finalizedOnly: true
        });
        return this.toFinalProof(forkId, built);
    }

    /**
     * The final points this peer can prove on `forkId` for a dispute
     * counter: the stored proof's hop points above the local diamond's
     * anchor, fewest hops first. The last one is its latest final point.
     * Each is proved by `tryBuildFinalProofAt`.
     */
    public async getProvableFinalPoints(
        forkId: ForkId
    ): Promise<StateSnapshot[]> {
        const start = await this.getConstructionStart(forkId);
        return (await this.getFinalPoints(forkId)).filter((point) =>
            isAboveStart(start, point.blockHeight)
        );
    }

    /** The final points of the stored proof of `forkId`, in hop order. */
    public async getFinalPoints(forkId: ForkId): Promise<StateSnapshot[]> {
        const stored = await this.readStoredProof(forkId);
        return (stored?.hops ?? []).map(({ snapshot }) =>
            StateSnapshot.from(snapshot)
        );
    }

    /**
     * Proves exactly the stored proof's point at `finalHeight`, else, only
     * when the stored proof has no point at that height, that of the first of
     * `getOtherHops` (the hops of other records) that proves one there.
     */
    public async tryProveFinalPoint(
        forkId: ForkId,
        finalHeight: BlockHeight,
        getOtherHops: () => Promise<StoredProofHop[][]>
    ): Promise<ProofWalkInputStruct | undefined> {
        const start = await this.getConstructionStart(forkId);
        if (!isAboveStart(start, finalHeight)) return undefined;
        const stored = await this.readStoredProof(forkId);
        if (stored && this.findHopAt(stored.hops, finalHeight) !== -1)
            return this.tryProveHopPrefix(
                forkId,
                toProvenHistory(stored).hops,
                finalHeight,
                start
            );
        for (const hops of await getOtherHops()) {
            const proof = await this.tryProveHopPrefix(
                forkId,
                hops,
                finalHeight,
                start
            );
            if (proof) return proof;
        }
        return undefined;
    }

    /**
     * The final history of a received `stateProof` that `walk` verified: its
     * threshold hop points above the local diamond's anchor, each proved by
     * the received hops up to it from that anchor (`tryProveHopPrefix`).
     * Nothing is stored.
     */
    public async getReceivedFinalHistory(
        forkId: ForkId,
        stateProof: StateProofStruct,
        evidence: StateProofEvidence,
        walk: ProofTierWalk
    ): Promise<FinalHistory> {
        const hops = selectReceivedHops(
            stateProof,
            evidence,
            walk,
            walk.start ?? getGenesisSnapshot(this.storage, forkId)
        );
        const start = await this.getConstructionStart(forkId);
        const points = hops
            .map(({ snapshot }) => StateSnapshot.from(snapshot))
            .filter((point) => isAboveStart(start, point.blockHeight));
        return {
            conflictPoints: points,
            regressionPoints: points,
            proveAt: (finalHeight) =>
                this.tryProveHopPrefix(forkId, hops, finalHeight, start)
        };
    }

    /**
     * The latest locally finalized state: the stored proof's final point.
     * None when the stored proof holds no hop (its final point is its
     * anchor) or none is stored for `forkId`.
     */
    public async getLocalFinalizedSnapshot(
        forkId: ForkId
    ): Promise<StateSnapshot | undefined> {
        await this.storedProofWrites;
        return this.getHeldLocalFinalizedSnapshot(forkId);
    }

    /**
     * The latest locally finalized state as stored now, without waiting for
     * the queued stored-proof writes (`getLocalFinalizedSnapshot` waits).
     */
    public getHeldLocalFinalizedSnapshot(
        forkId: ForkId
    ): StateSnapshot | undefined {
        const stored = this.storage.storedProofs.get(forkId);
        return stored && stored.hops.length > 0
            ? StateSnapshot.from(stored.finalizedSnapshot)
            : undefined;
    }

    /** The local diamond's anchor of `forkId`, else the fork genesis; one read per operation. */
    public async getConstructionStart(forkId: ForkId): Promise<ProofStart> {
        const anchor = await readAnchor(
            this.localDiamondContract,
            this.channelId,
            forkId
        );
        return {
            canUseOnChainSnapshot: !!anchor,
            snapshot: anchor ?? getGenesisSnapshot(this.storage, forkId)
        };
    }

    /** The resulting snapshot of the milestone's first block. */
    public getSnapshotFromMilestone(
        milestone: MilestoneProofStruct
    ): StateSnapshot | undefined {
        if (milestone.blockConfirmations.length === 0) {
            throw new Error("Cannot get snapshot from empty milestone");
        }
        return this.storage.stateSnapshots.getStateSnapshotByHash(
            Block.fromBlockConfirmation(milestone.blockConfirmations[0])
                .stateSnapshotHash
        );
    }

    public getLastBlockFromMilestone(
        milestone: MilestoneProofStruct
    ): Block | undefined {
        const last = milestone.blockConfirmations.at(-1);
        return last && Block.fromBlockConfirmation(last);
    }

    // PRIVATE

    private async completeStateProof(
        forkId: ForkId,
        blockHeight: BlockHeight,
        start: ProofStart,
        hops: StoredProofHop[]
    ): Promise<BuiltStateProof> {
        const { stateProof, evidence } = this.toProofInput(forkId, hops);
        const walk = await this.walkFromStart(
            forkId,
            stateProof,
            evidence,
            start.snapshot
        );
        if (!walk.valid)
            throw new Error(
                `Built state proof of fork ${forkId} at height ${blockHeight} does not verify from its anchor`
            );
        this.logger.verbose("Constructed state proof", {
            forkId,
            requestedBlockHeight: blockHeight,
            start: LoggerUtils.getSnapshotMetadata(start.snapshot),
            stateProof: LoggerUtils.getStateProofMetadata(
                StateProof.tryFrom(stateProof)!
            )
        });
        return {
            blockHeight,
            stateProof,
            startSnapshot: start.snapshot,
            evidence,
            // an empty proof walks as the genesis; above an anchor its final
            // point is the anchor
            finalizedSnapshot:
                hops.length === 0
                    ? start.snapshot
                    : StateSnapshot.from(walk.finalizedSnapshot)
        };
    }

    /** The stored proof of `forkId` once the writes queued before this read are done. */
    private async readStoredProof(
        forkId: ForkId
    ): Promise<StoredProof | undefined> {
        await this.storedProofWrites;
        return this.storage.storedProofs.get(forkId);
    }

    /** Queues `write` after every queued stored-proof write; a failed write is logged and the stored proof kept. */
    private enqueueStoredProofWrite(write: () => Promise<void>): Promise<void> {
        const next = this.storedProofWrites.then(write).catch((error) =>
            this.logger.warn("Stored proof update failed; it is kept", {
                error: errorMessage(error)
            })
        );
        this.storedProofWrites = next;
        return next;
    }

    private async tryAdvanceStoredProof(forkId: ForkId): Promise<void> {
        if (forkId !== this.getActiveForkId()) return;
        const view = this.getView(forkId);
        if (!view) return;
        const read = view.stored;
        const proven = toProvenHistory(read);
        const milestones = await this.buildThresholdMilestones(
            this.getOpenTail(view),
            view.finalized
        );
        if (milestones.length === 0) return;
        const advanced = await this.tryAppendFinalPoints(
            proven,
            milestones.map((milestone) => ({
                milestone,
                snapshot: this.getSnapshotFromMilestone(milestone)!.toStruct()
            }))
        );
        if (!advanced) return;
        // the fork changed meanwhile: writing would drop the new fork's proof
        if (forkId !== this.getActiveForkId()) return;
        // a sync install or a reset wrote meanwhile: its proof is kept
        const current = this.storage.storedProofs.get(forkId);
        if (!this.isSamePoints(current, read)) return;
        // blocks appended meanwhile stay above the new final point
        const advancedTo = StateSnapshot.from(advanced.finalizedSnapshot);
        const head = this.getHeadAbove(advancedTo, forkId, advanced);
        if (!head) {
            this.logger.warn("Stored proof not advanced: no head above it", {
                forkId,
                finalized: LoggerUtils.getSnapshotMetadata(advancedTo)
            });
            return;
        }
        this.writeStoredProof(forkId, advanced, head);
        this.logger.debug("Stored proof advanced", {
            forkId,
            finalized: LoggerUtils.getSnapshotMetadata(advancedTo),
            hopCount: advanced.hops.length
        });
    }

    /**
     * `proven` with the final points of `newHops` (in order, each proven from
     * the one before), in its minimal form. Undefined when the result does
     * not verify from the anchor or the state at its final point is not held.
     */
    private async tryAppendFinalPoints(
        proven: ProvenHistory,
        newHops: StoredProofHop[]
    ): Promise<ProvenHistory | undefined> {
        const finalized = StateSnapshot.from(newHops.at(-1)!.snapshot);
        const finalizedState =
            this.storage.stateMachineStates.getStateMachineState(
                finalized.stateMachineStateHash
            );
        const advanced =
            finalizedState === undefined
                ? undefined
                : await this.tryProveMinimal({
                      anchorSnapshot: proven.anchorSnapshot,
                      hops: [...proven.hops, ...newHops],
                      finalizedSnapshot: finalized.toStruct(),
                      encodedFinalizedState: finalizedState
                  });
        if (!advanced)
            this.logger.warn("Stored proof not advanced", {
                forkId: finalized.forkID,
                finalized: LoggerUtils.getSnapshotMetadata(finalized),
                isStateHeld: finalizedState !== undefined
            });
        return advanced;
    }

    /**
     * The minimal form of `proof`, else `proof` itself, whichever verifies
     * from its anchor first: one bad drop or cut never stalls a write.
     */
    private async tryProveMinimal(
        proof: ProvenHistory
    ): Promise<ProvenHistory | undefined> {
        const minimal = await this.tryMinimize(proof);
        if (minimal) return minimal;
        return (await this.isProvenFromAnchor(proof)) ? proof : undefined;
    }

    /**
     * `proof` with the fewest hops its runs allow, then each run cut to the
     * shortest prefix that proves its hop. Undefined, and logged, when that
     * does not verify from the anchor.
     */
    private async tryMinimize(
        proof: ProvenHistory
    ): Promise<ProvenHistory | undefined> {
        const anchor = StateSnapshot.from(proof.anchorSnapshot);
        const hops = await this.cutRuns(
            anchor,
            await this.dropCoveredHops(anchor, proof.hops)
        );
        const minimal = { ...proof, hops };
        if (await this.isProvenFromAnchor(minimal)) return minimal;
        this.logger.warn("Stored proof kept uncompacted", {
            forkId: anchor.forkID,
            hopCount: proof.hops.length,
            compactedHopCount: hops.length
        });
        return undefined;
    }

    /** Whether a walk of `proof` from its anchor proves exactly its final point. */
    private async isProvenFromAnchor(proof: ProvenHistory): Promise<boolean> {
        const anchor = StateSnapshot.from(proof.anchorSnapshot);
        const { stateProof, evidence } = this.toProofInput(
            anchor.forkID,
            proof.hops
        );
        // trusted only when the walk itself proves it from the anchor
        const walk = await this.walkFromStart(
            anchor.forkID,
            stateProof,
            evidence,
            anchor
        );
        return (
            walk.valid &&
            StateSnapshot.from(walk.finalizedSnapshot).hash ===
                StateSnapshot.from(proof.finalizedSnapshot).hash
        );
    }

    /**
     * `hops` from `anchor` without each hop the run of the next one covers:
     * that run holds a signature of every signer of the direct hop. Repeated
     * until none can be dropped, since a drop changes the next check's run.
     */
    private async dropCoveredHops(
        anchor: StateSnapshot,
        hops: StoredProofHop[]
    ): Promise<StoredProofHop[]> {
        const kept = [...hops];
        for (let isStable = false; !isStable; ) {
            isStable = true;
            for (let i = 0; i < kept.length - 1; ) {
                const signers = await this.getHopSignersAt(
                    anchor,
                    kept,
                    i,
                    i + 1
                );
                if (signers && this.isSignedBy(kept[i + 1], signers)) {
                    kept.splice(i, 1);
                    isStable = false;
                } else i++;
            }
        }
        return kept;
    }

    /**
     * Each hop's run cut to the shortest prefix that carries its signers'
     * signatures, and no other signature. A run whose signers are unknown
     * (its consumed inbound run is not held) is kept.
     */
    private async cutRuns(
        anchor: StateSnapshot,
        hops: StoredProofHop[]
    ): Promise<StoredProofHop[]> {
        const cut: StoredProofHop[] = [];
        for (const [i, hop] of hops.entries()) {
            const signers = await this.getHopSignersAt(anchor, hops, i, i);
            cut.push(
                signers && this.isSignedBy(hop, signers)
                    ? this.cutRun(hop, signers)
                    : hop
            );
        }
        return cut;
    }

    /** The signers of one direct hop: from the start of `hops[startOf]` to the end of `hops[endOf]`. */
    private getHopSignersAt(
        anchor: StateSnapshot,
        hops: StoredProofHop[],
        startOf: number,
        endOf: number
    ): Promise<Set<Address> | undefined> {
        return getHopSigners(
            this.eventSyncService,
            startOf === 0
                ? anchor
                : StateSnapshot.from(hops[startOf - 1].snapshot),
            StateSnapshot.from(hops[endOf].snapshot)
        );
    }

    /** Whether the run of `hop` holds a signature of every one of `signers`. */
    private isSignedBy(hop: StoredProofHop, signers: Set<Address>): boolean {
        const runSigners = new Set<Address>(
            hop.milestone.blockConfirmations.flatMap((confirmation) => [
                ...Block.fromBlockConfirmation(confirmation).allSignerAddresses
            ])
        );
        return difference(signers, runSigners).size === 0;
    }

    /** `hop` with its run cut to `signers`' shortest prefix and signatures. */
    private cutRun(hop: StoredProofHop, signers: Set<Address>): StoredProofHop {
        const signatureRun = filterBlocksForMilestoneThreshold(
            hop.milestone.blockConfirmations.map((confirmation) =>
                Block.fromBlockConfirmation(confirmation)
            ),
            signers
        );
        return {
            milestone: {
                blockConfirmations: signatureRun.map(
                    (block) => block.blockConfirmationStruct
                )
            },
            snapshot: hop.snapshot
        };
    }

    private async tryReRootStoredProof(anchor: StateSnapshot): Promise<void> {
        const forkId = anchor.forkID;
        const read = this.storage.storedProofs.get(forkId);
        if (!read || !this.isLaterAnchor(anchor, read)) return;
        const proven = toProvenHistory(read);
        const hops = proven.hops.filter(
            ({ snapshot }) => Number(snapshot.blockHeight) > anchor.blockHeight
        );
        let reRooted: ProvenHistory | undefined;
        let isRestart = false;
        if (hops.length > 0)
            reRooted = await this.tryProveMinimal({
                ...proven,
                anchorSnapshot: anchor.toStruct(),
                hops
            });
        if (!reRooted) {
            reRooted = this.tryStartProof(anchor);
            isRestart = true;
        }
        const current = this.storage.storedProofs.get(forkId);
        if (!this.isSamePoints(current, read)) return;
        const head =
            reRooted &&
            this.getHeadAbove(
                StateSnapshot.from(reRooted.finalizedSnapshot),
                forkId,
                reRooted
            );
        if (!reRooted || !head) {
            this.logger.debug(
                "Stored proof kept: the new anchor is neither its final point nor the point of a tail block",
                { anchor: LoggerUtils.getSnapshotMetadata(anchor) }
            );
            return;
        }
        this.writeStoredProof(forkId, reRooted, head);
        // a restart at the anchor proves the later final points again
        if (isRestart) await this.tryAdvanceStoredProof(forkId);
    }

    /**
     * Stores `proven` with `head` as the stored proof of `forkId`, and in the
     * same step holds its points by hash and drops what it no longer needs:
     * the on-chain timestamps of blocks that left the tail, and every point
     * of the fork that is not one of its own or of its tail.
     */
    private writeStoredProof(
        forkId: ForkId,
        proven: ProvenHistory,
        head: ProofHead
    ): void {
        this.storage.storedProofs.set(forkId, toStoredProof(proven, head));
        const view = this.getView(forkId)!;
        for (const blockHash of [...this.onChainTimestamps.keys()])
            if (this.findTailIndex(view, blockHash) === -1)
                this.onChainTimestamps.delete(blockHash);
        this.holdPoints(view);
        this.prune(forkId, view);
    }

    /** Holds the snapshots of `view`'s stored proof by hash, with the states at its final point and its head. */
    private holdPoints({ stored, finalized, latest }: StoredProofView): void {
        const { stateSnapshots, stateMachineStates } = this.storage;
        for (const struct of this.getPoints(stored)) {
            const snapshotHash = this.hashOf(struct);
            if (!stateSnapshots.getStateSnapshotByHash(snapshotHash))
                stateSnapshots.storeStateSnapshot(StateSnapshot.from(struct), {
                    hash: snapshotHash
                });
        }
        for (const [snapshot, encodedState] of [
            [finalized, stored.encodedFinalizedState],
            [latest, stored.encodedLatestState]
        ] as const) {
            const hash = snapshot.stateMachineStateHash;
            if (stateMachineStates.getStateMachineState(hash) === undefined)
                stateMachineStates.storeStateMachineState(encodedState, {
                    hash
                });
        }
    }

    /**
     * Deletes every snapshot of `forkId` that is neither a point of `view`'s
     * stored proof nor of its tail, and every state that is not at its final
     * point, in its tail or at the fork genesis.
     */
    private prune(forkId: ForkId, { stored }: StoredProofView): void {
        const pruned = this.storage.prunePoints(
            forkId,
            new Set([
                this.hashOf(stored.finalizedSnapshot),
                this.hashOf(stored.latestSnapshot),
                ...stored.tail.map(
                    (confirmation) =>
                        this.decode(confirmation).stateSnapshotHash
                )
            ]),
            new Set(this.getPoints(stored).map((struct) => this.hashOf(struct)))
        );
        if (pruned.snapshotCount > 0 || pruned.stateCount > 0)
            this.logger.debug("History pruned", { forkId, ...pruned });
    }

    /** The snapshots `stored` names: its anchor, hop points, final point and head. */
    private getPoints(stored: StoredProof): StateSnapshotStruct[] {
        return [
            stored.anchorSnapshot,
            ...stored.hops.map(({ snapshot }) => snapshot),
            stored.finalizedSnapshot,
            stored.latestSnapshot
        ];
    }

    private hashOf(struct: StateSnapshotStruct): Hash {
        let snapshotHash = this.snapshotHashes.get(struct);
        if (!snapshotHash) {
            snapshotHash = StateSnapshot.from(struct).hash;
            this.snapshotHashes.set(struct, snapshotHash);
        }
        return snapshotHash;
    }

    /** The proof of `start` alone, with its state; undefined when that state is not held. */
    private tryStartProof(start: StateSnapshot): ProvenHistory | undefined {
        const encodedState =
            this.storage.stateMachineStates.getStateMachineState(
                start.stateMachineStateHash
            );
        return encodedState === undefined
            ? undefined
            : this.startProof(start, encodedState);
    }

    private startProof(
        start: StateSnapshot,
        encodedState: Bytes
    ): ProvenHistory {
        return {
            anchorSnapshot: start.toStruct(),
            hops: [],
            finalizedSnapshot: start.toStruct(),
            encodedFinalizedState: encodedState
        };
    }

    /** A head without a tail: `snapshot` with its state. */
    private toHead(snapshot: StateSnapshot, encodedState: Bytes): ProofHead {
        return { tail: [], ...this.toHeadPoint(snapshot, encodedState) };
    }

    private toHeadPoint(snapshot: StateSnapshot, encodedState: Bytes) {
        return {
            latestSnapshot: snapshot.toStruct(),
            encodedLatestState: encodedState
        };
    }

    /**
     * The head of the stored proof of `forkId` above `point`, its final point
     * or the point of a tail block; undefined when it is neither. A `proven`
     * history without a hop holds no block at its final point, so the tail
     * then starts with the block there (none at the genesis).
     */
    private getHeadAbove(
        point: StateSnapshot,
        forkId: ForkId,
        proven: ProvenHistory
    ): ProofHead | undefined {
        const view = this.getView(forkId);
        if (!view) return undefined;
        const { tail, hops, latestSnapshot, encodedLatestState } = view.stored;
        const index = tail.findIndex(
            (confirmation) =>
                this.decode(confirmation).stateSnapshotHash === point.hash
        );
        if (index === -1 && point.hash !== view.finalizedHash) return undefined;
        const pointBlock =
            proven.hops.length > 0 || point.isGenesis
                ? []
                : [tail[index] ?? hops.at(-1)!.milestone.blockConfirmations[0]];
        return {
            tail: [...pointBlock, ...tail.slice(index + 1)],
            latestSnapshot,
            encodedLatestState
        };
    }

    /** The stored proof of `forkId`, decoded; undefined without one. */
    private getView(forkId: ForkId): StoredProofView | undefined {
        const stored = this.storage.storedProofs.get(forkId);
        if (!stored) return undefined;
        if (this.view?.stored !== stored) this.view = this.toView(stored);
        return this.view;
    }

    private toView(stored: StoredProof): StoredProofView {
        const latest = StateSnapshot.from(stored.latestSnapshot);
        const finalized = StateSnapshot.from(stored.finalizedSnapshot);
        const heightAbove = (point: StateSnapshot) =>
            point.isGenesis ? 0 : point.blockHeight + 1;
        const nextHeight = heightAbove(latest);
        return {
            stored,
            latest,
            finalized,
            finalizedHash: this.hashOf(stored.finalizedSnapshot),
            nextHeight,
            tailStart: nextHeight - stored.tail.length,
            firstOpenHeight: heightAbove(finalized)
        };
    }

    /** The decoded block of a confirmation of the stored proof; a caller that changes or hands it out takes a copy. */
    private decode(confirmation: BlockConfirmationStruct): Block {
        let block = this.decodedBlocks.get(confirmation);
        if (!block) {
            block = Block.fromBlockConfirmation(confirmation);
            this.decodedBlocks.set(confirmation, block);
        }
        return block;
    }

    private copyOf(block: Block): Block {
        return block
            .authorSignedCopy()
            .expandSignatures(block.confirmationSignatures);
    }

    /** The index of the tail block at a height or with a hash, else -1. */
    private findTailIndex(
        { stored, tailStart }: StoredProofView,
        at: BlockHeight | Hash
    ): number {
        if (typeof at !== "number")
            return stored.tail.findIndex(
                (confirmation) => this.decode(confirmation).hash === at
            );
        const index = at - tailStart;
        return index >= 0 && index < stored.tail.length ? index : -1;
    }

    /** The stored proof's block at a height or with a hash: a tail block, else one of a hop's run, the last hop first. */
    private findBlock(
        view: StoredProofView,
        at: BlockHeight | Hash
    ): Block | undefined {
        const index = this.findTailIndex(view, at);
        if (index !== -1) return this.decode(view.stored.tail[index]);
        for (const { milestone } of [...view.stored.hops].reverse())
            for (const confirmation of milestone.blockConfirmations) {
                const block = this.decode(confirmation);
                if ((typeof at === "number" ? block.height : block.hash) === at)
                    return block;
            }
        return undefined;
    }

    /** The tail blocks above the final point, in order. */
    private getOpenTail({
        stored,
        tailStart,
        firstOpenHeight
    }: StoredProofView): Block[] {
        return stored.tail
            .slice(firstOpenHeight - tailStart)
            .map((confirmation) => this.copyOf(this.decode(confirmation)));
    }

    /** Whether `block` extends the head of `view`'s stored proof. */
    private isLinkedToHead(block: Block, view: StoredProofView): boolean {
        return (
            block.previousBlockHash ===
            (view.latest.isGenesis
                ? view.latest.hash
                : this.findBlock(view, view.nextHeight - 1)?.hash)
        );
    }

    /**
     * The hops a verified proof proves above `start`, each milestone with
     * its snapshot. The last one keeps only its signature run: its tail is
     * executed history, not part of the stored proof. Undefined when that
     * run cannot be cut (its consumed inbound run is not held).
     */
    private async getReceivedHops(
        stateProof: StateProofStruct,
        evidence: StateProofEvidence,
        walk: ProofTierWalk,
        start: StateSnapshot
    ): Promise<StoredProofHop[] | undefined> {
        const hops = selectReceivedHops(stateProof, evidence, walk, start);
        const last = hops.at(-1);
        if (!last) return hops;
        const lastIndex = hops.length - 1;
        const signers = await this.getHopSignersAt(
            start,
            hops,
            lastIndex,
            lastIndex
        );
        if (!signers) return undefined;
        hops[lastIndex] = this.cutRun(last, signers);
        return hops;
    }

    /** The walk of `stateProof` from the trusted `start` on the local diamond, else the chain's walk. */
    private async walkFromStart(
        forkId: ForkId,
        stateProof: StateProofStruct,
        evidence: StateProofEvidence,
        start: StateSnapshot
    ): Promise<ProofWalkResultStructOutput> {
        const localWalk =
            await this.localDiamondContract.verifyMilestonesFromTrustedStart.staticCall(
                toWalkInput(this.channelId, forkId, stateProof, evidence),
                start.toStruct()
            );
        // a lagging mirror can leave a hop unproven locally (plan: being
        // behind must not make the proof invalid): the chain's walk decides
        return localWalk.valid
            ? localWalk
            : this.stateChannelManagerContract.verifyMilestones.staticCall(
                  toWalkInput(this.channelId, forkId, stateProof, evidence)
              );
    }

    /** The index of the hop in `hops` whose final point is at `height`, else -1. */
    private findHopAt(hops: StoredProofHop[], height: BlockHeight): number {
        return hops.findIndex(
            ({ snapshot }) =>
                StateSnapshot.from(snapshot).blockHeight === height
        );
    }

    /**
     * `hops` up to the one whose final point is at `finalHeight`, those
     * wholly below `start` left out, as a walk input when they prove exactly
     * that point from `start`. Undefined when no hop's final point is at
     * `finalHeight`.
     */
    private async tryProveHopPrefix(
        forkId: ForkId,
        hops: StoredProofHop[],
        finalHeight: BlockHeight,
        start: ProofStart
    ): Promise<ProofWalkInputStruct | undefined> {
        const hopIndex = this.findHopAt(hops, finalHeight);
        if (hopIndex === -1) return undefined;
        const prefix = this.getHopsFromStart(
            hops.slice(0, hopIndex + 1),
            start
        );
        const { stateProof, evidence } = this.toProofInput(forkId, prefix);
        const walk = await this.walkFromStart(
            forkId,
            stateProof,
            evidence,
            start.snapshot
        );
        return walk.valid &&
            StateSnapshot.from(walk.finalizedSnapshot).blockHeight ===
                finalHeight
            ? toWalkInput(this.channelId, forkId, stateProof, evidence)
            : undefined;
    }

    /** The proof and walk evidence of `hops`: their milestones and snapshots over `forkId`'s genesis. */
    private toProofInput(
        forkId: ForkId,
        hops: StoredProofHop[]
    ): { stateProof: StateProofStruct; evidence: StateProofEvidence } {
        return {
            stateProof: { milestones: hops.map(({ milestone }) => milestone) },
            evidence: {
                genesisStateSnapshotData: getGenesisSnapshot(
                    this.storage,
                    forkId
                ).snapshotData,
                milestoneSnapshots: hops.map(({ snapshot }) => snapshot)
            }
        };
    }

    /** The stored `hops` a walk from `start` reads: a hop wholly below its anchor is left out. */
    private getHopsFromStart(
        hops: StoredProofHop[],
        start: ProofStart
    ): StoredProofHop[] {
        const startHeight = this.getStartHeight(start);
        return hops.filter(
            ({ milestone }) =>
                !start.canUseOnChainSnapshot ||
                this.getLastBlockFromMilestone(milestone)!.height >= startHeight
        );
    }

    private async belowAnchorError(
        forkId: ForkId,
        blockHeight: BlockHeight
    ): Promise<Error> {
        const startHeight = this.getStartHeight(
            await this.getConstructionStart(forkId)
        );
        return new Error(
            `Cannot build a state proof for fork ${forkId} at height ${blockHeight}: below its anchor at height ${startHeight}`
        );
    }

    /** Whether `finalized` is later than `stored`'s final point. */
    private isLaterFinalPoint(
        finalized: StateSnapshot,
        stored: StoredProof
    ): boolean {
        return this.isLaterSnapshot(
            finalized,
            StateSnapshot.from(stored.finalizedSnapshot)
        );
    }

    /** Whether `anchor` is later than `stored`'s anchor. */
    private isLaterAnchor(anchor: StateSnapshot, stored: StoredProof): boolean {
        return this.isLaterSnapshot(
            anchor,
            StateSnapshot.from(stored.anchorSnapshot)
        );
    }

    /** Whether `snapshot` follows `other` on one fork: the genesis precedes block 0's snapshot. */
    private isLaterSnapshot(
        snapshot: StateSnapshot,
        other: StateSnapshot
    ): boolean {
        if (snapshot.hash === other.hash) return false;
        if (other.isGenesis) return true;
        return !snapshot.isGenesis && snapshot.blockHeight > other.blockHeight;
    }

    /** Whether two reads of the stored proof have the same anchor, hop points and final point. */
    private isSamePoints(
        current: StoredProof | undefined,
        read: StoredProof | undefined
    ): boolean {
        if (!current || !read) return current === read;
        const toHashes = (proof: StoredProof) =>
            [
                proof.anchorSnapshot,
                ...proof.hops.map(({ snapshot }) => snapshot),
                proof.finalizedSnapshot
            ].map((snapshot) => this.hashOf(snapshot));
        return toHashes(current).join() === toHashes(read).join();
    }

    private get channelId(): ChannelId {
        return this.getChannelId();
    }

    private toFinalProof(forkId: ForkId, built: BuiltStateProof) {
        return {
            finalProof: toWalkInput(
                this.channelId,
                forkId,
                built.stateProof,
                built.evidence
            ),
            finalizedSnapshot: built.finalizedSnapshot
        };
    }

    /**
     * The snapshot a built milestone's walk reads: its first block's from
     * storage. The anchor-holding run's entry is never read; the anchor fills it.
     * The upload's check ignores that entry too: the chain's anchor on this
     * fork only rises from `start`. Only after the chain left this fork is it
     * checked, and then the upload reverts with the mismatch and slashes no one.
     */
    private getRequiredMilestoneSnapshot(
        forkId: ForkId,
        milestone: MilestoneProofStruct,
        start: ProofStart
    ): StateSnapshotStruct {
        const snapshot = this.getSnapshotFromMilestone(milestone);
        if (snapshot) return snapshot.toStruct();
        const first = Block.fromBlockConfirmation(
            milestone.blockConfirmations[0]
        );
        if (!isAboveStart(start, first.height))
            return start.snapshot.toStruct();
        throw new Error(
            `Cannot build a state proof for fork ${forkId}: missing the snapshot of the milestone block at height ${first.height}`
        );
    }

    /** The start's block height (0 at the genesis). */
    private getStartHeight(start: ProofStart): BlockHeight {
        return start.canUseOnChainSnapshot ? start.snapshot.blockHeight : 0;
    }

    /**
     * Forward: one milestone per participant change in `tail` (above
     * the final point `from`) while each builds (its proven set proves the
     * next), each the shortest run whose signatures prove its hop, uncut
     * (`cutRuns` cuts it). Backward: the last milestone from the head
     * down to the first block whose finality the collected signatures
     * establish; it stays separate even when its run overlaps the previous
     * one.
     */
    private async buildThresholdMilestones(
        tail: Block[],
        from: StateSnapshot
    ): Promise<MilestoneProofStruct[]> {
        const milestones: MilestoneProofStruct[] = [];
        let previousThresholdSnapshot = from;
        const push = (milestone: MilestoneProofStruct) => {
            milestones.push(milestone);
            const newSnapshot = this.getSnapshotFromMilestone(milestone);
            if (!newSnapshot)
                throw new Error(
                    "Milestone built but corresponding snapshot not found"
                );
            previousThresholdSnapshot = newSnapshot;
        };

        for (const changeIndex of this.getChangeIndexes(tail, from)) {
            const milestone = await this.tryBuildMilestone(
                tail.slice(changeIndex),
                previousThresholdSnapshot
            );
            if (!milestone) break; // finality unprovable beyond this point
            push(milestone);
        }

        const latest = await this.tryBuildMilestone(
            [...tail].reverse(),
            previousThresholdSnapshot
        );
        if (latest) push(latest);

        return milestones;
    }

    /** The index of each block of `tail`, above the final point `from`, that changes the participant set. */
    private getChangeIndexes(tail: Block[], from: StateSnapshot): number[] {
        const toParticipantKey = (snapshot: StateSnapshot) =>
            this.storage
                .getParticipantsUnionFromSnapshots(snapshot)
                .sort()
                .join();
        const indexes: number[] = [];
        let previousKey = toParticipantKey(from);
        tail.forEach((block, index) => {
            const snapshot = this.storage.stateSnapshots.getStateSnapshotByHash(
                block.stateSnapshotHash
            );
            // required evidence: a later hop cannot be proven without it
            if (!snapshot)
                throw new Error(
                    `Cannot build a state proof for fork ${block.forkId}: missing the snapshot of the tail block at height ${block.height}`
                );
            const key = toParticipantKey(snapshot);
            if (key !== previousKey) indexes.push(index);
            previousKey = key;
        });
        return indexes;
    }

    /**
     * Whether the run that proves the stored final point of `forkId` ends
     * above the head: a sync installed the point and has not replayed the
     * run to its end.
     */
    private isReplayPending(forkId: ForkId): boolean {
        const last = this.storage.storedProofs.get(forkId)?.hops.at(-1);
        return (
            !!last &&
            this.getLastBlockFromMilestone(last.milestone)!.height >=
                this.nextHeight(forkId)
        );
    }

    /** Whether every block of `forkId` from `from` through `to` is held. */
    private isRunHeld(
        forkId: ForkId,
        from: BlockHeight,
        to: BlockHeight
    ): boolean {
        for (let height = from; height <= to; height++)
            if (!this.executedBlock(forkId, height)) return false;
        return true;
    }

    /** Held blocks `from`..`to` as one linked run; a missing or unlinked block throws. */
    private collectLinkedRun(
        forkId: ForkId,
        from: BlockHeight,
        to: BlockHeight,
        previous?: Block
    ): Block[] {
        const run: Block[] = [];
        for (let height = from; height <= to; height++) {
            const block = this.executedBlock(forkId, height);
            const error = !block
                ? `missing the required block at height ${height}`
                : previous && block.previousBlockHash !== previous.hash
                  ? `the block at height ${height} does not link to its predecessor`
                  : undefined;
            if (error)
                throw new Error(
                    `Cannot build a state proof for fork ${forkId}: ${error}`
                );
            run.push((previous = block!));
        }
        return run;
    }

    /**
     * A threshold milestone from a linked `run`, in either direction. Stops
     * without one when it reaches the block committing
     * `previousThresholdSnapshot`: no later final point exists.
     */
    private async tryBuildMilestone(
        run: Block[],
        previousThresholdSnapshot: StateSnapshot
    ): Promise<MilestoneProofStruct | undefined> {
        const collectedBlocks: Block[] = [];
        const collectedSigners = new Set<Address>();
        let thresholdBlock: Block | undefined;
        let thresholdSigners = new Set<Address>(
            previousThresholdSnapshot.snapshotData.participants
        );

        for (const currentBlock of run) {
            // the previous final block: no later final point exists, so the
            // previous milestone is extended instead of starting another here
            if (
                currentBlock.stateSnapshotHash ===
                previousThresholdSnapshot.hash
            ) {
                break;
            }

            collectedBlocks.push(currentBlock);

            // only a block whose resulting snapshot is held can be a final point
            if (
                (!thresholdBlock ||
                    currentBlock.height < thresholdBlock.height) &&
                this.storage.stateSnapshots.getStateSnapshotByHash(
                    currentBlock.stateSnapshotHash
                )
            ) {
                thresholdBlock = currentBlock;
                thresholdSigners = await this.getMilestoneThresholdSigners(
                    previousThresholdSnapshot,
                    thresholdBlock
                );
            }

            for (const signer of currentBlock.allSignerAddresses) {
                collectedSigners.add(signer);
            }

            if (difference(thresholdSigners, collectedSigners).size === 0) {
                return {
                    blockConfirmations: collectedBlocks
                        .sort((a, b) => a.height - b.height)
                        .map((block) => block.blockConfirmationStruct)
                };
            }
        }

        if (collectedBlocks.length >= UNPROVEN_RUN_WARNING_LENGTH)
            this.warnUnprovenRun(
                collectedBlocks,
                previousThresholdSnapshot,
                thresholdBlock,
                thresholdSigners,
                collectedSigners
            );
        return undefined;
    }

    /** Names the required signers a long run never collected; once per fork. */
    private warnUnprovenRun(
        blocks: Block[],
        previousThresholdSnapshot: StateSnapshot,
        thresholdBlock: Block | undefined,
        thresholdSigners: Set<Address>,
        collectedSigners: Set<Address>
    ): void {
        const forkId = blocks[0].forkId;
        if (this.unprovenRunForkIds.has(forkId)) return;
        this.unprovenRunForkIds.add(forkId);
        // the run is linked, so its ends are its lowest and highest heights
        const ends = [blocks[0].height, blocks[blocks.length - 1].height];
        const thresholdSnapshot =
            thresholdBlock &&
            this.storage.stateSnapshots.getStateSnapshotByHash(
                thresholdBlock.stateSnapshotHash
            );
        this.logger.warn(
            "No final point in a long block run: the state proof carries every block",
            {
                forkId,
                blockCount: blocks.length,
                lowestHeight: Math.min(ends[0], ends[1]),
                highestHeight: Math.max(ends[0], ends[1]),
                previousFinalPoint: {
                    height: previousThresholdSnapshot.blockHeight,
                    hash: previousThresholdSnapshot.hash,
                    isGenesis: previousThresholdSnapshot.isGenesis,
                    participants:
                        previousThresholdSnapshot.snapshotData.participants,
                    latestInboundMessageBlockHash:
                        previousThresholdSnapshot.snapshotData
                            .latestInboundMessageBlockHash
                },
                thresholdBlock: thresholdBlock && {
                    height: thresholdBlock.height,
                    participants: thresholdSnapshot?.snapshotData.participants,
                    latestInboundMessageBlockHash:
                        thresholdSnapshot?.snapshotData
                            .latestInboundMessageBlockHash
                },
                thresholdSigners: [...thresholdSigners],
                collectedSigners: [...collectedSigners],
                missingSigners: [
                    ...difference(thresholdSigners, collectedSigners)
                ]
            }
        );
    }

    /**
     * The hop's required signers, as the chain counts them: the previous and
     * resulting participants plus every joiner whose JOIN the hop consumes,
     * including one that exits within the same hop. A run missing after
     * event recovery throws: the hop's set cannot be known without it.
     */
    private async getMilestoneThresholdSigners(
        previousThresholdSnapshot: StateSnapshot,
        thresholdBlock: Block
    ): Promise<Set<Address>> {
        const resultingSnapshot =
            this.storage.stateSnapshots.getStateSnapshotByHash(
                thresholdBlock.stateSnapshotHash
            )!;
        const signers = await getHopSigners(
            this.eventSyncService,
            previousThresholdSnapshot,
            resultingSnapshot
        );
        if (!signers)
            throw new Error(
                `Cannot build a state proof: the inbound run consumed by the hop to block ${thresholdBlock.height} is unavailable`
            );
        return signers;
    }
}

export default StateProofModule;
