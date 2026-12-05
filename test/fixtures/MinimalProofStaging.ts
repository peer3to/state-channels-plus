// @spec-test-coverage-ignore: staged block histories exercised by explicit StateProofModule declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { Block, StateSnapshot } from "@/models";
import { toProvenHistory, toStoredProof } from "@/stateProof/storedTail";
import { ProofTier } from "@/stateProof/types";
import type { StoredProofHop } from "@/types/disputes";
import type { Address, BlockHeight, Bytes, ForkId, Hash } from "@/types/types";
import { Codec, Type } from "@/utils";
import * as factory from "@test/factory";
import { suppressTimeoutChecks } from "@test/fixtures/OlderDisputeStaging";
import {
    classifyProof,
    type EncodedProof,
    ownProof,
    type VerdictView
} from "@test/fixtures/ProofVerdictStaging";
import { installStoredProof } from "@test/fixtures/StateProofModuleStaging";
import {
    ownStateProof,
    reRootStoredProofAt,
    resetToReducedFork,
    storedProofView
} from "@test/fixtures/StoredProofStaging";
import { SeededRng } from "@test/utils/SeededRng";
import { waitFor } from "@test/utils/waitFor";
import type { MessageBlockStruct } from "@typechain-types/contracts/V1/types/DataTypes";
import { expect } from "chai";
import { ethers } from "ethers";

/** One letter per member, for example "ABD". A, B and C are peers 0, 1 and 2. */
type MemberLetters = string;

/** One letter of `MemberLetters`. */
type MemberLetter = string;

/** A block of a staged history, above the block before it. */
export type HistoryBlock = {
    /** The participants after the block. */
    members: MemberLetters;
    /** The block's signers, its author first (default: `members`). */
    signers?: MemberLetters;
    /** The members whose JOINs the block consumes. */
    joins?: MemberLetters;
    /**
     * The block changes nothing: its snapshot keeps the data of the snapshot
     * below it (`members` are those below), and its state is the state there.
     */
    unchanged?: boolean;
};

/**
 * Where a block's JOINs are: in the node's inbound storage and its local
 * diamond, in its local diamond only, or in both while inbound storage holds
 * the message block without its messages.
 */
export type JoinRecord = "held" | "mirrored only" | "held without messages";

/** What peer 0's stored proof holds at and above its final point. */
export type HeadView = {
    finalizedHeight: BlockHeight;
    /** Each tail block as "<height> <signers>". */
    tail: string[];
    /** The height of the latest snapshot; -1 at the genesis. */
    latestHeight: BlockHeight;
    /** The latest state as text: "state at <height>", or "the genesis state". */
    latestState: string;
};

type Member = { signer: ethers.Signer; address: Address };

type StagedBlock = {
    block: Block;
    snapshot: StateSnapshot;
    encodedState: Bytes;
    inbound?: MessageBlockStruct;
};

/**
 * A fork history that peer 0 holds and no peer authored: blocks signed as
 * each case needs, with their snapshots, states, membership change points
 * and consumed JOINs.
 */
export class StagedHistory {
    private readonly blocks: StagedBlock[] = [];
    private readonly members = new Map<MemberLetter, Member>();

    private constructor(
        private readonly h: MathPeerTestHarness,
        private readonly genesis: StateSnapshot,
        private readonly genesisState: Bytes
    ) {
        [..."ABC"].forEach((letter, index) =>
            this.members.set(letter, h.getPeer(index))
        );
        [..."DEF"].forEach((letter) => {
            const signer = new ethers.Wallet(ethers.id(`member ${letter}`));
            this.members.set(letter, {
                signer,
                address: signer.address as Address
            });
        });
    }

    /** Three peers (A, B and C) at the genesis, with no block of their own. */
    static async start(h: MathPeerTestHarness): Promise<StagedHistory> {
        await h.lifecycle.start(3, 0);
        await suppressTimeoutChecks(
            h,
            h.peers.map((peer) => peer.index)
        );
        const { encodedGenesis, encodedGenesisState } = await h.execOnHost(
            h.getPeer(0),
            async (sm, _args, modules) => ({
                encodedGenesis: String(
                    modules.Codec.encode(
                        sm.storage.stateSnapshots
                            .getGenesisSnapshotByForkId(sm.forkId)!
                            .toStruct(),
                        modules.Type.StateSnapshot
                    )
                ),
                encodedGenesisState: String(
                    sm.storage.getGenesisStateMachineState(sm.forkId)!
                )
            })
        );
        return new StagedHistory(
            h,
            StateSnapshot.from(
                Codec.decode(encodedGenesis, Type.StateSnapshot)
            ),
            encodedGenesisState as Bytes
        );
    }

    /** Peer 0 stores the next block of the history. */
    async append(
        block: HistoryBlock,
        joinRecord: JoinRecord = "held"
    ): Promise<void> {
        await this.stage(block);
        const staged = this.blocks.at(-1)!;
        if (staged.inbound) await this.storeInbound(staged.inbound, joinRecord);
        await this.mergeAround({ staged });
    }

    /**
     * Peer 0 appends `block` and reads the height of its final point in the
     * same host call: the read waits for the queued stored-proof writes, not
     * for a replay outside them.
     */
    async appendThenReadFinalHeight(block: HistoryBlock): Promise<BlockHeight> {
        await this.stage(block);
        const staged = this.blocks.at(-1)!;
        if (staged.inbound) await this.storeInbound(staged.inbound, "held");
        return (await this.mergeAround({ staged, readFinalHeight: true }))
            .finalHeight!;
    }

    /**
     * Peer 0 applies `proof`: between its verdict and its install, it
     * stores the next block of the history (its own block, executed while
     * the merge waits for the mutex). Returns the verdict kind and the
     * merge result; the result is null when the verdict installs nothing.
     */
    async appendBetweenVerdictAndMerge(
        proof: EncodedProof,
        block: HistoryBlock
    ) {
        await this.stage(block);
        return (
            await this.mergeAround({
                staged: this.blocks.at(-1)!,
                received: proof
            })
        ).merged!;
    }

