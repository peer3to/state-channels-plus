// @spec-test-coverage-ignore: proof-owner staging shared by mapped AgreementManager and snapshot-update tests
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import Block from "@/models/Block";
import type StateSnapshot from "@/models/StateSnapshot";
import type { BuiltStateProof } from "@/stateProof/types";
import { BlockOrigin } from "@/storage/QueueStorage";
import { Status } from "@/types";
import type { BlockHeight, ForkId } from "@/types/types";
import { Codec, Type } from "@/utils";
import * as factory from "@test/factory";
import {
    chainSnapshot,
    syncSpectatorOnServedPayload
} from "@test/fixtures/MilestoneSyncStaging";
import { suppressTimeoutChecks } from "@test/fixtures/OlderDisputeStaging";
import {
    authorUntilTurnOf,
    leaveUnposted
} from "@test/fixtures/UnpostedExitStaging";
import { waitFor } from "@test/utils/waitFor";
import type { BlockConfirmationStruct } from "@typechain-types/contracts/V1/types/DataTypes";
import type { StateProofStruct } from "@typechain-types/contracts/V1/types/ProofTypes";
import { expect } from "chai";
import { ethers } from "ethers";

/** A snapshot projection: its hash, height, fork and state-machine state hash. */
export type SnapshotRef = {
    hash: string;
    height: number;
    forkId: string;
    stateHash: string;
};

/** One tier's walk of a proof (`ProofTierWalk`). */
export type TierWalkView = {
    tier: string;
    /** null: the tier walked from the fork genesis */
    start: SnapshotRef | null;
    valid: boolean;
    finalized: SnapshotRef;
    replayBlockIndex: number;
};

/** A proof built by `StateProofModule.buildStateProof`, with the chain's walk of it. */
export type BuiltProofView = {
    /** the proof itself, strings only */
    stateProof: StateProofStruct;
    milestoneHeights: number[][];
    /** per milestone, per block: the author and confirmation signers */
    milestoneSigners: string[][][];
    /** per milestone: the participants of its first block's snapshot */
    milestoneParticipants: string[][];
    start: SnapshotRef;
    startParticipants: string[];
    genesisHash: string;
    finalized: SnapshotRef;
    chainWalk: TierWalkView;
};

/** A strings-only copy of an encoded block confirmation. */
export function decodeConfirmation(encoded: string): BlockConfirmationStruct {
    const decoded = Codec.decode(encoded, Type.BlockConfirmation);
    return {
        signedBlock: {
            encodedBlock: String(decoded.signedBlock.encodedBlock),
            signature: String(decoded.signedBlock.signature)
        },
        signatures: [...decoded.signatures].map(String)
    };
}

/**
 * `buildStateProof(forkId, height, { finalizedOnly })` on the peer's host and
 * the chain tier's walk of the result. `thrown` carries a construction error;
 * nothing else is returned then.
 */
export async function tryBuildProofView(
    h: MathPeerTestHarness,
    peerIndex: number,
    options: {
        forkId?: ForkId;
        height?: BlockHeight;
        finalizedOnly?: boolean;
    } = {}
): Promise<{ thrown: string | null; view: BuiltProofView | null }> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args) => {
            const am = sm.agreementManager;
            const forkId = args.forkId ?? sm.forkId;
            const height =
                args.height ?? sm.stateProofModule.nextHeight(forkId) - 1;
            const ref = (snapshot: StateSnapshot) => ({
                hash: String(snapshot.hash),
                height: Number(snapshot.blockHeight),
                forkId: String(snapshot.forkID),
                stateHash: String(snapshot.snapshotData.stateMachineStateHash)
            });
            let built: BuiltStateProof;
            try {
                built = await sm.stateProofModule.buildStateProof(
                    forkId,
                    height,
                    {
                        finalizedOnly: args.finalizedOnly ?? false
                    }
                );
            } catch (error) {
                return {
                    thrown:
                        error instanceof Error ? error.message : String(error),
                    view: null
                };
            }
            const chain = await am.walkFromChainAnchor(
                forkId,
                built.stateProof,
                built.evidence
            );
            const blocksOf = (milestone: {
                blockConfirmations: BlockConfirmationStruct[];
            }) =>
                milestone.blockConfirmations.map(
                    (confirmation) =>
                        sm.stateProofModule.getLastBlockFromMilestone({
                            blockConfirmations: [confirmation]
                        })!
                );
            const genesis =
                sm.storage.stateSnapshots.getGenesisSnapshotByForkId(forkId)!;
            return {
                thrown: null,
                view: {
                    stateProof: {
                        milestones: built.stateProof.milestones.map(
                            (milestone) => ({
                                blockConfirmations:
                                    milestone.blockConfirmations.map(
                                        (confirmation) => ({
                                            signedBlock: {
                                                encodedBlock: String(
                                                    confirmation.signedBlock
                                                        .encodedBlock
                                                ),
                                                signature: String(
                                                    confirmation.signedBlock
                                                        .signature
                                                )
                                            },
                                            signatures:
                                                confirmation.signatures.map(
                                                    String
                                                )
                                        })
                                    )
                            })
                        )
                    },
                    milestoneHeights: built.stateProof.milestones.map(
                        (milestone) =>
                            blocksOf(milestone).map((block) =>
                                Number(block.height)
                            )
                    ),
                    milestoneSigners: built.stateProof.milestones.map(
                        (milestone) =>
                            blocksOf(milestone).map((block) =>
                                [...block.allSignerAddresses].map(String)
                            )
                    ),
                    milestoneParticipants: built.stateProof.milestones.map(
                        (milestone) =>
                            (
                                sm.stateProofModule.getSnapshotFromMilestone(
                                    milestone
                                )?.snapshotData.participants ?? []
                            ).map(String)
                    ),
                    start: ref(built.startSnapshot),
                    startParticipants:
                        built.startSnapshot.snapshotData.participants.map(
                            String
                        ),
                    genesisHash: String(genesis.hash),
                    finalized: ref(built.finalizedSnapshot),
                    chainWalk: {
                        tier: String(chain.tier),
                        start: chain.start ? ref(chain.start) : null,
                        valid: chain.valid,
                        finalized: ref(chain.finalizedSnapshot),
                        replayBlockIndex: chain.replayBlockIndex
                    }
                }
            };
        },
        {
            forkId: options.forkId ?? null,
            height: options.height ?? null,
            finalizedOnly: options.finalizedOnly ?? false
        }
    );
}

/** {@link tryBuildProofView} that must succeed. */
export async function buildProofView(
    h: MathPeerTestHarness,
    peerIndex: number,
    options: {
        forkId?: ForkId;
        height?: BlockHeight;
        finalizedOnly?: boolean;
    } = {}
): Promise<BuiltProofView> {
    const { thrown, view } = await tryBuildProofView(h, peerIndex, options);
    if (thrown !== null || !view)
        throw new Error(`buildStateProof threw: ${thrown}`);
    return view;
}

/**
 * Every tier walk `walkStateProofTiers` yields for `stateProof` on the peer,
 * with the walk evidence read from the peer's storage (`heldEvidence`).
 */
export async function walkAllTiersView(
    h: MathPeerTestHarness,
    peerIndex: number,
    stateProof: StateProofStruct,
    forkId?: ForkId
): Promise<TierWalkView[]> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args) => {
            const am = sm.agreementManager;
            const fork = args.forkId ?? sm.forkId;
            const ref = (snapshot: StateSnapshot) => ({
                hash: String(snapshot.hash),
                height: Number(snapshot.blockHeight),
                forkId: String(snapshot.forkID),
                stateHash: String(snapshot.snapshotData.stateMachineStateHash)
            });
            const walks = [];
            for await (const walk of am.walkStateProofTiers(
                fork,
                args.stateProof,
                sm.p2pManager.localRpc.dispute.heldEvidence(
                    fork,
                    args.stateProof
                )
            ))
                walks.push({
                    tier: String(walk.tier),
                    start: walk.start ? ref(walk.start) : null,
                    valid: walk.valid,
                    finalized: ref(walk.finalizedSnapshot),
                    replayBlockIndex: walk.replayBlockIndex
                });
            return walks;
        },
        { stateProof, forkId: forkId ?? null }
    );
}

/**
 * `verifyStateProof` on the peer with the evidence from its storage: the
 * accepted (or the chain's) walk, or the error it threw.
 */
