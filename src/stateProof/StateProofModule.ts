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
    type StateProofEvidence
} from "./types";
import { Block, BlockCoordinates, StateProof, StateSnapshot } from "@/models";
import type EventSyncService from "@/stateManager/eventSync/EventSyncService";
import type Storage from "@/storage";
import type { PrunedHistory } from "@/storage/Storage";
import type {
    ProofHead,
    ProvenHistory,
    StoredProof,
    StoredProofHop
} from "@/types/disputes";
import {
    Address,
    BlockHeight,
    Bytes,
    ChannelId,
    ForkId,
    Hash,
    Signature
} from "@/types/types";
import { difference, hash, Logger } from "@/utils";
import { config } from "@/utils/config";
import { errorMessage } from "@/utils/errorMessage";
import type { LocalDiamondContract } from "@/utils/localDiamond";
import { LoggerUtils } from "@/utils/LoggerUtils";
import { StateChannelManagerInterface } from "@typechain-types";
import type {
    ProofWalkInputStruct,
    ProofWalkResultStructOutput
} from "@typechain-types/contracts/V1/StateChannelManagerInterface";
import { StateSnapshotStruct } from "@typechain-types/contracts/V1/types/DataTypes";
import {
    MilestoneProofStruct,
    StateProofStruct
} from "@typechain-types/contracts/V1/types/ProofTypes";

/**
 * StateProofModule owns the one state proof this node keeps, for its active
 * fork: it advances, re-roots and resets it, and builds every proof this node
 * gives out from it. It also holds the executed tail above the final point
 * and the state at its head. No other module writes a hop, the final point,
 * a tail block or the head.
 */
class StateProofModule {
    // every async write of the stored proof runs here in order; readers
    // wait for the writes queued before them
    private storedProofWrites: Promise<void> = Promise.resolve();
    // the queued advance that has not started yet: a later request joins it
    private queuedAdvance?: { forkId: ForkId; done: Promise<void> };
    /** prunes the history the stored proof no longer needs (`PRUNE_HISTORY`) */
    pruneHistory = config.PRUNE_HISTORY;

    constructor(
        private storage: Storage,
        private eventSyncService: EventSyncService,
        private logger: Logger,
        /** the channel is set after construction, so it is read on use */
        private readonly getChannelId: () => ChannelId,
        /** the fork this node executes: only its stored proof advances */
        private readonly getActiveForkId: () => ForkId,
        private readonly localDiamondContract: LocalDiamondContract,
        private readonly stateChannelManagerContract: StateChannelManagerInterface
    ) {
        this.logger = logger.child({ component: "StateProofModule" });
    }