    /**
     * Peer 0 merges `proof`, and its stored proof becomes `encodedLaterRecord`
     * while the merge stages the stored proof the verdict gives (at the
     * stage's walk from the genesis), as an own advance or a re-root outside
     * the mutex makes it. Returns the verdict kind and the merge result; the
     * result is null when the verdict installs nothing.
     */
    async mergeWhileRecordMoves(
        proof: EncodedProof,
        encodedLaterRecord: string
    ) {
        const { stub } = this.h.control(this.h.getPeer(0));
        await stub.holdStoredProofWalkFrom(this.genesis.hash).request();
        const merged = this.mergeAround({ received: proof });
        await waitFor(
            async () =>
                (await stub.getStoredProofWalkHoldEntered().request()) === 1
        );
        await this.restoreRecord(encodedLaterRecord);
        await stub.releaseStoredProofWalk().request();
        return (await merged).merged!;
    }

    /**
     * Peer 0 appends `blocks` in order, each with `joinRecord`, while its
     * stored-proof write queue is held: the advances they queue run as one,
     * after the last block.
     */
    async appendAll(
        blocks: HistoryBlock[],
        joinRecord: JoinRecord = "held"
    ): Promise<void> {
        const { stub } = this.h.control(this.h.getPeer(0));
        await stub.holdStoredProofWrites().request();
        try {
            for (const block of blocks) await this.append(block, joinRecord);
        } finally {
            await stub.releaseStoredProofWrites().request();
        }
    }

    /** The next block of the history, which no peer holds; it names `previousHash` as the block below it. */
    async stage(
        block: HistoryBlock,
        previousHash: Hash = this.blocks.at(-1)?.block.hash ?? this.genesis.hash
    ): Promise<void> {
        this.blocks.push(await this.buildNext(block, previousHash));
    }

    /** The hash of the block at `height`. */
    hashOf(height: BlockHeight): Hash {
        return this.blocks[height].block.hash;
    }

    /**
     * Another block at `height` than the staged one, which no peer holds:
     * linked to the block below, its snapshot one second later. Returns its
     * encoded confirmation, its encoded snapshot and the state after it.
     */
    async alternativeAt(block: HistoryBlock, height: BlockHeight) {
        const previousHash =
            height === 0 ? this.genesis.hash : this.hashOf(height - 1);
        const {
            block: alternative,
            snapshot,
            encodedState
        } = await this.buildNext(block, previousHash, height, 1);
        return {
            encodedConfirmation: String(
                Codec.encode(
                    alternative.blockConfirmationStruct,
                    Type.BlockConfirmation
                )
            ),
            encodedSnapshot: String(
                Codec.encode(snapshot.toStruct(), Type.StateSnapshot)
            ),
            encodedState: String(encodedState)
        };
    }

    /** The encoded confirmation of the block at `height`, with every signature it was staged with. */
    confirmationOf(height: BlockHeight): string {
        return String(
            Codec.encode(
                this.blocks[height].block.blockConfirmationStruct,
                Type.BlockConfirmation
            )
        );
    }

    /** Peer 0's stored proof record, encoded, once its queued writes are done. */
    async storedRecord(): Promise<string> {
        return (await storedProofView(this.h, 0))!.encoded;
    }

    /** Peer 0's stored proof record becomes `encodedRecord` again. */
    async restoreRecord(encodedRecord: string): Promise<void> {
        await installStoredProof(
            this.h,
            0,
            Codec.decode(encodedRecord, Type.StoredProof)
        );
    }

    /**
     * Peer 0 appends the block at `height` to its stored proof alone, with
     * the snapshot and state after it or after the block at the height given
     * for one; whether it was appended.
     */
    async appendToTail(
        height: BlockHeight,
        after: { snapshot?: BlockHeight; state?: BlockHeight } = {}
    ): Promise<boolean> {
        const staged: StagedBlock = {
            ...this.blocks[height],
            snapshot: this.blocks[after.snapshot ?? height].snapshot,
            encodedState: this.blocks[after.state ?? height].encodedState
        };
        return this.h.execOnHost(
            this.h.getPeer(0),
            (sm, args, modules) => {
                const genesis =
                    sm.storage.stateSnapshots.getGenesisSnapshotByForkId(
                        sm.forkId
                    )!;
                const snapshotType =
                    genesis.constructor as typeof StateSnapshot;
                const block = sm.stateProofModule.getLastBlockFromMilestone({
                    blockConfirmations: [
                        modules.Codec.decode(
                            args.encodedConfirmation,
                            modules.Type.BlockConfirmation
                        )
                    ]
                })!;
                return sm.stateProofModule.apply({
                    kind: "block",
                    block,
                    after: {
                        snapshot: snapshotType.from(
                            modules.Codec.decode(
                                args.encodedSnapshot,
                                modules.Type.StateSnapshot
                            )
                        ),
                        encodedState: args.encodedState
                    }
                });
            },
            encodeStaged(staged)
        );
    }

    /** Peer 0 installs the state of the block at `height` in its stored proof. */
    async install(height: BlockHeight): Promise<void> {
        await this.h.execOnHost(
            this.h.getPeer(0),
            (sm, args, modules) => {
                const genesis =
                    sm.storage.stateSnapshots.getGenesisSnapshotByForkId(
                        sm.forkId
                    )!;
                sm.stateProofModule.apply({
                    kind: "genesis",
                    genesis: {
                        snapshot: (
                            genesis.constructor as typeof StateSnapshot
                        ).from(
                            modules.Codec.decode(
                                args.encodedSnapshot,
                                modules.Type.StateSnapshot
                            )
                        ),
                        encodedState: args.encodedState
                    }
                });
            },
            encodeStaged(this.blocks[height])
        );
    }

