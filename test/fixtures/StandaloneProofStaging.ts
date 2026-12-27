// @spec-test-coverage-ignore: standalone state-proof module staging shared by the StateProofModule unit tests
import { Block, StateSnapshot } from "@/models";
import type { ProofGrowth } from "@/stateProof/ProofBuilder";
import {
    type ProofGrowthLimits,
    StateProofModule
} from "@/stateProof/StateProofModule";
import Storage from "@/storage";
import type { Address, Bytes, ForkId, Hash } from "@/types/types";
import { Codec, Type } from "@/utils";
import { MESSAGE_TYPE_JOIN } from "@/utils/participantUtils";
import * as factory from "@test/factory";
import { observeProofGrowth } from "@test/fixtures/ProofGrowthObservation";
import { signBlockVariant } from "@test/fixtures/QueueAdmissionFixture";
import type { BlockConfirmationStruct } from "@typechain-types/contracts/V1/types/DataTypes";
import { ethers } from "ethers";

/** The chain's milestone block bound (`getMaxMilestoneBlocks`). */
export const MAX_MILESTONE_BLOCKS = 32;

/** No byte trigger fires: no threshold is ever reached. */
const UNREACHED_LIMITS: ProofGrowthLimits = {
    snapshotPostProofBytes: Number.MAX_SAFE_INTEGER,
    syncProofBytes: Number.MAX_SAFE_INTEGER,
    maxMilestoneBlocks: MAX_MILESTONE_BLOCKS,
    maxBlockBytes: Number.MAX_SAFE_INTEGER
};

/** The fixed timestamp of the staged blocks: their encodings differ only where a case varies them. */
const BLOCK_TIMESTAMP = 1_700_000_000;

/**
 * A state-proof module over its own storage, a fork installed at its
 * genesis through the module, and the growth triggers it requested.
 */
export type StandaloneProof = {
    stateProof: StateProofModule;
    storage: Storage;
    channelId: string;
    genesis: StateSnapshot;
    /** the fork's snapshot post requests, one entry each */
    postRequests: ForkId[];
    /** the fork's force exit requests, one entry each */
    forceExitRequests: ForkId[];
    /** the reported advances of the fork's final point, one entry each */
    finalityReports: ForkId[];
};

/** An encoded full state and its hash. */
function randomState(): { state: Bytes; stateHash: string } {
    const state = ethers.hexlify(ethers.randomBytes(32)) as Bytes;
    return { state, stateHash: ethers.keccak256(state) };
}

/**
 * A module over fresh storage with a fork of `participants` installed at
 * its genesis (block zero) through `installFork`, the chain's milestone
 * block bound set.
 */
export function installStandaloneGenesis(
    participants: Address[],
    limits: ProofGrowthLimits = UNREACHED_LIMITS
): StandaloneProof {
    const storage = new Storage();
    const channelId = factory.hash();
    const postRequests: ForkId[] = [];
    const forceExitRequests: ForkId[] = [];
    const finalityReports: ForkId[] = [];
    const stateProof = new StateProofModule(
        storage,
        limits,
        {
            postSnapshot: (forkId) => {
                postRequests.push(forkId);
                return undefined;
            },
            forceExit: (forkId) => {
                forceExitRequests.push(forkId);
            },
            finalityAdvanced: (forkId) => {
                finalityReports.push(forkId);
            }
        },
        () => channelId
    );
    const { state, stateHash } = randomState();
    const unrooted = factory.stateSnapshot({
        snapshotData: { participants, stateMachineStateHash: stateHash }
    });
    const genesis = StateSnapshot.from({
        ...unrooted.toStruct(),
        forkId: unrooted.snapshotDataHash,
        blockHeight: 0n
    });
    stateProof.installFork({ genesis, finalState: state });
    return {
        stateProof,
        storage,
        channelId,
        genesis,
        postRequests,
        forceExitRequests,
        finalityReports
    };
}

/** The head of the inbound run a snapshot consumed up to. */
type InboundHead = { hash: Hash; height: number };

/**
 * The block above `previous` (default: the tip), authored by `author`, its
 * transaction carrying `dataBytes` bytes, resulting in a snapshot of
 * `participants` (default: the genesis participants) that consumes the
 * inbound run up to `inbound` (default: none past the genesis); with its
 * full state. Not appended.
 */
