// @spec-test-coverage-ignore: state-proof module staging shared by the StateProofModule and anchor-adoption unit tests
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import type { Block } from "@/models";
import StateSnapshot from "@/models/StateSnapshot";
import { SyncVerdict } from "@/rpc/network/services/spectate/syncVerdict";
import {
    type BuiltStateProof,
    ProofScope
} from "@/stateProof/StateProofModule";
import { BlockOrigin } from "@/storage/QueueStorage";
import { Status } from "@/types";
import type { Bytes, ForkId, Hash, Signature, Timestamp } from "@/types/types";
import { Codec, Type } from "@/utils";
import * as factory from "@test/factory";
import type { BlockBundle } from "@test/fixtures/customRpc/harnessControl/services/query/QueryRpcMethods";
import {
    latestHeight,
    nextWriters,
    proofHeights,
    servedPayload
} from "@test/fixtures/MilestoneSyncStaging";
import {
    joinAsPendingParticipant,
    suppressTimeoutChecks
} from "@test/fixtures/OlderDisputeStaging";
import {
    authorIndexAt,
    stageFinalThenUnfinalizedTail
} from "@test/fixtures/ProofOwnerStaging";
import {
    advanceCapturing,
    keepSignatures,
    servedBlock
} from "@test/fixtures/SyncProofStaging";
import { stageSpectatorBehindUnfinalizedTail } from "@test/fixtures/SyncReplayBaseStaging";
import { waitFor } from "@test/utils/waitFor";
import type {
    BlockConfirmationStruct,
    BlockStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import { expect } from "chai";
import { ethers } from "ethers";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

/** A point of a proof: its block, snapshot and full-state hashes. */
export type PointRef = {
    height: number;
    blockHash: string;
    snapshotHash: string;
    stateHash: string;
};

/** A built proof, strings only, each block's confirmation signatures sorted. */
export type ProofShape = {
    blockHeight: number;
    /** per milestone, per block: the encoded block, its author signature and its sorted confirmation signatures */
    milestones: {
        encodedBlock: string;
        signature: string;
        signatures: string[];
    }[][];
    finalizedSnapshotHash: string;
};

/** What the state-proof module holds for a fork, read through its interface; `record` is the one stored representation. */
export type ProofState = {
    hasProof: boolean;
    isFrozen: boolean;
    record: { startSnapshotHash: string; milestones: string[][] } | null;
    final: PointRef | null;
    tip: PointRef | null;
    /** `getProof` through the tip; null while not provable */
    tipProof: ProofShape | null;
    /** `getProof` of the final point alone; null without a milestone or while not provable */
    finalProof: ProofShape | null;
};

/** A retained block: its accepted signers (sorted), confirmation count and on-chain timestamp. */
export type RetainedBlockView = {
    isRetained: boolean;
    signers: string[];
    confirmationCount: number;
    onChainTimestamp: number | null;
};

/** A peer's tip as plain data: its block confirmation, encoded snapshot and full state. */
export type TipEntry = {
    confirmation: BlockConfirmationStruct;
    encodedSnapshot: string;
    state: string;
};

/**
 * The module's view of `forkId` on the peer. The final point and the proofs
 * are read first, so signatures merged before count, then the stored record.
 */
export async function readProofState(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId: ForkId
): Promise<ProofState> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        (sm, args) => {
            const point = (
                entry: { block: Block; snapshot: StateSnapshot } | undefined
            ) =>
                entry
                    ? {
                          height: Number(entry.block.height),
                          blockHash: String(entry.block.hash),
                          snapshotHash: String(entry.snapshot.hash),
                          stateHash: String(
                              entry.snapshot.stateMachineStateHash
                          )
                      }
                    : null;
            const shape = (built: BuiltStateProof | undefined) =>
                built
                    ? {
                          blockHeight: Number(built.blockHeight),
                          milestones: built.stateProof.milestones.map(
                              (milestone) =>
                                  milestone.blockConfirmations.map(
                                      (confirmation) => ({
                                          encodedBlock: String(
                                              confirmation.signedBlock
                                                  .encodedBlock
                                          ),
                                          signature: String(
                                              confirmation.signedBlock.signature
                                          ),
                                          signatures: confirmation.signatures
                                              .map(String)
                                              .sort()
                                      })
                                  )
                          ),
                          finalizedSnapshotHash: String(
                              built.finalizedSnapshot.hash
                          )
                      }
                    : null;
            const final = point(sm.stateProof.getFinalPoint(args.forkId));
            const tip = point(sm.stateProof.getTip(args.forkId));
            const tipProof = shape(
                sm.stateProof.getProof(args.forkId, args.tipScope)
            );
            const finalProof = shape(
                sm.stateProof.getProof(args.forkId, args.finalScope)
            );
            const record = sm.storage.stateProof.getProof(args.forkId);
            return {
                hasProof: sm.stateProof.hasProof(args.forkId),
                isFrozen: sm.stateProof.isFrozen(args.forkId),
                record: record
                    ? {
                          startSnapshotHash: String(record.startSnapshotHash),
                          milestones: record.milestones.map((list) =>
                              list.map(String)
                          )
                      }
                    : null,
                final,
                tip,
                tipProof,
                finalProof
            };
        },
        { forkId, tipScope: ProofScope.Tip, finalScope: ProofScope.Final }
    );
}

/**
 * The peer's retained block at `height` with its snapshot (encoded) and,
 * when the store holds it, its full state. Throws when the block is not
 * retained.
 */
export async function readRetainedPoint(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId: ForkId,
    height: number
): Promise<PointRef & { encodedSnapshot: string; state: string | null }> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args) => {
            const block = sm.stateProof.getBlock(args.forkId, args.height);
            if (!block)
                throw new Error(
                    `No retained block ${args.height} of fork ${args.forkId}`
                );
            const snapshot = sm.stateProof.getSnapshot(block.stateSnapshotHash);
            if (!snapshot)
                throw new Error(`No snapshot of retained block ${block.hash}`);
            const state = sm.stateProof.getFullState(
                snapshot.stateMachineStateHash
            );
            return {
                height: Number(block.height),
                blockHash: String(block.hash),
                snapshotHash: String(snapshot.hash),
                stateHash: String(snapshot.stateMachineStateHash),
                encodedSnapshot: String(snapshot.encode()),
                state: state === undefined ? null : String(state)
            };
        },
        { forkId, height }
    );
}