    /** Peer 0 installs the genesis of its fork as opened `delay` seconds later. */
    async reopen(delay: number): Promise<void> {
        const reopened = {
            ...this.genesis.toStruct(),
            timestamp: this.genesis.timestamp + delay
        };
        await this.h.execOnHost(
            this.h.getPeer(0),
            (sm, args, modules) => {
                const genesis =
                    sm.storage.stateSnapshots.getGenesisSnapshotByForkId(
                        sm.forkId
                    )!;
                sm.stateProofModule.apply({
                    kind: "genesis",
                    genesis: {
                        snapshot: (
                            genesis.constructor as typeof StateSnapshot
                        ).from(
                            modules.Codec.decode(
                                args.encodedSnapshot,
                                modules.Type.StateSnapshot
                            )
                        ),
                        encodedState: sm.storage.getGenesisStateMachineState(
                            sm.forkId
                        )!
                    }
                });
            },
            {
                encodedSnapshot: String(
                    Codec.encode(reopened, Type.StateSnapshot)
                )
            }
        );
    }

    /** Seconds from the staged genesis to the latest snapshot of peer 0's stored proof. */
    async headDelay(): Promise<number> {
        const view = (await storedProofView(this.h, 0))!;
        const { latestSnapshot } = Codec.decode(view.encoded, Type.StoredProof);
        return Number(latestSnapshot.timestamp) - this.genesis.timestamp;
    }

    /** Peer 0 installs the genesis of a fork reduced to the state of the block at `height`. Returns that fork. */
    async installReducedFork(height: BlockHeight): Promise<ForkId> {
        const { forkId } = await resetToReducedFork(
            this.h,
            0,
            this.genesis.forkID,
            height
        );
        return forkId;
    }

    /** Peer 0 receives `letters`' signatures of the block at `height`; whether its tail took one. */
    async sign(height: BlockHeight, letters: MemberLetters): Promise<boolean> {
        const { block } = this.blocks[height];
        return this.h.execOnHost(
            this.h.getPeer(0),
            (sm, args) =>
                sm.stateProofModule.apply({
                    kind: "signatures",
                    forkId: sm.forkId,
                    blockHash: args.blockHash,
                    signatures: args.signatures
                }),
            {
                blockHash: block.hash,
                signatures: await Promise.all(
                    [...letters].map((letter) =>
                        block.sign(this.member(letter).signer)
                    )
                )
            }
        );
    }

    /**
     * Peer 0 appends `finalBlock`, then `block` while the advance that
     * `finalBlock` queued waits at its walk.
     */
    async appendDuringAdvance(
        finalBlock: HistoryBlock,
        block: HistoryBlock
    ): Promise<void> {
        const { stub } = this.h.control(this.h.getPeer(0));
        await stub.holdStoredProofWalkFrom(this.genesis.hash).request();
        // the advance the append queues waits at its walk until released
        await this.append(finalBlock);
        await waitFor(
            async () =>
                (await stub.getStoredProofWalkHoldEntered().request()) === 1
        );
        await this.append(block);
        await stub.releaseStoredProofWalk().request();
    }

    /**
     * Peer 0 receives `first`'s signatures of the block at `height`, then
     * `late`'s while the compaction the first queued waits at its walk.
     * Returns whether its stored proof took each.
     */
    async signDuringCompaction(
        height: BlockHeight,
        first: MemberLetters,
        late: MemberLetters
    ) {
        const { stub } = this.h.control(this.h.getPeer(0));
        await stub.holdStoredProofWalkFrom(this.genesis.hash).request();
        try {
            // the compaction the signature queues waits at its walk
            const isFirstAdded = await this.sign(height, first);
            await waitFor(
                async () =>
                    (await stub.getStoredProofWalkHoldEntered().request()) === 1
            );
            const isLateAdded = await this.sign(height, late);
            return { isFirstAdded, isLateAdded };
        } finally {
            await stub.releaseStoredProofWalk().request();
        }
    }

    /**
     * Peer 0 appends `blocks`, then receives `letters`' signatures of the
     * block at `height` while the advance the blocks queued waits at its
     * walk. Returns whether its stored proof took one.
     */
    async signDuringAdvance(
        blocks: HistoryBlock[],
        height: BlockHeight,
        letters: MemberLetters
    ): Promise<boolean> {
        const { stub } = this.h.control(this.h.getPeer(0));
        await stub.holdStoredProofWalkFrom(this.genesis.hash).request();
        try {
            // the advance the blocks queue waits at its walk
            await this.appendAll(blocks);
            await waitFor(
                async () =>
                    (await stub.getStoredProofWalkHoldEntered().request()) === 1
            );
            return await this.sign(height, letters);
        } finally {
            await stub.releaseStoredProofWalk().request();
        }
    }

    /** Peer 0's final point, tail and head once its queued stored-proof writes are done. */
    async head(forkId?: ForkId): Promise<HeadView> {
        const view = (await storedProofView(this.h, 0, forkId))!;
        const stored = Codec.decode(view.encoded, Type.StoredProof);
        const latest = StateSnapshot.from(stored.latestSnapshot);
        return {
            finalizedHeight: view.finalized.height,
            tail: stored.tail.map((confirmation) =>
                this.describe(Block.fromBlockConfirmation(confirmation))
            ),
            // block 0's snapshot can keep the genesis data: only a record
            // without a block has its head at the genesis
            latestHeight:
                stored.tail.length === 0 &&
                stored.hops.length === 0 &&
                latest.isGenesis
                    ? -1
                    : latest.blockHeight,
            latestState: this.describeState(stored.encodedLatestState)
        };
    }