async function craftStandaloneBlock(
    proof: StandaloneProof,
    options: {
        author: ethers.BaseWallet;
        previous?: Block;
        participants?: Address[];
        dataBytes?: number;
        inbound?: InboundHead;
    }
): Promise<{ unsigned: Block; snapshot: StateSnapshot; state: Bytes }> {
    const forkId = proof.genesis.forkID;
    const previous = options.previous ?? proof.stateProof.getTip(forkId)!.block;
    const height = previous.height + 1;
    const { state, stateHash } = randomState();
    const snapshot = StateSnapshot.from({
        ...proof.genesis.toStruct(),
        blockHeight: BigInt(height),
        timestamp: BigInt(BLOCK_TIMESTAMP + height),
        snapshotData: {
            ...proof.genesis.snapshotData,
            stateMachineStateHash: stateHash,
            participants:
                options.participants ?? proof.genesis.snapshotData.participants,
            ...(options.inbound && {
                latestInboundMessageBlockHash: options.inbound.hash,
                latestInboundMessageBlockHeight: BigInt(options.inbound.height)
            })
        }
    });
    const unsigned = factory.block({
        transaction: {
            header: factory.transactionHeader({
                channelId: proof.channelId,
                forkId,
                transactionCnt: height,
                participant: options.author.address,
                timestamp: BLOCK_TIMESTAMP + height
            }),
            body: {
                data: ethers.hexlify(new Uint8Array(options.dataBytes ?? 0))
            }
        },
        previousBlockHash: previous.hash,
        stateSnapshotHash: snapshot.hash
    });
    return { unsigned, snapshot, state };
}

/**
 * Appends the next block through `append` (see craftStandaloneBlock),
 * confirmed by `confirmers`. The appended block and its snapshot.
 */
export async function appendStandaloneBlock(
    proof: StandaloneProof,
    options: {
        author: ethers.BaseWallet;
        confirmers?: ethers.BaseWallet[];
        participants?: Address[];
        dataBytes?: number;
    }
): Promise<{ block: Block; snapshot: StateSnapshot }> {
    const { unsigned, snapshot, state } = await craftStandaloneBlock(
        proof,
        options
    );
    const block = Block.fromBlockConfirmation(
        await confirmation(unsigned, options.author, options.confirmers ?? [])
    );
    proof.stateProof.append(block, snapshot, state);
    return { block, snapshot };
}

/** A signed block with the snapshot and full state it results in, held by no module yet. */
export type SignedStandaloneBlock = {
    confirmation: BlockConfirmationStruct;
    hash: Hash;
    snapshot: StateSnapshot;
    state: Bytes;
};

/**
 * `count` linked blocks above the tip, each authored by `author` alone and
 * held by no module: the same blocks can go to several modules
 * (`appendSigned`).
 */
export async function craftStandaloneRun(
    proof: StandaloneProof,
    author: ethers.BaseWallet,
    count: number
): Promise<SignedStandaloneBlock[]> {
    const run: SignedStandaloneBlock[] = [];
    let previous: Block | undefined;
    for (let i = 0; i < count; i++) {
        const { unsigned, snapshot, state } = await craftStandaloneBlock(
            proof,
            { author, previous }
        );
        run.push({
            confirmation: await confirmation(unsigned, author, []),
            hash: unsigned.hash,
            snapshot,
            state
        });
        previous = unsigned;
    }
    return run;
}

/** Appends the blocks to `stateProof` through `append`, in order. */
export function appendSigned(
    stateProof: StateProofModule,
    blocks: SignedStandaloneBlock[]
): void {
    for (const { confirmation, snapshot, state } of blocks)
        stateProof.append(
            Block.fromBlockConfirmation(confirmation),
            snapshot,
            state
        );
}

/** Merges `signer`'s confirmation of `block` into `stateProof` through `mergeSignatures`. */
export async function confirmSigned(
    stateProof: StateProofModule,
    block: SignedStandaloneBlock,
    signer: ethers.BaseWallet
): Promise<void> {
    stateProof.mergeSignatures(
        Block.fromBlockConfirmation({
            ...block.confirmation,
            signatures: [await signer.signMessage(ethers.getBytes(block.hash))]
        })
    );
}

/** Merges `confirmers`' signatures of the retained `block` through `mergeSignatures`. */
export async function mergeStandaloneSignatures(
    proof: StandaloneProof,
    block: Block,
    confirmers: ethers.BaseWallet[]
): Promise<void> {
    const signatures = await Promise.all(
        confirmers.map((wallet) =>
            wallet.signMessage(ethers.getBytes(block.hash))
        )
    );
    proof.stateProof.mergeSignatures(
        Block.fromBlockConfirmation({
            ...block.blockConfirmationStruct,
            signatures
        })
    );
}