/** Whether the peer still stores each point's block, snapshot and full state. */
export async function readStoredPresence(
    h: MathPeerTestHarness,
    peerIndex: number,
    points: PointRef[]
): Promise<{ block: boolean; snapshot: boolean; state: boolean }[]> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        (sm, args) =>
            args.points.map((point) => ({
                block:
                    sm.stateProof.getBlock(point.blockHash as Hash) !==
                    undefined,
                snapshot:
                    sm.stateProof.getSnapshot(point.snapshotHash as Hash) !==
                    undefined,
                state:
                    sm.stateProof.getFullState(point.stateHash as Hash) !==
                    undefined
            })),
        { points }
    );
}

/** The peer's retained block `blockHash`, as {@link RetainedBlockView}. */
export async function readRetainedBlock(
    h: MathPeerTestHarness,
    peerIndex: number,
    blockHash: string
): Promise<RetainedBlockView> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args) => {
            const block = sm.stateProof.getBlock(args.blockHash as Hash);
            if (!block)
                return {
                    isRetained: false,
                    signers: [],
                    confirmationCount: 0,
                    onChainTimestamp: null
                };
            return {
                isRetained: true,
                signers: [...block.acceptedSignerAddresses].map(String).sort(),
                confirmationCount: block.confirmationSignatures.size,
                onChainTimestamp:
                    block.onChainTimestamp === undefined
                        ? null
                        : Number(block.onChainTimestamp)
            };
        },
        { blockHash }
    );
}

/** `signerIndex`'s confirmation signature over the block `blockHash`. */
export async function signBlockHash(
    h: MathPeerTestHarness,
    signerIndex: number,
    blockHash: string
): Promise<string> {
    return h
        .getPeer(signerIndex)
        .signer.signMessage(ethers.getBytes(blockHash));
}

/** A copy of `signature` whose recovery byte the contracts reject (v = 29). */
export function withRejectedRecoveryByte(signature: string): string {
    return `${signature.slice(0, -2)}1d`;
}

/**
 * `mergeSignatures` on the peer: a copy of its retained block `blockHash`
 * carrying `signatures` and, when given, an on-chain timestamp.
 */
export async function mergeSignaturesInto(
    h: MathPeerTestHarness,
    peerIndex: number,
    blockHash: string,
    signatures: string[],
    onChainTimestamp: number | null = null
): Promise<void> {
    await h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args) => {
            const block = sm.stateProof.getBlock(args.blockHash as Hash);
            if (!block) throw new Error(`No retained block ${args.blockHash}`);
            block.expandSignatures(args.signatures as Signature[]);
            if (args.onChainTimestamp !== null)
                block.onChainTimestamp = args.onChainTimestamp as Timestamp;
            sm.stateProof.mergeSignatures(block);
            return true;
        },
        { blockHash, signatures, onChainTimestamp }
    );
}

/**
 * `mergeProof` on the peer: one milestone holding copies of its retained
 * blocks, in the given order, each carrying the given signatures.
 */
export async function mergeProofInto(
    h: MathPeerTestHarness,
    peerIndex: number,
    entries: { blockHash: string; signatures: string[] }[]
): Promise<void> {
    await h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args) => {
            const blockConfirmations = args.entries.map((entry) => {
                const block = sm.stateProof.getBlock(entry.blockHash as Hash);
                if (!block)
                    throw new Error(`No retained block ${entry.blockHash}`);
                block.expandSignatures(entry.signatures as Signature[]);
                return block.blockConfirmationStruct;
            });
            sm.stateProof.mergeProof({
                milestones: [{ blockConfirmations }]
            });
            return true;
        },
        { entries }
    );
}

/** Freezes the peer's proof of `forkId`: sets the marker its own dispute upload sets. */
export async function freezeProof(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId: ForkId
): Promise<void> {
    await h.execOnHost(
        h.getPeer(peerIndex),
        (sm, args) => {
            sm.storage.disputes.storeDisputedFork(args.forkId, true);
            return true;
        },
        { forkId }
    );
}

/** Unfreezes the peer's proof of `forkId`: releases the freeze, as a node does that dropped its dispute before it signed one. */
export async function resumeProof(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId: ForkId
): Promise<void> {
    await h.execOnHost(
        h.getPeer(peerIndex),
        (sm, args) => {
            sm.storage.disputes.storeDisputedFork(args.forkId, false);
            return true;
        },
        { forkId }
    );
}

/** Stores another peer's dispute of `forkId` on the peer. */
export async function storeForeignDispute(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId: ForkId
): Promise<void> {
    await h.execOnHost(
        h.getPeer(peerIndex),
        (sm, args) => {
            sm.storage.disputes.storeDisputeConfirmation(args.confirmation);
            return true;
        },
        {
            confirmation: {
                signedDispute: factory.signedDispute({
                    encodedDispute: Codec.encode(
                        factory.dispute({
                            input: {
                                channelId: h.channelId,
                                forkId,
                                disputer: factory.randomAddress()
                            }
                        }),
                        Type.Dispute
                    )
                }),
                signatures: []
            }
        }
    );
}