    /** The block heights of the last hop's run as peer 0 stores it, without its tail. */
    async storedRunHeights(): Promise<BlockHeight[]> {
        const view = (await storedProofView(this.h, 0))!;
        const stored = Codec.decode(view.encoded, Type.StoredProof);
        return stored.hops
            .at(-1)!
            .milestone.blockConfirmations.map(
                (confirmation) =>
                    Block.fromBlockConfirmation(confirmation).height
            );
    }

    /** Peer 0's head as its readers see it: the next height, and the block and state there. */
    async readHead(): Promise<{
        nextHeight: BlockHeight;
        blockHeight: BlockHeight | null;
        state: string;
    }> {
        const read = await this.h.execOnHost(this.h.getPeer(0), (sm) => {
            const latest = sm.stateProofModule.latest(sm.forkId)!;
            return {
                nextHeight: sm.stateProofModule.nextHeight(sm.forkId),
                blockHeight: latest.block?.height ?? null,
                encodedState: String(latest.encodedState)
            };
        });
        return {
            nextHeight: read.nextHeight,
            blockHeight: read.blockHeight,
            state: this.describeState(read.encodedState)
        };
    }

    /** Peer 0's inbound storage receives the JOINs of the block at `height`. */
    async holdJoinsOf(height: BlockHeight): Promise<void> {
        await this.storeInbound(this.blocks[height].inbound!, "held");
    }

    /** Peer 0 no longer holds the snapshot of the block at `height`; every other snapshot of the history stays. */
    async forgetSnapshotOf(height: BlockHeight): Promise<void> {
        const keptHashes = [
            this.genesis.hash,
            ...this.blocks
                .filter((_, index) => index !== height)
                .map((staged) => staged.snapshot.hash)
        ];
        await this.h.execOnHost(
            this.h.getPeer(0),
            async (sm, args) => {
                sm.storage.stateSnapshots.deleteSnapshotsExcept(
                    sm.forkId,
                    new Set(args.keptHashes)
                );
            },
            { keptHashes }
        );
    }

    /** Peer 0 advances its stored proof over the history. */
    async advance(): Promise<void> {
        await this.withStagedStates(() =>
            this.h
                .control(this.h.getPeer(0))
                .stub.advanceStoredProof()
                .request()
        );
    }

    async appendAndAdvance(blocks: HistoryBlock[]): Promise<void> {
        for (const block of blocks) {
            await this.append(block);
            await this.advance();
        }
    }

    /** Peer 0 moves its stored proof's anchor to the block at `height`. */
    async reRoot(height: BlockHeight): Promise<void> {
        await this.withStagedStates(() =>
            reRootStoredProofAt(
                this.h,
                0,
                String(this.blocks[height].snapshot.hash)
            )
        );
    }

    /** Peer 0's stored proof has one hop per block of `heights`, one block each. */
    async installHops(heights: BlockHeight[]): Promise<void> {
        const points = heights.map((height) => this.blocks[height]);
        const latest = this.blocks.at(-1)!;
        const proven = {
            anchorSnapshot: this.genesis.toStruct(),
            hops: points.map(
                ({ block, snapshot }): StoredProofHop => ({
                    milestone: {
                        blockConfirmations: [block.blockConfirmationStruct]
                    },
                    snapshot: snapshot.toStruct()
                })
            ),
            finalizedSnapshot: points.at(-1)!.snapshot.toStruct(),
            encodedFinalizedState: points.at(-1)!.encodedState
        };
        await installStoredProof(
            this.h,
            0,
            toStoredProof(proven, {
                tail: this.blocks
                    .slice(heights.at(-1)! + 1)
                    .map(({ block }) => block.blockConfirmationStruct),
                latestSnapshot: latest.snapshot.toStruct(),
                encodedLatestState: latest.encodedState
            })
        );
    }

    /**
     * Peer 0's stored hops in order, each as its blocks "<height> <signers>",
     * for example "3 ABD" or "3 A, 4 B".
     */
    async hops(): Promise<string[]> {
        const view = (await storedProofView(this.h, 0))!;
        const { hops } = toProvenHistory(
            Codec.decode(view.encoded, Type.StoredProof)
        );
        return hops.map(({ milestone }) =>
            milestone.blockConfirmations
                .map((confirmation) =>
                    this.describe(Block.fromBlockConfirmation(confirmation))
                )
                .join(", ")
        );
    }

    /** The height of the final point that a walk of peer 0's proof gives. */
    async provenHeight(): Promise<BlockHeight> {
        return this.h.execOnHost(this.h.getPeer(0), async (sm) =>
            Number(
                (await sm.stateProofModule.buildFinalProof(sm.forkId))
                    .finalizedSnapshot.blockHeight
            )
        );
    }

    /** The height of the final point of peer 0's stored proof. */
    async finalizedHeight(): Promise<BlockHeight> {
        return (await storedProofView(this.h, 0))!.finalized.height;
    }

    /** The heights of the blocks that peer 0 holds. */
    async heldHeights(): Promise<BlockHeight[]> {
        return this.h.execOnHost(
            this.h.getPeer(0),
            async (sm, args) =>
                args.heights.filter((height) =>
                    sm.stateProofModule.executedBlock(sm.forkId, height)
                ),
            { heights: this.blocks.map((_block, height) => height) }
        );
    }