async function confirmation(
    block: Block,
    author: ethers.BaseWallet,
    confirmers: ethers.BaseWallet[]
): Promise<BlockConfirmationStruct> {
    const signatures = await Promise.all(
        confirmers.map((wallet) =>
            wallet.signMessage(ethers.getBytes(block.hash))
        )
    );
    return Codec.decode(
        await factory.encodeAuthoredConfirmation(block, author, signatures),
        Type.BlockConfirmation
    ) as BlockConfirmationStruct;
}

/** A whole-proof byte probe: the growth and the trigger requests after its last step. */
export type ProofBytesOutcome = {
    growth: ProofGrowth;
    postRequests: number;
    forceExitRequests: number;
    finalHeight: number;
    /** the trigger requests after one further tail block, when asked */
    afterFurtherBlock?: { postRequests: number; forceExitRequests: number };
};

/**
 * Two participants A and B, snapshot post threshold `snapshotPostProofBytes`.
 * A authors block 1; with `isFinal`, B's late signature on it moves
 * finality onto block 1 (the final point above the start, block zero),
 * else nothing is final above the start. A then authors `tailBlocks` more
 * blocks with `tailDataBytes` bytes of transaction data each, none
 * confirmed: each one grows the whole proof, so a threshold equal to the
 * final size is reached at the last block only. The growth and the
 * requests are read after the last step; a request precedes any read.
 * With `isFurtherBlockAppended`, one more such block follows and the
 * requests are read again.
 */
export async function stageProofBytes(options: {
    snapshotPostProofBytes: number;
    tailBlocks: number;
    tailDataBytes: number;
    isFinal: boolean;
    isFurtherBlockAppended?: boolean;
}): Promise<ProofBytesOutcome> {
    const { proof, append } = await stageProofShape(options);
    const forkId = proof.genesis.forkID;
    const outcome: ProofBytesOutcome = {
        growth: observeProofGrowth(proof.stateProof, forkId)!,
        postRequests: proof.postRequests.length,
        forceExitRequests: proof.forceExitRequests.length,
        finalHeight: proof.stateProof.getFinalPoint(forkId)!.block.height
    };
    if (options.isFurtherBlockAppended) {
        await append();
        outcome.afterFurtherBlock = {
            postRequests: proof.postRequests.length,
            forceExitRequests: proof.forceExitRequests.length
        };
    }
    return outcome;
}

/** The snapshot post requests and the final height after each step of {@link stageFinalityMoveAtByteThreshold}. */
export type FinalityMoveOutcome = {
    atThreshold: FinalityMoveStep;
    afterFurtherBlocks: FinalityMoveStep;
    /** right after the move: finality pruned the run below it */
    afterFinalityMove: FinalityMoveStep;
    /** the tail blocks after the move that brought the proof back to the threshold */
    blocksToThreshold: number;
    /** after the last of them */
    atThresholdAgain: FinalityMoveStep;
    forceExitRequests: number;
};

type FinalityMoveStep = {
    postRequests: number;
    finalHeight: number;
    isAtThreshold: boolean;
};

/**
 * {@link stageProofBytes}'s shape with a final point above the start, the
 * threshold its measured size (`snapshotPostProofBytes`): the last tail
 * block reaches it. A then authors `furtherBlocks` more tail blocks, the
 * proof growing above the threshold with the same final point. B's late
 * signature on the tip then moves finality onto it, which leaves the proof
 * below the threshold; A authors tail blocks until it is back at the
 * threshold (at most `furtherBlocks` + `tailBlocks` + 1). The post requests,
 * the final height and whether the proof is at the threshold are read after
 * each step.
 */
export async function stageFinalityMoveAtByteThreshold(options: {
    snapshotPostProofBytes: number;
    tailBlocks: number;
    tailDataBytes: number;
    furtherBlocks: number;
}): Promise<FinalityMoveOutcome> {
    const { proof, append, confirmer } = await stageProofShape({
        ...options,
        isFinal: true
    });
    const forkId = proof.genesis.forkID;
    const read = (): FinalityMoveStep => ({
        postRequests: proof.postRequests.length,
        finalHeight: proof.stateProof.getFinalPoint(forkId)!.block.height,
        isAtThreshold:
            observeProofGrowth(proof.stateProof, forkId)!.proofBytes >=
            options.snapshotPostProofBytes
    });
    const atThreshold = read();
    for (let i = 0; i < options.furtherBlocks; i++) await append();
    const afterFurtherBlocks = read();
    await mergeStandaloneSignatures(
        proof,
        proof.stateProof.getTip(forkId)!.block,
        [confirmer]
    );
    const afterFinalityMove = read();
    const maxBlocks = options.furtherBlocks + options.tailBlocks + 1;
    let blocksToThreshold = 0;
    while (!read().isAtThreshold) {
        if (blocksToThreshold === maxBlocks)
            throw new Error(
                `the proof stays below the threshold after ${maxBlocks} tail blocks`
            );
        await append();
        blocksToThreshold += 1;
    }
    return {
        atThreshold,
        afterFurtherBlocks,
        afterFinalityMove,
        blocksToThreshold,
        atThresholdAgain: read(),
        forceExitRequests: proof.forceExitRequests.length
    };
}

