import { getHopSigners } from "./hopSigners";
import {
    checkedNothingBelowOwnFinalPoint,
    getGenesisSnapshot,
    isAboveStart,
    passedBelowOwnFinalPoint,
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
    type AnchorInput,
    type BlockPair,
    type DoubleSignedPair,
    type BuiltStateProof,
    type CompactionInput,
    ConflictBasis,
    ConflictLoser,
    type ExecutedBlockInput,
    type FinalHistory,
    type GenesisInput,
    type HeldHistory,
    type InstallableVerdict,
    MergeResult,
    type PostedBlockInput,
    type ProofInput,
    type ProofStart,
    ProofTier,
    type ProofTierWalk,
    type ProofVerdict,
    type ReceivedProof,
    type ReceivedProofInput,
    type ReceivedProofPorts,
    type ReceivedProofResult,
    type ReplayBase,
    type ReplayedPoint,
    ReRootVerdict,
    type SignaturesInput,
    type StatePoint,
    type StagedProofWrite,
    type StateProofEvidence,
    type StoredProofCompaction,
    type UnsafeReplay,
    type WithStateMutex
} from "./types";
import { Block, BlockCoordinates, StateProof, StateSnapshot } from "@/models";
import type EventSyncService from "@/stateManager/eventSync/EventSyncService";
import type { StoredProofSize } from "@/stateManager/snapshotUpdate/sizeTrigger";
import { findDoubleSigners } from "@/stateManager/utils/findDoubleSigners";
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
import { Codec, difference, hash, Logger, Type } from "@/utils";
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
import type { ConflictingFinalHistoriesProofStruct } from "@typechain-types/contracts/V1/types/FraudProofTypes";
import {
    MilestoneProofStruct,
    StateProofStruct
} from "@typechain-types/contracts/V1/types/ProofTypes";
import { dataLength } from "ethers";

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

/** A fork the chain anchor left that this node still executes or audits. */
type LeftForkId = ForkId;
/** How many dispute audits of one fork run now. */
type AuditCount = number;

/** An advance that waits for the state at its new final point (`advanceStoredProof`). */
type WaitingAdvance = { held: HeldHistory; finalized: StateSnapshot };

/**
 * StateProofModule owns the one state proof this node keeps, for its active
 * fork: it advances, re-roots and resets it, and builds every proof this node
 * gives out from it. It also holds the executed tail above the final point
 * and the state at its head. No other module writes a hop, the final point,
 * a tail block or the head. The executed blocks of the active fork are held
 * here only. Only the states at the final point and the head are kept; the
 * state after an open tail block is replayed from the final point.
 */