export async function verifyProofView(
    h: MathPeerTestHarness,
    peerIndex: number,
    stateProof: StateProofStruct,
    forkId?: ForkId
): Promise<{ walk: TierWalkView | null; thrown: string | null }> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args) => {
            const am = sm.agreementManager;
            const fork = args.forkId ?? sm.forkId;
            const ref = (snapshot: StateSnapshot) => ({
                hash: String(snapshot.hash),
                height: Number(snapshot.blockHeight),
                forkId: String(snapshot.forkID),
                stateHash: String(snapshot.snapshotData.stateMachineStateHash)
            });
            try {
                const walk = await am.verifyStateProof(
                    fork,
                    args.stateProof,
                    sm.p2pManager.localRpc.dispute.heldEvidence(
                        fork,
                        args.stateProof
                    )
                );
                return {
                    thrown: null,
                    walk: {
                        tier: String(walk.tier),
                        start: walk.start ? ref(walk.start) : null,
                        valid: walk.valid,
                        finalized: ref(walk.finalizedSnapshot),
                        replayBlockIndex: walk.replayBlockIndex
                    }
                };
            } catch (error) {
                return {
                    thrown:
                        error instanceof Error ? error.message : String(error),
                    walk: null
                };
            }
        },
        { stateProof, forkId: forkId ?? null }
    );
}

/** `getLocalFinalizedSnapshot` on the peer: the tier-1 start, or null. */
export async function localFinalizedView(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId?: ForkId
): Promise<SnapshotRef | null> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args) => {
            const snapshot =
                await sm.stateProofModule.getLocalFinalizedSnapshot(
                    args.forkId ?? sm.forkId
                );
            return snapshot
                ? {
                      hash: String(snapshot.hash),
                      height: Number(snapshot.blockHeight),
                      forkId: String(snapshot.forkID),
                      stateHash: String(
                          snapshot.snapshotData.stateMachineStateHash
                      )
                  }
                : null;
        },
        { forkId: forkId ?? null }
    );
}

/**
 * The same-fork snapshot-update preparation on the peer
 * (`prepareUpdateSnapshotSameFork`): calldata count, target and proof shape.
 */
export async function prepareSameForkView(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<{
    canPost: boolean;
    callDataCount: number;
    expectedSnapshotHash: string | null;
    milestoneHeights: number[][];
}> {
    return h.execOnHost(h.getPeer(peerIndex), async (sm) => {
        const prepared = await sm.snapshotUpdateService[
            "prepareUpdateSnapshotSameFork"
        ](sm.forkId);
        return {
            canPost: prepared.canPost,
            callDataCount: prepared.callData.length,
            expectedSnapshotHash: prepared.expectedSnapshot
                ? String(prepared.expectedSnapshot.hash)
                : null,
            milestoneHeights: prepared.milestoneProofs.map((milestone) =>
                milestone.blockConfirmations.map((confirmation) =>
                    Number(
                        sm.stateProofModule.getLastBlockFromMilestone({
                            blockConfirmations: [confirmation]
                        })!.height
                    )
                )
            )
        };
    });
}

/**
 * `postStateSnapshotWait` on the peer: "posted" once it resolved, or the
 * custom error name of the chain's revert.
 */
export async function postSnapshotFrom(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<string> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, _, { tryDecodeCustomError }) => {
            try {
                await sm.snapshotUpdateService.postStateSnapshotWait(sm.forkId);
                return "posted";
            } catch (error) {
                const name = tryDecodeCustomError(error)?.name;
                if (!name) throw error;
                return name;
            }
        }
    );
}

/**
 * Peer 0 posts the latest final point as the chain anchor; every peer not in
 * `laggingIndices` waits until its local diamond mirrors it. A lagging peer
 * holds the StateSnapshotUpdated event (its mirror keeps the older snapshot).
 */
export async function postAnchor(
    h: MathPeerTestHarness,
    options: { laggingIndices?: number[] } = {}
): Promise<{ hash: string; height: number }> {
    const lagging = options.laggingIndices ?? [];
    for (const index of lagging)
        await h
            .control(h.getPeer(index))
            .stub.stubHoldSnapshotUpdatedEvents()
            .request();
    const before = await chainSnapshot(h);
    expect(await postSnapshotFrom(h, 0), "the anchor post").to.equal("posted");
    const anchor = await chainSnapshot(h);
    expect(anchor.hash, "the post moved the chain anchor").to.not.equal(
        before.hash
    );
    const current = h.peers.filter((peer) => !lagging.includes(peer.index));
    await waitFor(async () => {
        for (const peer of current)
            if (
                (await h.query.getLocalStateSnapshot(peer)).hash !== anchor.hash
            )
                return false;
        return true;
    }, h.event.protocolEventTimeoutMs());
    for (const index of lagging)
        await waitFor(
            async () =>
                (await h
                    .control(h.getPeer(index))
                    .stub.getHeldSnapshotUpdatedCount()
                    .request()) > 0,
            h.event.protocolEventTimeoutMs()
        );
    return { hash: String(anchor.hash), height: anchor.blockHeight };
}

/** The peer index whose address authored the block at `height`. */
export async function authorIndexAt(
    h: MathPeerTestHarness,
    observerIndex: number,
    height: BlockHeight
): Promise<number> {
    const block = await h
        .control(h.getPeer(observerIndex))
        .query.getBlockByHeight(h.activeForkId!, height)
        .request();
    const author = h.peers.find((peer) => peer.address === block!.author);
    if (!author) throw new Error(`No harness peer authored height ${height}`);
    return author.index;
}

/** The stored snapshot hash the block at `height` commits to. */
export async function blockSnapshotHashAt(
    h: MathPeerTestHarness,
    observerIndex: number,
    height: BlockHeight,
    forkId?: ForkId
): Promise<string> {
    const block = await h
        .control(h.getPeer(observerIndex))
        .query.getBlockByHeight(forkId ?? h.activeForkId!, height)
        .request();
    return block!.stateSnapshotHash;
}

/**
 * Three peers, blocks 0..1 final (fully signed), every timeout check
 * suppressed. With `postAnchor` peer 0 posts block 1's snapshot as the chain
 * anchor. Then the author of block 1 goes offline and the two others author
 * `tailBlocks` blocks without its signature: an unfinalized tail. Returns the
 * observer (an online peer) and the offline peer.
 */
export async function stageFinalThenUnfinalizedTail(
    h: MathPeerTestHarness,
    options: { postAnchor: boolean; tailBlocks?: number }
): Promise<{
    forkId: ForkId;
    anchor: { hash: string; height: number } | null;
    observerIndex: number;
    offlineIndex: number;
    latestHeight: number;
}> {
    await h.lifecycle.start(3, 2);
    await suppressTimeoutChecks(h, [0, 1, 2]);
    const forkId = h.activeForkId!;
    const anchor = options.postAnchor ? await postAnchor(h) : null;
    // the latest author writes again only after both others
    const offlineIndex = await authorIndexAt(h, 0, 1);
    const online = [0, 1, 2].filter((index) => index !== offlineIndex);
    await h.network.blacklistAndDisconnectPeer(offlineIndex);
    const tailBlocks = options.tailBlocks ?? 2;
    await h.transition.advanceState({
        count: tailBlocks,
        waitForPeers: online,
        waitForFinalization: false
    });
    const observerIndex = online[0];
    expect(
        await h
            .control(h.getPeer(observerIndex))
            .query.didEveryoneSignBlockAt(forkId, 1)
            .request(),
        "block 1 is fully signed"
    ).to.equal(true);
    expect(
        await h
            .control(h.getPeer(observerIndex))
            .query.didEveryoneSignBlockAt(forkId, 1 + tailBlocks)
            .request(),
        "the tail lacks the offline peer's signature"
    ).to.equal(false);
    return {
        forkId,
        anchor,
        observerIndex,
        offlineIndex,
        latestHeight: 1 + tailBlocks
    };
}

/**
 * Three peers, blocks 0..1 final, every timeout check suppressed. With
 * `postAnchor` peer 0 posts block 1's snapshot as the chain anchor (a peer in
 * `laggingIndices` holds the snapshot event, so its mirror lags). Then
 * `finalBlocks` more fully signed blocks.
 */
export async function stageFinalBlocks(
    h: MathPeerTestHarness,
    options: {
        postAnchor: boolean;
        finalBlocks: number;
        laggingIndices?: number[];
    }
): Promise<{
    forkId: ForkId;
    anchor: { hash: string; height: number } | null;
    latestHeight: number;
}> {
    await h.lifecycle.start(3, 2);
    await suppressTimeoutChecks(h, [0, 1, 2]);
    const anchor = options.postAnchor
        ? await postAnchor(h, { laggingIndices: options.laggingIndices })
        : null;
    if (options.finalBlocks > 0)
        await h.transition.advanceState({
            count: options.finalBlocks,
            waitForFinalization: true
        });
    await h.assert.sync.peersInSyncWait();
    return {
        forkId: h.activeForkId!,
        anchor,
        latestHeight: 1 + options.finalBlocks
    };
}