/** The peer's tip of its active fork, as plain data to append elsewhere. */
export async function readTipEntry(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<TipEntry> {
    return h.execOnHost(h.getPeer(peerIndex), async (sm) => {
        const tip = sm.stateProof.getTip(sm.forkId);
        if (!tip) throw new Error(`No tip of fork ${sm.forkId}`);
        const confirmation = tip.block.blockConfirmationStruct;
        return {
            confirmation: {
                signedBlock: {
                    encodedBlock: String(confirmation.signedBlock.encodedBlock),
                    signature: String(confirmation.signedBlock.signature)
                },
                signatures: confirmation.signatures.map(String)
            },
            encodedSnapshot: String(tip.snapshot.encode()),
            state: String(tip.state)
        };
    });
}

/**
 * `entry` as another block at its height that its author also signed (an
 * equivocation the pipeline accepts when the other block is not held): the
 * same block with its transaction one second later, committing the same
 * state at that timestamp, signed by `author` alone.
 */
export async function withEquivocatedBlock(
    entry: TipEntry,
    author: ethers.Signer
): Promise<BlockConfirmationStruct> {
    const struct = Codec.decode(
        entry.confirmation.signedBlock.encodedBlock as Bytes,
        Type.Block
    ) as BlockStruct;
    const header = struct.transaction.header;
    const timestamp = BigInt(header.timestamp) + 1n;
    const snapshot = StateSnapshot.decode(entry.encodedSnapshot as Bytes);
    const equivocated = factory.block({
        ...struct,
        header: { ...header, timestamp },
        stateSnapshotHash: StateSnapshot.from({
            ...snapshot.toStruct(),
            timestamp
        }).hash
    });
    return Codec.decode(
        await factory.encodeAuthoredConfirmation(equivocated, author),
        Type.BlockConfirmation
    ) as BlockConfirmationStruct;
}

/**
 * Three participants and a spectator. Blind to gossip, the spectator
 * ingests the next two blocks `b` (peer 2's) and `b + 1` (peer 0's) with
 * one confirmation each: `b` keeps peer 0's, `b + 1` peer 1's, so only
 * `b + 1` carries peer 1's signature that `b` needs. The spectator's proof
 * is then installed again as a sync installs it (`reinstallFromOwnProof`:
 * `b` final and alone) and `b + 1` appended, as the replay appends the
 * served tail. `tail` is that `b + 1`.
 */
export async function stageSpectatorReplayedTail(
    h: MathPeerTestHarness
): Promise<{ spectatorIndex: number; height: number; tail: TipEntry }> {
    await h.lifecycle.start(3, 2);
    await suppressTimeoutChecks(h, [0, 1, 2]);
    const spectator = h.getPeer((await h.join.addSpectatorWait()).index);
    await h.assert.sync.peersInSyncWait({
        peerIndices: [0, 1, 2, spectator.index]
    });
    const forkId = h.activeForkId!;
    const height = Number(
        await h.control(spectator).query.getNextBlockHeight(forkId).request()
    );
    await h.rpcStub.dropNetworkConfirmations(spectator.index);
    await advanceCapturing(h, { count: 2, waitForPeers: [0, 1, 2] });
    const blocks = [
        {
            block: await servedBlock(h, String(forkId), height),
            kept: 0,
            author: 2
        },
        {
            block: await servedBlock(h, String(forkId), height + 1),
            kept: 1,
            author: 0
        }
    ];
    for (const { block, kept, author } of blocks) {
        expect(block.author, "the staged turn order").to.equal(
            h.getPeer(author).address
        );
        await h.transition.ingestBlockConfirmationWait({
            peerIndex: spectator.index,
            blockConfirmation: keepSignatures(block.confirmation, [
                h.getPeer(kept).address
            ]),
            ingestOptions: {
                origin: BlockOrigin.NETWORK,
                senderAddress: h.getPeer(author).address
            },
            keepConnection: true
        });
    }
    const { walk, formerTip: tail } = await reinstallFromOwnProof(
        h,
        spectator.index
    );
    expect(walk, "the install of `b` from the served proof").to.deep.equal({
        isValid: true,
        finalHeight: height,
        replayBlockIndex: 1
    });
    expect(
        await appendEntry(h, spectator.index, tail),
        "the replay appends `b + 1`"
    ).to.equal(null);
    return { spectatorIndex: spectator.index, height, tail };
}

/**
 * Peer 0 equivocates on its block `tail` (see withEquivocatedBlock): the peer's
 * pipeline ingests the other block at its height from peer 0, its dispute
 * recorded only. The hooks its strategy fired, the fraud proof it stored,
 * whether it aborted, and whether its tip is that block (read unless it
 * aborted).
 */
export async function ingestEquivocatedTail(
    h: MathPeerTestHarness,
    peerIndex: number,
    tail: TipEntry
): Promise<{
    firedHooks: string[];
    fraudProofType: string | null;
    isAborted: boolean;
    isAppended: boolean | null;
}> {
    const confirmation = await withEquivocatedBlock(tail, h.getPeer(0).signer);
    const probe = await h
        .control(h.getPeer(peerIndex))
        .validation.runBlockIngest(
            Codec.encode(confirmation, Type.BlockConfirmation) as string,
            { senderAddress: h.getPeer(0).address }
        )
        .request();
    const isAppended = probe.abortCalled
        ? null
        : (await readTipEntry(h, peerIndex)).confirmation.signedBlock
              .encodedBlock === String(confirmation.signedBlock.encodedBlock);
    return {
        firedHooks: probe.firedHooks,
        fraudProofType: probe.fraudProofType,
        isAborted: probe.abortCalled,
        isAppended
    };
}

/** `append` on the peer's proof of the entry's block, snapshot and state; the error message, or null when it appended. */
export async function appendEntry(
    h: MathPeerTestHarness,
    peerIndex: number,
    entry: TipEntry
): Promise<string | null> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        (sm, args) => {
            const tip = sm.stateProof.getTip(sm.forkId)!;
            const BlockClass = tip.block.constructor as typeof Block;
            const SnapshotClass = tip.snapshot
                .constructor as typeof StateSnapshot;
            try {
                sm.stateProof.append(
                    BlockClass.fromBlockConfirmation(args.confirmation),
                    SnapshotClass.decode(args.encodedSnapshot as Bytes),
                    args.state as Bytes
                );
                return null;
            } catch (error) {
                return error instanceof Error ? error.message : String(error);
            }
        },
        { ...entry }
    );
}

/** `reRoot` on the peer with the encoded anchor; the outcome. */
export async function reRootOnHost(
    h: MathPeerTestHarness,
    peerIndex: number,
    encodedAnchor: string
): Promise<string> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args) => {
            const SnapshotClass = sm.stateProof.getTip(sm.forkId)!.snapshot
                .constructor as typeof StateSnapshot;
            return String(
                sm.stateProof.reRoot(
                    SnapshotClass.decode(args.encodedAnchor as Bytes)
                )
            );
        },
        { encodedAnchor }
    );
}

/** The chain's state snapshot of the channel, encoded. */
export async function encodedChainSnapshot(
    h: MathPeerTestHarness
): Promise<string> {
    return String(
        StateSnapshot.from(
            await h.channelManager.getStateSnapshot(h.channelId)
        ).encode()
    );
}

/** `encoded` with its timestamp one second later: another snapshot at the same height of the same fork. */
export function withLaterTimestamp(encoded: string): string {
    const struct = StateSnapshot.decode(encoded as Bytes).toStruct();
    return String(
        StateSnapshot.from({
            ...struct,
            timestamp: BigInt(struct.timestamp) + 1n
        }).encode()
    );
}

/** `encoded` with `address` added to its participants. */
export function withExtraParticipant(
    encoded: string,
    address: ethers.AddressLike
): string {
    const struct = StateSnapshot.decode(encoded as Bytes).toStruct();
    return String(
        StateSnapshot.from({
            ...struct,
            snapshotData: {
                ...struct.snapshotData,
                participants: [...struct.snapshotData.participants, address]
            }
        }).encode()
    );
}

/** Keeps the peer's retained point `snapshotHash` (its final point or a tail point) as an audit result of `forkId`. */
export async function keepPointAsAuditResult(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId: ForkId,
    snapshotHash: string
): Promise<void> {
    await h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args) => {
            const kept = sm.stateProof.getReductionState(
                args.forkId,
                args.snapshotHash as Hash
            );
            if (!kept) throw new Error(`No held point ${args.snapshotHash}`);
            sm.stateProof.keepReductionState(kept.snapshot, kept.state);
            return true;
        },
        { forkId, snapshotHash }
    );
}