    /**
     * What peer 0 holds of its fork by hash, at the genesis and at each
     * height of the history: "<height> <parts held>", without the heights it
     * holds nothing of. Read once its queued stored-proof writes are done.
     */
    async heldPoints(): Promise<string[]> {
        return this.h.execOnHost(
            this.h.getPeer(0),
            async (sm, { points }) => {
                await sm.stateProofModule.getLocalFinalizedSnapshot(sm.forkId);
                return points.flatMap((point) => {
                    const { stateSnapshots, stateMachineStates } = sm.storage;
                    const parts = [
                        point.blockHash &&
                        sm.stateProofModule.executedBlock(
                            sm.forkId,
                            point.blockHash
                        )
                            ? ["block"]
                            : [],
                        stateSnapshots.getStateSnapshotByHash(
                            point.snapshotHash
                        )
                            ? ["snapshot"]
                            : [],
                        stateMachineStates.getStateMachineState(
                            point.stateHash
                        ) === undefined
                            ? []
                            : ["state"]
                    ].flat();
                    return parts.length > 0
                        ? [[point.name, ...parts].join(" ")]
                        : [];
                });
            },
            {
                points: [
                    {
                        name: "genesis",
                        blockHash: null,
                        snapshotHash: this.genesis.hash,
                        stateHash: this.genesis.stateMachineStateHash
                    },
                    ...this.blocks.map(({ block, snapshot }, height) => ({
                        name: String(height),
                        blockHash: block.hash,
                        snapshotHash: snapshot.hash,
                        stateHash: snapshot.stateMachineStateHash
                    }))
                ]
            }
        );
    }

    /** The height of the snapshot peer 0 reads at each of `heights`: -1 for the genesis, null for none. */
    async snapshotHeightsAt(
        heights: BlockHeight[]
    ): Promise<(BlockHeight | null)[]> {
        return this.h.execOnHost(
            this.h.getPeer(0),
            (sm, args) =>
                args.heights.map((height) => {
                    const snapshot = sm.stateProofModule.snapshotAt({
                        forkId: sm.forkId,
                        height
                    });
                    if (!snapshot) return null;
                    return snapshot.isGenesis ? -1 : snapshot.blockHeight;
                }),
            { heights }
        );
    }

    /** What peer 0 reads below each of `heights`: a block, the genesis or nothing. */
    async readBelow(heights: BlockHeight[]): Promise<string[]> {
        return this.h.execOnHost(
            this.h.getPeer(0),
            (sm, args) =>
                args.heights.map((height) => {
                    const { block, stateSnapshot } =
                        sm.stateProofModule.getPreviousBlockOrSnapshot({
                            forkId: sm.forkId,
                            height
                        });
                    if (block) return `block ${block.height}`;
                    if (!stateSnapshot) return "nothing";
                    return stateSnapshot.isGenesis ? "genesis" : "snapshot";
                }),
            { heights }
        );
    }

    /**
     * The participants before and after the block at `height` as peer 0
     * reads them; `namesSnapshot`: the block's resulting snapshot is named.
     */
    async unionAt(
        height: BlockHeight,
        namesSnapshot = false
    ): Promise<MemberLetters> {
        const { union } = await this.h.execOnHost(
            this.h.getPeer(0),
            (sm, args) => ({
                union: sm.stateProofModule.getParticipantsUnion(
                    { forkId: sm.forkId, height: args.height },
                    args.snapshotHash ?? undefined
                )
            }),
            {
                height,
                snapshotHash: namesSnapshot
                    ? this.blocks[height].snapshot.hash
                    : null
            }
        );
        return this.lettersOf(union);
    }

    /** Peer 0's executed blocks from its head down, as "<height> <signers>". */
    async executedBlocks(): Promise<string[]> {
        const { encodedConfirmations } = await this.h.execOnHost(
            this.h.getPeer(0),
            (sm, _args, modules) => ({
                encodedConfirmations: sm.stateProofModule
                    .executedBlocksDown(sm.forkId)
                    .map((block) =>
                        String(
                            modules.Codec.encode(
                                block.blockConfirmationStruct,
                                modules.Type.BlockConfirmation
                            )
                        )
                    )
            })
        );
        return encodedConfirmations.map((encodedConfirmation) =>
            this.describe(
                Block.fromBlockConfirmation(
                    Codec.decode(encodedConfirmation, Type.BlockConfirmation)
                )
            )
        );
    }

    /** The hash of the block peer 0 reads as executed at `height`; null for none. */
    async executedHashAt(height: BlockHeight): Promise<Hash | null> {
        const { hash } = await this.h.execOnHost(
            this.h.getPeer(0),
            (sm, args) => ({
                hash:
                    sm.stateProofModule.executedBlock(sm.forkId, args.height)
                        ?.hash ?? null
            }),
            { height }
        );
        return hash;
    }

    /** Whether peer 0 knows the point at `height` of this history, as that history commits it. */
    async knowsPoint(height: BlockHeight): Promise<boolean> {
        return this.knowsSnapshot(this.blocks[height].snapshot);
    }

    /** Whether peer 0 knows a snapshot at `height` that no block of its history commits; `forkId`: of that fork. */
    async knowsForeignPoint(
        height: BlockHeight,
        forkId: ForkId = this.genesis.forkID
    ): Promise<boolean> {
        return this.knowsSnapshot(
            factory.stateSnapshot({ forkId, blockHeight: height })
        );
    }

    /**
     * The first blocks of the milestones of peer 0's own proof through its
     * head, as "<height>", with " not in the record" when the snapshot the
     * block commits is none of its stored proof's.
     */
    async firstBlocksOfOwnProof(): Promise<string[]> {
        const stateProof = await ownStateProof(this.h, 0, this.genesis.forkID);
        const view = (await storedProofView(this.h, 0))!;
        const stored = Codec.decode(view.encoded, Type.StoredProof);
        const recorded = new Set<Hash>(
            [
                stored.anchorSnapshot,
                ...stored.hops.map(({ snapshot }) => snapshot),
                stored.finalizedSnapshot,
                stored.latestSnapshot
            ].map((snapshot) => StateSnapshot.from(snapshot).hash)
        );
        return stateProof.milestones.map(({ blockConfirmations }) => {
            const first = Block.fromBlockConfirmation(blockConfirmations[0]);
            return recorded.has(first.stateSnapshotHash)
                ? String(first.height)
                : `${first.height} not in the record`;
        });
    }