/**
 * Three peers; `laggingIndex`'s local diamond misses the
 * InboundMessagesProcessed log of peer 0's top-up while its storage keeps up;
 * two fully signed blocks consume the top-up. With `anchorBeforeTopUp` peer 0
 * posts block 1's snapshot as the chain anchor before the top-up (every
 * mirror has it); with `anchorAfterTopUp` peer 0 posts the final point that
 * consumed the top-up while the lagging peer also holds that snapshot event.
 * With `keepFinalPointBelowTopUp` the lagging peer has not advanced over its
 * blocks from the top-up on yet: its own final point stays below the top-up,
 * as its mirror's does.
 */
export async function stageMirrorMissingTopUp(
    h: MathPeerTestHarness,
    options: {
        laggingIndex: number;
        anchorBeforeTopUp?: boolean;
        anchorAfterTopUp?: boolean;
        keepFinalPointBelowTopUp?: boolean;
    }
): Promise<{
    forkId: ForkId;
    anchor: { hash: string; height: number } | null;
    latestHeight: number;
}> {
    await h.lifecycle.start(3, 2);
    await suppressTimeoutChecks(h, [0, 1, 2]);
    let anchor = options.anchorBeforeTopUp ? await postAnchor(h) : null;
    const heightBeforeTopUp = await latestStoredHeight(h, options.laggingIndex);
    const held = await h.mirror.holdUpdates(
        options.laggingIndex,
        "onInboundMessagesProcessed"
    );
    await h.join.forceInboundJoinWait({ participant: h.getPeer(0).address });
    await h.transition.advanceState({ count: 2, waitForFinalization: true });
    await h.assert.sync.peersInSyncWait();
    expect(
        await held.heldCount(),
        "the lagging mirror must have missed the top-up"
    ).to.be.greaterThan(0);
    if (options.anchorAfterTopUp)
        anchor = await postAnchor(h, {
            laggingIndices: [options.laggingIndex]
        });
    const latestHeight = Number(
        await h
            .control(h.getPeer(0))
            .query.getLatestBlockHeight(h.activeForkId!)
            .request()
    );
    if (options.keepFinalPointBelowTopUp)
        await keepFinalPointThrough(h, options.laggingIndex, heightBeforeTopUp);
    return { forkId: h.activeForkId!, anchor, latestHeight };
}

/**
 * An authentic block at `anchorHeight + 1` by the author of the stored block
 * at that height, but a different block: it links to the stored anchor-height
 * block (`linked`) or to a random hash, and commits a random snapshot. Returns
 * the proof holding the stored anchor-height block and that block.
 */
export async function craftConflictingAnchorRun(
    h: MathPeerTestHarness,
    options: { observerIndex: number; anchorHeight: number; linked: boolean }
): Promise<StateProofStruct> {
    const forkId = h.activeForkId!;
    const query = h.control(h.getPeer(options.observerIndex)).query;
    const anchorBlock = await query
        .getBlockByHeight(forkId, options.anchorHeight)
        .request();
    const authorIndex = await authorIndexAt(
        h,
        options.observerIndex,
        options.anchorHeight + 1
    );
    const encoded = await factory.buildAndEncodeBlock(
        h.getPeer(authorIndex).signer,
        {
            header: {
                channelId: h.channelId,
                forkId,
                transactionCnt: options.anchorHeight + 1,
                participant: h.getPeer(authorIndex).address
            },
            previousBlockHash: options.linked
                ? anchorBlock!.hash
                : ethers.hexlify(ethers.randomBytes(32))
        }
    );
    return {
        milestones: [
            {
                blockConfirmations: [
                    decodeConfirmation(anchorBlock!.encodedBlockConfirmation),
                    decodeConfirmation(encoded)
                ]
            }
        ]
    };
}

/** The peer's encoded block confirmations at `heights`, as stored now. */
export async function storedConfirmations(
    h: MathPeerTestHarness,
    peerIndex: number,
    heights: number[]
): Promise<BlockConfirmationStruct[]> {
    const confirmations: BlockConfirmationStruct[] = [];
    for (const height of heights) {
        const block = await h
            .control(h.getPeer(peerIndex))
            .query.getBlockByHeight(h.activeForkId!, height)
            .request();
        confirmations.push(decodeConfirmation(block!.encodedBlockConfirmation));
    }
    return confirmations;
}

/**
 * Put genuine blocks back in front of the peer's stored tail after a test
 * dropped them (the inverse of `dropStoredBlock`). The view does not move.
 */
export async function restoreTailBlocks(
    h: MathPeerTestHarness,
    peerIndex: number,
    confirmations: BlockConfirmationStruct[]
): Promise<number> {
    return h.execOnHost(
        h.getPeer(peerIndex),
        (sm, args) => {
            const stored = sm.storage.storedProofs.get(sm.forkId)!;
            sm.storage.storedProofs.set(sm.forkId, {
                ...stored,
                tail: [...args.confirmations, ...stored.tail]
            });
            return args.confirmations.length;
        },
        { confirmations }
    );
}

/** The address's harness peer index. */
function peerIndexOf(h: MathPeerTestHarness, address: string): number {
    const peer = h.peers.find((candidate) => candidate.address === address);
    if (!peer) throw new Error(`No harness peer at ${address}`);
    return peer.index;
}

/**
 * Two peers; a spectator syncs and joins (peer 2). With `postAnchor` peer 0
 * posts the final point as the chain anchor (and one more block refreshes
 * the authoring window) before the join. The two peers that do not author
 * the join block `j` are muted before it, so `j` carries only its author's
 * (the observer's) signature. After `j` the writers author in turn; the first
 * muted peer whose turn comes is unmuted and authors normally. The other
 * muted (late) peer authors its first block `t` while muted, and only the
 * observer (muted too) ingests it. The observer then holds the late signer's
 * signature only on `t`, and `t - 1` signed by both other participants.
 */
export async function stageJoinHopWithLaterFinalPoint(
    h: MathPeerTestHarness,
    options: { postAnchor: boolean; beforeJoin?: () => Promise<void> }
): Promise<{
    forkId: ForkId;
    anchor: { hash: string; height: number } | null;
    joinHeight: number;
    observerIndex: number;
    latestHeight: number;
}> {
    await h.lifecycle.start(2, 0);
    await suppressTimeoutChecks(h, [0, 1]);
    const { peer: spectator } = await h.join.addSpectatorAuthoring({
        authoringPeerIndices: [0, 1],
        minimumBlocks: 2,
        maximumBlocks: 20
    });
    await suppressTimeoutChecks(h, [spectator.index]);
    await h.assert.sync.peersInSyncWait({ peerIndices: [0, 1, 2] });
    let anchor: { hash: string; height: number } | null = null;
    if (options.postAnchor) {
        anchor = await postAnchor(h);
        // the post idled the writer slot: a fresh block before the join
        await h.transition.advanceState({
            count: 1,
            waitForPeers: [0, 1, 2],
            waitForFinalization: true
        });
    }
    const forkId = h.activeForkId!;
    const q0 = h.control(h.getPeer(0)).query;
    // Keep the deliberately missing votes absent even when fallback posts
    // these blocks on chain while a caller connects a later spectator.
    for (const index of [0, 1, 2])
        await h
            .control(h.getPeer(index))
            .stub.stubHoldCalldataPostedEvents()
            .request();
    await options.beforeJoin?.();
    await h.join.joinChannelWait({ joiner: spectator });
    await h.assert.storage.honestPeersObserveInboundMessageWait();
    // j's author is the observer; the two others are muted before j exists
    const observerIndex = peerIndexOf(h, await q0.getNextToWrite().request());
    const observer = h.control(h.getPeer(observerIndex)).query;
    const muted = [0, 1, 2].filter((index) => index !== observerIndex);
    for (const index of muted) await h.byzantine.stubBroadcast(index);
    const joinHeight = Number(
        await observer.getNextBlockHeight(forkId).request()
    );
    await h.transition.advanceState({
        count: 1,
        waitForPeers: [0, 1, 2],
        waitForFinalization: false
    });
    expect(
        await observer.getParticipantChangeHeights(forkId).request(),
        "the join lands in the next block"
    ).to.include(joinHeight);
    expect(
        await authorIndexAt(h, observerIndex, joinHeight),
        "the join block's author is the expected writer"
    ).to.equal(observerIndex);
    const latestHeight = await stageLateSignerAbove(h, {
        forkId,
        changeHeight: joinHeight,
        observerIndex,
        muted
    });
    return { forkId, anchor, joinHeight, observerIndex, latestHeight };
}