class StateProofModule {
    // every async write of the stored proof runs here in order; readers
    // wait for the writes queued before them
    private storedProofWrites: Promise<void> = Promise.resolve();
    // the queued advance that has not started yet: a later request joins it
    private queuedAdvance?: {
        forkId: ForkId;
        done: Promise<WaitingAdvance | undefined>;
    };
    // the replay of the state at the final point an advance waits for: one
    // per final point, run outside the write queue (`advanceStoredProof`)
    private finalPointReplay?: {
        snapshotHash: Hash;
        done: Promise<boolean>;
    };
    // the state that replay gave; the advance to its final point uses it once
    private replayedFinalPoint?: StatePoint;
    // the head the last append replaced, with its state: the advance that
    // append queues reads it, so the common advance needs no replay. One
    // point, kept until an advance writes or the next append replaces it
    private appendedOverHead?: StatePoint;
    // the stored proof last read, decoded; a write replaces the stored proof
    private view?: StoredProofView;
    // for each record an append wrote, the record its appends started from:
    // the last one a write other than an append stored (`isUnchangedSince`)
    private readonly appendBases = new WeakMap<StoredProof, StoredProof>();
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
    // the fork of the latest chain anchor this peer applied
    private anchorForkId?: ForkId;
    // forks the chain anchor left that this node still executed or audited:
    // retried at every anchor event and when the last audit ends
    private readonly leftForks = new Set<LeftForkId>();
    // how many running dispute audits hold each fork
    private readonly auditCountsByFork = new Map<ForkId, AuditCount>();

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
        private readonly unsafeReplay: UnsafeReplay,
        private readonly withStateMutex: WithStateMutex,
        /** the services built after this module, read on use */
        private readonly ports: ReceivedProofPorts
    ) {
        this.logger = logger.child({ component: "StateProofModule" });
    }

    /**
     * Applies one write to the stored proof and returns its verdict; the
     * caller acts on it. An executed block is stored with its snapshot and
     * state and appended (false: refused). Late signatures join a block
     * that can still take one (false: past, unknown or none new). A posted
     * block's on-chain timestamp is kept for a tail block (false: not one).
     * A fork genesis restarts its fork's proof. A chain anchor re-roots it
     * (`ReRootVerdict`). A received proof is judged against this node's
     * record and its verdict returned; an installable one the caller
     * prepares is staged, then written under the state mutex with its
     * sync's chain data (`ReceivedProofResult`). Each write advances,
     * compacts and prunes inside.
     */
    public apply(input: ExecutedBlockInput): boolean;
    public apply(input: SignaturesInput): boolean;
    public apply(input: PostedBlockInput): boolean;
    public apply(input: GenesisInput): void;
    public apply(input: AnchorInput): Promise<ReRootVerdict>;
    public apply(input: ReceivedProofInput): Promise<ReceivedProofResult>;
    public apply(input: CompactionInput): Promise<boolean>;
    public apply(
        input: ProofInput
    ):
        | boolean
        | void
        | Promise<ReRootVerdict>
        | Promise<ReceivedProofResult>
        | Promise<boolean> {
        switch (input.kind) {
            case "block":
                return this.commitBlock(input.block, input.after);
            case "signatures":
                return this.addSignatures(
                    input.forkId,
                    input.blockHash,
                    input.signatures
                );
            case "posted":
                return this.setOnChainTimestamp(
                    input.forkId,
                    input.blockHash,
                    input.timestamp
                );
            case "genesis":
                return this.resetStoredProof(
                    input.genesis.snapshot,
                    input.genesis.encodedState
                );
            case "anchor":
                return this.reRootStoredProof(input.anchor);
            case "proof":
                return this.applyReceived(input);
            case "compaction":
                return this.applyCompaction(input.forkId, input.compaction);
        }
    }

    /**
     * This peer's own final history on `forkId`: its stored proof's points
     * (`getProvableFinalPoints`), each proved by `tryProveFinalPoint`.
     */
    public async getOwnFinalHistory(forkId: ForkId): Promise<FinalHistory> {
        const own = await this.getProvableFinalPoints(forkId);
        return {
            conflictPoints: own,
            regressionPoints: own,
            proveAt: (finalHeight) =>
                this.tryProveFinalPoint(forkId, finalHeight)
        };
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
     * Walks `stateProof` from each trusted start in order: the latest locally
     * finalized state, the local diamond's anchor, the chain's anchor. A tier
     * without a start is skipped. With `fromTier` the local diamond, the
     * local finalized state is only reported, not walked. The caller stops at
     * the first tier it accepts. Any read error throws: it is no verdict.
     */
    public async *walkStateProofTiers(
        forkId: ForkId,
        stateProof: StateProofStruct,
        evidence: StateProofEvidence,
        fromTier:
            | ProofTier.LocalFinalized
            | ProofTier.LocalDiamond = ProofTier.LocalFinalized
    ): AsyncGenerator<ProofTierWalk> {
        const input = toWalkInput(this.channelId, forkId, stateProof, evidence);
        // the final point and its state are read in one step and carried on
        // every walk: an advance during the walks prunes neither
        const heldHistory = await this.getHeldHistory(forkId);
        const localFinalized = heldHistory?.localFinalized;
        if (localFinalized && fromTier === ProofTier.LocalFinalized)
            yield {
                ...(await this.walkAt(
                    ProofTier.LocalFinalized,
                    input,
                    localFinalized
                )),
                localFinalized,
                heldHistory
            };
        yield {
            ...(await this.walkAt(ProofTier.LocalDiamond, input)),
            localFinalized,
            heldHistory
        };
        yield {
            ...(await this.walkAt(ProofTier.Chain, input)),
            localFinalized,
            heldHistory
        };
    }

    /** The chain tier's walk alone. */
    public async walkFromChainAnchor(
        forkId: ForkId,
        stateProof: StateProofStruct,
        evidence: StateProofEvidence
    ): Promise<ProofTierWalk> {
        return this.walkAt(
            ProofTier.Chain,
            toWalkInput(this.channelId, forkId, stateProof, evidence)
        );
    }

    /**
     * The first tier from `fromTier` (`walkStateProofTiers`) whose walk
     * accepts the proof; the chain's walk when none does.
     */
    public async verifyStateProof(
        forkId: ForkId,
        stateProof: StateProofStruct,
        evidence: StateProofEvidence,
        fromTier:
            | ProofTier.LocalFinalized
            | ProofTier.LocalDiamond = ProofTier.LocalFinalized
    ): Promise<ProofTierWalk> {
        let walk: ProofTierWalk | undefined;
        for await (walk of this.walkStateProofTiers(
            forkId,
            stateProof,
            evidence,
            fromTier
        ))
            if (walk.valid) return walk;
        return walk!;
    }

    /**
     * The chain anchor is now `anchor`: when it left the fork of the anchor
     * before it, that fork's audit results and everything else held of it
     * are dropped once this node no longer executes or audits it. A fork not
     * released yet is retried at every later anchor event.
     */
    public releaseLeftForks(anchor: StateSnapshot): void {
        const left = this.anchorForkId;
        this.anchorForkId = anchor.forkID;
        if (left !== undefined && left !== anchor.forkID)
            this.leftForks.add(left);
        for (const forkId of [...this.leftForks])
            this.tryReleaseLeftFork(forkId);
    }

    /**
     * Runs a dispute `audit` of `forkId` and keeps everything held of that
     * fork until it ends: the fork can be left meanwhile.
     */
    public async holdForkDuring<T>(
        forkId: ForkId,
        audit: () => Promise<T>
    ): Promise<T> {
        const auditCounts = this.auditCountsByFork;
        auditCounts.set(forkId, (auditCounts.get(forkId) ?? 0) + 1);
        try {
            return await audit();
        } finally {
            const remaining = auditCounts.get(forkId)! - 1;
            if (remaining > 0) auditCounts.set(forkId, remaining);
            else {
                auditCounts.delete(forkId);
                if (this.leftForks.has(forkId)) this.tryReleaseLeftFork(forkId);
            }
        }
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
     * The block of `forkId` with `blockHash` that can still take a
     * signature: a tail block above the final point, else the hop block of
     * one of the hops (the final block for the last hop). Undefined for any
     * other block.
     */
    public signableBlock(forkId: ForkId, blockHash: Hash): Block | undefined {
        const view = this.getView(forkId);
        if (!view) return undefined;
        if (this.findHopBlockIndex(view, blockHash) !== -1)
            return this.executedBlock(forkId, blockHash);
        return this.tailBlock(forkId, blockHash);
    }

    /**
     * The latest point of `forkId` below the block at `height`: the stored
     * proof's point below it (`getHeldHopStartBelow`), else the start a
     * construction walks from (`getConstructionStart`).
     */
    public async getFinalPointBelow(
        forkId: ForkId,
        height: BlockHeight
    ): Promise<StateSnapshot> {
        return (
            this.getHeldHopStartBelow(forkId, height) ??
            (await this.getConstructionStart(forkId)).snapshot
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

    /**
     * The snapshot after the block at `coordinates` (below height 0: the
     * fork genesis): of the stored proof's head or final point, else that of
     * the block executed there.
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
        const block = this.executedBlock(forkId, height);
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
            block:
                height > 0 ? this.executedBlock(forkId, height - 1) : undefined,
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
     * The fork genesis of `forkId` as a replay predecessor: with its state,
     * when both are held.
     */
    public getGenesisPredecessor(forkId: ForkId): BlockPredecessor | undefined {
        const snapshot =
            this.storage.stateSnapshots.getGenesisSnapshotByForkId(forkId);
        const state =
            snapshot &&
            this.storage.stateMachineStates.getStateMachineState(
                snapshot.stateMachineStateHash
            );
        if (!snapshot || state === undefined) return undefined;
        return { snapshot, state };
    }

    /**
     * The predecessor `block` names, with its snapshot and state: the fork
     * genesis at height 0, else an executed block whose state is held or
     * replayed from the final point (`unsafeStateAt`). Undefined below the
     * final point. The caller holds the mutex.
     */
    public async unsafeGetPredecessorOf(
        block: Block
    ): Promise<BlockPredecessor | undefined> {
        const { forkId, height, previousBlockHash } = block;
        if (height === 0) return this.getGenesisPredecessor(forkId);
        const view = this.getView(forkId);
        const previousBlock = this.executedBlock(forkId, previousBlockHash);
        const snapshot =
            previousBlock &&
            this.storage.stateSnapshots.getStateSnapshotByHash(
                previousBlock.stateSnapshotHash
            );
        if (!view || !snapshot) return undefined;
        const state = await this.unsafeStateAt(
            this.toHeldHistory(view),
            snapshot
        );
        return state === undefined
            ? undefined
            : { block: previousBlock, snapshot, state };
    }

    /**
     * The history of `forkId` as its stored proof holds it once the writes
     * queued before this read are done (`HeldHistory`). Undefined without a
     * stored proof of it.
     */
    public async getHeldHistory(
        forkId: ForkId
    ): Promise<HeldHistory | undefined> {
        await this.storedProofWrites;
        const view = this.getView(forkId);
        return view && this.toHeldHistory(view);
    }

    /**
     * The state at `snapshot` in `held`: at its final point or head, else
     * after the open tail block that results in it, replayed from the final
     * point while the state mutex is held. Undefined for any other snapshot,
     * or when the tail does not execute to it.
     */
    public stateAt(
        held: HeldHistory,
        snapshot: StateSnapshot
    ): Promise<Bytes | undefined> {
        return this.getStateAt(held, snapshot, (base, blocks) =>
            this.withStateMutex(
                () => this.unsafeReplay(base, blocks),
                "stateAt"
            )
        );
    }

    /**
     * The state at `snapshot`: held (or a dispute audit result's), else
     * replayed from the held history of its fork (`stateAt`). The caller does
     * not hold the mutex. Undefined when neither has it.
     */
    public async readState(
        snapshot: StateSnapshot
    ): Promise<Bytes | undefined> {
        const encodedState = this.storage.getStateIncludingAudited(
            snapshot.stateMachineStateHash
        );
        if (encodedState) return encodedState;
        const held = await this.getHeldHistory(snapshot.forkID);
        return held && this.stateAt(held, snapshot);
    }

    /**
     * The point after each block of `held`'s open tail, replayed from its
     * final point while the state mutex is held. Undefined when the tail
     * does not execute to its snapshots.
     */
    public replayOpenTail(
        held: HeldHistory
    ): Promise<ReplayedPoint[] | undefined> {
        return this.withStateMutex(
            () => this.unsafeReplay(held.finalPoint, held.openTail),
            "replayOpenTail"
        );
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
     * The size of the stored proof's hops of `forkId`, as a dispute that
     * posts its auditing data carries them, with its final point; read after
     * the writes queued before it. Undefined without a stored proof.
     */
    public async getStoredProofSize(
        forkId: ForkId
    ): Promise<
        (StoredProofSize & { finalizedSnapshot: StateSnapshot }) | undefined
    > {
        await this.storedProofWrites;
        const view = this.getView(forkId);
        if (!view) return undefined;
        const { stateProof, evidence } = this.toProofInput(
            forkId,
            view.stored.hops
        );
        const encodedHopBytes = evidence.milestoneSnapshots.reduce<number>(
            (bytes, snapshot) =>
                bytes + dataLength(Codec.encode(snapshot, Type.StateSnapshot)),
            dataLength(Codec.encode(stateProof, Type.StateProof))
        );
        return {
            hopCount: view.stored.hops.length,
            encodedHopBytes,
            finalizedSnapshot: view.finalized
        };
    }

    public getLastBlockFromMilestone(
        milestone: MilestoneProofStruct
    ): Block | undefined {
        const last = milestone.blockConfirmations.at(-1);
        return last && Block.fromBlockConfirmation(last);
    }

    // PRIVATE

    /**
     * The latest point of the stored proof of `forkId` below the block at
     * `height`: its final point for a block above it, the start of the last
     * hop for the final block. Undefined without a hop.
     */
    private getHeldHopStartBelow(
        forkId: ForkId,
        height: BlockHeight
    ): StateSnapshot | undefined {
        const stored = this.storage.storedProofs.get(forkId);
        if (!stored || stored.hops.length === 0) return undefined;
        return [
            stored.anchorSnapshot,
            ...stored.hops.map((hop) => hop.snapshot)
        ]
            .map((struct) => StateSnapshot.from(struct))
            .filter((point) => point.isGenesis || point.blockHeight < height)
            .at(-1);
    }

    /** The local diamond's anchor of `forkId`, else the fork genesis; one read per operation. */
    private async getConstructionStart(forkId: ForkId): Promise<ProofStart> {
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

    /** `stateAt` while the caller holds the mutex. */
    private unsafeStateAt(
        held: HeldHistory,
        snapshot: StateSnapshot
    ): Promise<Bytes | undefined> {
        return this.getStateAt(held, snapshot, this.unsafeReplay);
    }

    /** The final points of the stored proof of `forkId`, in hop order. */
    private async getFinalPoints(forkId: ForkId): Promise<StateSnapshot[]> {
        const stored = await this.readStoredProof(forkId);
        return (stored?.hops ?? []).map(({ snapshot }) =>
            StateSnapshot.from(snapshot)
        );
    }

    /**
     * The latest locally finalized state as stored now, without waiting for
     * the queued stored-proof writes (`getLocalFinalizedSnapshot` waits).
     */
    private getHeldLocalFinalizedSnapshot(
        forkId: ForkId
    ): StateSnapshot | undefined {
        const stored = this.storage.storedProofs.get(forkId);
        return stored && stored.hops.length > 0
            ? StateSnapshot.from(stored.finalizedSnapshot)
            : undefined;
    }

    /** The resulting snapshot of the milestone's first block. */
    private getSnapshotFromMilestone(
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

    /**
     * The final points this peer can prove on `forkId` for a dispute
     * counter: the stored proof's hop points above the local diamond's
     * anchor, fewest hops first. The last one is its latest final point.
     * Each is proved by `tryProveFinalPoint`.
     */
    private async getProvableFinalPoints(
        forkId: ForkId
    ): Promise<StateSnapshot[]> {
        const start = await this.getConstructionStart(forkId);
        return (await this.getFinalPoints(forkId)).filter((point) =>
            isAboveStart(start, point.blockHeight)
        );
    }

    /** Proves exactly the stored proof's point at `finalHeight`; undefined when it has none there. */
    private async tryProveFinalPoint(
        forkId: ForkId,
        finalHeight: BlockHeight
    ): Promise<ProofWalkInputStruct | undefined> {
        const start = await this.getConstructionStart(forkId);
        if (!isAboveStart(start, finalHeight)) return undefined;
        const stored = await this.readStoredProof(forkId);
        if (!stored || this.findHopAt(stored.hops, finalHeight) === -1)
            return undefined;
        return this.tryProveHopPrefix(
            forkId,
            toProvenHistory(stored).hops,
            finalHeight,
            start
        );
    }

    /**
     * Releases the left fork `forkId` unless this node still executes or
     * audits it: drops its audit results and prunes it.
     */
    private tryReleaseLeftFork(forkId: LeftForkId): void {
        if (
            forkId === this.getActiveForkId() ||
            this.auditCountsByFork.has(forkId)
        )
            return;
        this.storage.disputes.dropAuditResults(forkId);
        this.logger.debug("Left fork pruned", {
            forkId,
            ...this.storage.pruneFork(forkId)
        });
        this.leftForks.delete(forkId);
    }

    private toTierWalk(
        tier: ProofTier,
        result: ProofWalkResultStructOutput
    ): ProofTierWalk {
        return {
            tier,
            start: result.usedNonGenesisStart
                ? StateSnapshot.from(result.startSnapshot)
                : undefined,
            valid: result.valid,
            snapshotMismatch: result.snapshotMismatch,
            finalizedSnapshot: StateSnapshot.from(result.finalizedSnapshot),
            replayBlockIndex: Number(result.replayBlockIndex),
            failedMilestoneIndex: Number(result.failedMilestoneIndex),
            failedBlockIndex: result.isBlockFault
                ? Number(result.failedBlockIndex)
                : undefined
        };
    }

    /**
     * Stores an executed `block` with the snapshot and state after it, then
     * appends it (`appendBlock`). False when the append refuses it.
     */
    private commitBlock(block: Block, after: StatePoint): boolean {
        // persist the block with its snapshot and state in one
        // synchronous step: a write of the stored proof deletes every point
        // that is not its own.
        this.storage.stateSnapshots.storeStateSnapshot(after.snapshot);
        this.storage.stateMachineStates.storeStateMachineState(
            after.encodedState,
            { hash: after.snapshot.stateMachineStateHash }
        );
        // the stored proof's tail and head move with the block; a fork
        // left meanwhile has no stored proof
        if (block.forkId !== this.getActiveForkId()) return true;
        return this.appendBlock(block, after);
    }

    /**
     * The verdict of a received proof (`classify`). An installable verdict
     * is installed (`mergeReceived`) with the chain data `prepareInstall`
     * returns; it installs nothing when that is undefined.
     */
    private async applyReceived({
        received,
        prepareInstall
    }: ReceivedProofInput): Promise<ReceivedProofResult> {
        const verdict = await this.classify(received);
        if (!("base" in verdict)) return { verdict };
        const persistChainData = await prepareInstall(verdict);
        if (!persistChainData) return { verdict };
        return {
            verdict,
            merged: await this.mergeReceived(
                received,
                verdict,
                persistChainData
            )
        };
    }

    /**
     * The verdict of a received proof against this node's record; nothing
     * is written. The proof is walked from the trusted starts
     * (`verifyStateProof`); one that fails from every start is `invalid`.
     * A pass from a start below this node's own final point is judged
     * against its final history (`classifyBelowFinalPoint`). A pass from it
     * that ends below it is an old proof (`known`). Otherwise a checked block
     * that differs from an executed one is a `conflict` this node loses, a
     * proof with this node's signature on a block it does not hold above its
     * final point is `lostOwnBlock` (installed as an extension), the same
     * final point is `known` or, with a smaller proof, `compacted`, and a
     * later one is `extended`.
     */
    private async classify(received: ReceivedProof): Promise<ProofVerdict> {
        const { stateProof, evidence } = received;
        const forkId = received.genesis.forkID;
        // 2.9) verify stateProof from the latest trusted start: the local
        // finalized state, the local diamond's anchor, then the chain's
        const tierWalk = await this.verifyStateProof(
            forkId,
            stateProof,
            evidence
        );
        // fails from every start: a broken proof
        if (!tierWalk.valid)
            return { kind: "invalid", reason: "milestones invalid" };
        const milestones = stateProof.milestones;
        // blocks below the anchor are unchecked and may not decode
        const lastRun = (milestones.at(-1)?.blockConfirmations ?? []).map(
            (bc) => Block.tryFromBlockConfirmation(bc) ?? undefined
        );
        // the walk decoded the last block
        const provenHeight = lastRun.at(-1)?.height ?? -1;
        // a pass from the local final point that checked nothing is
        // walked from the anchor tiers: a pass there is judged against
        // the final history below, so a kill below that point is seen
        const anchorWalk = checkedNothingBelowOwnFinalPoint(
            tierWalk,
            provenHeight
        )
            ? await this.verifyStateProof(
                  forkId,
                  stateProof,
                  evidence,
                  ProofTier.LocalDiamond
              )
            : undefined;
        const walk = anchorWalk?.valid ? anchorWalk : tierWalk;
        // a valid proof ending below this peer's finalized state is too old
        const localFinalized = walk.localFinalized;
        const knownFinalHeight = Math.max(
            localFinalized?.blockHeight ?? -1,
            walk.start?.blockHeight ?? -1
        );
        const isBelowFinalPoint = provenHeight < knownFinalHeight;
        // a pass from a start below this peer's own final point alone
        // never installs: it keeps its stored proof and state
        if (passedBelowOwnFinalPoint(walk))
            return await this.classifyBelowFinalPoint(
                received,
                walk,
                isBelowFinalPoint
            );
        if (isBelowFinalPoint)
            return { kind: "known", isBelowFinalPoint: true, walk };
        // verified history conflicting with what this peer executed
        const executedPairs = this.findExecutedConflicts(stateProof, walk);
        if (executedPairs.length > 0)
            return this.toConflict(
                walk,
                this.withDoubleSigners(executedPairs),
                {
                    loser: ConflictLoser.Own,
                    doubleSigners: [],
                    isFromFinalPoint: true,
                    isBelowFinalPoint
                }
            );
        const base = this.getReplayBase(received, walk, lastRun);
        if (!base)
            return {
                kind: "invalid",
                reason: "served state does not reach the final point"
            };
        const install = {
            walk,
            base,
            // from the final point on, every block is decoded and linked
            replay: lastRun.slice(walk.replayBlockIndex) as Block[],
            provenHeight
        };
        const lostHeight = this.findLostOwnBlock(forkId, stateProof, walk);
        if (lostHeight !== undefined)
            return { kind: "lostOwnBlock", height: lostHeight, ...install };
        const view = this.getView(forkId);
        if (view?.finalizedHash !== walk.finalizedSnapshot.hash)
            return { kind: "extended", ...install };
        const compaction = await this.findCompaction(received, walk, view);
        return compaction
            ? { kind: "compacted", ...compaction, ...install }
            : { kind: "known", isBelowFinalPoint: false, ...install };
    }

    /**
     * Stages an installable `verdict` of `received` before the state mutex
     * (its chain reads), then writes it under the mutex
     * (`unsafeMergeReceived`), which checks that the staging is not stale.
     */
    private async mergeReceived(
        received: ReceivedProof,
        verdict: InstallableVerdict,
        persistChainData: (replayed: ReplayedPoint[]) => void
    ): Promise<MergeResult> {
        const staged = await this.stageMergeReceived(received, verdict);
        return this.withStateMutex(
            () =>
                this.unsafeMergeReceived(
                    received,
                    verdict,
                    staged,
                    persistChainData
                ),
            "persistSyncPayload"
        );
    }

    /**
     * Brings the stored proof of `forkId` up to this node's own final point
     * over its tail. Each new final point is appended,
     * and the result is brought to its minimal form (`tryMinimize`). It is
     * written only when it verifies from its anchor and nothing else wrote
     * its points meanwhile; a block appended meanwhile is kept, and a record
     * another write replaced at the same points is advanced again. Called for
     * the active fork only; never by the dispute audit. The state at a new
     * final point below the head is not held, except at the head the last
     * append replaced: it is replayed from the old
     * final point while the state mutex is held, outside the write queue (a
     * mutex holder can wait for that queue), and the advance runs again.
     */
    private async advanceStoredProof(forkId: ForkId): Promise<void> {
        let replayedFor: Hash | undefined;
        for (;;) {
            const waiting = await this.queueAdvance(forkId);
            // done, or the replayed state did not let it reach that point
            if (!waiting || waiting.finalized.hash === replayedFor) return;
            if (!(await this.replayFinalPoint(waiting))) return;
            replayedFor = waiting.finalized.hash;
        }
    }

    /**
     * Re-roots the stored proof at a newer anchor of its fork: hops at or
     * below `anchor` are dropped and the rest is kept, in its minimal form,
     * when it verifies from `anchor`. Otherwise the stored proof restarts at
     * `anchor`, when that is its final point or the point of a tail block,
     * and advances over its tail. Any other `anchor` keeps the stored proof.
     * The verdict says what the caller does: `Behind` when `anchor` is above
     * this node's head, `Conflict` when it is not on this node's history,
     * `Undecided` when the stored proof's points changed meanwhile or the
     * re-root failed; a record another write replaced at the same points is
     * re-rooted again. Without a stored proof of its fork, `anchor` is `Known` when
     * `knowsPoint` holds, else a `Conflict`.
     */
    private async reRootStoredProof(
        anchor: StateSnapshot
    ): Promise<ReRootVerdict> {
        // the state at an anchor in the open tail is replayed before the
        // write: the write queue cannot wait for the state mutex
        const held = await this.getHeldHistory(anchor.forkID);
        // a failed replay leaves the state unknown: the re-root then decides
        // as without it
        const encodedAnchorState =
            held &&
            (await this.stateAt(held, anchor).catch((error) => {
                this.logger.warn(
                    "Re-root: the replay to the new anchor failed",
                    {
                        anchor: LoggerUtils.getSnapshotMetadata(anchor),
                        error: errorMessage(error)
                    }
                );
                return undefined;
            }));
        return (
            (await this.enqueueStoredProofWrite(() =>
                this.tryReRootStoredProof(anchor, encodedAnchorState)
            )) ?? ReRootVerdict.Undecided
        );
    }

    /**
     * The stored proof of the fork whose genesis is installed: the genesis
     * alone with its state. A stored proof of that fork that holds a block is
     * kept; one that holds none restarts at `genesis`, which can be the same
     * fork opened at another time. Called in the install's synchronous step.
     */
    private resetStoredProof(
        genesis: StateSnapshot,
        encodedState: Bytes
    ): void {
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
     * encoded state after it, and queues an advance: the final point can
     * move with it. Called in the commit's synchronous step. False
     * when nothing is written: no stored proof of its fork, or a block that
     * is not at `nextHeight`, does not link to the head or does not commit
     * to `snapshot` and its state.
     */
    private appendBlock(block: Block, after: StatePoint): boolean {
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
        // the write prunes the outgoing head's state; the advance it
        // enables reads it here
        this.appendedOverHead = {
            snapshot: view.latest,
            encodedState: view.stored.encodedLatestState
        };
        this.writeStoredProof(forkId, toProvenHistory(view.stored), {
            tail: [...view.stored.tail, block.blockConfirmationStruct],
            ...this.toHeadPoint(after.snapshot, after.encodedState)
        });
        this.appendBases.set(
            this.storage.storedProofs.get(forkId)!,
            this.baseOf(view.stored)
        );
        if (block.onChainTimestamp !== undefined)
            this.setOnChainTimestamp(
                forkId,
                block.hash,
                block.onChainTimestamp
            );
        void this.advanceStoredProof(forkId);
        return true;
    }

    /**
     * Adds admitted `signatures` to the block of `forkId` with `blockHash`
     * (`signableBlock`) and queues the write they allow: on a tail block an
     * advance can move the final point; on a hop block, the first block of
     * a hop's run (the final block for the last hop), the proof is brought
     * to its minimal form again.
     * False when that is no such block (it is past or unknown) or none of
     * them is new.
     */
    private addSignatures(
        forkId: ForkId,
        blockHash: Hash,
        signatures: Iterable<Signature>
    ): boolean {
        const view = this.getView(forkId);
        if (!view) return false;
        const hopIndex = this.findHopBlockIndex(view, blockHash);
        if (hopIndex !== -1)
            return this.addHopBlockSignatures(view, hopIndex, signatures);
        const index = this.findTailIndex(view, blockHash);
        if (index === -1) return false;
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
        void this.advanceStoredProof(forkId);
        return true;
    }

    /**
     * Records when the block with `blockHash` was posted on chain: a tail
     * block of `forkId`. False when it is not one.
     */
    private setOnChainTimestamp(
        forkId: ForkId,
        blockHash: Hash,
        timestamp: Timestamp
    ): boolean {
        const view = this.getView(forkId);
        const isTailBlock =
            !!view && this.findTailIndex(view, blockHash) !== -1;
        if (isTailBlock) this.onChainTimestamps.set(blockHash, timestamp);
        return isTailBlock;
    }

    /**
     * The stored proof an installable `verdict` of `received` gives
     * (`unsafeMergeReceived` writes it). Its chain reads run here, before the
     * mutex is taken; undefined when it gives none now.
     */
    private stageMergeReceived(
        received: ReceivedProof,
        verdict: InstallableVerdict
    ): Promise<StagedProofWrite | undefined> {
        const forkId = verdict.walk.finalizedSnapshot.forkID;
        return verdict.kind === "compacted"
            ? Promise.resolve(this.stageCompaction(forkId, verdict))
            : this.stageReceivedProof(
                  received.stateProof,
                  received.evidence,
                  verdict.walk,
                  received.genesis
              );
    }

    /**
     * Writes an installable `verdict` of `received` (`classify`): from an
     * earlier base the blocks up to the final point are replayed first, then
     * the `staged` stored proof (`stageMergeReceived`) is written with
     * `persistChainData` in one synchronous step, which also installs the
     * walk's final point unless this node's height on its fork is already at
     * or above it. Existing data is never overwritten. `Stale`: the stored
     * proof changed since the verdict or the staging, or cannot be stored now
     * (no fault of the sender). `Aborted`: a checked block now conflicts with
     * an executed one, or the replay or the install failed. The caller holds
     * the mutex.
     */
    private async unsafeMergeReceived(
        received: ReceivedProof,
        verdict: InstallableVerdict,
        staged: StagedProofWrite | undefined,
        persistChainData: (replayed: ReplayedPoint[]) => void
    ): Promise<MergeResult> {
        const { walk, base } = verdict;
        const finalized = walk.finalizedSnapshot;
        const forkId = finalized.forkID;
        // verified history conflicting with what this peer executed: abort
        if (this.findExecutedConflicts(received.stateProof, walk).length > 0)
            return MergeResult.Aborted;
        const replayed = await this.unsafeReplay(base, base.blocks);
        if (!replayed) return MergeResult.Aborted;
        const { encodedState } = replayed.at(-1) ?? base;
        // the stored proof the walk proves, written with the install
        const storedProof =
            staged && finalized.commitsToState(encodedState)
                ? staged
                : undefined;
        if (!storedProof) return MergeResult.Stale;
        let isStale = false;
        const persist = () => {
            // the stored proof changed since it was staged: abort
            // rather than install without it
            if (storedProof.isStale()) {
                isStale = true;
                return false;
            }
            persistChainData(replayed);
            storedProof.write(encodedState);
            return true;
        };
        const failed = () =>
            isStale ? MergeResult.Stale : MergeResult.Aborted;

        // the install is monotonic: on the same fork it never moves
        // the height the live pipeline executes at down
        const finalHeight = finalized.isGenesis ? -1 : finalized.blockHeight;
        const localLatestHeight = this.nextHeight(forkId) - 1;
        const holdsFinalPoint =
            this.getActiveForkId() === forkId &&
            localLatestHeight >= finalHeight;
        if (holdsFinalPoint) {
            if (!persist()) return failed();
            this.logger.info(
                "Sync keeps the local state: it already holds the installed point or a later one",
                { forkId, finalHeight, localLatestHeight }
            );
            return MergeResult.Merged;
        }
        // an abort after the VM write restores the VM
        const installed = await this.ports.installLatestState(
            finalized,
            encodedState,
            persist
        );
        return installed ? MergeResult.Merged : failed();
    }

    /**
     * The stored proof a verified sync proof gives, for `write` to store in
     * the install's synchronous step. From this node's own final point it is
     * the stored hops plus the received hops above it, in the minimal form an
     * own advance gives; from an anchor (or the genesis) the received hops
     * alone. `write` stores only a later final point than the one then
     * stored, with the state at the walk's final point. `isStale` is true
     * when a proof that extends the stored one finds the stored proof
     * changed since: the install then aborts, so it never commits without
     * its proof. `genesis` is the
     * proof's fork genesis, which the install may store. Undefined, and
     * nothing to install, when the received proof gives no stored proof: its
     * last run cannot be cut (the consumed inbound run is not held), the
     * stored final point moved, or a final point without a hop has no block.
     */
    private async stageReceivedProof(
        stateProof: StateProofStruct,
        evidence: StateProofEvidence,
        walk: ProofTierWalk,
        genesis: StateSnapshot
    ): Promise<StagedProofWrite | undefined> {
        const finalized = walk.finalizedSnapshot;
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
        const appended = {
            anchorSnapshot: held?.anchorSnapshot ?? start.toStruct(),
            hops: [...(held?.hops ?? []), ...received],
            finalizedSnapshot: finalized.toStruct()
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
                if (extendsStored && !this.isUnchangedSince(current, read))
                    return true;
                // executed past this final point, on blocks that skip it
                return (
                    this.nextHeight(forkId) > finalized.blockHeight &&
                    !!current &&
                    !getHeldHead()
                );
            },
            write: (encodedFinalizedState) => {
                if (isKept(this.storage.storedProofs.get(forkId))) return;
                // the install of this final point: no executed block above it
                this.writeStoredProof(
                    forkId,
                    { ...candidate, encodedFinalizedState },
                    getHeldHead() ?? {
                        ...this.toHead(finalized, encodedFinalizedState),
                        tail: pointBlock
                    }
                );
            }
        };
    }

    /**
     * A proof that verified only from a start below this peer's own final
     * point is not installed: the peer keeps its stored proof and state.
     * When a final-history kill holds with this peer's final history as F,
     * the proof is a side chain: the received proof loses. In the reverse
     * direction the proof's final history kills this peer's own proof (the
     * one its dispute would carry, through its latest block with the tail,
     * `tryBuildStateProof`; F comes from the received hops,
     * `getReceivedFinalHistory`): its own history loses. Both directions:
     * both lose. When a kill holds against the received proof and one of
     * its supporters is no double signer of a block pair, the verdict
     * carries the fraud proof that the two final histories conflict, with
     * the received proof as its history (`proveConflictingFinalHistories`).
     * Otherwise a held block that differs from a checked one is a
     * conflict no kill decides; with none, the proof shows no conflict but
     * cannot be checked from the final point (`undecided`), or it is an old
     * proof (`known`) when it ends below the final point.
     */
    private async classifyBelowFinalPoint(
        received: ReceivedProof,
        walk: ProofTierWalk,
        isBelowFinalPoint: boolean
    ): Promise<ProofVerdict> {
        const { stateProof, evidence } = received;
        const forkId = walk.finalizedSnapshot.forkID;
        const blockPairs = this.findHeldConflicts(forkId, stateProof, walk);
        const kills = await this.ports.findFinalHistoryKills(
            forkId,
            stateProof,
            evidence,
            await this.getOwnFinalHistory(forkId)
        );
        const own = await this.tryBuildStateProof(forkId);
        const reverseKills = own
            ? await this.ports.findFinalHistoryKills(
                  forkId,
                  own.stateProof,
                  own.evidence,
                  await this.getReceivedFinalHistory(
                      forkId,
                      stateProof,
                      evidence,
                      walk
                  )
              )
            : [];
        const loser =
            kills.length > 0
                ? reverseKills.length > 0
                    ? ConflictLoser.Both
                    : ConflictLoser.Received
                : reverseKills.length > 0
                  ? ConflictLoser.Own
                  : undefined;
        if (!loser && blockPairs.length === 0) {
            if (!isBelowFinalPoint) return { kind: "undecided", walk };
            const compaction = await this.findBelowFinalPointCompaction(
                received,
                walk
            );
            return compaction
                ? { kind: "known", isBelowFinalPoint: true, walk, compaction }
                : { kind: "known", isBelowFinalPoint: true, walk };
        }
        const pairs = this.withDoubleSigners(blockPairs);
        // a pair proves its double signers (never this peer)
        const proven = new Set([
            this.ports.getSignerAddress(),
            ...pairs.flatMap(({ doubleSigners }) => [...doubleSigners])
        ]);
        const supporters = [
            ...new Set(kills.flatMap(({ slashes }) => slashes))
        ];
        // the proof of the two conflicting final histories is built for a
        // supporter no pair proves: no pair, or a virtual vote only
        const finalHistoriesProof = supporters.some(
            (supporter) => !proven.has(supporter)
        )
            ? await this.ports.proveConflictingFinalHistories(
                  forkId,
                  stateProof,
                  evidence,
                  kills
              )
            : undefined;
        return this.toConflict(walk, pairs, {
            loser,
            doubleSigners: supporters,
            finalHistoriesProof,
            isFromFinalPoint: false,
            isBelowFinalPoint
        });
    }

    /**
     * A conflict verdict: its basis is a same-height pair when one exists,
     * else an inbound regression. Each pair carries its double signers.
     */
    private toConflict(
        walk: ProofTierWalk,
        blockPairs: DoubleSignedPair[],
        found: {
            loser?: ConflictLoser;
            doubleSigners: Address[];
            finalHistoriesProof?: ConflictingFinalHistoriesProofStruct;
            isFromFinalPoint: boolean;
            isBelowFinalPoint: boolean;
        }
    ): ProofVerdict {
        const forkId = walk.finalizedSnapshot.forkID;
        return {
            kind: "conflict",
            basis:
                blockPairs.length > 0
                    ? ConflictBasis.SameHeight
                    : ConflictBasis.InboundRegression,
            ...found,
            blockPairs,
            walk,
            ownPoint:
                this.getView(forkId)?.finalized ??
                getGenesisSnapshot(this.storage, forkId),
            receivedPoint: walk.finalizedSnapshot
        };
    }

    /** Each pair with its double signers. */
    private withDoubleSigners(blockPairs: BlockPair[]): DoubleSignedPair[] {
        return blockPairs.map((pair) => ({
            ...pair,
            doubleSigners: findDoubleSigners(
                pair.held,
                pair.received,
                this.ports.getSignerAddress()
            )
        }));
    }

    /**
     * Each block `walk` checked of a synced `stateProof` that conflicts with
     * the block this peer executed at its height: each kept milestone from
     * its first block, the run holding the start from the start block,
     * selected by position as the walk selects them. The last milestone's
     * blocks from the walk's tail, by block identity also where the proof
     * repeats one earlier, are left to their own replay.
     */
    private findExecutedConflicts(
        stateProof: StateProofStruct,
        walk: ProofTierWalk
    ): BlockPair[] {
        const start = walk.start;
        const lastIndex = stateProof.milestones.length - 1;
        const tail = new Set<Hash>();
        const kept: Block[] = [];
        stateProof.milestones.forEach((milestone, i) => {
            const blocks = milestone.blockConfirmations.map((confirmation) =>
                Block.tryFromBlockConfirmation(confirmation)
            );
            const first = blocks[0];
            const last = blocks.at(-1);
            // wholly below the start: dropped by the walk, never verified
            if (start && (!last || last.height < start.blockHeight)) return;
            const holdsStart = !!start && first!.height <= start.blockHeight;
            const fromIndex = holdsStart
                ? start!.blockHeight - first!.height
                : 0;
            blocks.forEach((block, j) => {
                if (j < fromIndex) return;
                if (i === lastIndex && j >= walk.replayBlockIndex)
                    tail.add(block!.hash);
                else kept.push(block!);
            });
        });
        return kept.flatMap((block) => {
            if (tail.has(block.hash)) return [];
            const executed = this.executedBlock(block.forkId, block.height);
            return executed && !executed.equals(block)
                ? [{ held: executed, received: block }]
                : [];
        });
    }

    /**
     * Each block of `stateProof` above `walk`'s start with a different block
     * this peer executed at that coordinate (`executedBlock`).
     */
    private findHeldConflicts(
        forkId: ForkId,
        stateProof: StateProofStruct,
        walk: ProofTierWalk
    ): BlockPair[] {
        const startHeight = walk.start?.blockHeight ?? -1;
        const pairs: BlockPair[] = [];
        for (const { blockConfirmations } of stateProof.milestones)
            for (const confirmation of blockConfirmations) {
                const block = Block.tryFromBlockConfirmation(confirmation);
                if (
                    !block ||
                    block.forkId !== forkId ||
                    block.height <= startHeight
                )
                    continue;
                const held = this.executedBlock(forkId, block.height);
                if (held && held.hash !== block.hash)
                    pairs.push({ held, received: block });
            }
        return pairs;
    }

    /**
     * The height of a block of `stateProof` above this node's final point
     * (above `walk`'s start without a stored proof) that carries this node's
     * signature while it holds no block at that height: it signed a block it
     * lost. Undefined when there is none.
     */
    private findLostOwnBlock(
        forkId: ForkId,
        stateProof: StateProofStruct,
        walk: ProofTierWalk
    ): BlockHeight | undefined {
        const view = this.getView(forkId);
        const fromHeight = view
            ? view.firstOpenHeight
            : (walk.start?.blockHeight ?? -1) + 1;
        const signer = this.ports.getSignerAddress();
        for (const { blockConfirmations } of stateProof.milestones)
            for (const confirmation of blockConfirmations) {
                const block = Block.tryFromBlockConfirmation(confirmation);
                if (
                    block &&
                    block.forkId === forkId &&
                    block.height >= fromHeight &&
                    !this.executedBlock(forkId, block.height) &&
                    block.acceptedSignerAddresses.has(signer)
                )
                    return block.height;
            }
        return undefined;
    }

    /**
     * The received hops from this node's anchor to its own final point,
     * when they prove it with fewer hops, or as many and fewer bytes, than
     * the stored proof (rule M4). Undefined otherwise. The verdict's walk
     * may have proved none of these hops: one from the own final point
     * checks only the run holding it (a responder's proof built before this
     * node's signature on its final block arrived). So they are proven from
     * the anchor here, and a last run without every signer of its hop is
     * no compaction.
     */
    private async findCompaction(
        received: ReceivedProof,
        walk: ProofTierWalk,
        view: StoredProofView
    ): Promise<StoredProofCompaction | undefined> {
        const record = view.stored;
        const anchor = StateSnapshot.from(record.anchorSnapshot);
        const hops = await this.getReceivedHops(
            received.stateProof,
            received.evidence,
            walk,
            anchor
        );
        if (
            !hops ||
            hops.length === 0 ||
            !this.isSmallerProof(anchor.forkID, hops, record.hops)
        )
            return undefined;
        const candidate = { ...toProvenHistory(record), hops };
        return (await this.isProvenFromAnchor(candidate))
            ? { record, hops }
            : undefined;
    }

    /**
     * The compaction a verified `received` proof gives that agrees with this
     * node's record and ends below its final point: the received hops from
     * the record's anchor to the proof's final point, then the record's hops
     * above that point, brought to the minimal form (`tryMinimize`).
     * Undefined when that is not smaller than the record's hops or does not
     * verify from its anchor.
     */
    private async findBelowFinalPointCompaction(
        received: ReceivedProof,
        walk: ProofTierWalk
    ): Promise<StoredProofCompaction | undefined> {
        const view = this.getView(walk.finalizedSnapshot.forkID);
        if (!view) return undefined;
        const record = view.stored;
        const anchor = StateSnapshot.from(record.anchorSnapshot);
        const receivedHops = await this.getReceivedHops(
            received.stateProof,
            received.evidence,
            walk,
            anchor
        );
        if (!receivedHops || receivedHops.length === 0) return undefined;
        const receivedHeight = walk.finalizedSnapshot.blockHeight;
        const heldAbove = record.hops.filter(
            ({ snapshot }) =>
                StateSnapshot.from(snapshot).blockHeight > receivedHeight
        );
        const minimal = await this.tryMinimize({
            ...toProvenHistory(record),
            hops: [...receivedHops, ...heldAbove]
        });
        return minimal &&
            this.isSmallerProof(anchor.forkID, minimal.hops, record.hops)
            ? { record, hops: minimal.hops }
            : undefined;
    }

    /** Whether `hops` are a smaller proof than `than`: fewer hops, else as many in fewer bytes. */
    private isSmallerProof(
        forkId: ForkId,
        hops: StoredProofHop[],
        than: StoredProofHop[]
    ): boolean {
        if (hops.length !== than.length) return hops.length < than.length;
        const toBytes = (proofHops: StoredProofHop[]) =>
            dataLength(
                Codec.encode(
                    this.toProofInput(forkId, proofHops).stateProof,
                    Type.StateProof
                )
            );
        return toBytes(hops) < toBytes(than);
    }

    /** The write of a `compacted` verdict: its hops replace the record's while no write but an append replaced the record. */
    private stageCompaction(
        forkId: ForkId,
        { record, hops }: StoredProofCompaction
    ): StagedProofWrite {
        const isStale = () =>
            !this.isUnchangedSince(
                this.storage.storedProofs.get(forkId),
                record
            );
        return {
            isStale,
            write: () => {
                const current = this.storage.storedProofs.get(forkId)!;
                this.writeStoredProof(
                    forkId,
                    { ...toProvenHistory(current), hops },
                    {
                        tail: current.tail,
                        latestSnapshot: current.latestSnapshot,
                        encodedLatestState: current.encodedLatestState
                    }
                );
                this.logger.debug(
                    "Stored proof compacted by a received proof",
                    {
                        forkId,
                        hopCount: hops.length
                    }
                );
            }
        };
    }

    /**
     * The verified point with a held state: the walk's final point with this
     * peer's own state or the served state, else an earlier point of the
     * last run (or the genesis before block 0) whose served state the run's
     * next blocks carry to the final point. An earlier point must link by
     * hash to the verified final block, so the replay can only reach the
     * verified state. A later point would skip unfinalized blocks: none.
     */
    private getReplayBase(
        received: ReceivedProof,
        walk: ProofTierWalk,
        lastRun: (Block | undefined)[]
    ): ReplayBase | undefined {
        const finalized = walk.finalizedSnapshot;
        const ownState = this.storage.stateMachineStates.getStateMachineState(
            finalized.stateMachineStateHash
        );
        const servedState = received.encodedFinalizedState;
        const servedHash = hash(servedState);
        if (ownState !== undefined || finalized.commitsToState(servedState))
            return {
                snapshot: finalized,
                encodedState: ownState ?? servedState,
                blocks: []
            };
        // the verified final block is the one before the walk's tail
        const finalIndex = walk.replayBlockIndex - 1;
        const linksToFinal = (from: number) => {
            for (let i = from; i < finalIndex; i++) {
                const [lower, upper] = [lastRun[i], lastRun[i + 1]];
                if (!lower || !upper || upper.previousBlockHash !== lower.hash)
                    return false;
            }
            return true;
        };
        // every block of a linked run decoded
        const getRun = (from: number) =>
            lastRun.slice(from, finalIndex + 1) as Block[];
        const genesis = received.genesis;
        const first = lastRun[0];
        if (
            genesis.stateMachineStateHash === servedHash &&
            first?.height === 0 &&
            first.previousBlockHash === genesis.hash &&
            linksToFinal(0)
        )
            return {
                snapshot: genesis,
                encodedState: servedState,
                blocks: getRun(0)
            };
        for (const struct of received.evidence.milestoneSnapshots) {
            const snapshot = StateSnapshot.from(struct);
            if (snapshot.stateMachineStateHash !== servedHash) continue;
            const index = lastRun.findIndex(
                (block) => block?.stateSnapshotHash === snapshot.hash
            );
            if (index !== -1 && index < finalIndex && linksToFinal(index))
                return {
                    snapshot,
                    encodedState: servedState,
                    blocks: getRun(index + 1)
                };
        }
        return undefined;
    }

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
                hops.length === 0 ? start.snapshot : walk.finalizedSnapshot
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
    private enqueueStoredProofWrite<T>(
        write: () => Promise<T>
    ): Promise<T | undefined> {
        const next = this.storedProofWrites.then(write).catch((error) => {
            this.logger.warn("Stored proof update failed; it is kept", {
                error: errorMessage(error)
            });
            return undefined;
        });
        this.storedProofWrites = next.then(() => undefined);
        return next;
    }

    /** Queues `tryAdvanceStoredProof`; a request before it starts joins it. */
    private queueAdvance(forkId: ForkId): Promise<WaitingAdvance | undefined> {
        if (this.queuedAdvance?.forkId === forkId)
            return this.queuedAdvance.done;
        const done = this.enqueueStoredProofWrite(() => {
            if (this.queuedAdvance?.done === done)
                this.queuedAdvance = undefined;
            return this.tryAdvanceStoredProof(forkId);
        });
        this.queuedAdvance = { forkId, done };
        return done;
    }

    /**
     * Replays the state at the final point `waiting` names from the history
     * it was read in (`stateAt`), once per final point; true when it is now
     * held for the advance.
     */
    private replayFinalPoint({
        held,
        finalized
    }: WaitingAdvance): Promise<boolean> {
        if (this.finalPointReplay?.snapshotHash !== finalized.hash) {
            const done = this.stateAt(held, finalized)
                .then((encodedState) => {
                    if (encodedState === undefined) {
                        this.logger.warn(
                            "Stored proof not advanced: the tail does not replay to the new final point",
                            {
                                finalized:
                                    LoggerUtils.getSnapshotMetadata(finalized)
                            }
                        );
                        return false;
                    }
                    this.replayedFinalPoint = {
                        snapshot: finalized,
                        encodedState
                    };
                    return true;
                })
                .catch((error) => {
                    this.logger.warn(
                        "Stored proof not advanced: the replay to the new final point failed",
                        { error: errorMessage(error) }
                    );
                    return false;
                });
            this.finalPointReplay = { snapshotHash: finalized.hash, done };
        }
        return this.finalPointReplay.done;
    }

    /**
     * The advance of `forkId` (`advanceStoredProof`) in the write queue.
     * Returns what it waits for when the state at the new final point is
     * not held: the caller replays it outside the queue.
     */
    private async tryAdvanceStoredProof(
        forkId: ForkId
    ): Promise<WaitingAdvance | undefined> {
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
        const finalized = this.getSnapshotFromMilestone(milestones.at(-1)!)!;
        const encodedFinalizedState = this.getFinalPointState(finalized);
        if (encodedFinalizedState === undefined)
            return { held: this.toHeldHistory(view), finalized };
        const advanced = await this.tryAppendFinalPoints(
            proven,
            milestones.map((milestone) => ({
                milestone,
                snapshot: this.getSnapshotFromMilestone(milestone)!.toStruct()
            })),
            encodedFinalizedState
        );
        if (!advanced) return;
        // the fork changed meanwhile: writing would drop the new fork's proof
        if (forkId !== this.getActiveForkId()) return;
        // a sync install or a reset wrote meanwhile: its proof is kept
        const current = this.storage.storedProofs.get(forkId);
        if (!this.isSamePoints(current, read)) return;
        // another write replaced the record at the same points (a late
        // signature): the advance is computed again from it
        if (!this.isUnchangedSince(current, read))
            return this.tryAdvanceStoredProof(forkId);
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
        this.replayedFinalPoint = undefined;
        this.appendedOverHead = undefined;
        this.logger.debug("Stored proof advanced", {
            forkId,
            finalized: LoggerUtils.getSnapshotMetadata(advancedTo),
            hopCount: advanced.hops.length
        });
        this.ports.onStoredProofAdvanced(forkId);
    }

    /** The state at `finalized` when held: in storage (the head's), else the head the last append replaced, else the one replayed for it. */
    private getFinalPointState(finalized: StateSnapshot): Bytes | undefined {
        return (
            this.storage.stateMachineStates.getStateMachineState(
                finalized.stateMachineStateHash
            ) ??
            (this.appendedOverHead?.snapshot.hash === finalized.hash
                ? this.appendedOverHead.encodedState
                : undefined) ??
            (this.replayedFinalPoint?.snapshot.hash === finalized.hash
                ? this.replayedFinalPoint.encodedState
                : undefined)
        );
    }

    /**
     * `proven` with the final points of `newHops` (in order, each proven from
     * the one before) and `encodedFinalizedState` at the last one, in its
     * minimal form. Undefined when the result does not verify from the anchor.
     */
    private async tryAppendFinalPoints(
        proven: ProvenHistory,
        newHops: StoredProofHop[],
        encodedFinalizedState: Bytes
    ): Promise<ProvenHistory | undefined> {
        const finalized = StateSnapshot.from(newHops.at(-1)!.snapshot);
        const advanced = await this.tryProveMinimal({
            anchorSnapshot: proven.anchorSnapshot,
            hops: [...proven.hops, ...newHops],
            finalizedSnapshot: finalized.toStruct(),
            encodedFinalizedState
        });
        if (!advanced)
            this.logger.warn("Stored proof not advanced", {
                forkId: finalized.forkID,
                finalized: LoggerUtils.getSnapshotMetadata(finalized)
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
    private async tryMinimize<
        T extends Omit<ProvenHistory, "encodedFinalizedState">
    >(proof: T): Promise<T | undefined> {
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
    private async isProvenFromAnchor(
        proof: Omit<ProvenHistory, "encodedFinalizedState">
    ): Promise<boolean> {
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
            walk.finalizedSnapshot.hash ===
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

    /**
     * The index of the hop whose hop block, the first block of its run, has
     * `blockHash` (the last hop's is the final block), else -1.
     */
    private findHopBlockIndex(view: StoredProofView, blockHash: Hash): number {
        return view.stored.hops.findIndex(
            ({ milestone }) =>
                this.decode(milestone.blockConfirmations[0]).hash === blockHash
        );
    }

    /**
     * Adds `signatures` to the hop block of `hops[hopIndex]`, admitted
     * against that hop's union, and queues a write of the proof in its
     * minimal form: a late signature can let that hop's run cover the hop
     * before it.
     */
    private addHopBlockSignatures(
        view: StoredProofView,
        hopIndex: number,
        signatures: Iterable<Signature>
    ): boolean {
        const { stored } = view;
        const forkId = view.finalized.forkID;
        const proven = toProvenHistory(stored);
        const hop = proven.hops[hopIndex];
        const [hopBlock, ...rest] = hop.milestone.blockConfirmations;
        const block = this.copyOf(this.decode(hopBlock));
        const heldCount = block.confirmationSignatures.size;
        block.expandSignatures([...signatures]);
        if (block.confirmationSignatures.size === heldCount) return false;
        const hops = proven.hops.map((held, index) =>
            index === hopIndex
                ? {
                      milestone: {
                          blockConfirmations: [
                              block.blockConfirmationStruct,
                              ...rest
                          ]
                      },
                      snapshot: hop.snapshot
                  }
                : held
        );
        const { tail, latestSnapshot, encodedLatestState } = stored;
        this.writeStoredProof(
            forkId,
            { ...proven, hops },
            { tail, latestSnapshot, encodedLatestState }
        );
        void this.enqueueStoredProofWrite(() =>
            this.tryCompactStoredProof(forkId)
        );
        return true;
    }

    /**
     * Writes the smaller hops of `compaction` (a `known` verdict below the
     * final point) as the stored proof's hops of `forkId`, after the writes
     * queued before it. False when a write other than an append replaced
     * the record since the verdict: nothing is written.
     */
    private async applyCompaction(
        forkId: ForkId,
        compaction: StoredProofCompaction
    ): Promise<boolean> {
        const isWritten = await this.enqueueStoredProofWrite(async () => {
            const staged = this.stageCompaction(forkId, compaction);
            if (staged.isStale()) return false;
            staged.write(compaction.record.encodedFinalizedState);
            return true;
        });
        return isWritten ?? false;
    }

    /**
     * Writes the stored proof of `forkId` in its minimal form, when that
     * verifies from its anchor and nothing else wrote its points meanwhile.
     * A record another write replaced at the same points is compacted again.
     */
    private async tryCompactStoredProof(forkId: ForkId): Promise<void> {
        const read = this.storage.storedProofs.get(forkId);
        if (!read) return;
        const minimal = await this.tryMinimize(toProvenHistory(read));
        if (!minimal) return;
        const current = this.storage.storedProofs.get(forkId);
        if (!this.isSamePoints(current, read)) return;
        // another write replaced the record at the same points (a late
        // signature): the minimal form is computed again from it
        if (!this.isUnchangedSince(current, read))
            return this.tryCompactStoredProof(forkId);
        const { tail, latestSnapshot, encodedLatestState } = current!;
        this.writeStoredProof(forkId, minimal, {
            tail,
            latestSnapshot,
            encodedLatestState
        });
        this.logger.debug("Stored proof compacted", {
            forkId,
            hopCount: minimal.hops.length
        });
    }

    private async tryReRootStoredProof(
        anchor: StateSnapshot,
        encodedAnchorState: Bytes | undefined
    ): Promise<ReRootVerdict> {
        const forkId = anchor.forkID;
        const read = this.storage.storedProofs.get(forkId);
        if (!read)
            return this.knowsPoint(anchor)
                ? ReRootVerdict.Known
                : ReRootVerdict.Conflict;
        if (!this.isLaterAnchor(anchor, read)) return ReRootVerdict.Known;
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
            reRooted = this.tryStartProof(anchor, encodedAnchorState);
            isRestart = true;
        }
        const current = this.storage.storedProofs.get(forkId);
        if (!this.isSamePoints(current, read)) return ReRootVerdict.Undecided;
        // another write replaced the record at the same points (a late
        // signature): the re-root is computed again from it
        if (!this.isUnchangedSince(current, read))
            return this.tryReRootStoredProof(anchor, encodedAnchorState);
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
            // above the head this node is behind the chain; at or below it
            // the anchor is not a point of its history
            return anchor.blockHeight >= this.nextHeight(forkId)
                ? ReRootVerdict.Behind
                : ReRootVerdict.Conflict;
        }
        this.writeStoredProof(forkId, reRooted, head);
        // a restart at the anchor proves the later final points again; a
        // state it waits for is replayed after this write
        if (isRestart && (await this.tryAdvanceStoredProof(forkId)))
            void this.advanceStoredProof(forkId);
        return ReRootVerdict.ReRooted;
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
     * point or head: the state after an open tail block is replayed from the
     * final point (`stateAt`). The fork genesis state stays while the genesis
     * is the anchor: a replay from the anchor executes its first block on it.
     */
    private prune(forkId: ForkId, { stored }: StoredProofView): void {
        const pruned = this.storage.prunePoints(
            forkId,
            new Set([
                this.hashOf(stored.finalizedSnapshot),
                this.hashOf(stored.latestSnapshot),
                ...(StateSnapshot.from(stored.anchorSnapshot).isGenesis
                    ? [this.hashOf(stored.anchorSnapshot)]
                    : [])
            ]),
            new Set([
                ...this.getPoints(stored).map((struct) => this.hashOf(struct)),
                ...stored.tail.map(
                    (confirmation) =>
                        this.decode(confirmation).stateSnapshotHash
                )
            ])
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

    /** The proof of `start` alone, with its state (`encodedStartState`, else held); undefined when that state is not known. */
    private tryStartProof(
        start: StateSnapshot,
        encodedStartState?: Bytes
    ): ProvenHistory | undefined {
        const encodedState =
            encodedStartState ??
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
        proven: Omit<ProvenHistory, "encodedFinalizedState">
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

    /** What `view`'s stored proof holds above its last hop, read in this one step. */
    private toHeldHistory(view: StoredProofView): HeldHistory {
        const { stored, finalized, latest } = view;
        return {
            localFinalized: stored.hops.length > 0 ? finalized : undefined,
            finalPoint: {
                snapshot: finalized,
                encodedState: stored.encodedFinalizedState
            },
            openTail: this.getOpenTail(view),
            head: { snapshot: latest, encodedState: stored.encodedLatestState }
        };
    }

    /** `stateAt` with `replay` for the open tail. */
    private async getStateAt(
        held: HeldHistory,
        snapshot: StateSnapshot,
        replay: UnsafeReplay
    ): Promise<Bytes | undefined> {
        for (const point of [held.finalPoint, held.head])
            if (point.snapshot.hash === snapshot.hash)
                return point.encodedState;
        const index = held.openTail.findIndex(
            (block) => block.stateSnapshotHash === snapshot.hash
        );
        if (index === -1) return undefined;
        const points = await replay(
            held.finalPoint,
            held.openTail.slice(0, index + 1)
        );
        return points?.at(-1)?.encodedState;
    }

    private toView(stored: StoredProof): StoredProofView {
        const latest = StateSnapshot.from(stored.latestSnapshot);
        const finalized = StateSnapshot.from(stored.finalizedSnapshot);
        // only an anchor without a hop can be the fork genesis: block 0's
        // snapshot keeps the genesis data when block 0 changes nothing
        const firstOpenHeight =
            stored.hops.length === 0 && finalized.isGenesis
                ? 0
                : finalized.blockHeight + 1;
        // the head is the last tail block's snapshot, else the final point
        const nextHeight =
            stored.tail.length > 0 ? latest.blockHeight + 1 : firstOpenHeight;
        return {
            stored,
            latest,
            finalized,
            finalizedHash: this.hashOf(stored.finalizedSnapshot),
            nextHeight,
            tailStart: nextHeight - stored.tail.length,
            firstOpenHeight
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
            (view.nextHeight === 0
                ? view.latest.hash
                : this.findBlock(view, view.nextHeight - 1)?.hash)
        );
    }

    /**
     * The hops a verified proof proves above `start`, each milestone with
     * its snapshot. The last one keeps only its signature run: its tail is
     * executed history, not part of the stored proof. Undefined when that
     * run cannot be cut: its consumed inbound run is not held, or it lacks
     * a signature of one of its hop's signers. A walk proves no received
     * run at or below its own start, so a `start` below the walk's (the
     * anchor in `findCompaction`, when the walk passed from this node's own
     * final point) can select a run that does not prove its hop.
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
        if (!signers || !this.isSignedBy(last, signers)) return undefined;
        hops[lastIndex] = this.cutRun(last, signers);
        return hops;
    }

    /** The walk of `stateProof` from the trusted `start` on the local diamond, else the chain's walk. */
    private async walkFromStart(
        forkId: ForkId,
        stateProof: StateProofStruct,
        evidence: StateProofEvidence,
        start: StateSnapshot
    ): Promise<ProofTierWalk> {
        const input = toWalkInput(this.channelId, forkId, stateProof, evidence);
        const localWalk = await this.walkAt(
            ProofTier.LocalFinalized,
            input,
            start
        );
        // a lagging mirror can leave a hop unproven locally (plan: being
        // behind must not make the proof invalid): the chain's walk decides
        return localWalk.valid
            ? localWalk
            : this.walkAt(ProofTier.Chain, input);
    }

    /**
     * One tier's walk of `input`: from the trusted `start` on the local
     * diamond when one is given, else from the anchor of the local diamond
     * or, for the chain tier, of the chain. Every tier walk runs here.
     */
    private async walkAt(
        tier: ProofTier,
        input: ProofWalkInputStruct,
        start?: StateSnapshot
    ): Promise<ProofTierWalk> {
        const result = start
            ? await this.localDiamondContract.verifyMilestonesFromTrustedStart.staticCall(
                  input,
                  start.toStruct()
              )
            : tier === ProofTier.Chain
              ? await this.stateChannelManagerContract.verifyMilestones.staticCall(
                    input
                )
              : await this.localDiamondContract.verifyMilestones.staticCall(
                    input
                );
        return this.toTierWalk(tier, result);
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
        return walk.valid && walk.finalizedSnapshot.blockHeight === finalHeight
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

    /**
     * Whether `current` is `read`, or `read` with blocks appended since: no
     * other write replaced the record between the two reads. Records are
     * replaced, never changed in place.
     */
    private isUnchangedSince(
        current: StoredProof | undefined,
        read: StoredProof | undefined
    ): boolean {
        if (!current || !read) return current === read;
        return this.baseOf(current) === this.baseOf(read);
    }

    /** The record the appends that wrote `record` started from; `record` itself when no append wrote it. */
    private baseOf(record: StoredProof): StoredProof {
        return this.appendBases.get(record) ?? record;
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