    /**
     * The height of the last block of a proof that peer 0 starts to build
     * through its head while the advance that appending `finalBlock` queued
     * waits at its walk, when it appends `block` before the advance goes on.
     */
    async headOfProofBuiltDuringAdvance(
        finalBlock: HistoryBlock,
        block: HistoryBlock
    ): Promise<BlockHeight> {
        const peer = this.h.getPeer(0);
        const { stub } = this.h.control(peer);
        await stub.holdStoredProofWalkFrom(this.genesis.hash).request();
        // the advance the append queues waits at its walk until released
        await this.append(finalBlock);
        await waitFor(
            async () =>
                (await stub.getStoredProofWalkHoldEntered().request()) === 1
        );
        const building = this.h.execOnHost(peer, async (sm) => {
            const { stateProof } = await sm.stateProofModule.buildStateProof(
                sm.forkId
            );
            return sm.stateProofModule.getLastBlockFromMilestone(
                stateProof.milestones.at(-1)!
            )!.height;
        });
        await this.append(block);
        await stub.releaseStoredProofWalk().request();
        return building;
    }

    private async knowsSnapshot(snapshot: StateSnapshot): Promise<boolean> {
        return this.h.execOnHost(
            this.h.getPeer(0),
            (sm, args, modules) => {
                const genesis =
                    sm.storage.stateSnapshots.getGenesisSnapshotByForkId(
                        sm.forkId
                    )!;
                return sm.stateProofModule.knowsPoint(
                    (genesis.constructor as typeof StateSnapshot).from(
                        modules.Codec.decode(
                            args.encodedSnapshot,
                            modules.Type.StateSnapshot
                        )
                    )
                );
            },
            {
                encodedSnapshot: String(
                    Codec.encode(snapshot.toStruct(), Type.StateSnapshot)
                )
            }
        );
    }

    /** A staged state as text: "state at <height>", or "the genesis state". */
    private describeState(encodedState: Bytes): string {
        return ethers.hexlify(encodedState) ===
            ethers.hexlify(this.genesisState)
            ? "the genesis state"
            : ethers.toUtf8String(encodedState);
    }

    private lastSnapshot(): StateSnapshot {
        return this.blocks.at(-1)?.snapshot ?? this.genesis;
    }

    private membersOf(snapshot: StateSnapshot): MemberLetters {
        return this.lettersOf(snapshot.snapshotData.participants as Address[]);
    }

    private describe(block: Block): string {
        return `${block.height} ${this.lettersOf(block.allSignerAddresses)}`;
    }

    private lettersOf(addresses: Iterable<Address>): MemberLetters {
        const held = new Set<Address>(addresses);
        return [...this.members]
            .filter(([_letter, { address }]) => held.has(address))
            .map(([letter]) => letter)
            .join("");
    }

    /**
     * Peer 0 applies `received`: between its verdict and its install,
     * `staged` is stored; each step only when what it takes is given.
     * Returns the verdict kind and the merge result (null when the verdict
     * installs nothing); null without `received`.
     */
    private async mergeAround({
        staged,
        received,
        readFinalHeight = false
    }: {
        staged?: StagedBlock;
        received?: EncodedProof;
        /** read the final point's height right after the append, in the same host call */
        readFinalHeight?: boolean;
    }) {
        return this.h.execOnHost(
            this.h.getPeer(0),
            async (sm, args, modules) => {
                const { storage } = sm;
                const genesis =
                    storage.stateSnapshots.getGenesisSnapshotByForkId(
                        sm.forkId
                    )!;
                const proof = args.received && {
                    stateProof: modules.Codec.decode(
                        args.received.encodedStateProof,
                        modules.Type.StateProof
                    ),
                    evidence: {
                        genesisStateSnapshotData: genesis.snapshotData,
                        milestoneSnapshots:
                            args.received.encodedMilestoneSnapshots.map(
                                (encoded) =>
                                    modules.Codec.decode(
                                        encoded,
                                        modules.Type.StateSnapshot
                                    )
                            )
                    },
                    genesis,
                    encodedFinalizedState: args.received.encodedFinalizedState
                };
                // the final point's height read right after the append
                const read: { finalHeight: number | null } = {
                    finalHeight: null
                };
                const appendStaged = () => {
                    if (!args.staged) return;
                    const snapshotType =
                        genesis.constructor as typeof StateSnapshot;
                    const snapshot = snapshotType.from(
                        modules.Codec.decode(
                            args.staged.encodedSnapshot,
                            modules.Type.StateSnapshot
                        )
                    );
                    const block = sm.stateProofModule.getLastBlockFromMilestone(
                        {
                            blockConfirmations: [
                                modules.Codec.decode(
                                    args.staged.encodedConfirmation,
                                    modules.Type.BlockConfirmation
                                )
                            ]
                        }
                    )!;
                    sm.stateProofModule.apply({
                        kind: "block",
                        block,
                        after: {
                            snapshot,
                            encodedState: args.staged.encodedState
                        }
                    });
                };
                const appendAndRead = async () => {
                    appendStaged();
                    // the read waits for the queued stored-proof writes only
                    if (args.readFinalHeight)
                        read.finalHeight = Number(
                            (await sm.stateProofModule.getLocalFinalizedSnapshot(
                                sm.forkId
                            ))!.blockHeight
                        );
                };
                if (!proof) {
                    await appendAndRead();
                    return { merged: null, finalHeight: read.finalHeight };
                }
                const { verdict, merged } = await sm.stateProofModule.apply({
                    kind: "proof",
                    received: proof,
                    prepareInstall: async () => {
                        await appendAndRead();
                        return () => {};
                    }
                });
                // a verdict that installs nothing asks for no preparation
                if (!("base" in verdict)) await appendAndRead();
                return {
                    merged: { kind: verdict.kind, result: merged ?? null },
                    finalHeight: read.finalHeight
                };
            },
            {
                staged: staged ? encodeStaged(staged) : null,
                received: received ?? null,
                readFinalHeight
            },
            { timeoutMs: this.h.event.hostExecTimeoutMs() }
        );
    }