/**
 * The exit variant of `stageJoinHopWithLaterFinalPoint`: four peers; with
 * `postAnchor` peer 0 posts the final point as the chain anchor. Peer 3
 * leaves at `k` and its exit snapshot post never runs. Peers 1 and 2 are
 * muted before `k`, so peer 0 (the observer) holds `k` with the leaver's and
 * its own signature. The remaining peers then author as in the join variant:
 * the observer holds the late signer's signature only on `t`, and `t - 1`
 * signed by both other participants. The exit hop needs the leaver's
 * signature, which only `k` carries, so it stays in the stored proof.
 */
export async function stageExitHopWithLaterFinalPoint(
    h: MathPeerTestHarness,
    options: { postAnchor: boolean; beforeExit?: () => Promise<void> }
): Promise<{
    forkId: ForkId;
    anchor: { hash: string; height: number } | null;
    exitHeight: number;
    observerIndex: number;
    leaverIndex: number;
    latestHeight: number;
}> {
    const members = [0, 1, 2, 3];
    const leaverIndex = 3;
    const observerIndex = 0;
    const muted = [1, 2];
    await h.lifecycle.start(members.length, 0);
    await suppressTimeoutChecks(h, members);
    await h.dispute.suppressDisputeInitiation([leaverIndex]);
    await h.transition.advanceState({
        count: 2,
        waitForPeers: members,
        waitForFinalization: true
    });
    let anchor: { hash: string; height: number } | null = null;
    if (options.postAnchor) {
        anchor = await postAnchor(h);
        // the post idled the writer slot: a fresh block before the exit
        await h.transition.advanceState({
            count: 1,
            waitForPeers: members,
            waitForFinalization: true
        });
    }
    const forkId = h.activeForkId!;
    // Keep the deliberately missing votes absent even when fallback posts
    // these blocks on chain while a caller connects a later spectator.
    for (const index of members)
        await h
            .control(h.getPeer(index))
            .stub.stubHoldCalldataPostedEvents()
            .request();
    await options.beforeExit?.();
    await authorUntilTurnOf(h, leaverIndex, members);
    for (const index of muted) await h.byzantine.stubBroadcast(index);
    const { exitHeight } = await leaveUnposted(h, leaverIndex, members, {
        waitForFinalization: false
    });
    expect(
        await h
            .control(h.getPeer(observerIndex))
            .query.getParticipantChangeHeights(forkId)
            .request(),
        "the exit lands in the leaver's block"
    ).to.include(exitHeight);
    expect(
        await authorIndexAt(h, observerIndex, exitHeight),
        "the leaver authors its own exit"
    ).to.equal(leaverIndex);
    const latestHeight = await stageLateSignerAbove(h, {
        forkId,
        changeHeight: exitHeight,
        observerIndex,
        muted
    });
    return {
        forkId,
        anchor,
        exitHeight,
        observerIndex,
        leaverIndex,
        latestHeight
    };
}

/**
 * After the membership change at `changeHeight` (peers 0..2 remain, the two
 * `muted` ones mute since before it) the writers author in turn; the first
 * muted peer whose turn comes is unmuted and authors normally. The other
 * muted (late) peer authors its first block `t` while muted, and only the
 * observer (muted too) ingests it. The observer then holds the late signer's
 * signature only on `t`, and `t - 1` signed by both other participants.
 * Returns `t`.
 */
async function stageLateSignerAbove(
    h: MathPeerTestHarness,
    staged: {
        forkId: ForkId;
        changeHeight: number;
        observerIndex: number;
        muted: number[];
    }
): Promise<number> {
    const { forkId, changeHeight, observerIndex, muted } = staged;
    const observer = h.control(h.getPeer(observerIndex)).query;
    // writers author in turn until the second muted peer's turn; the first
    // muted peer to get a turn is unmuted first
    let unmutedIndex: number | undefined;
    let lateIndex: number | undefined;
    for (let block = 0; block < 6 && lateIndex === undefined; block++) {
        const next = peerIndexOf(h, await observer.getNextToWrite().request());
        if (
            unmutedIndex !== undefined &&
            muted.includes(next) &&
            next !== unmutedIndex
        ) {
            lateIndex = next;
            break;
        }
        if (unmutedIndex === undefined && muted.includes(next)) {
            unmutedIndex = next;
            await h.control(h.getPeer(next)).stub.restoreBroadcast().request();
        }
        await h.transition.advanceState({
            count: 1,
            waitForPeers: [0, 1, 2],
            waitForFinalization: false
        });
    }
    if (lateIndex === undefined || unmutedIndex === undefined)
        throw new Error("The late signer's turn did not come");
    const latestHeight = Number(
        await observer.getNextBlockHeight(forkId).request()
    );
    // t - 1 carries both other participants' signatures at the observer
    const otherAddresses = [
        h.getPeer(observerIndex).address,
        h.getPeer(unmutedIndex).address
    ];
    await waitFor(async () => {
        const block = await observer
            .getBlockByHeight(forkId, latestHeight - 1)
            .request();
        const signers = [block!.author, ...block!.confirmationSignerAddresses];
        return otherAddresses.every((address) => signers.includes(address));
    }, h.event.protocolEventTimeoutMs());
    // the late signer authors t while muted; only the observer gets it
    await h.byzantine.stubBroadcast(observerIndex);
    await h.getPeer(lateIndex).p2pInstance.p2pContractInstance.add(1);
    const late = h.control(h.getPeer(lateIndex)).query;
    await waitFor(
        async () =>
            (await late.getNextBlockHeight(forkId).request()) ===
            latestHeight + 1,
        h.event.protocolEventTimeoutMs()
    );
    const lateBlock = await late
        .getBlockByHeight(forkId, latestHeight)
        .request();
    await h.transition.ingestBlockConfirmationWait({
        peerIndex: observerIndex,
        blockConfirmation: decodeConfirmation(
            lateBlock!.encodedBlockConfirmation
        ),
        ingestOptions: {
            origin: BlockOrigin.NETWORK,
            senderAddress: h.getPeer(lateIndex).address
        },
        keepConnection: true
    });
    await waitFor(
        async () =>
            (await observer.getNextBlockHeight(forkId).request()) ===
            latestHeight + 1,
        h.event.protocolEventTimeoutMs()
    );
    // the observer holds the late signer's signature only on t
    for (let height = changeHeight; height < latestHeight; height++) {
        const block = await observer.getBlockByHeight(forkId, height).request();
        expect(
            [block!.author, ...block!.confirmationSignerAddresses],
            `block ${height} lacks the late signer`
        ).to.not.include(h.getPeer(lateIndex).address);
    }
    return latestHeight;
}

/**
 * Two peers (or `participantCount`); a spectator syncs and joins and the
 * join block is fully signed. Then every participant whose turn is neither
 * of the next two after the join goes offline, and the two others author
 * two blocks without their signatures.
 */