/**
 * The byte length of the encoded proof through the tip of
 * {@link stageProofBytes}'s shape, no threshold reached: the proof the
 * module builds (`getProof`), ABI-encoded here, not its tracked growth.
 */
export async function measureProofBytes(options: {
    tailBlocks: number;
    tailDataBytes: number;
    isFinal: boolean;
}): Promise<number> {
    const { proof } = await stageProofShape({
        ...options,
        snapshotPostProofBytes: Number.MAX_SAFE_INTEGER
    });
    const built = proof.stateProof.getProof(proof.genesis.forkID);
    if (!built) throw new Error("the staged proof is not provable");
    return ethers.dataLength(Codec.encode(built.stateProof, Type.StateProof));
}

/** {@link stageProofBytes}'s blocks; `append` adds one more tail block. */
async function stageProofShape(options: {
    snapshotPostProofBytes: number;
    tailBlocks: number;
    tailDataBytes: number;
    isFinal: boolean;
}) {
    const [a, b] = [ethers.Wallet.createRandom(), ethers.Wallet.createRandom()];
    const proof = installStandaloneGenesis(
        [a.address as Address, b.address as Address],
        {
            ...UNREACHED_LIMITS,
            snapshotPostProofBytes: options.snapshotPostProofBytes
        }
    );
    const { block: first } = await appendStandaloneBlock(proof, { author: a });
    if (options.isFinal) await mergeStandaloneSignatures(proof, first, [b]);
    const append = () =>
        appendStandaloneBlock(proof, {
            author: a,
            dataBytes: options.tailDataBytes
        });
    for (let i = 0; i < options.tailBlocks; i++) await append();
    return { proof, append, confirmer: b };
}

/** A last-milestone probe: the growth, the bound and the force exit requests. */
export type MilestoneBoundOutcome = {
    growth: ProofGrowth;
    isAtMilestoneBound: boolean;
    forceExitRequests: number;
    /** the next block's append, when `appendNext` was asked */
    nextAppend?: { isAppended: true } | { error: string };
};

/**
 * Two participants, the chain's milestone block bound: A authors
 * `tailBlocks` blocks above block zero that no one confirms, so the last
 * milestone holds block zero and the tail. With `appendNext`, one more block
 * goes to `append` after the probe.
 */
export async function stageMilestoneBound(options: {
    tailBlocks: number;
    appendNext?: boolean;
}): Promise<MilestoneBoundOutcome> {
    const [a, b] = [ethers.Wallet.createRandom(), ethers.Wallet.createRandom()];
    const proof = installStandaloneGenesis([
        a.address as Address,
        b.address as Address
    ]);
    const forkId = proof.genesis.forkID;
    for (let i = 0; i < options.tailBlocks; i++)
        await appendStandaloneBlock(proof, { author: a });
    const outcome: MilestoneBoundOutcome = {
        growth: observeProofGrowth(proof.stateProof, forkId)!,
        isAtMilestoneBound: proof.stateProof.isAtMilestoneBound(forkId),
        forceExitRequests: proof.forceExitRequests.length
    };
    if (!options.appendNext) return outcome;
    const { unsigned, snapshot, state } = await craftStandaloneBlock(proof, {
        author: a
    });
    const block = Block.fromBlockConfirmation(
        await confirmation(unsigned, a, [])
    );
    try {
        proof.stateProof.append(block, snapshot, state);
        outcome.nextAppend = { isAppended: true };
    } catch (error) {
        outcome.nextAppend = { error: (error as Error).message };
    }
    outcome.growth = observeProofGrowth(proof.stateProof, forkId)!;
    outcome.forceExitRequests = proof.forceExitRequests.length;
    return outcome;
}

/**
 * Three participants A, B and C; C exits at block 1. Block 1 is A's, block
 * 2 above it B's, and both result in A and B alone. The exit hop to block
 * 1 requires A, B and the departing C, though block 2's own participants
 * are A and B. Nothing is installed above the genesis yet.
 */
async function stageExitHop() {
    const [a, b, c] = [
        ethers.Wallet.createRandom(),
        ethers.Wallet.createRandom(),
        ethers.Wallet.createRandom()
    ];
    const proof = installStandaloneGenesis([
        a.address as Address,
        b.address as Address,
        c.address as Address
    ]);
    const remaining = [a.address as Address, b.address as Address];
    const first = await craftStandaloneBlock(proof, {
        author: a,
        participants: remaining
    });
    const second = await craftStandaloneBlock(proof, {
        author: b,
        previous: first.unsigned,
        participants: remaining
    });
    return { proof, a, b, c, first, second };
}