/** `getReductionState` on the peer: the held state, or null. */
export async function readReductionState(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId: ForkId,
    snapshotHash: string
): Promise<string | null> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args) => {
            const held = sm.stateProof.getReductionState(
                args.forkId,
                args.snapshotHash as Hash
            );
            return held ? String(held.state) : null;
        },
        { forkId, snapshotHash }
    );
}

/** The audit results the peer keeps for `forkId`, each with whether its state is readable. */
export async function readAuditResults(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId: ForkId
): Promise<{ snapshotHash: string; isReadable: boolean }[]> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        (sm, args) =>
            sm.storage.auditResults
                .getSnapshotHashes(args.forkId)
                .map((hash) => ({
                    snapshotHash: String(hash),
                    isReadable:
                        sm.stateProof.getReductionState(args.forkId, hash) !==
                        undefined
                })),
        { forkId }
    );
}

/**
 * Installs the peer's active fork again at its genesis (as a new fork's
 * install does); the error message, or null when it installed.
 */
export async function tryInstallAtGenesis(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<string | null> {
    return h.execOnHost(h.getPeer(peerIndex), async (sm) => {
        const forkId = sm.forkId;
        const { genesis, finalState } = {
            genesis: sm.stateProof.getGenesis(forkId)!,
            finalState: sm.stateProof.getFinalPoint(forkId)!.state
        };
        try {
            sm.stateProof.installFork({
                genesis,
                finalState
            });
            return null;
        } catch (error) {
            return error instanceof Error ? error.message : String(error);
        }
    });
}

/** Installs the peer's active fork again from its tip as a served sync point (the tip and its block). */
export async function reinstallAtTipPoint(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<void> {
    await h.execOnHost(h.getPeer(peerIndex), async (sm) => {
        const forkId = sm.forkId;
        const { tip, genesis } = {
            tip: sm.stateProof.getTip(forkId)!,
            genesis: sm.stateProof.getGenesis(forkId)!
        };
        sm.stateProof.installFork({
            genesis,
            finalState: tip.state,
            synced: { point: tip.snapshot, block: tip.block }
        });
        return true;
    });
}

/** `deleteFork` on the peer. */
export async function deleteForkOnHost(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId: ForkId
): Promise<void> {
    await h.execOnHost(
        h.getPeer(peerIndex),
        (sm, args) => {
            sm.stateProof.deleteFork(args.forkId);
            return true;
        },
        { forkId }
    );
}

/** The peer's genesis snapshot of `forkId`, encoded. */
export async function readEncodedGenesis(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId: ForkId
): Promise<string> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args) => {
            const genesis = sm.stateProof.getGenesis(args.forkId);
            if (!genesis) throw new Error(`No genesis of fork ${args.forkId}`);
            return String(genesis.encode());
        },
        { forkId }
    );
}

/**
 * `getGenesisProof` on the peer for the fork whose genesis snapshot is
 * `encodedGenesis`, with whether the peer holds that fork; shaped as
 * {@link ProofShape}.
 */
export async function readGenesisProof(
    h: MathPeerTestHarness,
    peerIndex: number,
    encodedGenesis: string
): Promise<{ isHeld: boolean; proof: ProofShape | null }> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        (sm, args) => {
            const SnapshotClass = sm.stateProof.getTip(sm.forkId)!.snapshot
                .constructor as typeof StateSnapshot;
            const genesis = SnapshotClass.decode(args.encodedGenesis as Bytes);
            const built = sm.stateProof.getGenesisProof(genesis);
            return {
                isHeld: sm.stateProof.hasProof(genesis.forkID),
                proof: built
                    ? {
                          blockHeight: Number(built.blockHeight),
                          milestones: built.stateProof.milestones.map(
                              (milestone) =>
                                  milestone.blockConfirmations.map(
                                      (confirmation) => ({
                                          encodedBlock: String(
                                              confirmation.signedBlock
                                                  .encodedBlock
                                          ),
                                          signature: String(
                                              confirmation.signedBlock.signature
                                          ),
                                          signatures: confirmation.signatures
                                              .map(String)
                                              .sort()
                                      })
                                  )
                          ),
                          finalizedSnapshotHash: String(
                              built.finalizedSnapshot.hash
                          )
                      }
                    : null
            };
        },
        { encodedGenesis }
    );
}

/** `getGenesisProof` on the peer with a non-genesis snapshot (its final point's); the error message, or null. */
export async function tryGetProofOfFinalSnapshot(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<string | null> {
    return h.execOnHost(h.getPeer(peerIndex), (sm) => {
        try {
            sm.stateProof.getGenesisProof(
                sm.stateProof.getFinalPoint(sm.forkId)!.snapshot
            );
            return null;
        } catch (error) {
            return error instanceof Error ? error.message : String(error);
        }
    });
}

/** A synced proof's view on the peer, read through the module's interface. */
export type SyncedProofView = {
    isProvable: boolean;
    isFinalProvable: boolean;
    /** the block the proof through the tip ends at */
    tipProofHeight: number | null;
    /** the heights of the last milestone of the proof through the tip */
    tipLastRunHeights: number[] | null;
    /** the chain's walk accepts the proof through the tip */
    isTipChainVerified: boolean;
    /** the chain's walk accepts the final-only proof */
    isFinalChainVerified: boolean;
    finalHeight: number;
    tipHeight: number;
    nextHeight: number;
    /** a block is held at the tip's next height */
    isNextHeightHeld: boolean;
};

/** {@link SyncedProofView} of the peer's active fork. */
export async function readSyncedProofView(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<SyncedProofView> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args) => {
            const forkId = sm.forkId;
            const proof = sm.stateProof;
            const tipProof = proof.getProof(forkId, args.tipScope);
            const finalProof = proof.getProof(forkId, args.finalScope);
            const nextHeight = proof.getNextBlockHeight(forkId);
            const tip = proof.getTip(forkId)!.block;
            const BlockClass = tip.constructor as typeof Block;
            const finalHeight = Number(
                proof.getFinalPoint(forkId)!.block.height
            );
            const tipHeight = Number(tip.height);
            const isNextHeightHeld =
                proof.getBlock(forkId, nextHeight) !== undefined;
            const isWalkValid = async (built: typeof tipProof) =>
                !!built &&
                (
                    await sm.agreementManager.walkFromChainAnchor(
                        forkId,
                        built.stateProof,
                        built.evidence
                    )
                ).valid;
            return {
                isProvable: tipProof !== undefined,
                isFinalProvable: finalProof !== undefined,
                tipProofHeight: tipProof ? Number(tipProof.blockHeight) : null,
                tipLastRunHeights: tipProof
                    ? tipProof.stateProof.milestones
                          .at(-1)!
                          .blockConfirmations.map((confirmation) =>
                              Number(
                                  BlockClass.fromBlockConfirmation(confirmation)
                                      .height
                              )
                          )
                    : null,
                isTipChainVerified: await isWalkValid(tipProof),
                isFinalChainVerified: await isWalkValid(finalProof),
                finalHeight,
                tipHeight,
                nextHeight: Number(nextHeight),
                isNextHeightHeld
            };
        },
        { tipScope: ProofScope.Tip, finalScope: ProofScope.Final }
    );
}