export async function stageFinalJoinThenUnfinalizedTail(
    h: MathPeerTestHarness,
    options: {
        /** peer 0 posts the final point as the chain anchor before the join */
        postAnchor?: boolean;
        /**
         * the offline peer does not author the join block: its signature on
         * it is a confirmation that a test can strip
         */
        offlineConfirmsJoin?: boolean;
        /** the participants before the join: 2 (default) or 3 */
        participantCount?: 2 | 3;
    } = {}
): Promise<{
    forkId: ForkId;
    anchor: { hash: string; height: number } | null;
    joinHeight: number;
    observerIndex: number;
    /** an offline peer; with `offlineConfirmsJoin`, one that did not author the join block */
    offlineIndex: number;
    /** every offline peer */
    offlineIndices: number[];
    latestHeight: number;
}> {
    const participantCount = options.participantCount ?? 2;
    const participants = [...Array(participantCount).keys()];
    await h.lifecycle.start(participantCount, 0);
    await suppressTimeoutChecks(h, participants);
    const { peer: spectator } = await h.join.addSpectatorAuthoring({
        authoringPeerIndices: participants,
        minimumBlocks: 2,
        maximumBlocks: 20
    });
    await suppressTimeoutChecks(h, [spectator.index]);
    // after the join the writers cycle this roster from the next writer
    const roster = [...participants, spectator.index];
    await h.assert.sync.peersInSyncWait({ peerIndices: roster });
    const forkId = h.activeForkId!;
    const query = h.control(h.getPeer(0)).query;
    const anchor = options.postAnchor ? await postAnchor(h) : null;
    // the post idles the writer slot: fresh blocks before the join. The join
    // block j is written by roster[j % 2] and the offline peer below is
    // roster[j % 3] (the writer index is the block height); they differ
    // unless j % 6 is 0 or 1.
    let refresh = options.postAnchor ? 1 : 0;
    // with three participants two peers go offline, and at most one of them
    // authors the join block
    if (options.offlineConfirmsJoin && participantCount === 2)
        while (
            [0, 1].includes(
                (Number(await query.getNextBlockHeight(forkId).request()) +
                    refresh) %
                    6
            )
        )
            refresh++;
    if (refresh > 0)
        await h.transition.advanceState({
            count: refresh,
            waitForPeers: roster,
            waitForFinalization: true
        });
    await h.join.joinChannelWait({ joiner: spectator });
    await h.assert.storage.honestPeersObserveInboundMessageWait();
    const joinHeight = Number(await query.getNextBlockHeight(forkId).request());
    await h.transition.advanceState({
        count: 1,
        waitForPeers: roster,
        waitForFinalization: false
    });
    expect(
        await query.getParticipantChangeHeights(forkId).request(),
        "the join lands in the next block"
    ).to.include(joinHeight);
    // every peer holds the join block with every signature
    await waitFor(async () => {
        for (const index of roster)
            if (
                (await h
                    .control(h.getPeer(index))
                    .query.didEveryoneSignBlockAt(forkId, joinHeight)
                    .request()) !== true
            )
                return false;
        return true;
    }, h.event.protocolEventTimeoutMs());
    // from the next writer, every peer after the second in the cycle
    // authors neither j + 1 nor j + 2 and goes offline
    const nextWriter = peerIndexOf(h, await query.getNextToWrite().request());
    const offlineIndices = roster
        .slice(2)
        .map(
            (_, i) =>
                roster[(roster.indexOf(nextWriter) + 2 + i) % roster.length]
        );
    const joinAuthor = await authorIndexAt(h, 0, joinHeight);
    const offlineIndex = options.offlineConfirmsJoin
        ? offlineIndices.find((index) => index !== joinAuthor)!
        : offlineIndices[0];
    if (options.offlineConfirmsJoin)
        expect(
            offlineIndex,
            "the offline peer did not author the join block"
        ).to.not.equal(joinAuthor);
    const online = roster.filter((index) => !offlineIndices.includes(index));
    for (const index of offlineIndices)
        await h.network.blacklistAndDisconnectPeer(index);
    await h.transition.advanceState({
        count: 2,
        waitForPeers: online,
        waitForFinalization: false
    });
    for (const height of [joinHeight + 1, joinHeight + 2])
        expect(
            offlineIndices,
            `block ${height} is not an offline peer's`
        ).to.not.include(await authorIndexAt(h, online[0], height));
    return {
        forkId,
        anchor,
        joinHeight,
        observerIndex: online[0],
        offlineIndex,
        offlineIndices,
        latestHeight: joinHeight + 2
    };
}

/**
 * Two peers; a spectator syncs and joins (peer 2) at `j`, three fully signed
 * blocks follow, and on its next turn the joiner leaves at `k` (its own,
 * fully signed leave block). Two more fully signed blocks by the remaining
 * participants follow; the leaver settles. The joiner is in neither the
 * snapshot before `j` nor the snapshot of `k`, and its JOIN lies between
 * their inbound heads. The leave posts the exit snapshot, whose update prunes
 * the consumed inbound blocks: peer 0's mirror holds that snapshot update
 * and the pruning (a mirror behind the chain), so it keeps no anchor and the
 * JOIN's inbound block.
 *
 * `exitPost: "suppressed"`: the leaver posts no snapshot, so the exit never
 * lands and the chain's anchor stays the fork genesis; the leaver does not
 * settle, and peer 0's mirror holds nothing.
 */
export async function stageJoinThenLeave(
    h: MathPeerTestHarness,
    options: { exitPost?: "landed" | "suppressed" } = {}
): Promise<{
    forkId: ForkId;
    joinHeight: number;
    leaveHeight: number;
    joinerIndex: number;
    latestHeight: number;
}> {
    const isExitPosted = options.exitPost !== "suppressed";
    const { forkId, joinHeight, leaveHeight, joiner } =
        await stageJoinUntilLeaveTurn(h);
    // the exit's StateSnapshotUpdated and the ChannelStorageCleared emitted
    // before it in the same transaction are held together at peer 0
    const stub = h.control(h.getPeer(0)).stub;
    if (isExitPosted) {
        await stub.stubHoldSnapshotUpdatedEvents().request();
        await stub.stubHoldChannelStorageClearedEvents().request();
        await h.transition.participantLeaveDetached({
            leaverIndex: joiner.index,
            waitForPeers: [0, 1, 2]
        });
    } else {
        await h.control(joiner).stub.stubPostStateSnapshot().request();
        await h.transition.participantLeaveStateTransition({
            leaverIndex: joiner.index,
            waitForPeers: [0, 1, 2]
        });
    }
    expect(
        await authorIndexAt(h, 0, leaveHeight),
        "the joiner authors its own leave"
    ).to.equal(joiner.index);
    await h.transition.advanceState({
        count: 2,
        waitForPeers: [0, 1],
        waitForFinalization: true
    });
    if (isExitPosted) {
        await h.event.waitUntilPeerStatus(joiner.index, Status.SYNCED);
        expect(
            await stub.getHeldChannelStorageClearedCount().request(),
            "peer 0 held the exit snapshot's inbound pruning"
        ).to.be.greaterThan(0);
    }
    return {
        forkId,
        joinHeight,
        leaveHeight,
        joinerIndex: joiner.index,
        latestHeight: leaveHeight + 2
    };
}

/**
 * The common start of the join-then-leave stagings: two peers; a spectator
 * syncs and joins (peer 2) at `j`, three fully signed blocks follow, and the
 * peers author until the joiner is the next writer, at `k`.
 */
async function stageJoinUntilLeaveTurn(h: MathPeerTestHarness) {
    await h.lifecycle.start(2, 0);
    await suppressTimeoutChecks(h, [0, 1]);
    const { peer: joiner } = await h.join.addSpectatorAuthoring({
        authoringPeerIndices: [0, 1],
        minimumBlocks: 2,
        maximumBlocks: 20
    });
    await suppressTimeoutChecks(h, [joiner.index]);
    await h.assert.sync.peersInSyncWait({ peerIndices: [0, 1, 2] });
    await h.join.joinChannelWait({ joiner });
    await h.assert.storage.honestPeersObserveInboundMessageWait();
    const forkId = h.activeForkId!;
    const query = h.control(h.getPeer(0)).query;
    const joinHeight = Number(await query.getNextBlockHeight(forkId).request());
    await h.transition.advanceState({
        count: 1,
        waitForPeers: [0, 1, 2],
        waitForFinalization: false
    });
    expect(
        await query.getParticipantChangeHeights(forkId).request(),
        "the join lands in the next block"
    ).to.include(joinHeight);
    await h.transition.advanceState({
        count: 3,
        waitForPeers: [0, 1, 2],
        waitForFinalization: true
    });
    for (
        let block = 0;
        block < 3 &&
        (await query.getNextToWrite().request()) !== joiner.address;
        block++
    )
        await h.transition.advanceState({
            count: 1,
            waitForPeers: [0, 1, 2],
            waitForFinalization: true
        });
    const leaveHeight = Number(
        await query.getNextBlockHeight(forkId).request()
    );
    return { forkId, joinHeight, leaveHeight, joiner };
}

/**
 * The peer loses the tail block at `height` and those below it: a tail is
 * linked, and a stored run through that height is not held any more.
 */
export async function dropStoredBlock(
    h: MathPeerTestHarness,
    peerIndex: number,
    height: BlockHeight
): Promise<void> {
    const dropped = await h.execOnHost(
        h.getPeer(peerIndex),
        (sm, args) => {
            const { stateProofModule, storage } = sm;
            if (!stateProofModule.tailBlock(sm.forkId, args.height))
                return false;
            const stored = storage.storedProofs.get(sm.forkId)!;
            const keptCount =
                stateProofModule.nextHeight(sm.forkId) - 1 - args.height;
            storage.storedProofs.set(sm.forkId, {
                ...stored,
                tail: stored.tail.slice(stored.tail.length - keptCount)
            });
            return true;
        },
        { height }
    );
    expect(dropped, `a tail block at height ${height}`).to.equal(true);
}

/**
 * The disputer signs no block of a blacklisted author: it blacklists
 * `writer`, which then commits the next block, and the third peer's relay
 * of it is stored at the disputer unsigned. Returns that block's height.
 */
export async function commitBlockUnsignedByDisputer(
    h: MathPeerTestHarness,
    writer: { index: number; address: string },
    disputerIndex: number
): Promise<BlockHeight> {
    await h.execOnHost(
        h.getPeer(disputerIndex),
        (sm, args) =>
            sm.p2pManager.disconnectAndBlacklistPeerByEvmAddress(args.writer),
        { writer: writer.address }
    );
    // add() resolves after the writer's own commit
    await h.getPeer(writer.index).p2pInstance.p2pContractInstance.add(1);
    await h.assert.sync.peersInSyncWait({
        peerIndices: [writer.index, disputerIndex]
    });
    return latestStoredHeight(h, disputerIndex);
}