/**
 * Installs `milestones` as a sync does, as a walk from the genesis proving
 * `finalized` final: a fresh detached proof starts from them, then replaces
 * the held one as a whole.
 */
function installSynced(
    proof: StandaloneProof,
    milestones: BlockConfirmationStruct[][],
    milestoneSnapshots: StateSnapshot[],
    finalized: StateSnapshot,
    finalState: Bytes
): void {
    const detached = proof.stateProof.detached();
    detached.installFork({
        genesis: proof.genesis,
        finalState,
        synced: {
            stateProof: {
                milestones: milestones.map((blockConfirmations) => ({
                    blockConfirmations
                }))
            },
            milestoneSnapshots: milestoneSnapshots.map((snapshot) =>
                snapshot.toStruct()
            ),
            walk: {
                start: proof.genesis,
                finalizedSnapshot: finalized,
                replayBlockIndex: 1
            }
        }
    });
    proof.stateProof.installFork(detached.toInstall(proof.genesis.forkID));
}

/** The signers of the module's retained block `blockHash`, sorted. */
export function retainedSigners(
    proof: StandaloneProof,
    blockHash: Hash
): string[] {
    return [...proof.stateProof.getBlock(blockHash)!.acceptedSignerAddresses]
        .map(String)
        .sort();
}

/**
 * {@link stageExitHop} synced as two overlapping verified runs: the exit
 * hop [block 1 with B's signature, block 2 with C's and an outsider's], then
 * block 2 again, with A's signature alone, as the final milestone (A and B
 * are its required signers). Only the first occurrence of block 2 carries
 * the departing C's signature the exit milestone needs, and no later block
 * carries it.
 */
export async function installOverlappingExitRuns() {
    const { proof, a, b, c, first, second } = await stageExitHop();
    const outsider = ethers.Wallet.createRandom();
    installSynced(
        proof,
        [
            [
                await confirmation(first.unsigned, a, [b]),
                await confirmation(second.unsigned, b, [c, outsider])
            ],
            [await confirmation(second.unsigned, b, [a])]
        ],
        [first.snapshot, second.snapshot],
        second.snapshot,
        second.state
    );
    return {
        proof,
        secondHash: second.unsigned.hash,
        signers: [a.address, b.address, c.address].sort(),
        outsider: outsider.address
    };
}

/**
 * Two participants A and B. A synced install proves A's block 1 final
 * through a verified run whose block 1 carries B's signature, further
 * valid signatures of B with other bytes and an outsider's signature (the
 * contract counts distinct required signers and ignores the rest). A later
 * received proof (`mergeProof`) carries block 1 with more of B's variants
 * and another outsider's signature. The retained block 1's confirmation
 * signatures and signers after the install and the proof's encoding before
 * and after the merge.
 */
export async function installSyncedWithSignatureVariants() {
    const [a, b] = [ethers.Wallet.createRandom(), ethers.Wallet.createRandom()];
    const outsiders = [
        ethers.Wallet.createRandom(),
        ethers.Wallet.createRandom()
    ];
    const proof = installStandaloneGenesis([
        a.address as Address,
        b.address as Address
    ]);
    const first = await craftStandaloneBlock(proof, { author: a });
    const hash = first.unsigned.hash;
    const variants = (from: number, count: number) =>
        Array.from({ length: count }, (_, index) =>
            signBlockVariant(b, hash, from + index)
        );
    const withSignatures = async (signatures: string[]) =>
        Codec.decode(
            await factory.encodeAuthoredConfirmation(
                first.unsigned,
                a,
                signatures
            ),
            Type.BlockConfirmation
        ) as BlockConfirmationStruct;
    const bSignature = await b.signMessage(ethers.getBytes(hash));
    installSynced(
        proof,
        [
            [
                await withSignatures([
                    bSignature,
                    ...variants(0, 5),
                    await outsiders[0].signMessage(ethers.getBytes(hash))
                ])
            ]
        ],
        [first.snapshot],
        first.snapshot,
        first.state
    );
    const installed = proof.stateProof.getBlock(hash)!;
    const afterInstall = {
        confirmationSignatures: [...installed.confirmationSignatures].map(
            String
        ),
        signers: retainedSigners(proof, hash),
        encodedProof: readProofOutcome(proof).encodedProof
    };
    proof.stateProof.mergeProof({
        milestones: [
            {
                blockConfirmations: [
                    await withSignatures([
                        ...variants(5, 5),
                        await outsiders[1].signMessage(ethers.getBytes(hash))
                    ])
                ]
            }
        ]
    });
    const merged = proof.stateProof.getBlock(hash)!;
    return {
        afterInstall,
        afterMerge: {
            confirmationSignatures: [...merged.confirmationSignatures].map(
                String
            ),
            signers: retainedSigners(proof, hash),
            encodedProof: readProofOutcome(proof).encodedProof
        },
        bSignature,
        expectedSigners: [a.address, b.address].sort()
    };
}