    private member(letter: MemberLetter): Member {
        return this.members.get(letter)!;
    }

    private async buildNext(
        { members, signers = members, joins, unchanged }: HistoryBlock,
        previousBlockHash: Hash,
        height: BlockHeight = this.blocks.length,
        delay = 0
    ): Promise<StagedBlock> {
        const previous =
            height === this.blocks.length
                ? this.lastSnapshot()
                : (this.blocks[height - 1]?.snapshot ?? this.genesis);
        const encodedState = unchanged
            ? (this.blocks[height - 1]?.encodedState ?? this.genesisState)
            : ethers.hexlify(ethers.toUtf8Bytes(`state at ${height}`));
        const inbound = joins
            ? factory.messageBlock({
                  previousBlockHash:
                      previous.snapshotData.latestInboundMessageBlockHash,
                  blockHeight:
                      BigInt(
                          previous.snapshotData.latestInboundMessageBlockHeight
                      ) + 1n,
                  messages: [...joins].map((letter) =>
                      factory.joinMessage(this.member(letter).address)
                  )
              })
            : undefined;
        const snapshot = factory.stateSnapshot({
            snapshotData: unchanged
                ? previous.snapshotData
                : {
                      ...previous.snapshotData,
                      stateMachineStateHash: ethers.keccak256(encodedState),
                      participants: [...members].map(
                          (letter) => this.member(letter).address
                      ),
                      ...(inbound && {
                          latestInboundMessageBlockHash: inboundHash(inbound),
                          latestInboundMessageBlockHeight: inbound.blockHeight
                      })
                  },
            forkId: this.genesis.forkID,
            blockHeight: height,
            timestamp: this.genesis.timestamp + height + 1 + delay
        });
        const [author, ...confirmers] = [...signers];
        const unsigned = factory.block({
            header: factory.transactionHeader({
                channelId: this.h.channelId,
                forkId: this.genesis.forkID,
                transactionCnt: height,
                participant: this.member(author).address,
                timestamp: snapshot.timestamp
            }),
            previousBlockHash,
            stateSnapshotHash: snapshot.hash
        });
        const block = await unsigned.signAsAuthor(this.member(author).signer);
        block.expandSignatures(
            await Promise.all(
                confirmers.map((letter) =>
                    block.sign(this.member(letter).signer)
                )
            )
        );
        return { block, snapshot, encodedState, inbound };
    }

    private async storeInbound(
        inbound: MessageBlockStruct,
        joinRecord: JoinRecord
    ): Promise<void> {
        await this.h.execOnHost(
            this.h.getPeer(0),
            async (sm, args, modules) => {
                if (args.encodedHeld)
                    sm.storage.inboundMessages.store(
                        modules.Codec.decode(
                            args.encodedHeld,
                            modules.Type.MessageBlock
                        ),
                        { hash: args.hash, justPersist: true }
                    );
                await sm.diamondStateMachine.localDiamondContract.onInboundMessagesProcessed(
                    sm.channelId,
                    modules.Codec.decode(
                        args.encodedInbound,
                        modules.Type.MessageBlock
                    )
                );
            },
            {
                hash: inboundHash(inbound),
                encodedInbound: encodeMessageBlock(inbound),
                encodedHeld:
                    joinRecord === "mirrored only"
                        ? null
                        : encodeMessageBlock(
                              joinRecord === "held"
                                  ? inbound
                                  : { ...inbound, messages: [] }
                          )
            }
        );
    }

    /**
     * Runs `write` with the staged states of the history in peer 0's state
     * store. They stand in for the replay of the open tail: the staged
     * blocks do not execute (their states are labels, not machine states).
     * Then the supplied states that are not at the stored proof's final
     * point or head are dropped again: only those two keep a state.
     */
    private async withStagedStates(
        write: () => Promise<unknown>
    ): Promise<void> {
        const peer = this.h.getPeer(0);
        const { suppliedHashes } = await this.h.execOnHost(
            peer,
            async (sm, args) => {
                const { stateMachineStates } = sm.storage;
                const suppliedHashes: Hash[] = [];
                for (const { stateHash, encodedState } of args.states) {
                    if (
                        stateMachineStates.getStateMachineState(stateHash) !==
                        undefined
                    )
                        continue;
                    stateMachineStates.storeStateMachineState(encodedState, {
                        hash: stateHash
                    });
                    suppliedHashes.push(stateHash);
                }
                return { suppliedHashes };
            },
            {
                states: this.blocks.map(({ snapshot, encodedState }) => ({
                    stateHash: snapshot.stateMachineStateHash,
                    encodedState
                }))
            }
        );
        try {
            await write();
        } finally {
            await this.h.execOnHost(
                peer,
                async (sm, args) => {
                    // its read waits for the queued stored-proof writes
                    await sm.stateProofModule.getLocalFinalizedSnapshot(
                        sm.forkId
                    );
                    const stored = sm.storage.storedProofs.get(sm.forkId)!;
                    const keptHashes = new Set<Hash>([
                        stored.finalizedSnapshot.snapshotData
                            .stateMachineStateHash as Hash,
                        stored.latestSnapshot.snapshotData
                            .stateMachineStateHash as Hash
                    ]);
                    for (const stateHash of args.suppliedHashes)
                        if (!keptHashes.has(stateHash))
                            sm.storage.stateMachineStates.deleteStateMachineState(
                                stateHash
                            );
                },
                { suppliedHashes }
            );
        }
    }
}

/** `staged` as a peer's host takes it. */
function encodeStaged({ block, snapshot, encodedState }: StagedBlock) {
    return {
        encodedSnapshot: String(
            Codec.encode(snapshot.toStruct(), Type.StateSnapshot)
        ),
        encodedState: String(encodedState),
        encodedConfirmation: String(
            Codec.encode(block.blockConfirmationStruct, Type.BlockConfirmation)
        )
    };
}