/**
 * The disputer's latest stored hop ends above the block it last signed: the
 * next writer's block reaches every peer while the two others' broadcasts
 * are muted, so no peer gets another's confirmation of it. The disputer then
 * blacklists the following writer, whose next block (stored at the disputer
 * unsigned, see `commitBlockUnsignedByDisputer`) carries the one signer the
 * muted block lacks there. Returns the disputer and its latest height.
 */
export async function commitHopAboveDisputerSignature(h: MathPeerTestHarness) {
    const forkId = h.activeForkId!;
    const author = await h.query.getNextPeerToWrite();
    const muted = h.peers.filter((peer) => peer.index !== author.index);
    for (const peer of muted) await h.byzantine.stubBroadcast(peer.index);
    // add() resolves after the author's own commit
    await h.getPeer(author.index).p2pInstance.p2pContractInstance.add(1);
    const mutedBlock = (await h
        .control(h.getPeer(author.index))
        .query.getLatestBlockBundle(forkId)
        .request())!;
    for (const peer of muted)
        await h.event.waitForBlockConfirmationProcessed({
            peerIndex: peer.index,
            blockHash: mutedBlock.hash,
            keepConnection: true
        });
    for (const peer of muted)
        await h
            .control(h.getPeer(peer.index))
            .stub.restoreBroadcast()
            .request();
    const writer = await h.query.getNextPeerToWrite();
    const disputer = muted.find((peer) => peer.index !== writer.index)!;
    return {
        disputer,
        latestHeight: await commitBlockUnsignedByDisputer(
            h,
            writer,
            disputer.index
        )
    };
}