/** The heights of each milestone's run in the module's proof through the tip; null while not provable. */
export function proofRunHeights(proof: StandaloneProof): number[][] | null {
    const built = proof.stateProof.getProof(proof.genesis.forkID);
    return built
        ? built.stateProof.milestones.map((milestone) =>
              milestone.blockConfirmations.map(
                  (confirmation) =>
                      Block.fromBlockConfirmation(confirmation).height
              )
          )
        : null;
}

/** The module's final height, its proof's run heights and its proof's encoding. */
function readProofOutcome(proof: StandaloneProof) {
    const forkId = proof.genesis.forkID;
    const { built, finalHeight } = {
        built: proof.stateProof.getProof(forkId),
        finalHeight: proof.stateProof.getFinalPoint(forkId)!.block.height
    };
    return {
        finalHeight,
        runHeights: proofRunHeights(proof),
        encodedProof: built
            ? String(Codec.encode(built.stateProof, Type.StateProof))
            : null
    };
}

/**
 * {@link stageExitHop} synced with block 1 final, its served run [block 1
 * with B's signature, block 2 with C's]: the install holds block 1 alone.
 * Then block 2 (B's) and A's block 3 above it are appended, unconfirmed:
 * block 2 is final, block 3 the tail. A received proof then merges
 * (`mergeProof`) block 2 with C's signature, a signer outside block 2's
 * participants A and B that only the exit hop whose run holds block 2
 * admits (the merge reads the proof for that lookup), and block 3 with B's
 * signature, which finalizes it. `isHopSignerFirst` puts block 2 first, so
 * the lookup precedes the signature that finalizes block 3. The same merge
 * is then repeated.
 */
export async function stageMergeAfterHopSignerLookup(
    isHopSignerFirst: boolean
) {
    const { proof, a, b, c, first, second } = await stageExitHop();
    installSynced(
        proof,
        [
            [
                await confirmation(first.unsigned, a, [b]),
                await confirmation(second.unsigned, b, [c])
            ]
        ],
        [first.snapshot],
        first.snapshot,
        first.state
    );
    const stateProof = proof.stateProof;
    stateProof.append(
        Block.fromBlockConfirmation(await confirmation(second.unsigned, b, [])),
        second.snapshot,
        second.state
    );
    const third = await craftStandaloneBlock(proof, {
        author: a,
        participants: [a.address as Address, b.address as Address]
    });
    stateProof.append(
        Block.fromBlockConfirmation(await confirmation(third.unsigned, a, [])),
        third.snapshot,
        third.state
    );
    const hopSigned = await confirmation(second.unsigned, b, [c]);
    const finalizing = await confirmation(third.unsigned, a, [b]);
    const received = {
        milestones: [
            {
                blockConfirmations: isHopSignerFirst
                    ? [hopSigned, finalizing]
                    : [finalizing, hopSigned]
            }
        ]
    };
    const before = readProofOutcome(proof);
    const secondUnion = proof.stateProof.getParticipantsUnion(
        second.unsigned.coordinates,
        second.snapshot.hash
    );
    stateProof.mergeProof(received);
    const after = readProofOutcome(proof);
    stateProof.mergeProof(received);
    return {
        before,
        after,
        afterRepeat: readProofOutcome(proof),
        isDepartingSignerInSecondUnion: secondUnion.includes(
            c.address as Address
        ),
        secondSigners: retainedSigners(proof, second.unsigned.hash),
        thirdSigners: retainedSigners(proof, third.unsigned.hash),
        expectedSecondSigners: [b.address, c.address].sort(),
        expectedThirdSigners: [a.address, b.address].sort()
    };
}

/**
 * Two participants A and B; C's JOIN is consumed by block 1 (A's), which
 * seats A, B and C, so the JOIN hop requires A, B and C. This node holds
 * block 1 signed directly by B and C: the JOIN milestone's run is block 1
 * alone. A newer received proof, final at block 3, proves the same JOIN
 * through a longer run (block 1 signed by B, B's block 2 signed by C), then
 * block 3 (A's, signed by B and C) final above it. The proof is installed
 * from the genesis (`installSynced`). The proof's run heights
 * and block 1's signers, before and after the install, and whether block 2
 * is retained after it.
 */
