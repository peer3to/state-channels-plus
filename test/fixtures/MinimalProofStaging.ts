// @spec-test-coverage-ignore: staged block histories exercised by explicit StateProofModule declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { Block, StateSnapshot } from "@/models";
import type { StoredProofHop } from "@/types/disputes";
import type { Address, BlockHeight, Bytes, Hash } from "@/types/types";
import { Codec, Type } from "@/utils";
import * as factory from "@test/factory";
import { suppressTimeoutChecks } from "@test/fixtures/OlderDisputeStaging";
import { installStoredProof } from "@test/fixtures/StateProofModuleStaging";
import {
    reRootStoredProofAt,
    storedProofView
} from "@test/fixtures/StoredProofStaging";
import { SeededRng } from "@test/utils/SeededRng";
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
};

/**
 * Where a block's JOINs are: in the node's inbound storage and its local
 * diamond, in its local diamond only, or in both while inbound storage holds
 * the message block without its messages.
 */
export type JoinRecord = "held" | "mirrored only" | "held without messages";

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
        private readonly genesis: StateSnapshot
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
        const { encodedGenesis } = await h.execOnHost(
            h.getPeer(0),
            async (sm, _args, modules) => ({
                encodedGenesis: String(
                    modules.Codec.encode(
                        sm.storage.stateSnapshots
                            .getGenesisSnapshotByForkId(sm.forkId)!
                            .toStruct(),
                        modules.Type.StateSnapshot
                    )
                )
            })
        );
        return new StagedHistory(
            h,
            StateSnapshot.from(Codec.decode(encodedGenesis, Type.StateSnapshot))
        );
    }

    /** Peer 0 stores the next block of the history. */
    async append(
        block: HistoryBlock,
        joinRecord: JoinRecord = "held"
    ): Promise<void> {
        const previous = this.lastSnapshot();
        const staged = await this.buildNext(block);
        this.blocks.push(staged);
        if (staged.inbound) await this.storeInbound(staged.inbound, joinRecord);
        await this.h.execOnHost(
            this.h.getPeer(0),
            async (sm, args, modules) => {
                const { storage } = sm;
                const genesis =
                    storage.stateSnapshots.getGenesisSnapshotByForkId(
                        sm.forkId
                    )!;
                const snapshotType =
                    genesis.constructor as typeof StateSnapshot;
                storage.stateSnapshots.storeStateSnapshot(
                    snapshotType.from(
                        modules.Codec.decode(
                            args.encodedSnapshot,
                            modules.Type.StateSnapshot
                        )
                    )
                );
                storage.stateMachineStates.storeStateMachineState(
                    args.encodedState
                );
                if (args.isChangePoint)
                    storage.participantSetChanges.storeChangePoint(
                        sm.forkId,
                        args.height
                    );
                storage.blocks.storeBlock(
                    sm.stateProofModule.getLastBlockFromMilestone({
                        blockConfirmations: [
                            modules.Codec.decode(
                                args.encodedConfirmation,
                                modules.Type.BlockConfirmation
                            )
                        ]
                    })!
                );
            },
            {
                encodedSnapshot: String(
                    Codec.encode(staged.snapshot.toStruct(), Type.StateSnapshot)
                ),
                encodedState: String(staged.encodedState),
                encodedConfirmation: String(
                    Codec.encode(
                        staged.block.blockConfirmationStruct,
                        Type.BlockConfirmation
                    )
                ),
                isChangePoint:
                    this.membersOf(previous) !==
                    this.membersOf(staged.snapshot),
                height: staged.block.height
            }
        );
    }

    async appendAll(blocks: HistoryBlock[]): Promise<void> {
        for (const block of blocks) await this.append(block);
    }

    /** Peer 0's inbound storage receives the JOINs of the block at `height`. */
    async holdJoinsOf(height: BlockHeight): Promise<void> {
        await this.storeInbound(this.blocks[height].inbound!, "held");
    }

    /** Peer 0 advances its stored proof over the history. */
    async advance(): Promise<void> {
        await this.h.execOnHost(this.h.getPeer(0), async (sm) =>
            sm.stateProofModule.advanceStoredProof(sm.forkId)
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
        await reRootStoredProofAt(
            this.h,
            0,
            String(this.blocks[height].snapshot.hash)
        );
    }

    /** Peer 0's stored proof has one hop per block of `heights`, one block each. */
    async installHops(heights: BlockHeight[]): Promise<void> {
        const points = heights.map((height) => this.blocks[height]);
        await installStoredProof(this.h, 0, {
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
        });
    }

    /**
     * Peer 0's stored hops in order, each as its blocks "<height> <signers>",
     * for example "3 ABD" or "3 A, 4 B".
     */
    async hops(): Promise<string[]> {
        const view = (await storedProofView(this.h, 0))!;
        const stored = Codec.decode(view.encoded, Type.StoredProof);
        return stored.hops.map(({ milestone }) =>
            milestone.blockConfirmations
                .map((confirmation) => {
                    const block = Block.fromBlockConfirmation(confirmation);
                    return `${block.height} ${this.lettersOf(block.allSignerAddresses)}`;
                })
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
                    sm.storage.blocks.getBlock(sm.forkId, height)
                ),
            { heights: this.blocks.map((_block, height) => height) }
        );
    }

    private lastSnapshot(): StateSnapshot {
        return this.blocks.at(-1)?.snapshot ?? this.genesis;
    }

    private membersOf(snapshot: StateSnapshot): MemberLetters {
        return this.lettersOf(snapshot.snapshotData.participants as Address[]);
    }

    private lettersOf(addresses: Iterable<Address>): MemberLetters {
        const held = new Set<Address>(addresses);
        return [...this.members]
            .filter(([_letter, { address }]) => held.has(address))
            .map(([letter]) => letter)
            .join("");
    }

    private member(letter: MemberLetter): Member {
        return this.members.get(letter)!;
    }

    private async buildNext({
        members,
        signers = members,
        joins
    }: HistoryBlock): Promise<StagedBlock> {
        const previous = this.lastSnapshot();
        const height = this.blocks.length;
        const encodedState = ethers.hexlify(
            ethers.toUtf8Bytes(`state at ${height}`)
        );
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
            snapshotData: {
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
            timestamp: this.genesis.timestamp + height + 1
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
            previousBlockHash:
                this.blocks.at(-1)?.block.hash ?? this.genesis.hash,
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

function encodeMessageBlock(messageBlock: MessageBlockStruct): string {
    return String(Codec.encode(messageBlock, Type.MessageBlock));
}

function inboundHash(messageBlock: MessageBlockStruct): Hash {
    return ethers.keccak256(encodeMessageBlock(messageBlock)) as Hash;
}