/** The height of the peer's latest stored block on the active fork. */
export async function latestStoredHeight(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<BlockHeight> {
    return Number(
        await h
            .control(h.getPeer(peerIndex))
            .query.getLatestBlockHeight(h.activeForkId!)
            .request()
    );
}

/**
 * The peer has advanced over its blocks up to `height` only: those above it
 * are its tail, until the next advance.
 */
export async function keepFinalPointThrough(
    h: MathPeerTestHarness,
    peerIndex: number,
    height: BlockHeight
): Promise<void> {
    await h
        .control(h.getPeer(peerIndex))
        .stub.rebuildStoredProof(h.activeForkId!, { finalizeThrough: height })
        .request();
    const finalPoint = await localFinalizedView(h, peerIndex);
    expect(
        finalPoint?.height ?? -1,
        "the peer's own final point stays at or below the height"
    ).to.be.at.most(height);
}

/**
 * Peer `signerIndex` signs the stored block at `height` and the peer
 * `peerIndex` stores that confirmation signature with the block.
 */
export async function addStoredSignature(
    h: MathPeerTestHarness,
    peerIndex: number,
    height: BlockHeight,
    signerIndex: number
): Promise<void> {
    const block = await h
        .control(h.getPeer(peerIndex))
        .query.getBlockByHeight(h.activeForkId!, height)
        .request();
    const signature = await h
        .getPeer(signerIndex)
        .signer.signMessage(ethers.getBytes(block!.hash));
    const stored = await h.execOnHost(
        h.getPeer(peerIndex),
        (sm, args) =>
            sm.stateProofModule.addSignatures(sm.forkId, args.blockHash, [
                args.signature
            ]),
        { signature, blockHash: block!.hash }
    );
    expect(stored, `a tail block at height ${height}`).to.equal(true);
}

/**
 * Four peers, two final blocks, then peers 3 and 2 leave one after the other
 * and no exit snapshot is posted; each exit is followed by enough fully
 * signed blocks to prove it, so the latest block is final on its own.
 */
export async function stageTwoExits(h: MathPeerTestHarness): Promise<{
    forkId: ForkId;
    changeHeights: number[];
    latestHeight: number;
}> {
    await h.lifecycle.start(4, 0);
    await suppressTimeoutChecks(h, [0, 1, 2, 3]);
    await h.dispute.suppressDisputeInitiation([2, 3]);
    await h.transition.advanceState({ count: 2, waitForFinalization: true });
    let members = [0, 1, 2, 3];
    for (const leaverIndex of [3, 2]) {
        const { remaining } = await leaveUnposted(h, leaverIndex, members);
        members = remaining;
        await h.transition.advanceState({
            count: members.length + 1,
            waitForPeers: members,
            waitForFinalization: true
        });
    }
    const forkId = h.activeForkId!;
    const query = h.control(h.getPeer(0)).query;
    return {
        forkId,
        changeHeights: await query
            .getParticipantChangeHeights(forkId)
            .request(),
        latestHeight: Number(await query.getLatestBlockHeight(forkId).request())
    };
}

/**
 * Three peers, blocks 0..1 final. Block 2 (peer 2's turn) misses peer 0's
 * signature (peer 0 muted); peer 0 then authors block 3 while muted and only
 * peer 1 (muted too) ingests it. Peer 1 holds block 2 signed by peers 2 and 1
 * and block 3 signed by peers 0 and 1: block 3's evidence finalizes block 2.
 */
export async function stageFinalityFromNextBlock(
    h: MathPeerTestHarness,
    beforeVirtualVotes?: () => Promise<void>
): Promise<{ forkId: ForkId; observerIndex: number }> {
    await h.lifecycle.start(3, 2);
    await suppressTimeoutChecks(h, [0, 1, 2]);
    const forkId = h.activeForkId!;
    const observerIndex = 1;
    // Muted gossip must not be bypassed by fallback calldata while a caller
    // connects another peer: peer 2 must never learn and sign block 3 here.
    // This drops subscription deliveries, with no paused call to release;
    // the fixture's peers and their patches are discarded with the session.
    await h.rpcStub.holdCalldataPostedEventsExceptLeader(0);
    await beforeVirtualVotes?.();
    const observer = h.control(h.getPeer(observerIndex)).query;
    expect(
        await observer.getNextToWrite().request(),
        "block 2 is peer 2's turn"
    ).to.equal(h.getPeer(2).address);
    await h.byzantine.stubBroadcast(0);
    await h.transition.advanceState({
        count: 1,
        waitForPeers: [0, 1, 2],
        waitForFinalization: false
    });
    expect(
        await observer.getNextToWrite().request(),
        "block 3 is peer 0's turn"
    ).to.equal(h.getPeer(0).address);
    await h.byzantine.stubBroadcast(observerIndex);
    await h.getPeer(0).p2pInstance.p2pContractInstance.add(1);
    const author = h.control(h.getPeer(0)).query;
    await waitFor(
        async () => (await author.getNextBlockHeight(forkId).request()) === 4,
        h.event.protocolEventTimeoutMs()
    );
    const block3 = await author.getBlockByHeight(forkId, 3).request();
    await h.transition.ingestBlockConfirmationWait({
        peerIndex: observerIndex,
        blockConfirmation: decodeConfirmation(block3!.encodedBlockConfirmation),
        ingestOptions: {
            origin: BlockOrigin.NETWORK,
            senderAddress: h.getPeer(0).address
        },
        keepConnection: true
    });
    await waitFor(
        async () => (await observer.getNextBlockHeight(forkId).request()) === 4,
        h.event.protocolEventTimeoutMs()
    );
    expect(
        await observer.didEveryoneSignBlockAt(forkId, 2).request(),
        "block 2 alone is not final"
    ).to.equal(false);
    expect(
        await observer.didEveryoneSignBlockAt(forkId, 3).request(),
        "block 3 alone is not final"
    ).to.equal(false);
    return { forkId, observerIndex };
}

/**
 * A disputed four-peer fork whose source fork holds a posted non-genesis
 * anchor (block 1's snapshot). Peer 0 computes and installs the reduced
 * successor fork and is held at the reduction submit: the chain snapshot
 * stays on the source fork. `release` lets the submit go on.
 */
export async function stageUnpostedSuccessorFork(
    h: MathPeerTestHarness
): Promise<{
    sourceForkId: ForkId;
    successorForkId: ForkId;
    ancestorAnchor: StateSnapshot;
    release: () => Promise<void>;
}> {
    const { sourceForkId } = await h.scenario.stageReducibleDisputedFork({
        beforeDispute: async () => {
            expect(
                await postSnapshotFrom(h, 0),
                "the ancestor anchor post"
            ).to.equal("posted");
        }
    });
    const ancestorAnchor = await chainSnapshot(h);
    expect(ancestorAnchor.forkID).to.equal(sourceForkId);
    expect(
        ancestorAnchor.blockHeight,
        "a non-genesis ancestor anchor"
    ).to.be.greaterThan(0);
    const hold = await h.rpcStub.holdReductionAttempt(0, "submit");
    try {
        await h
            .control(h.getPeer(0))
            .stub.startTryReduce(sourceForkId)
            .request();
        await waitFor(async () => (await hold.entered()) === 1);
        const successorForkId = (await h
            .control(h.getPeer(0))
            .query.getForkId()
            .request()) as ForkId;
        expect(successorForkId).to.not.equal(sourceForkId);
        expect((await chainSnapshot(h)).forkID).to.equal(sourceForkId);
        return {
            sourceForkId,
            successorForkId,
            ancestorAnchor,
            release: hold.release
        };
    } catch (error) {
        await hold.release();
        throw error;
    }
}

/**
 * A disputed four-peer fork whose source fork holds a posted non-genesis
 * anchor. Peer 0 and the successor fork's first writer compute and install
 * the reduced successor fork and are held at the reduction submit, so the
 * chain snapshot stays on the source fork. The writer, muted, authors block 0
 * on the successor: block 0 links to the successor genesis and carries only
 * its author's signature. `release` lets every held submit go on.
 */
export async function stageSuccessorBlockZero(h: MathPeerTestHarness): Promise<{
    sourceForkId: ForkId;
    successorForkId: ForkId;
    ancestorAnchor: StateSnapshot;
    writerIndex: number;
    release: () => Promise<void>;
}> {
    const { sourceForkId } = await h.scenario.stageReducibleDisputedFork({
        beforeDispute: async () => {
            expect(
                await postSnapshotFrom(h, 0),
                "the ancestor anchor post"
            ).to.equal("posted");
        }
    });
    const ancestorAnchor = await chainSnapshot(h);
    expect(ancestorAnchor.forkID).to.equal(sourceForkId);
    expect(
        ancestorAnchor.blockHeight,
        "a non-genesis ancestor anchor"
    ).to.be.greaterThan(0);
    const holds: { release: () => Promise<void> }[] = [];
    const release = async () => {
        for (const hold of holds.splice(0)) await hold.release();
    };
    const installSuccessor = async (index: number) => {
        const hold = await h.rpcStub.holdReductionAttempt(index, "submit");
        holds.push(hold);
        await h
            .control(h.getPeer(index))
            .stub.startTryReduce(sourceForkId)
            .request();
        await waitFor(async () => (await hold.entered()) === 1);
    };
    try {
        await installSuccessor(0);
        const successorForkId = (await h
            .control(h.getPeer(0))
            .query.getForkId()
            .request()) as ForkId;
        expect(successorForkId).to.not.equal(sourceForkId);
        const writerIndex = peerIndexOf(
            h,
            await h.control(h.getPeer(0)).query.getNextToWrite().request()
        );
        if (writerIndex !== 0) await installSuccessor(writerIndex);
        const writer = h.control(h.getPeer(writerIndex)).query;
        expect(await writer.getForkId().request()).to.equal(successorForkId);
        await h.byzantine.stubBroadcast(writerIndex);
        await h.getPeer(writerIndex).p2pInstance.p2pContractInstance.add(1);
        await waitFor(
            async () =>
                (await writer.getNextBlockHeight(successorForkId).request()) ===
                1,
            h.event.protocolEventTimeoutMs()
        );
        expect(
            (await chainSnapshot(h)).forkID,
            "the chain has not adopted the successor"
        ).to.equal(sourceForkId);
        return {
            sourceForkId,
            successorForkId,
            ancestorAnchor,
            writerIndex,
            release
        };
    } catch (error) {
        await release();
        throw error;
    }
}

/**
 * Every tier walk of the empty proof of `forkId` on peer 0, with the genesis
 * data of `genesisForkId` and, when given, `originForkId` in place of its
 * origin.
 */
export async function walkEmptyProofWithGenesis(
    h: MathPeerTestHarness,
    options: { forkId: ForkId; genesisForkId: ForkId; originForkId?: string }
): Promise<{ tier: string; valid: boolean; startForkId: string | null }[]> {
    return h.execOnHost(
        h.getPeer(0),
        async (sm, args) => {
            const genesis =
                sm.storage.stateSnapshots.getGenesisSnapshotByForkId(
                    args.genesisForkId
                );
            if (!genesis)
                throw new Error(`No genesis stored for ${args.genesisForkId}`);
            const data = genesis.toStruct().snapshotData;
            const walks = [];
            for await (const walk of sm.agreementManager.walkStateProofTiers(
                args.forkId,
                { milestones: [] },
                {
                    genesisStateSnapshotData: {
                        ...data,
                        originForkId: args.originForkId ?? data.originForkId
                    },
                    milestoneSnapshots: []
                }
            ))
                walks.push({
                    tier: String(walk.tier),
                    valid: walk.valid,
                    startForkId: walk.start ? String(walk.start.forkID) : null
                });
            return walks;
        },
        {
            forkId: options.forkId,
            genesisForkId: options.genesisForkId,
            originForkId: options.originForkId ?? null
        }
    );
}

/** The heights `from`..`to`, both included. */
export function heightRange(from: number, to: number): number[] {
    return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

/** The signers of `blocks` together cover every address of `required`. */
export function coversAll(blocks: string[][], required: string[]): boolean {
    const signers = new Set(blocks.flat());
    return required.every((address) => signers.has(address));
}

/** The previous and resulting participants of milestone `i`'s hop. */
export function hopUnion(view: BuiltProofView, i: number): string[] {
    const previous =
        i === 0 ? view.startParticipants : view.milestoneParticipants[i - 1];
    return [...new Set([...previous, ...view.milestoneParticipants[i]])];
}

/** Advance the real anchor after a walk starts, before the verifier reads its state. */
export async function walkAcrossAnchorAdvance(
    h: MathPeerTestHarness,
    tier: "chain" | "localDiamond"
) {
    await stageFinalBlocks(h, { postAnchor: true, finalBlocks: 2 });
    return h.execOnHost(
        h.getPeer(0),
        async (sm, args) => {
            const am = sm.agreementManager;
            const forkId = sm.forkId;
            // this peer's final point can be past block 2
            const { executedHistory } = sm.p2pManager.localRpc.query;
            const contract =
                args.tier === "chain"
                    ? sm.stateChannelManagerContract
                    : sm.diamondStateMachine.localDiamondContract;
            const proof = {
                milestones: [
                    {
                        blockConfirmations: [
                            {
                                signedBlock: {
                                    encodedBlock: "0x",
                                    signature: "0x"
                                },
                                signatures: []
                            },
                            executedHistory.getBlock(forkId, 2)!
                                .blockConfirmationStruct
                        ]
                    },
                    {
                        blockConfirmations: [
                            executedHistory.getBlock(forkId, 3)!
                                .blockConfirmationStruct
                        ]
                    }
                ]
            };
            const evidence = sm.p2pManager.localRpc.dispute.heldEvidence(
                forkId,
                proof
            );
            const method = contract.getFunction("verifyMilestones");
            const original = method.staticCall;
            const held = async (...callArgs: Parameters<typeof original>) => {
                await sm.snapshotUpdateService.postStateSnapshotWait(forkId);
                return original(...callArgs);
            };
            const replacement = Object.defineProperties(
                (...callArgs: Parameters<typeof method>) => method(...callArgs),
                {
                    ...Object.getOwnPropertyDescriptors(method),
                    staticCall: { value: held, configurable: true }
                }
            );
            Object.defineProperty(contract, "verifyMilestones", {
                value: replacement,
                configurable: true
            });
            try {
                let walk;
                if (args.tier === "chain")
                    walk = await am.walkFromChainAnchor(
                        forkId,
                        proof,
                        evidence
                    );
                else
                    for await (const candidate of am.walkStateProofTiers(
                        forkId,
                        proof,
                        evidence
                    )) {
                        if (candidate.tier === "localDiamond") {
                            walk = candidate;
                            break;
                        }
                    }
                if (!walk)
                    throw new Error("The selected walk tier was not reached");
                const persisted = am.persistAuditEvidence(
                    `0x${"11".repeat(32)}`,
                    forkId,
                    proof,
                    evidence,
                    walk,
                    { latest: { snapshot: walk.finalizedSnapshot } }
                );
                return {
                    valid: walk.valid,
                    start: walk.start?.blockHeight,
                    final: walk.finalizedSnapshot.blockHeight,
                    persisted
                };
            } finally {
                Reflect.deleteProperty(contract, "verifyMilestones");
            }
        },
        { tier }
    );
}

/** Exact-point construction and its canonical verdict, projected without moving the view. */
export async function exactFinalProofView(
    h: MathPeerTestHarness,
    peerIndex: number,
    height: number
) {
    return h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args) => {
            const am = sm.agreementManager;
            const before = sm.stateProofModule.nextHeight(sm.forkId);
            const proof = await am.tryBuildFinalProofAt(sm.forkId, args.height);
            const after = sm.stateProofModule.nextHeight(sm.forkId);
            if (!proof) return { before, after, proof: null };
            const walk =
                await sm.stateChannelManagerContract.verifyMilestones.staticCall(
                    proof
                );
            return {
                before,
                after,
                proof: {
                    valid: walk.valid,
                    start: Number(walk.startSnapshot.blockHeight),
                    usedNonGenesisStart: walk.usedNonGenesisStart,
                    finalHeight: Number(walk.finalizedSnapshot.blockHeight),
                    milestones: proof.stateProof.milestones.map((milestone) =>
                        milestone.blockConfirmations.map((confirmation) => {
                            const block =
                                sm.stateProofModule.getLastBlockFromMilestone({
                                    blockConfirmations: [confirmation]
                                })!;
                            return {
                                height: block.height,
                                signers: [...block.allSignerAddresses]
                            };
                        })
                    ),
                    participants: proof.milestoneSnapshots.map((snapshot) => [
                        ...snapshot.snapshotData.participants
                    ])
                }
            };
        },
        { height }
    );
}