export async function stageJoinInstalledThroughLongerRun() {
    const [a, b, c] = [
        ethers.Wallet.createRandom(),
        ethers.Wallet.createRandom(),
        ethers.Wallet.createRandom()
    ];
    const proof = installStandaloneGenesis([
        a.address as Address,
        b.address as Address
    ]);
    const genesisData = proof.genesis.snapshotData;
    const join = factory.messageBlock({
        previousBlockHash: String(genesisData.latestInboundMessageBlockHash),
        blockHeight: BigInt(genesisData.latestInboundMessageBlockHeight) + 1n,
        messages: [
            {
                messageType: MESSAGE_TYPE_JOIN,
                participant: c.address,
                balance: { amount: 0n, data: "0x" },
                data: Codec.encode(
                    factory.joinChannel({
                        channelId: proof.channelId,
                        participant: c.address
                    }),
                    Type.JoinChannel
                )
            }
        ]
    });
    const inbound = {
        hash: proof.storage.inboundMessages.store(join),
        height: Number(join.blockHeight)
    };
    const seated = [a.address, b.address, c.address] as Address[];
    const first = await craftStandaloneBlock(proof, {
        author: a,
        participants: seated,
        inbound
    });
    proof.stateProof.append(
        Block.fromBlockConfirmation(
            await confirmation(first.unsigned, a, [b, c])
        ),
        first.snapshot,
        first.state
    );
    const second = await craftStandaloneBlock(proof, {
        author: b,
        previous: first.unsigned,
        participants: seated,
        inbound
    });
    const third = await craftStandaloneBlock(proof, {
        author: a,
        previous: second.unsigned,
        participants: seated,
        inbound
    });
    const before = {
        runHeights: proofRunHeights(proof),
        firstSigners: retainedSigners(proof, first.unsigned.hash)
    };
    installSynced(
        proof,
        [
            [
                await confirmation(first.unsigned, a, [b]),
                await confirmation(second.unsigned, b, [c])
            ],
            [await confirmation(third.unsigned, a, [b, c])]
        ],
        [first.snapshot, third.snapshot],
        third.snapshot,
        third.state
    );
    return {
        before,
        after: {
            finalHeight: proof.stateProof.getFinalPoint(proof.genesis.forkID)!
                .block.height,
            runHeights: proofRunHeights(proof),
            firstSigners: retainedSigners(proof, first.unsigned.hash),
            isSecondRetained: !!proof.stateProof.getBlock(second.unsigned.hash)
        },
        seatedSigners: seated.map(String).sort()
    };
}

/**
 * {@link stageJoinInstalledThroughLongerRun} where the newer proof's copy
 * of block 1 carries other valid signatures of its author A and of B than
 * the ones this node holds (C's is absent from it). Block 1's author
 * signature and confirmation signatures before and after the install, and
 * the proof's run heights after it.
 */
export async function stageJoinReinstalledWithOtherSignatures() {
    const [a, b, c] = [
        ethers.Wallet.createRandom(),
        ethers.Wallet.createRandom(),
        ethers.Wallet.createRandom()
    ];
    const proof = installStandaloneGenesis([
        a.address as Address,
        b.address as Address
    ]);
    const genesisData = proof.genesis.snapshotData;
    const join = factory.messageBlock({
        previousBlockHash: String(genesisData.latestInboundMessageBlockHash),
        blockHeight: BigInt(genesisData.latestInboundMessageBlockHeight) + 1n,
        messages: [
            {
                messageType: MESSAGE_TYPE_JOIN,
                participant: c.address,
                balance: { amount: 0n, data: "0x" },
                data: Codec.encode(
                    factory.joinChannel({
                        channelId: proof.channelId,
                        participant: c.address
                    }),
                    Type.JoinChannel
                )
            }
        ]
    });
    const inbound = {
        hash: proof.storage.inboundMessages.store(join),
        height: Number(join.blockHeight)
    };
    const seated = [a.address, b.address, c.address] as Address[];
    const first = await craftStandaloneBlock(proof, {
        author: a,
        participants: seated,
        inbound
    });
    proof.stateProof.append(
        Block.fromBlockConfirmation(
            await confirmation(first.unsigned, a, [b, c])
        ),
        first.snapshot,
        first.state
    );
    const second = await craftStandaloneBlock(proof, {
        author: b,
        previous: first.unsigned,
        participants: seated,
        inbound
    });
    const third = await craftStandaloneBlock(proof, {
        author: a,
        previous: second.unsigned,
        participants: seated,
        inbound
    });
    const hash = first.unsigned.hash;
    const readFirst = () => {
        const block = proof.stateProof.getBlock(hash)!;
        return {
            originalSignature: String(block.originalSignature),
            confirmationSignatures: [...block.confirmationSignatures]
                .map(String)
                .sort()
        };
    };
    const before = readFirst();
    const otherFirst = await confirmation(first.unsigned, a, []);
    installSynced(
        proof,
        [
            [
                {
                    signedBlock: {
                        ...otherFirst.signedBlock,
                        signature: signBlockVariant(a, hash, 0)
                    },
                    signatures: [signBlockVariant(b, hash, 0)]
                },
                await confirmation(second.unsigned, b, [c])
            ],
            [await confirmation(third.unsigned, a, [b, c])]
        ],
        [first.snapshot, third.snapshot],
        third.snapshot,
        third.state
    );
    return {
        before,
        after: {
            ...readFirst(),
            finalHeight: proof.stateProof.getFinalPoint(proof.genesis.forkID)!
                .block.height,
            runHeights: proofRunHeights(proof)
        }
    };
}