/**
 * What the peer serves to a sync request on its active fork: null while it
 * answers as a responder that is still syncing, else the heights of the
 * served proof's last milestone (the requester's final block and the tail
 * it replays).
 */
export async function readServedLastRunHeights(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<number[] | null> {
    return h.execOnHost(h.getPeer(peerIndex), async (sm) => {
        const payload =
            await sm.p2pManager.localRpc.spectateService.generateSyncPayload({
                channelId: sm.channelId,
                forkId: sm.forkId
            });
        if (!payload || "isResponderSyncing" in payload) return null;
        const BlockClass = sm.stateProof.getTip(sm.forkId)!.block
            .constructor as typeof Block;
        return payload.stateProof.milestones
            .at(-1)!
            .blockConfirmations.map((confirmation) =>
                Number(BlockClass.fromBlockConfirmation(confirmation).height)
            );
    });
}

/**
 * The peer's self-removal dispute of its active fork, sent to the chain:
 * whether it landed (the own-upload marker kept, the upload mined without a
 * revert), whether its proof is the one `getProof` builds through the tip,
 * and the heights of that proof's last milestone.
 */
export async function submitOwnViewDispute(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<{
    isLanded: boolean;
    isTipProof: boolean;
    lastRunHeights: number[];
}> {
    const peer = h.getPeer(peerIndex);
    const forkId = h.activeForkId!;
    const recorder = await h.rpcStub.recordDisputeSubmissions(peerIndex, {
        forward: true
    });
    try {
        const isDisputed = await h
            .control(peer)
            .dispute.startSelfRemovalDispute(forkId)
            .request({ timeoutMs: h.event.hostExecTimeoutMs() });
        const submissions = await recorder.submissions();
        expect(submissions, "one upload").to.have.lengthOf(1);
        const [submission] = submissions;
        const disputed = Codec.decode(
            submission.encodedDispute,
            Type.Dispute
        ).input.stateProof.milestones.map((milestone) =>
            milestone.blockConfirmations.map((confirmation) => ({
                encodedBlock: String(confirmation.signedBlock.encodedBlock),
                signature: String(confirmation.signedBlock.signature),
                signatures: confirmation.signatures.map(String).sort()
            }))
        );
        const built = (await readProofState(h, peerIndex, forkId)).tipProof;
        const read = {
            isTipProof:
                JSON.stringify(disputed) === JSON.stringify(built?.milestones),
            lastRunHeights: disputed
                .at(-1)!
                .map(({ encodedBlock }) =>
                    Number(
                        Codec.decode(encodedBlock, Type.Block).transaction
                            .header.transactionCnt
                    )
                )
        };
        return {
            isLanded:
                isDisputed && submission.waited && submission.revert === null,
            ...read
        };
    } finally {
        await recorder.restore();
    }
}

/**
 * Installs the peer's active fork again as a verified sync of its own
 * maintained proof would (the chain tier's walk, the final point's state):
 * a detached proof starts from it and replaces the held one, its tail not
 * replayed.
 * Returns the walk and the former tip, which the replay appends.
 */
export async function reinstallFromOwnProof(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<{
    walk: { isValid: boolean; finalHeight: number; replayBlockIndex: number };
    formerTip: TipEntry;
}> {
    const formerTip = await readTipEntry(h, peerIndex);
    const walk = await h.execOnHost(h.getPeer(peerIndex), async (sm) => {
        const forkId = sm.forkId;
        const built = sm.stateProof.getProof(forkId);
        if (!built) throw new Error(`No provable proof of fork ${forkId}`);
        const walk = await sm.agreementManager.walkFromChainAnchor(
            forkId,
            built.stateProof,
            built.evidence
        );
        const { genesis, finalState } = {
            genesis: sm.stateProof.getGenesis(forkId)!,
            finalState: sm.stateProof.getFinalPoint(forkId)!.state
        };
        const detached = sm.stateProof.detached();
        detached.installFork({
            genesis,
            finalState,
            synced: {
                stateProof: built.stateProof,
                milestoneSnapshots: built.evidence.milestoneSnapshots,
                walk
            }
        });
        sm.stateProof.installFork(detached.toInstall(forkId));
        return {
            isValid: walk.valid,
            finalHeight: Number(walk.finalizedSnapshot.blockHeight),
            replayBlockIndex: Number(walk.replayBlockIndex)
        };
    });
    return { walk, formerTip };
}

/** A recorded force-exit request: the fork it was for and that fork's tip height at the request. */
export type ForceExitRequest = { forkId: ForkId; tipHeight: number };

/**
 * Record-only probe on the peers' force-exit requests (the proof growth's
 * trigger): each request records its fork and that fork's tip height,
 * without leaving, so the live session keeps authoring. A proof at a limit
 * requests again at each further change: the leave service ignores a repeat
 * while its forced exit is live. The real force exit has its own end-to-end
 * coverage.
 */
export async function recordForceExitRequests(
    h: MathPeerTestHarness,
    peerIndices: number[]
): Promise<void> {
    for (const index of peerIndices)
        await h.execOnHost(h.getPeer(index), (sm) => {
            const requests: ForceExitRequest[] = [];
            const service = sm.leaveChannelService;
            Object.defineProperty(service, "forceExit", {
                value: (forkId: ForkId) => {
                    requests.push({
                        forkId,
                        tipHeight: sm.stateProof.getNextBlockHeight(forkId) - 1
                    });
                },
                configurable: true
            });
            Object.defineProperty(service, "recordedForceExitRequests", {
                value: requests,
                configurable: true
            });
            return true;
        });
}

/** Sets the peers' milestone block bound to `bound`: a test reaches a lowered bound in a few blocks. */
export async function setMilestoneBound(
    h: MathPeerTestHarness,
    peerIndices: number[],
    bound: number
): Promise<void> {
    for (const index of peerIndices)
        await h.execOnHost(
            h.getPeer(index),
            (sm, args) => {
                sm.stateProof["limits"].maxMilestoneBlocks = args.bound;
                return true;
            },
            { bound }
        );
}

/**
 * Lowers the peer's milestone block bound to `bound` right after the next
 * received proof's admission check, which still judges the proof by the
 * chain's bound: the dry run and the merge of that sync meet the lowered
 * bound.
 */
export async function lowerMilestoneBoundAfterAdmission(
    h: MathPeerTestHarness,
    peerIndex: number,
    bound: number
): Promise<void> {
    await h.execOnHost(
        h.getPeer(peerIndex),
        (sm, args) => {
            const stateProof = sm.stateProof;
            const original = stateProof.findAdmissionViolation;
            stateProof.findAdmissionViolation = (...callArgs) => {
                stateProof.findAdmissionViolation = original;
                const violation = original.apply(stateProof, callArgs);
                stateProof["limits"].maxMilestoneBlocks = args.bound;
                return violation;
            };
            return true;
        },
        { bound }
    );
}

/** The peer's recorded force-exit requests, each distinct one once, in order. */
export async function readForceExitRequests(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<ForceExitRequest[]> {
    const requests = await h.execOnHost(
        h.getPeer(peerIndex),
        (sm) =>
            (
                sm.leaveChannelService as unknown as {
                    recordedForceExitRequests?: ForceExitRequest[];
                }
            ).recordedForceExitRequests ?? []
    );
    return requests.filter(
        (request, index) =>
            requests.findIndex(
                (other) =>
                    other.forkId === request.forkId &&
                    other.tipHeight === request.tipHeight
            ) === index
    );
}

/** What a forced exit's self-removal dispute uploaded and left behind. */
export type ForcedSelfRemovalOutcome = {
    /** the exiter's address */
    exiter: string;
    /** the force exit's trigger: the bound reached, or the lowered byte threshold */
    trigger: { isAtMilestoneBound: boolean; proofBytes: number };
    uploads: {
        disputer: string;
        forkId: string;
        selfRemoval: boolean;
        isLanded: boolean;
    }[];
    isLeaveRequested: boolean;
    isForceExit: boolean;
    didIDispute: boolean;
    /** the fork's on-chain dispute window commitments */
    onChainCommitments: number;
};

/**
 * Five peers, a fresh fork with nothing final above its genesis start, every
 * timeout check suppressed. A peer that writes none of the next two blocks
 * goes offline, so nothing above the start becomes final. Another online
 * peer that writes neither (the exiter) has its force exit trigger lowered,
 * nothing recorded in its place: `"bound"` lowers its milestone block bound
 * to 3 (block zero and two tail blocks); `"bytes"` lowers its snapshot post
 * byte threshold, once the first block holds every online signature, to
 * one byte above its tracked proof bytes. Its dispute uploads are recorded and forwarded to the chain.
 * The two writers author their blocks; the second one reaches the trigger
 * at the exiter, whose real force exit starts its self-removal dispute at
 * once. Returns the trigger, the uploads once one landed, and the exiter's
 * leave state.
 */
export async function forceExitIntoSelfRemovalDispute(
    h: MathPeerTestHarness,
    trigger: "bound" | "bytes"
): Promise<ForcedSelfRemovalOutcome> {
    await h.lifecycle.start(5, 0);
    const all = h.peers.map((peer) => peer.index);
    await suppressTimeoutChecks(h, all);
    const forkId = h.activeForkId!;
    const writers = await nextWriters(h, 0, 2);
    const [offlineIndex, exiterIndex] = all.filter(
        (index) => !writers.includes(index)
    );
    const exiter = h.getPeer(exiterIndex);
    const onlineIndices = all.filter((index) => index !== offlineIndex);
    await h.network.blacklistAndDisconnectPeer(offlineIndex);
    const control = h.control(exiter);
    if (trigger === "bound") await setMilestoneBound(h, [exiterIndex], 3);
    const recorder = await h.rpcStub.recordDisputeSubmissions(exiterIndex, {
        forward: true
    });
    try {
        const advance = () =>
            h.transition.advanceState({
                count: 1,
                waitForPeers: onlineIndices,
                waitForFinalization: false
            });
        await advance();
        let proofBytes = 0;
        if (trigger === "bytes") {
            // every online signature of block 1 is merged first: a late one
            // would grow the proof past the lowered threshold
            const firstHash = (await control.query
                .getBlockHashAt(forkId, 1)
                .request())!;
            const online = onlineIndices.map(
                (index) => h.getPeer(index).address
            );
            await waitFor(async () => {
                const { signers } = await readRetainedBlock(
                    h,
                    exiterIndex,
                    firstHash
                );
                return online.every((address) => signers.includes(address));
            }, h.event.protocolEventTimeoutMs());
            proofBytes = (
                await control.stub
                    .stubSnapshotPostProofBytesAboveOwnGrowth(forkId)
                    .request()
            ).proofBytes;
        }
        expect(
            await control.query.didIDispute(forkId).request(),
            "premise - no dispute before the trigger"
        ).to.equal(false);
        await advance();
        const isLanded = async () =>
            (await recorder.submissions()).some(
                (submission) => submission.waited && submission.revert === null
            );
        await waitFor(isLanded, h.event.protocolEventTimeoutMs());
        const leave = await control.query.getLeaveChannelState().request();
        return {
            exiter: exiter.address,
            trigger: {
                isAtMilestoneBound: await h.execOnHost(
                    exiter,
                    async (sm, args) =>
                        sm.stateProof.isAtMilestoneBound(args.forkId),
                    { forkId }
                ),
                proofBytes
            },
            uploads: (await recorder.submissions()).map((submission) => {
                const input = Codec.decode(
                    submission.encodedDispute,
                    Type.Dispute
                ).input;
                return {
                    disputer: String(input.disputer),
                    forkId: String(input.forkId),
                    selfRemoval: input.selfRemovals.length === 1,
                    isLanded: submission.waited && submission.revert === null
                };
            }),
            isLeaveRequested: leave?.isLeaveRequested ?? false,
            isForceExit: await control.query.getForceExit().request(),
            didIDispute: await control.query.didIDispute(forkId).request(),
            onChainCommitments: (
                await control.query
                    .getDisputeWindowCommitments(forkId)
                    .request()
            ).length
        };
    } finally {
        await recorder.restore();
    }
}

/** The harness peer index whose address is `address`. */
export function peerIndexOfAddress(
    h: MathPeerTestHarness,
    address: string
): number {
    const peer = h.peers.find((candidate) => candidate.address === address);
    if (!peer) throw new Error(`No harness peer at ${address}`);
    return peer.index;
}

/**
 * Three peers, two produced blocks final, every timeout check suppressed. A
 * participant that does not write the next block goes offline and the two
 * others author that block without it. The lagging peer's tip is the final
 * block; the next block is the source's tip, unfinalized.
 */
export async function stageLaggingParticipant(h: MathPeerTestHarness): Promise<{
    forkId: ForkId;
    laggingIndex: number;
    sourceIndex: number;
    finalHeight: number;
}> {
    await h.lifecycle.start(3, 2);
    await suppressTimeoutChecks(h, [0, 1, 2]);
    const forkId = h.activeForkId!;
    const query = h.control(h.getPeer(0)).query;
    const finalHeight = Number(
        await query.getLatestBlockHeight(forkId).request()
    );
    const sourceIndex = peerIndexOfAddress(
        h,
        await query.getNextToWrite().request()
    );
    const laggingIndex = [0, 1, 2].find((index) => index !== sourceIndex)!;
    const online = [0, 1, 2].filter((index) => index !== laggingIndex);
    await h.network.blacklistAndDisconnectPeer(laggingIndex);
    await h.transition.advanceState({
        count: 1,
        waitForPeers: online,
        waitForFinalization: false
    });
    await waitFor(
        async () =>
            Number(
                await h
                    .control(h.getPeer(sourceIndex))
                    .query.getNextBlockHeight(forkId)
                    .request()
            ) ===
            finalHeight + 2,
        h.event.protocolEventTimeoutMs()
    );
    expect(
        Number(
            await h
                .control(h.getPeer(laggingIndex))
                .query.getNextBlockHeight(forkId)
                .request()
        ),
        "the lagging peer's tip stays at the final block"
    ).to.equal(finalHeight + 1);
    return { forkId, laggingIndex, sourceIndex, finalHeight };
}

/**
 * {@link stageFinalThenUnfinalizedTail} with two tail blocks, once each
 * online peer holds both online signatures on every tail block: the two
 * online peers hold the same proof.
 */
export async function stageTwoObserversOfUnfinalizedTail(
    h: MathPeerTestHarness
): Promise<{
    forkId: ForkId;
    onlineIndices: number[];
    offlineIndex: number;
    finalHeight: number;
    latestHeight: number;
}> {
    const staged = await stageFinalThenUnfinalizedTail(h, {
        postAnchor: false
    });
    const onlineIndices = [0, 1, 2].filter(
        (index) => index !== staged.offlineIndex
    );
    const onlineAddresses = onlineIndices.map(
        (index) => h.getPeer(index).address
    );
    await waitFor(async () => {
        for (const observer of onlineIndices)
            for (
                let height = staged.finalHeight + 1;
                height <= staged.latestHeight;
                height++
            ) {
                const block = await h
                    .control(h.getPeer(observer))
                    .query.getBlockByHeight(staged.forkId, height)
                    .request();
                const signers = [
                    block!.author,
                    ...block!.confirmationSignerAddresses
                ];
                if (
                    !onlineAddresses.every((address) =>
                        signers.includes(address)
                    )
                )
                    return false;
            }
        return true;
    }, h.event.protocolEventTimeoutMs());
    return {
        forkId: staged.forkId,
        onlineIndices,
        offlineIndex: staged.offlineIndex,
        finalHeight: staged.finalHeight,
        latestHeight: staged.latestHeight
    };
}

/**
 * `peerCount` peers, two produced blocks final, every timeout check
 * suppressed. The author of the latest final block goes offline; returns
 * the online peers, which author in turn without it.
 */
export async function stageOfflineLatestAuthor(
    h: MathPeerTestHarness,
    options: {
        peerCount: number;
        beforeOffline?: (onlineIndices: number[]) => Promise<void>;
    }
): Promise<{
    forkId: ForkId;
    onlineIndices: number[];
    offlineIndex: number;
    finalHeight: number;
}> {
    await h.lifecycle.start(options.peerCount, 2);
    const all = h.peers.map((peer) => peer.index);
    await suppressTimeoutChecks(h, all);
    const forkId = h.activeForkId!;
    const finalHeight = Number(
        await h
            .control(h.getPeer(0))
            .query.getLatestBlockHeight(forkId)
            .request()
    );
    const offlineIndex = await authorIndexAt(h, 0, finalHeight);
    const onlineIndices = all.filter((index) => index !== offlineIndex);
    await options.beforeOffline?.(onlineIndices);
    await h.network.blacklistAndDisconnectPeer(offlineIndex);
    return { forkId, onlineIndices, offlineIndex, finalHeight };
}

/**
 * A block confirmation for the height above `tip` that names
 * `claimedAuthor` as its author but carries a stranger's author signature:
 * well-formed, but it does not authenticate.
 */
export async function craftUnauthenticBlockAbove(
    tip: BlockBundle,
    claimedAuthor: string
): Promise<string> {
    const tipStruct = Codec.decode(
        Codec.decode(tip.encodedSignedBlock, Type.SignedBlock).encodedBlock,
        Type.Block
    ) as BlockStruct;
    const block = factory.block({
        ...tipStruct,
        previousBlockHash: tip.hash,
        header: { participant: claimedAuthor, transactionCnt: tip.height + 1 }
    });
    return factory.encodeAuthoredConfirmation(
        block,
        ethers.Wallet.createRandom()
    );
}

/** `encodedBlockConfirmation` carrying `signatures` as its confirmation signatures. */
export function withConfirmationSignatures(
    encodedBlockConfirmation: string,
    signatures: string[]
): string {
    const confirmation = Codec.decode(
        encodedBlockConfirmation,
        Type.BlockConfirmation
    ) as BlockConfirmationStruct;
    return String(
        Codec.encode({ ...confirmation, signatures }, Type.BlockConfirmation)
    );
}

/** Whether the peer's last milestone of `forkId` is at its block bound. */
export async function readIsAtMilestoneBound(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId: ForkId
): Promise<boolean> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        (sm, args) => sm.stateProof.isAtMilestoneBound(args.forkId as ForkId),
        { forkId }
    );
}

/**
 * Four peers; peers 2 and 3 are blind (no channel events, no gossiped
 * block) before peer 1's invalid block, which peer 0 alone disputes, so
 * neither learns of the dispute. Peer 0 reduces the window, final on chain at once; the blind peer that does not
 * write the successor's first block stays blind on the disputed fork (the
 * lagging participant), the other one follows the chain's commit, and the
 * successor's first writer authors block 1. The lagging participant syncs
 * the successor from peer 0; after the proof's admission its milestone
 * block bound is lowered to 1: block zero alone fills the successor's last
 * milestone. The whole tail passes the dry run, but the merge takes the
 * successor only up to the bound: block zero, without block 1. The sync
 * abstains on the rest with no verdict on the responder, and the installed
 * successor requests its force exit (record-only: the real one's
 * self-removal dispute has its own growth trigger tests), none on the left
 * fork.
 */
export async function assertSuccessorSyncPastBoundInstallsGenesisThenForceExit(
    h: MathPeerTestHarness
): Promise<void> {
    const blindIndices = [2, 3];
    const blind: (() => Promise<void>)[] = [];
    const { sourceForkId, maliciousPeerIndex } =
        await h.scenario.stageReducibleDisputedFork({
            disputingPeerIndices: [0],
            beforeDispute: async () => {
                for (const index of [0, ...blindIndices])
                    await h.rpcStub.suppressTimeoutCheck(index);
                for (const index of blindIndices) {
                    await h
                        .control(h.getPeer(index))
                        .validation.clearChannelListener()
                        .request();
                    blind.push(await h.rpcStub.dropNetworkConfirmations(index));
                }
            }
        });
    expect(maliciousPeerIndex, "premise - peer 1 is malicious").to.equal(1);
    const source = h.getPeer(0);
    const forkOf = (index: number) =>
        h.control(h.getPeer(index)).query.getForkId().request();
    await h.control(source).stub.startTryReduce(sourceForkId).request();
    await waitFor(
        async () => (await forkOf(0)) !== sourceForkId,
        h.event.protocolEventTimeoutMs()
    );
    const successor = (await forkOf(0)) as ForkId;
    const [firstWriter] = await nextWriters(h, 0, 1);
    const laggingIndex = blindIndices.find((index) => index !== firstWriter)!;
    const lagging = h.getPeer(laggingIndex);
    for (const [offset, index] of blindIndices.entries()) {
        if (index === laggingIndex) continue;
        await blind[offset]();
        const control = h.control(h.getPeer(index));
        await control.validation.restoreChannelListener().request();
        await control.stub.startTryReduce(sourceForkId).request();
        await waitFor(
            async () => (await forkOf(index)) !== sourceForkId,
            h.event.protocolEventTimeoutMs()
        );
    }
    await h.transition.submit(
        h.getPeer(firstWriter),
        (contract) => contract.add(1),
        { waitForTurn: true, waitForSync: false }
    );
    await waitFor(
        async () => (await latestHeight(h, source, successor)) === 1,
        h.event.protocolEventTimeoutMs()
    );
    const control = h.control(lagging);
    const predecessor = await readProofState(h, laggingIndex, sourceForkId);
    expect(
        {
            forkId: await forkOf(laggingIndex),
            status: await control.query.getStatus().request(),
            isFrozen: predecessor.isFrozen
        },
        "premise - the lagging participant is on the disputed fork, which it does not know disputed"
    ).to.deep.equal({
        forkId: sourceForkId,
        status: Status.PARTICIPATING,
        isFrozen: false
    });
    await recordForceExitRequests(h, [laggingIndex]);
    await lowerMilestoneBoundAfterAdmission(h, laggingIndex, 1);

    const observed = await control.stub
        .observeSync(source.address, successor, 1)
        .request({ timeoutMs: h.event.protocolEventTimeoutMs() });

    expect(
        observed.replay.map(({ isAccepted }) => isAccepted),
        "premise - the dry run takes block 1"
    ).to.deep.equal([true]);
    expect(observed.result).to.deep.equal({
        verdict: SyncVerdict.Abstained,
        provenForkId: successor
    });
    expect(observed.rejections).to.deep.equal([]);
    expect(observed.blacklisted).to.equal(false);
    expect(observed.after.forkId, "on the successor").to.equal(successor);
    expect(observed.after.latestHeight, "up to the bound").to.equal(0);
    expect(observed.after.status).to.equal(Status.PARTICIPATING);
    expect(
        await readForceExitRequests(h, laggingIndex),
        "the force exit is for the successor at its block zero"
    ).to.deep.equal([{ forkId: successor, tipHeight: 0 }]);
}

/**
 * A pending participant one height below the served base syncs from an
 * honest participant. After the proof's admission its milestone block bound
 * is lowered to 2 (the base and one tail block). The whole tail passes the
 * dry run, but the merge takes it only up to the bound: the base and its
 * child, without the tip. The sync abstains on the rest with no verdict on
 * the responder; the taken progress stays and requests the force exit
 * (record-only) at its tip.
 */
export async function assertSyncPastBoundKeepsProgressThenForceExit(
    h: MathPeerTestHarness
): Promise<void> {
    const { forkId, spectator, responder, tip } =
        await stageSpectatorBehindUnfinalizedTail(h, {
            finalBlocksWhileCutOff: 1
        });
    await joinAsPendingParticipant(h, spectator.index, [0, 1, 2]);
    const baseHeight = await assertServedPastBound(
        h,
        spectator,
        responder,
        forkId,
        tip
    );
    await recordForceExitRequests(h, [spectator.index]);
    await lowerMilestoneBoundAfterAdmission(h, spectator.index, 2);

    const observed = await h
        .control(spectator)
        .stub.observeSync(responder.address, forkId, tip)
        .request({ timeoutMs: h.event.protocolEventTimeoutMs() });

    expect(
        observed.replay.map(({ isAccepted }) => isAccepted),
        "premise - the dry run takes the base's child and the tip"
    ).to.deep.equal([true, true]);
    expect(observed.result).to.deep.equal({
        verdict: SyncVerdict.Abstained,
        provenForkId: forkId
    });
    expect(observed.rejections).to.deep.equal([]);
    expect(observed.blacklisted).to.equal(false);
    expect(observed.after.latestHeight, "up to the bound").to.equal(
        baseHeight + 1
    );
    expect(observed.after.finalized?.height).to.equal(baseHeight);
    expect(observed.after.status).to.equal(Status.PENDING_PARTICIPANT);
    expect(
        await readForceExitRequests(h, spectator.index),
        "the force exit is requested at the taken tip"
    ).to.deep.equal([{ forkId, tipHeight: baseHeight + 1 }]);
}

/**
 * The served proof's last milestone is the base and two tail blocks, and
 * the requester stands one height below the base; the base's height.
 */
export async function assertServedPastBound(
    h: MathPeerTestHarness,
    requester: Peer,
    responder: Peer,
    forkId: ForkId,
    tip: number
): Promise<number> {
    const lastRun = proofHeights(await servedPayload(h, responder, forkId)).at(
        -1
    )!;
    const baseHeight = lastRun[0];
    expect(
        lastRun,
        "premise - the served last milestone is the base and two tail blocks"
    ).to.deep.equal([baseHeight, baseHeight + 1, tip]);
    expect(
        await latestHeight(h, requester, forkId),
        "premise - the requester is one height below the served base"
    ).to.equal(baseHeight - 1);
    return baseHeight;
}