/**
 * Three participants and a joiner; two members stay offline after the join.
 * One of them, which did not author the join block, has its confirmation of
 * the join block moved to the latest block: its sole vote is a later one.
 * The other offline member signs nothing after the join block, so that
 * later vote completes no run and the stored final point stays the join.
 */
export async function stageExactJoinWithLaterVote(h: MathPeerTestHarness) {
    const staged = await stageFinalJoinThenUnfinalizedTail(h, {
        offlineConfirmsJoin: true,
        participantCount: 3
    });
    const { observerIndex, offlineIndex, forkId, joinHeight, latestHeight } =
        staged;
    await h
        .control(h.getPeer(observerIndex))
        .stub.stripStoredBlockSignature(
            forkId,
            joinHeight,
            h.getPeer(offlineIndex).address
        )
        .request();
    await addStoredSignature(h, observerIndex, latestHeight, offlineIndex);
    return staged;
}

/** The exit stays off chain; a remaining member supplies its missing vote one block later. */
export async function stageExactExitWithLaterVote(h: MathPeerTestHarness) {
    await h.scenario.preDisputeSetup({ peerCount: 3, transitionCount: 2 });
    for (const peer of h.peers)
        await h.rpcStub.suppressTimeoutCheck(peer.index);
    const leaver = await h.query.getNextPeerToWrite();
    const exitPost = await h.rpcStub.holdSnapshotPostSend(leaver.index);
    try {
        await h.dispute.suppressDisputeInitiation([leaver.index]);
        const remaining = h.peers
            .map((peer) => peer.index)
            .filter((index) => index !== leaver.index);
        await h.transition.participantLeaveStateTransition({
            leaverIndex: leaver.index,
            waitForPeers: remaining
        });
        const observerIndex = remaining[0];
        const query = h.control(h.getPeer(observerIndex)).query;
        const forkId = h.activeForkId!;
        const finalHeight = Number(
            await query.getLatestBlockHeight(forkId).request()
        );
        const nextAuthor = await query.getNextToWrite().request();
        const voterIndex = remaining.find(
            (index) => h.getPeer(index).address !== nextAuthor
        )!;
        await h.transition.advanceState({
            count: 1,
            waitForPeers: remaining,
            waitForFinalization: true
        });
        await h
            .control(h.getPeer(observerIndex))
            .stub.stripStoredBlockSignature(
                forkId,
                finalHeight,
                h.getPeer(voterIndex).address
            )
            .request();
        return {
            observerIndex,
            voterIndex,
            leaverIndex: leaver.index,
            forkId,
            finalHeight,
            supportHeight: finalHeight + 1,
            releaseExitPost: exitPost.release
        };
    } catch (error) {
        await exitPost.release();
        throw error;
    }
}

/** Audit a real exit proof above a spectator's older installed view. */
export async function stageExactExitAboveView(h: MathPeerTestHarness) {
    let encodedSyncPayload = "";
    const staged = await stageExitHopWithLaterFinalPoint(h, {
        postAnchor: false,
        beforeExit: async () => {
            const served = await h
                .control(h.getPeer(0))
                .spectate.generateSyncPayload(h.channelId, h.activeForkId!, 0)
                .request();
            if (!served)
                throw new Error("The pre-exit sync payload is missing");
            encodedSyncPayload = served.encodedSyncPayload;
        }
    });
    // Exercise the fallback boundary: the real post happened, but its
    // subscribed delivery must not teach the missing signer another block.
    await h
        .control(h.getPeer(staged.observerIndex))
        .stub.waitForHeldCalldataPostedEvent()
        .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
    const spectator = await syncSpectatorOnServedPayload(
        h,
        encodedSyncPayload,
        [0, 1, 2, staged.leaverIndex],
        [],
        async (peer) => {
            await h.rpcStub.dropNetworkConfirmations(peer.index);
        }
    );
    const before = Number(
        await h
            .control(spectator)
            .query.getNextBlockHeight(staged.forkId)
            .request()
    );
    await h
        .control(h.getPeer(staged.observerIndex))
        .dispute.setForceExit(true)
        .request();
    const built = await h.dispute.fetchConstructedDispute(staged.observerIndex);
    expect(
        built.dispute.input.stateProof.milestones.map((milestone) =>
            milestone.blockConfirmations.map(
                (confirmation) =>
                    Block.fromBlockConfirmation(confirmation).height
            )
        ),
        "the served proof has the exit hop and later virtual-final point"
    ).to.deep.equal([
        heightRange(staged.exitHeight, staged.latestHeight),
        [staged.latestHeight - 1, staged.latestHeight]
    ]);
    const audit = await h.dispute.auditDispute(
        spectator.index,
        built.dispute,
        built.auditingData
    );
    expect(audit.outcome, "the real proof is audited successfully").to.equal(
        "returned"
    );
    if (audit.outcome === "returned") expect(audit.isValid).to.equal(true);
    expect(audit.storedProof).to.equal(undefined);
    const after = Number(
        await h
            .control(spectator)
            .query.getNextBlockHeight(staged.forkId)
            .request()
    );
    expect(
        after,
        "audit persistence leaves the installed view unchanged"
    ).to.equal(before);
    expect(before, "the exit evidence is above the frozen view").to.be.at.most(
        staged.exitHeight
    );
    return {
        ...staged,
        auditorIndex: spectator.index,
        frozenNextHeight: before
    };
}

/**
 * A four-peer fork reduced to final on-chain (challenge period expired) that
 * peer 0 has not installed: peer 0's reduction entry points are held. Peers
 * 1-3 send no snapshot post, their reduction's fork adoption post included,
 * so the chain snapshot stays on the disputed fork until peer 0 posts.
 * `release` lets peer 0's held reduction run; `installedWait` resolves once
 * peer 0 holds the reduced fork's genesis.
 */
export async function stageUninstalledFinalReducedFork(
    h: MathPeerTestHarness
): Promise<{
    forkId: ForkId;
    reducedForkId: ForkId;
    release: () => Promise<void>;
    installedWait: () => Promise<void>;
}> {
    await h.scenario.preDisputeSetup({
        peerCount: 4,
        timeConfig: { evidenceTime: 3 }
    });
    for (const index of [1, 2, 3])
        await h
            .control(h.getPeer(index))
            .stub.failStateSnapshotPost()
            .request();
    const lagging = await h.rpcStub.holdReductionRace(0);
    const forkId = h.activeForkId! as ForkId;
    try {
        await h.byzantine.submitInvalidStateTransitionBlock(1);
        const { newForkId } = await h.dispute.resolveDisputeWait({
            forkId,
            maliciousPeerIndices: [1],
            honestPeerIndices: [2, 3],
            syntheticOnChainParticipants: 1
        });
        const reducedForkId = newForkId as ForkId;
        await waitFor(
            async () =>
                await h.channelManager.isReduceChallengePeriodExpired(
                    h.channelId,
                    forkId
                ),
            h.event.protocolEventTimeoutMs()
        );
        const isInstalled = async () =>
            await h.execOnHost(
                h.getPeer(0),
                async (sm, { reducedForkId }) =>
                    sm.storage.stateSnapshots.getGenesisSnapshotByForkId(
                        reducedForkId
                    ) !== undefined,
                { reducedForkId }
            );
        return {
            forkId,
            reducedForkId,
            release: async () => await lagging.release(),
            installedWait: async () =>
                await waitFor(isInstalled, h.event.protocolEventTimeoutMs())
        };
    } catch (error) {
        await lagging.release();
        throw error;
    }
}