    /**
     * The proof of `forkId` through `blockHeight` from the stored proof: its
     * hops in order while they fit below `blockHeight`, then the unfinalized
     * tail from the stored proof, else from block history. The tail extends
     * the last hop, or starts at the local diamond's anchor block (block 0 at
     * the genesis). Hops wholly below that anchor are left out: the walk
     * skips them. `blockHeight` -1 is the empty proof (the genesis).
     * `finalizedOnly` drops the tail (a snapshot update proves the final point only).
     * Missing or unlinked tail blocks throw: an incomplete proof is never
     * returned.
     */
    public async buildStateProof(
        forkId: ForkId,
        blockHeight: BlockHeight,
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
                `Cannot build a state proof for fork ${forkId} at height ${blockHeight}: no stored proof`
            );
        throw await this.belowAnchorError(forkId, blockHeight);
    }

    /**
     * `buildStateProof`, but undefined when `blockHeight` is below the anchor
     * (this view is behind the chain) or no proof is stored. With
     * `heldTailOnly`, also undefined when a tail block is not held (pruned)
     * instead of throwing.
     */
    public async tryBuildStateProof(
        forkId: ForkId,
        blockHeight: BlockHeight,
        options?: { finalizedOnly?: boolean; heldTailOnly?: boolean }
    ): Promise<BuiltStateProof | undefined> {
        const start = await this.getConstructionStart(forkId);
        const startHeight = this.getStartHeight(start);
        if (blockHeight === -1)
            return this.completeStateProof(forkId, blockHeight, start, []);
        if (blockHeight < startHeight) return undefined;
        const stored = await this.readStoredProof(forkId);
        if (!stored) return undefined;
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
                options?.heldTailOnly &&
                !this.isRunHeld(forkId, stored, tailStart, blockHeight)
            )
                return undefined;
            const tail = this.collectLinkedRun(
                forkId,
                stored,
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
        const storedFinal = StateSnapshot.from(stored.finalizedSnapshot);
        return built.finalizedSnapshot.hash === storedFinal.hash
            ? { ...built, encodedFinalizedState: stored.encodedFinalizedState }
            : built;
    }

    /**
     * Brings the stored proof of `forkId` up to this node's own final point
     * over its executed history, the stored tail first. Without a stored
     * proof it starts one at the local diamond's anchor (the fork genesis
     * without one) when that state is held. Each new final point is appended,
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
     * `anchor` (its state held) and advances over its executed history.
     * Without the state at `anchor` and nothing above it, or with `anchor`
     * above the executed head, the stored proof is kept.
     */
    public reRootStoredProof(anchor: StateSnapshot): Promise<void> {
        return this.enqueueStoredProofWrite(() =>
            this.tryReRootStoredProof(anchor)
        );
    }

    /**
     * The stored proof of the fork whose state is installed. A genesis
     * install starts it: the genesis alone with its state. An install above
     * the head of a stored proof of that fork moves the head there, without
     * a tail: the executed blocks below it are not linked to it. Called in
     * the install's synchronous step; a head already there or later is kept.
     */
    public resetStoredProof(
        installed: StateSnapshot,
        encodedState: Bytes
    ): void {
        const forkId = installed.forkID;
        const stored = this.storage.storedProofs.get(forkId);
        const head = this.toHead(installed, encodedState);
        if (!stored) {
            if (!installed.isGenesis) return;
            this.storage.storedProofs.set(
                forkId,
                toStoredProof(this.startProof(installed, encodedState), head)
            );
        } else if (
            this.isLaterSnapshot(
                installed,
                StateSnapshot.from(stored.latestSnapshot)
            )
        ) {
            this.storage.storedProofs.set(
                forkId,
                toStoredProof(toProvenHistory(stored), head)
            );
        }
        this.pruneSkippedHistory(forkId);
    }

    /**
     * Appends an executed `block` to the tail, with the `snapshot` and the
     * encoded state after it. Called in the commit's synchronous step. False
     * when nothing is written: no stored proof of its fork (an advance starts
     * one), a block the tail already holds, or a block that is not at
     * `nextHeight` or does not link to the head.
     */
    public appendBlock(
        block: Block,
        after: { snapshot: StateSnapshot; encodedState: Bytes }
    ): boolean {
        const { forkId } = block;
        const stored = this.storage.storedProofs.get(forkId);
        if (!stored || this.findTailBlock(stored, block.hash)) return false;
        const nextHeight = this.nextHeight(forkId);
        if (
            block.height !== nextHeight ||
            !this.isLinkedToHead(block, stored)
        ) {
            this.logger.warn("Block not appended to the stored proof", {
                block: LoggerUtils.getBlockMetadata(block),
                nextHeight
            });
            return false;
        }
        this.storage.storedProofs.set(
            forkId,
            toStoredProof(toProvenHistory(stored), {
                tail: [...stored.tail, block.blockConfirmationStruct],
                ...this.toHeadPoint(after.snapshot, after.encodedState)
            })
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
        const stored = this.storage.storedProofs.get(forkId);
        const block = stored && this.findTailBlock(stored, blockHash);
        if (!block) return false;
        const heldCount = block.confirmationSignatures.size;
        block.expandSignatures([...signatures]);
        if (block.confirmationSignatures.size === heldCount) return false;
        const tail = [...stored.tail];
        tail[block.height - this.getTailStart(stored)] =
            block.blockConfirmationStruct;
        this.storage.storedProofs.set(forkId, { ...stored, tail });
        return true;
    }

    /**
     * The executed head of `forkId`: the snapshot there, its block (none at
     * the genesis, or when that block is not held) and its state. Undefined
     * when that snapshot is not held.
     */
    public latest(
        forkId: ForkId
    ):
        | { snapshot: StateSnapshot; block?: Block; encodedState?: Bytes }
        | undefined {
        const stored = this.storage.storedProofs.get(forkId);
        const height = this.nextHeight(forkId) - 1;
        const snapshot = stored
            ? StateSnapshot.from(stored.latestSnapshot)
            : this.storage.getStateSnapshot({ forkId, height });
        if (!snapshot) return undefined;
        const block =
            height < 0 ? undefined : this.blockAt(forkId, stored, height);
        return {
            snapshot,
            block:
                block?.stateSnapshotHash === snapshot.hash ? block : undefined,
            encodedState:
                stored?.encodedLatestState ??
                this.storage.stateMachineStates.getStateMachineState(
                    snapshot.stateMachineStateHash
                )
        };
    }

    /** The height of the next block of `forkId`: 0 at its genesis. */
    public nextHeight(forkId: ForkId): BlockHeight {
        const stored = this.storage.storedProofs.get(forkId);
        if (!stored) return this.storage.blocks.getNextBlockHeight(forkId);
        const latest = StateSnapshot.from(stored.latestSnapshot);
        return latest.isGenesis ? 0 : latest.blockHeight + 1;
    }

    /** The block of the stored tail of `forkId` at a height or with a hash. */
    public tailBlock(
        forkId: ForkId,
        at: BlockHeight | Hash
    ): Block | undefined {
        const stored = this.storage.storedProofs.get(forkId);
        return stored && this.findTailBlock(stored, at);
    }

    /**
     * The block below `coordinates` (none at height 0) and the snapshot it
     * results in (the fork genesis at height 0): the head at the next height,
     * else from block history.
     */
    public previous(coordinates: BlockCoordinates): {
        block?: Block;
        snapshot?: StateSnapshot;
    } {
        const { forkId, height } = coordinates;
        const head =
            height === this.nextHeight(forkId)
                ? this.latest(forkId)
                : undefined;
        return head ?? this.storage.getPreviousBlockAndSnapshot(coordinates);
    }

    /** The executed blocks of `forkId` from its head down; a height without a held block is passed over. */
    public *executedBlocksDown(
        forkId: ForkId
    ): Generator<Block, void, unknown> {
        const stored = this.storage.storedProofs.get(forkId);
        for (let height = this.nextHeight(forkId) - 1; height >= 0; height--) {
            const block = this.blockAt(forkId, stored, height);
            if (block) yield block;
        }
    }

    /**
     * The stored proof a verified sync proof gives, for `write` to store in
     * the install's synchronous step. From this node's own final point it is
     * the stored hops plus the received hops above it, in the minimal form an
     * own advance gives; from an anchor (or the genesis) the received hops
     * alone. `write` stores only a later final point than the one then
     * stored. `isStale` is true when a proof that extends the stored one
     * finds the stored proof changed since: the install then aborts, so it
     * never commits without its proof. Nothing is staged without the state
     * at the walk's final point (`encodedFinalizedState`). `genesis` is the
     * proof's fork genesis, which the install may store.
     */
    public async stageSyncedStoredProof(
        stateProof: StateProofStruct,
        evidence: StateProofEvidence,
        walk: ProofTierWalk,
        genesis: StateSnapshot,
        encodedFinalizedState: Bytes | undefined
    ) {
        const skip = { isStale: () => false, write: () => {} };
        const finalized = walk.finalizedSnapshot;
        if (
            !encodedFinalizedState ||
            !finalized.commitsToState(encodedFinalizedState)
        )
            return skip;
        await this.storedProofWrites;
        const forkId = finalized.forkID;
        const read = this.storage.storedProofs.get(forkId);
        const extendsStored = walk.tier === ProofTier.LocalFinalized;
        if (
            extendsStored &&
            (!read ||
                walk.localFinalized?.hash !==
                    StateSnapshot.from(read.finalizedSnapshot).hash)
        )
            return skip;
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
        if (!received) return skip;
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
        const isKept = (current: StoredProof | undefined) =>
            !!current && !this.isLaterFinalPoint(finalized, current);
        return {
            isStale: () => {
                const current = this.storage.storedProofs.get(forkId);
                return (
                    !isKept(current) &&
                    extendsStored &&
                    !this.isSamePoints(current, read)
                );
            },
            write: () => {
                const current = this.storage.storedProofs.get(forkId);
                if (isKept(current)) return;
                // the install of this final point: no executed block above it
                const head =
                    this.getHeadAbove(finalized, current) ??
                    this.toHead(finalized, encodedFinalizedState);
                this.storage.storedProofs.set(
                    forkId,
                    toStoredProof(candidate, head)
                );
                this.pruneSkippedHistory(forkId);
            }
        };
    }

    /**
     * This peer's proof of its latest final state on `forkId` through
     * `blockHeight` (default: its view's latest block) as a walk input, with
     * that final point: the stored proof's hops that fit below `blockHeight`,
     * without the tail (`buildStateProof`). The counters that rest on this
     * peer's own final state submit it.
     */
    public async buildFinalProof(
        forkId: ForkId,
        blockHeight: BlockHeight = this.nextHeight(forkId) - 1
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

    /**
     * Phase 1 pruning of the whole history of `forkId`, a fork the chain
     * anchor left. False when a mirrored dispute holds it back.
     */
    public pruneLeftFork(forkId: ForkId): Promise<boolean> {
        return this.pruneUndisputed(forkId, "left fork", () =>
            this.storage.pruneFork(forkId)
        );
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
        const read = this.storage.storedProofs.get(forkId);
        const proven = read
            ? toProvenHistory(read)
            : this.tryStartProof(
                  (await this.getConstructionStart(forkId)).snapshot
              );
        if (!proven) return;
        const finalized = StateSnapshot.from(proven.finalizedSnapshot);
        const fromHeight = finalized.isGenesis ? 0 : finalized.blockHeight + 1;
        const latestHeight = this.nextHeight(forkId) - 1;
        const milestones =
            latestHeight < fromHeight
                ? []
                : await this.buildThresholdMilestones(
                      forkId,
                      read,
                      latestHeight,
                      finalized,
                      fromHeight
                  );
        const hops = milestones.map((milestone) => ({
            milestone,
            snapshot: this.getSnapshotFromMilestone(milestone)!.toStruct()
        }));
        const advanced =
            hops.length === 0
                ? proven
                : await this.tryAppendFinalPoints(proven, hops);
        if (!advanced || (read && advanced === proven)) return;
        // the fork changed meanwhile: writing would drop the new fork's proof
        if (forkId !== this.getActiveForkId()) return;
        // a sync install or a reset wrote meanwhile: its proof is kept
        const current = this.storage.storedProofs.get(forkId);
        if (!this.isSamePoints(current, read)) return;
        // blocks appended meanwhile stay above the new final point
        const advancedTo = StateSnapshot.from(advanced.finalizedSnapshot);
        const head = this.getHeadAbove(advancedTo, current);
        if (!head) {
            this.logger.warn("Stored proof not advanced: no head above it", {
                forkId,
                finalized: LoggerUtils.getSnapshotMetadata(advancedTo)
            });
            return;
        }
        this.storage.storedProofs.set(forkId, toStoredProof(advanced, head));
        this.pruneSkippedHistory(forkId);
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
                current
            );
        if (!reRooted || !head) {
            this.logger.debug(
                "Stored proof kept: the state at the new anchor is not held, or the anchor is above the head",
                { anchor: LoggerUtils.getSnapshotMetadata(anchor) }
            );
            return;
        }
        this.storage.storedProofs.set(forkId, toStoredProof(reRooted, head));
        // a restart at the anchor proves the later final points again
        if (isRestart) await this.tryAdvanceStoredProof(forkId);
        await this.pruneUndisputed(forkId, "below the anchor", () =>
            this.storage.pruneBelowAnchor(forkId, anchor.blockHeight)
        );
    }

    /**
     * Phase 2 pruning, after a write of the stored proof of `forkId`: the
     * blocks and states between its anchor and its final point, which its
     * proven final hop skips. Synchronous, so no write races it.
     */
    private pruneSkippedHistory(forkId: ForkId): void {
        if (!this.pruneHistory) return;
        const stored = this.storage.storedProofs.get(forkId);
        if (!stored) return;
        const anchor = StateSnapshot.from(stored.anchorSnapshot);
        const finalized = StateSnapshot.from(stored.finalizedSnapshot);
        if (finalized.isGenesis) return;
        const pruned = this.storage.pruneSkippedHistory(
            forkId,
            anchor.isGenesis ? -1 : anchor.blockHeight,
            finalized.blockHeight
        );
        if (pruned.blockCount > 0)
            this.logger.debug("History pruned", {
                forkId,
                phase: "skipped by the final hop",
                ...pruned
            });
    }

    /**
     * Phase 1 pruning of `forkId` by `prune`, skipped while the local
     * diamond mirrors a dispute on that fork. The deletes run in one
     * synchronous step after that check. False only when that dispute
     * held the history back.
     */
    private async pruneUndisputed(
        forkId: ForkId,
        phase: string,
        prune: () => PrunedHistory
    ): Promise<boolean> {
        if (!this.pruneHistory) return true;
        if (
            await this.localDiamondContract.isForkDisputed(
                this.channelId,
                forkId
            )
        ) {
            this.logger.debug("History not pruned: the fork is disputed", {
                forkId,
                phase
            });
            return false;
        }
        this.logger.debug("History pruned", { forkId, phase, ...prune() });
        return true;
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
     * The executed head above `point`: what `stored` holds above it, else the
     * linked stored blocks from the executed head down to it. Undefined when
     * the executed head is below `point`, or its snapshot or state is not held.
     */
    private getHeadAbove(
        point: StateSnapshot,
        stored: StoredProof | undefined
    ): ProofHead | undefined {
        const held = stored && this.cutHead(point, stored);
        if (held) return held;
        const forkId = point.forkID;
        const pointHeight = point.isGenesis ? -1 : point.blockHeight;
        const latest = this.latest(forkId);
        const latestHeight = this.nextHeight(forkId) - 1;
        if (latest?.encodedState === undefined || latestHeight < pointHeight)
            return undefined;
        const tail: Block[] = [];
        for (const block of this.executedBlocksDown(forkId)) {
            const upper = tail.at(0);
            if (
                block.height <= pointHeight ||
                (upper
                    ? upper.previousBlockHash !== block.hash
                    : block.stateSnapshotHash !== latest.snapshot.hash)
            )
                break;
            tail.unshift(block);
        }
        return {
            tail: tail.map((block) => block.blockConfirmationStruct),
            ...this.toHeadPoint(latest.snapshot, latest.encodedState)
        };
    }

    /** The head of `stored` above `point`, one of its own points; undefined when it is not. */
    private cutHead(
        point: StateSnapshot,
        stored: StoredProof
    ): ProofHead | undefined {
        const { tail, latestSnapshot, encodedLatestState } = stored;
        const head = { latestSnapshot, encodedLatestState };
        if (point.hash === StateSnapshot.from(stored.finalizedSnapshot).hash)
            return { tail, ...head };
        if (point.hash === StateSnapshot.from(latestSnapshot).hash)
            return { tail: [], ...head };
        const index = tail.findIndex(
            (confirmation) =>
                Block.fromBlockConfirmation(confirmation).stateSnapshotHash ===
                point.hash
        );
        return index === -1
            ? undefined
            : { tail: tail.slice(index + 1), ...head };
    }

    /** The block of `stored`'s tail at a height or with a hash, with its on-chain timestamp. */
    private findTailBlock(
        stored: StoredProof,
        at: BlockHeight | Hash
    ): Block | undefined {
        const index =
            typeof at === "number"
                ? at - this.getTailStart(stored)
                : stored.tail.findIndex(
                      ({ signedBlock }) => hash(signedBlock.encodedBlock) === at
                  );
        if (index < 0 || index >= stored.tail.length) return undefined;
        const block = Block.fromBlockConfirmation(stored.tail[index]);
        block.onChainTimestamp = this.storage.blocks.getBlock(
            block.hash
        )?.onChainTimestamp;
        return block;
    }

    /** The height of the first tail block; that above the head without a tail. */
    private getTailStart(stored: StoredProof): BlockHeight {
        const latest = StateSnapshot.from(stored.latestSnapshot);
        const nextHeight = latest.isGenesis ? 0 : latest.blockHeight + 1;
        return nextHeight - stored.tail.length;
    }

    /** Whether `block` extends the head of `stored`; true when the head's block is not held. */
    private isLinkedToHead(block: Block, stored: StoredProof): boolean {
        const latest = this.latest(block.forkId)!;
        if (latest.snapshot.isGenesis)
            return block.previousBlockHash === latest.snapshot.hash;
        return !latest.block || block.previousBlockHash === latest.block.hash;
    }

    /** The block of `forkId` at `height`: of the tail of `stored`, else of block history. */
    private blockAt(
        forkId: ForkId,
        stored: StoredProof | undefined,
        height: BlockHeight
    ): Block | undefined {
        return (
            (stored && this.findTailBlock(stored, height)) ??
            this.storage.blocks.getBlock(forkId, height)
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
            ].map((snapshot) => StateSnapshot.from(snapshot).hash);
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
     * Forward: one milestone per participant change from `fromHeight` (above
     * the final point `from`) while each builds (its proven set proves the
     * next), each the shortest run whose signatures prove its hop, uncut
     * (`cutRuns` cuts it). Backward: the last milestone from `blockHeight`
     * down to the first block whose finality the collected signatures
     * establish; it stays separate even when its run overlaps the previous
     * one.
     */
    private async buildThresholdMilestones(
        forkId: ForkId,
        stored: StoredProof | undefined,
        blockHeight: BlockHeight,
        from: StateSnapshot,
        fromHeight: BlockHeight
    ): Promise<MilestoneProofStruct[]> {
        const participantChangeHeights = this.storage.participantSetChanges
            .getChangePointsInRange(forkId)
            .filter((height) => height >= fromHeight && height <= blockHeight);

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

        for (const changeHeight of participantChangeHeights) {
            // required evidence: a later hop cannot be proven without it
            if (!this.blockAt(forkId, stored, changeHeight)) {
                throw new Error(
                    `Cannot build a state proof for fork ${forkId}: missing the participant-change block at height ${changeHeight}`
                );
            }
            const milestone = await this.tryBuildMilestone(
                this.storedBlocksUp(forkId, stored, changeHeight),
                previousThresholdSnapshot,
                blockHeight
            );
            if (!milestone) break; // finality unprovable beyond this point
            push(milestone);
        }

        const latest = await this.tryBuildMilestone(
            this.storedBlocksDown(forkId, stored, blockHeight),
            previousThresholdSnapshot,
            blockHeight
        );
        if (latest) push(latest);

        return milestones;
    }

    /** A contiguous stored run, including a replayed dispute tail above the active view. */
    private *storedBlocksUp(
        forkId: ForkId,
        stored: StoredProof | undefined,
        height: BlockHeight
    ): Generator<Block, void, unknown> {
        for (let current = height; ; current++) {
            const block = this.blockAt(forkId, stored, current);
            if (!block) return;
            yield block;
        }
    }

    /**
     * Stored blocks from `height` down to 0. Unlike the view's iterator it
     * also starts above the view: a dispute replay stores its tail without
     * moving the view, and a tail block can be the final point a proof proves.
     */
    private *storedBlocksDown(
        forkId: ForkId,
        stored: StoredProof | undefined,
        height: BlockHeight
    ): Generator<Block, void, unknown> {
        for (let current = height; current >= 0; current--) {
            const block = this.blockAt(forkId, stored, current);
            if (block) yield block;
        }
    }

    /** Whether every block of `forkId` from `from` through `to` is held. */
    private isRunHeld(
        forkId: ForkId,
        stored: StoredProof,
        from: BlockHeight,
        to: BlockHeight
    ): boolean {
        for (let height = from; height <= to; height++)
            if (!this.blockAt(forkId, stored, height)) return false;
        return true;
    }

    /** Stored blocks `from`..`to` as one linked run; a missing or unlinked block throws. */
    private collectLinkedRun(
        forkId: ForkId,
        stored: StoredProof,
        from: BlockHeight,
        to: BlockHeight,
        previous?: Block
    ): Block[] {
        const run: Block[] = [];
        for (let height = from; height <= to; height++) {
            const block = this.blockAt(forkId, stored, height);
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
     * A threshold milestone from the iterator's linked run, never above
     * `maxHeight`. Stops without one when it reaches the block committing
     * `previousThresholdSnapshot`: no later final point exists.
     */
    private async tryBuildMilestone(
        blockIterator: Generator<Block, void, unknown>,
        previousThresholdSnapshot: StateSnapshot,
        maxHeight: BlockHeight
    ): Promise<MilestoneProofStruct | undefined> {
        const collectedBlocks: Block[] = [];
        const collectedSigners = new Set<Address>();
        let thresholdBlock: Block | undefined;
        let thresholdSigners = new Set<Address>(
            previousThresholdSnapshot.snapshotData.participants
        );

        for (const currentBlock of blockIterator) {
            if (currentBlock.height > maxHeight) {
                break;
            }
            // a milestone is one linked run (the iterator runs either way)
            const previousBlock = collectedBlocks.at(-1);
            if (previousBlock) {
                const [lower, upper] =
                    previousBlock.height < currentBlock.height
                        ? [previousBlock, currentBlock]
                        : [currentBlock, previousBlock];
                if (
                    upper.height !== lower.height + 1 ||
                    upper.previousBlockHash !== lower.hash
                )
                    break;
            }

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

        return undefined;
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