/** A block of a random history, with what it adds to the expected proof. */
type RandomBlock = HistoryBlock & {
    /** Every participant before and after the block signed it. */
    isFinal: boolean;
    isLeave: boolean;
};

/**
 * `count` blocks drawn from `seed` above a genesis of A, B and C: joins,
 * exits (also of a joiner, and of one that joins again), plain blocks,
 * blocks that only A signed, and plain blocks that a former member signed
 * late. A and B never leave.
 */
function randomHistory(seed: number, count: number): RandomBlock[] {
    const rng = new SeededRng(seed);
    const pick = (letters: MemberLetters) => rng.pick([...letters]);
    let members: MemberLetters = "ABC";
    const blocks: RandomBlock[] = [];
    for (let height = 0; height < count; height++) {
        const leavers = members.slice(2);
        const others = [..."CDEF"]
            .filter((letter) => !members.includes(letter))
            .join("");
        const kind = rng.int(0, 4);
        const before = members;
        if (kind === 0 && others) {
            const joiner = pick(others);
            members += joiner;
            blocks.push({
                members,
                joins: joiner,
                isFinal: true,
                isLeave: false
            });
        } else if (kind === 1 && leavers) {
            members = members.replace(pick(leavers), "");
            blocks.push({
                members,
                signers: before,
                isFinal: true,
                isLeave: true
            });
        } else if (kind === 2)
            blocks.push({
                members,
                signers: "A",
                isFinal: false,
                isLeave: false
            });
        else
            blocks.push({
                members,
                signers:
                    kind === 3 && others ? members + pick(others) : members,
                isFinal: true,
                isLeave: false
            });
    }
    return blocks;
}

/**
 * Peer 0 advances over the random history of `seed`, block by block: its
 * final point is always the last final block, a walk of its proof gives that
 * point, and it holds at most one hop per exit plus one.
 */
export async function assertRandomHistoryProof(
    h: MathPeerTestHarness,
    seed: number
): Promise<void> {
    const history = await StagedHistory.start(h);
    let finalHeight: BlockHeight | undefined;
    let leaveCount = 0;
    for (const [height, block] of randomHistory(seed, 16).entries()) {
        await history.appendAndAdvance([block]);
        if (block.isFinal) finalHeight = height;
        if (block.isLeave) leaveCount++;
        // before the first final block the proof stands at the genesis
        if (finalHeight === undefined) continue;
        expect(await history.finalizedHeight()).to.equal(finalHeight);
        expect(await history.provenHeight()).to.equal(finalHeight);
        expect((await history.hops()).length).to.be.at.most(leaveCount + 1);
    }
    expect(leaveCount, "premise: members left").to.be.greaterThan(1);
}

/**
 * Peer 0 advances over the random history of `seed`, block by block, and
 * keeps its record at each final point. Its proof of the whole history,
 * honest by construction, passes from the anchor; classified against each
 * earlier kept record it also passes from that record's final point: it
 * is never `undecided` or a `conflict` (peer 0 signed blocks above that
 * point that the kept record no longer holds, so the verdict is
 * `lostOwnBlock` or `extended`).
 */
export async function assertHonestProofPassesFromEarlierFinalPoints(
    h: MathPeerTestHarness,
    seed: number
): Promise<void> {
    const history = await StagedHistory.start(h);
    const records: string[] = [];
    for (const block of randomHistory(seed, 16)) {
        await history.appendAndAdvance([block]);
        if (block.isFinal) records.push(await history.storedRecord());
    }
    const peer = h.getPeer(0);
    const proof = await ownProof(h, peer);
    const latest = await history.storedRecord();
    const verdicts: Pick<VerdictView, "kind" | "tier">[] = [];
    for (const record of records.slice(0, -1)) {
        await history.restoreRecord(record);
        const { kind, tier } = await classifyProof(h, peer, proof);
        verdicts.push({ kind, tier });
    }
    await history.restoreRecord(latest);
    expect(verdicts.length, "premise: earlier final points").to.be.greaterThan(
        1
    );
    for (const verdict of verdicts) {
        expect(verdict.tier).to.equal(ProofTier.LocalFinalized);
        expect(["extended", "lostOwnBlock"]).to.include(verdict.kind);
    }
}

/**
 * Peer 0 holds the exit hops of C at 1 and of B at 3 and its final point
 * at 5: hops "1 ABC", "3 AB" and "5 A". Returns its own proof from when a
 * late signature of C on block 3 had let that hop cover the exit hop of C:
 * one hop, "3 ABC", ending at 3. Peer 0's record never took that signature.
 */
export async function stageProofBelowFinalPointWithLateSignature(
    history: StagedHistory,
    h: MathPeerTestHarness
): Promise<EncodedProof> {
    await history.appendAndAdvance([
        { members: "ABC" },
        { members: "AB", signers: "CAB" },
        { members: "AB" },
        { members: "A", signers: "BA" }
    ]);
    const withoutLateSignature = await history.storedRecord();
    await history.sign(3, "C");
    expect(
        await history.hops(),
        "premise: the late signature lets the exit hop of C go"
    ).to.deep.equal(["3 ABC"]);
    const proof = await ownProof(h, h.getPeer(0));
    await history.restoreRecord(withoutLateSignature);
    await history.appendAndAdvance([{ members: "A" }, { members: "A" }]);
    expect(await history.hops(), "premise").to.deep.equal([
        "1 ABC",
        "3 AB",
        "5 A"
    ]);
    return proof;
}

function encodeMessageBlock(messageBlock: MessageBlockStruct): string {
    return String(Codec.encode(messageBlock, Type.MessageBlock));
}

function inboundHash(messageBlock: MessageBlockStruct): Hash {
    return ethers.keccak256(encodeMessageBlock(messageBlock)) as Hash;
}