/** A tip on a rival history: the height of its one block and the inbound height it consumed. */
export type RivalTip = { height: number; inboundHeight: number };

/**
 * One fork's genesis and two detached proofs of it, each synced to one final
 * block of its own (`held`, `incoming`) with everything below pruned. The
 * two blocks are at different heights, so no retained height shows a
 * conflict: only the progress order decides the merge.
 */
export async function stageRivalTips(held: RivalTip, incoming: RivalTip) {
    const author = ethers.Wallet.createRandom();
    const proof = installStandaloneGenesis([author.address as Address]);
    const forkId = proof.genesis.forkID;
    const syncedTo = async ({ height, inboundHeight }: RivalTip) => {
        const { state, stateHash } = randomState();
        const point = StateSnapshot.from({
            ...proof.genesis.toStruct(),
            blockHeight: BigInt(height),
            timestamp: BigInt(BLOCK_TIMESTAMP + height),
            snapshotData: {
                ...proof.genesis.snapshotData,
                stateMachineStateHash: stateHash,
                latestInboundMessageBlockHash: factory.hash(),
                latestInboundMessageBlockHeight: BigInt(inboundHeight)
            }
        });
        const unsigned = factory.block({
            transaction: {
                header: factory.transactionHeader({
                    channelId: proof.channelId,
                    forkId,
                    transactionCnt: height,
                    participant: author.address,
                    timestamp: BLOCK_TIMESTAMP + height
                }),
                body: { data: "0x" }
            },
            inboundHeight: BigInt(inboundHeight),
            stateSnapshotHash: point.hash
        });
        const block = Block.fromBlockConfirmation(
            await confirmation(unsigned, author, [])
        );
        const detached = proof.stateProof.detached();
        detached.installFork({
            genesis: proof.genesis,
            finalState: state,
            synced: { point, block }
        });
        return detached;
    };
    return {
        forkId,
        held: await syncedTo(held),
        incoming: await syncedTo(incoming)
    };
}

/**
 * A fork whose tip state a successor fork's genesis shares (a reduction that
 * changes no state), both held. The old fork is deleted, then A authors a
 * block on the successor. Returns the shared state as the module holds it
 * after each step, and the successor's tip height.
 */
export async function deleteForkSharingItsState() {
    const author = ethers.Wallet.createRandom();
    const proof = installStandaloneGenesis([author.address as Address]);
    const { stateProof } = proof;
    await appendStandaloneBlock(proof, { author });
    const old = stateProof.getTip(proof.genesis.forkID)!;
    const stateHash = old.snapshot.stateMachineStateHash;
    const unrooted = factory.stateSnapshot({
        snapshotData: {
            ...old.snapshot.snapshotData,
            originForkId: proof.genesis.forkID
        }
    });
    const genesis = StateSnapshot.from({
        ...unrooted.toStruct(),
        forkId: unrooted.snapshotDataHash,
        blockHeight: 0n
    });
    stateProof.installFork({ genesis, finalState: old.state });
    stateProof.deleteFork(proof.genesis.forkID);
    const afterCleanup = stateProof.getFullState(stateHash);
    const predecessor = stateProof.getTip(genesis.forkID)!;
    await appendStandaloneBlock({ ...proof, genesis }, { author });
    return {
        isOldForkHeld: stateProof.hasProof(proof.genesis.forkID),
        isSharedStateKept: afterCleanup === old.state,
        isPredecessorStateKept: predecessor.state === old.state,
        successorTip: stateProof.getTip(genesis.forkID)!.block.height
    };
}
