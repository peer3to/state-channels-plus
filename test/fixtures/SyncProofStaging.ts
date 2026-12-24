// @spec-test-coverage-ignore: sync proof verification, persistence and reconstruction staging exercised by explicit SpectateSyncProofStart and SyncReconstruction declarations
import { Block, StateSnapshot } from "@/models";
import { SyncVerdict } from "@/rpc/network/services/spectate/syncVerdict";
import { Status, type SyncPayload } from "@/types";
import type { Address, ForkId, Hash } from "@/types/types";
import { Codec, Type } from "@/utils";
import { buildAndEncodeBlock, hash as randomHash } from "@test/factory";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import {
    chainSnapshot,
    freshSpectatorSyncedFrom,
    proofHeights,
    servedPayload,
    stageUnpostedLeave
} from "@test/fixtures/MilestoneSyncStaging";
import {
    localFinalizedView,
    postSnapshotFrom
} from "@test/fixtures/ProofOwnerStaging";
import { runtimeIsClosed } from "@test/fixtures/RuntimeRootObservation";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { getBytes } from "ethers";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;
type SnapshotStruct = SyncPayload["milestoneSnapshots"][number];
type ConfirmationStruct =
    SyncPayload["stateProof"]["milestones"][number]["blockConfirmations"][number];

/** A stored block: its hash and every signer (author included), sorted. */
export type StoredBlockProjection = { hash: string; signers: string[] };

/** What a requester's storage is asked for after its applies. */
export type SyncInspection = {
    /** heights whose stored block is projected (null when not stored) */
    heights?: number[];
    snapshotHashes?: string[];
    stateHashes?: string[];
};

/** A one-shot fault on one tier's walk of the requester. */
export type TierWalkFault =
    /** the local finalized tier: the trusted-start walk on the local diamond */
    | "localFinalized"
    /** the chain tier: `verifyMilestones` sent to a refusing RPC endpoint */
    | "chain";

export type ApplyOptions = {
    /** the responder the requester applies the payloads from (default peer 0) */
    responderIndex?: number;
    /** Record the requester's trusted-start walks and its `verifyMilestones` walks. */
    observeWalks?: boolean;
    /** The tier's next walk fails at its connection (implies `observeWalks`). */
    walkFault?: TierWalkFault;
    /** Rebuild the requester's own proof after the applies and walk it on chain. */
    reconstruct?: boolean;
    /** The height `reconstruct` rebuilds through (default: the head). */
    reconstructHeight?: number;
    /** Read the requester's local finalized height after each apply (a trusted-start walk). */
    readLocalFinality?: boolean;
    inspect?: SyncInspection;
};

export type FreshApplyOptions = ApplyOptions & {
    /** Runs once the fresh requester is held, before the first payload is applied. */
    beforeApply?: (requester: Peer) => Promise<void>;
};

/**
 * The blocks `payload` serves, as they would be stored from it alone: per
 * proof height its hash and every signer (author included), sorted.
 */
export function servedProjections(
    payload: SyncPayload,
    heights: number[]
): (StoredBlockProjection | null)[] {
    const byHeight = new Map<number, StoredBlockProjection>();
    for (const milestone of payload.stateProof.milestones)
        for (const confirmation of milestone.blockConfirmations) {
            const block = Block.fromBlockConfirmation(confirmation);
            byHeight.set(block.height, {
                hash: String(block.hash),
                signers: [
                    String(block.author),
                    ...[...block.confirmationSignerAddresses].map(String)
                ].sort()
            });
        }
    return heights.map((height) => byHeight.get(height) ?? null);
}

/** A deep copy of `payload`, to alter without touching the original. */
function copyPayload(payload: SyncPayload): SyncPayload {
    return Codec.decode(
        Codec.encode(payload, Type.SyncPayload),
        Type.SyncPayload
    );
}

/** The peer's stored blocks at `heights`, or null where none is stored. */
export async function storedBlocks(
    h: MathPeerTestHarness,
    peer: Peer,
    forkId: string,
    heights: number[]
): Promise<(StoredBlockProjection | null)[]> {
    const query = h.control(peer).query;
    return await Promise.all(
        heights.map(async (height) => {
            const bundle = await query
                .getBlockByHeight(forkId, height)
                .request();
            return (
                bundle && {
                    hash: bundle.hash,
                    signers: [
                        bundle.author,
                        ...bundle.confirmationSignerAddresses
                    ].sort()
                }
            );
        })
    );
}

/** `peerIndex` posts its latest final snapshot; the chain then holds it at `expectedHeight`. */
export async function postSnapshotAt(
    h: MathPeerTestHarness,
    peerIndex: number,
    expectedHeight: number
): Promise<StateSnapshot> {
    const forkId = String(h.activeForkId!);
    await h.transition.postSnapshotWait({ peerIndex, forkId });
    const onChain = await chainSnapshot(h);
    expect(onChain.blockHeight).to.equal(expectedHeight);
    return onChain;
}

/**
 * The peer's own maintained proof through `blockHeight` (default: its head;
 * a lower height cuts the kept unfinalized tail), walked by the chain.
 */
export async function constructProof(
    h: MathPeerTestHarness,
    peerIndex: number,
    blockHeight?: number
) {
    const peer = h.getPeer(peerIndex);
    const forkId = (await h
        .control(peer)
        .query.getForkId()
        .request()) as ForkId;
    const view = await h
        .control(peer)
        .query.getStateProofVerification(forkId, blockHeight)
        .request();
    if (!view) throw new Error(`constructProof: no genesis of fork ${forkId}`);
    return {
        requestedHeight: view.blockHeight,
        startHeight: view.startHeight,
        latestProofHeight: view.latestProofHeight,
        // the heights of each milestone's blocks
        milestones: view.milestoneConfirmationHeights,
        chainValid: view.verified,
        finalizedSnapshotHash: view.finalizedSnapshotHash
    };
}

/**
 * A fresh requester: a spectator peer connected to the channel whose own
 * initial sync is held at its application step, so it holds no history or
 * final point of its own while `run` drives it.
 */
export async function withHeldFreshRequester<T>(
    h: MathPeerTestHarness,
    run: (requester: Peer) => Promise<T>
): Promise<T> {
    const requester = h.getPeer((await h.join.createSpectatorPeer()).index);
    const stub = h.control(requester).stub;
    const releaseDisposal = await h.rpcStub.holdRuntimeDisposal(
        requester.index
    );
    await stub.stubHoldSpectateSyncApplication().request();
    try {
        await h.join.connectSpectator(requester);
        await waitFor(
            async () =>
                (await stub.getHeldSpectateSyncApplicationCount().request()) >
                0,
            h.event.protocolEventTimeoutMs()
        );
        return await run(requester);
    } finally {
        // a requester that aborted keeps its held sync until its disposal
        if (!requester.eventSpies.onAbort?.called)
            await stub.restoreHoldSpectateSyncApplication().request();
        await releaseDisposal();
    }
}

/**
 * A requester spawned before the channel opens, so its slow spawn never sits
 * between two blocks: an authoring window outlived by blocking setup ends in
 * a block whose capped timestamp is too old to accept. As a non-participant
 * present at the opening it is SYNCED at the genesis without an initial
 * sync. From before block 0 its gossip is either dropped (`"drop"`: it holds
 * no block or final point of its own) or its queue execution is held
 * (`"holdQueue"`: later blocks wait in its queue, but the next block in
 * order is still committed directly). Peers 0..2 then author `blockCount`
 * final blocks; `run` drives it, and every block authored from there on
 * must stay inside the authoring window. The staging is undone at the end
 * (`run` may release the queue hold earlier).
 */
export async function withEarlyHeldRequester<T>(
    h: MathPeerTestHarness,
    options: { blockCount: number; gossip: "drop" | "holdQueue" },
    run: (requester: Peer, forkId: string) => Promise<T>
): Promise<T> {
    await h.setup(4);
    const requester = h.getPeer(3);
    const stub = h.control(requester).stub;
    if (options.gossip === "drop")
        await stub.stubDropNetworkConfirmations().request();
    else await stub.holdBlockWork("queue").request();
    try {
        const forkId = String(
            await h.lifecycle.openChannelForParticipants([0, 1, 2])
        );
        await h.join.connectSpectator(requester);
        await h.event.waitUntilPeerStatus(requester.index, Status.SYNCED);
        await h.transition.advanceState({
            count: options.blockCount,
            waitForPeers: [0, 1, 2],
            waitForFinalization: true
        });
        return await run(requester, forkId);
    } finally {
        if (options.gossip === "drop")
            await stub.restoreDropNetworkConfirmations().request();
        else await stub.releaseBlockWorkHold().request();
    }
}

/**
 * {@link applyPayloads} of peer 0's served payload on an early requester
 * (see {@link withEarlyHeldRequester}) whose gossip is dropped, after
 * three blocks and a consumed top-up ({@link consumeTopUp}). With `anchor`
 * "afterTopUp" peer 0 then posts its final point as the chain anchor: the
 * requester's own finalized state stays below it. With
 * `withoutRequesterInbound` the requester never stores the top-up's inbound
 * block: the write of its handler is held from before the top-up, so the
 * block's recovery from the chain's logs does not store it either.
 */
export async function applyAfterConsumedTopUp(
    h: MathPeerTestHarness,
    options: ApplyOptions & {
        anchor?: "afterTopUp";
        withoutRequesterInbound?: boolean;
    } = {}
) {
    return await withEarlyHeldRequester(
        h,
        { blockCount: 3, gossip: "drop" },
        async (requester, forkId) => {
            if (options.withoutRequesterInbound)
                await h.rpcStub.holdInboundMessageStorage(requester.index);
            await consumeTopUp(h);
            const apply = () =>
                applyPayloads(h, requester, forkId, ["served"], options);
            if (options.anchor !== "afterTopUp") return await apply();
            // the requester's sync meets the anchor before its event does: a
            // spectator whose event finds it ahead of its state aborts
            const releaseLogs = await h.rpcStub.holdContractLogs(
                requester.index
            );
            try {
                expect(await postSnapshotFrom(h, 0)).to.equal("posted");
                return await apply();
            } finally {
                await releaseLogs();
            }
        }
    );
}

/**
 * `requester` syncs on each payload in order, the payload in place of the
 * responder's answer (a rejected responder is punished as in any sync; a
 * held initial sync stays held), in one host call; `"served"` is the responder's answer to a real
 * spectate request pinned to `forkId`. Returns per payload the verdict or
 * the thrown message and the head after it; then the rejection reasons, the
 * responder blacklist, the head, the hash of the state the machine holds,
 * the inspected storage, the participant-set change heights, the observed
 * walks and the rebuilt proof.
 */
export async function applyPayloads(
    h: MathPeerTestHarness,
    requester: Peer,
    forkId: string,
    payloads: (SyncPayload | "served")[],
    options: ApplyOptions = {}
) {
    const responder = h.getPeer(options.responderIndex ?? 0);
    const {
        heights = [],
        snapshotHashes = [],
        stateHashes = []
    } = options.inspect ?? {};
    const control = h.control(requester);
    await control.stub.recordSyncRejections().request();
    const observeWalks = options.observeWalks || !!options.walkFault;
    const walks = observeWalks
        ? {
              trustedStart: await h.chainReads.observe(
                  requester.index,
                  "verifyMilestonesFromTrustedStart"
              ),
              storage: await h.chainReads.observe(
                  requester.index,
                  "verifyMilestones"
              )
          }
        : undefined;
    try {
        if (options.walkFault === "localFinalized")
            await h.chainReads.failNextChainRead(
                requester.index,
                "verifyMilestonesFromTrustedStart",
                "transport"
            );
        if (options.walkFault === "chain")
            await h.chainReads.failNextChainRead(
                requester.index,
                "verifyMilestones",
                "transport"
            );
        const applied = await h.execOnHost(
            requester,
            async (sm, a) => {
                const service = sm.p2pManager.localRpc.spectateService;
                const request = { channelId: sm.channelId, forkId: a.forkId };
                let servedEncoded: string | null = null;
                const outcomes: {
                    accepted: boolean;
                    threw: string;
                    head: number;
                }[] = [];
                // the verdict of each apply that did not throw
                const verdicts: string[] = [];
                // per apply: installs of a latest state, struct replays, and
                // the local finalized height after it (record-only probes)
                const stateWrites: number[] = [];
                const replays: number[] = [];
                const localFinalizedHeights: (number | null)[] = [];
                const application = sm.stateApplicationService;
                const ingest = sm.blockIngestService;
                const install = application.installLatestState;
                const replay = ingest.onBlockConfirmationStruct;
                let writes = 0;
                let replayed = 0;
                application.installLatestState = (...args) => {
                    writes++;
                    return install.apply(application, args);
                };
                ingest.onBlockConfirmationStruct = (...args) => {
                    replayed++;
                    return replay.apply(ingest, args);
                };
                try {
                    for (const payload of a.encodedPayloads) {
                        let encoded = payload;
                        if (encoded === null) {
                            const response =
                                await sm.p2pManager.remoteRpc.spectateService
                                    .onSpectateRequest(request)
                                    .request(a.responder);
                            if (!("encodedSyncPayload" in response)) {
                                throw new Error("responder still syncing");
                            }
                            encoded = String(response.encodedSyncPayload);
                            servedEncoded = encoded;
                        }
                        writes = 0;
                        replayed = 0;
                        let accepted = false;
                        let threw = "";
                        try {
                            const answered =
                                sm.p2pManager.localRpc.spectate.spectateAnsweredWith(
                                    encoded
                                );
                            // the prototype's check: a held initial sync stays held
                            const verifier = service["verifier"];
                            Object.defineProperty(answered, "verifier", {
                                value: Object.create(verifier, {
                                    verify: {
                                        value: Object.getPrototypeOf(verifier)
                                            .verify
                                    }
                                })
                            });
                            const { verdict } = await answered.requestSync(
                                a.responder,
                                request.channelId,
                                request.forkId
                            );
                            accepted = verdict === a.verified;
                            verdicts.push(verdict);
                        } catch (error) {
                            threw = String(error);
                        }
                        outcomes.push({
                            accepted,
                            threw,
                            head: sm.stateProof.getNextBlockHeight(a.forkId) - 1
                        });
                        stateWrites.push(writes);
                        replays.push(replayed);
                        localFinalizedHeights.push(
                            a.readLocalFinality
                                ? await sm.agreementManager
                                      .readChainSnapshot()
                                      .then(
                                          (chainSnapshot) =>
                                              sm.agreementManager.getLocalFinalizedSnapshot(
                                                  a.forkId,
                                                  chainSnapshot
                                              )?.blockHeight ?? null
                                      )
                                : null
                        );
                    }
                } finally {
                    application.installLatestState = install;
                    ingest.onBlockConfirmationStruct = replay;
                }
                return {
                    outcomes,
                    verdicts,
                    stateWrites,
                    replays,
                    localFinalizedHeights,
                    servedEncoded
                };
            },
            {
                responder: responder.address,
                forkId,
                readLocalFinality: !!options.readLocalFinality,
                verified: SyncVerdict.Verified,
                encodedPayloads: payloads.map((payload) =>
                    payload === "served"
                        ? null
                        : (Codec.encode(payload, Type.SyncPayload) as string)
                )
            },
            { timeoutMs: h.event.hostExecTimeoutMs() }
        );
        const persisted = await h.execOnHost(
            requester,
            async (sm, a, { ethers }) => ({
                ...{
                    head: sm.stateProof.getNextBlockHeight(a.forkId) - 1,
                    snapshotsStored: a.snapshotHashes.map(
                        (snapshotHash) =>
                            !!sm.stateProof.getSnapshot(snapshotHash)
                    ),
                    statesStored: a.stateHashes.map(
                        (stateHash) => !!sm.stateProof.getFullState(stateHash)
                    )
                },
                installedStateHash: ethers.keccak256(
                    await sm.diamondStateMachine.getState()
                )
            }),
            { forkId, snapshotHashes, stateHashes }
        );
        return {
            outcomes: applied.outcomes,
            verdicts: applied.verdicts,
            stateWrites: applied.stateWrites,
            replays: applied.replays,
            localFinalizedHeights: applied.localFinalizedHeights,
            served:
                applied.servedEncoded === null
                    ? null
                    : Codec.decode(applied.servedEncoded, Type.SyncPayload),
            rejections: await control.stub
                .restoreRecordedSyncRejections()
                .request(),
            blacklisted: await control.query
                .isBlacklisted(responder.address)
                .request(),
            ...persisted,
            changeHeights: await control.query
                .getParticipantChangeHeights(forkId)
                .request(),
            blocks: await storedBlocks(h, requester, forkId, heights),
            walks: walks && {
                trustedStart: await walks.trustedStart.observation(),
                storage: await walks.storage.observation()
            },
            rebuilt: options.reconstruct
                ? await constructProof(
                      h,
                      requester.index,
                      options.reconstructHeight
                  )
                : undefined
        };
    } finally {
        await walks?.trustedStart.restore();
        await walks?.storage.restore();
        await control.stub.restoreRecordedSyncRejections().request();
    }
}

/** {@link applyPayloads} on a held fresh requester. */
export async function applyOnFreshRequester(
    h: MathPeerTestHarness,
    forkId: string,
    payloads: (SyncPayload | "served")[],
    options: FreshApplyOptions = {}
) {
    return await withHeldFreshRequester(h, async (requester) => {
        await options.beforeApply?.(requester);
        return await applyPayloads(h, requester, forkId, payloads, options);
    });
}

/**
 * Every running peer serves `payload` and a fresh spectator runs its real
 * initial sync to SYNCED; the peers serve honestly again after it.
 */
export async function syncSpectatorFromAllRunningPeers(
    h: MathPeerTestHarness,
    payload: SyncPayload
): Promise<Peer> {
    const encoded = Codec.encode(payload, Type.SyncPayload) as string;
    const servers = h.peers.filter(
        (peer) => !runtimeIsClosed(peer.p2pInstance)
    );
    try {
        for (const peer of servers)
            await h.control(peer).stub.stubSpectatePayload(encoded).request();
        return h.getPeer((await h.join.addSpectatorWait()).index);
    } finally {
        for (const peer of servers)
            await h.control(peer).stub.restoreSpectateStaleProof().request();
    }
}

/**
 * Three participants and the produced blocks 1..3 above the genesis block
 * zero, each participant authoring one; peer 0 posts the snapshot of block 3
 * (the anchor), then `blocksAfter` blocks follow: final, or with `cutPeer`
 * authored by peers 0 and 1 after peer 2 is cut off, so they stay unfinal.
 * Every produced block is captured while peer 0 still retains it (see
 * {@link advanceCapturing}), so {@link servedBlock} and {@link servedState}
 * answer for blocks peer 0 later prunes below its final point.
 * With `cutPeer` every timeout check is suppressed (peer 2's idle writer
 * slot, and the blocks peer 2 never receives, would open participant-timeout
 * disputes) and peers 0 and 1 do not post their unfinal blocks on chain.
 * Returns the anchor and peer 0's payload for its tip.
 */
export async function stageAnchoredHistory(
    h: MathPeerTestHarness,
    options: { blocksAfter: number; cutPeer?: boolean; p2pTime?: number }
) {
    await h.lifecycle.start(3, 0, {
        ...(options.p2pTime === undefined
            ? {}
            : { timeConfig: { p2pTime: options.p2pTime } })
    });
    await advanceCapturing(h, { count: 3, waitForPeers: [0, 1, 2] });
    if (options.cutPeer) {
        for (const index of [0, 1, 2])
            await h.rpcStub.suppressTimeoutCheck(index);
        for (const index of [0, 1])
            await h
                .control(h.getPeer(index))
                .stub.stubSuppressMaybePostBlockOnChain()
                .request();
    }
    const forkId = String(h.activeForkId!);
    const responder = h.getPeer(0);
    const anchor = await postSnapshotAt(h, responder.index, 3);
    if (options.cutPeer) {
        await h.network.blacklistAndDisconnectPeer(2);
        await advanceCapturing(h, {
            count: options.blocksAfter,
            waitForPeers: [0, 1],
            unfinal: true
        });
    } else
        await advanceCapturing(h, {
            count: options.blocksAfter,
            waitForPeers: [0, 1, 2]
        });
    const latestHeight = (await h
        .control(responder)
        .query.getLatestBlockHeight(forkId)
        .request())!;
    expect(latestHeight).to.equal(anchor.blockHeight + options.blocksAfter);
    return {
        forkId,
        responder,
        anchor,
        latestHeight,
        payload: await servedPayload(h, responder, forkId)
    };
}

/**
 * Three participants and a synced spectator. Blocks 1 and 2 are final, peer
 * 0 posts the snapshot of block 2 (the chain's anchor), and block 3 is final
 * at the spectator too. From then on the spectator takes no gossip while the
 * participants author two more final blocks: its own final point is above
 * the chain's anchor and below peer 0's. Returns the anchor, the spectator's
 * final height and peer 0's payload for its tip.
 */
export async function stageSpectatorBelowFinalPoint(h: MathPeerTestHarness) {
    await h.lifecycle.start(3, 0);
    const participants = [0, 1, 2];
    // synced before block 1: its startup must not spend an author's window
    const spectator = h.getPeer((await h.join.addSpectatorWait()).index);
    const everyone = [...participants, spectator.index];
    await h.transition.advanceState({
        count: 2,
        waitForPeers: participants,
        waitForFinalization: true
    });
    await h.assert.sync.peersInSyncWait({ peerIndices: everyone });
    const forkId = String(h.activeForkId!);
    const responder = h.getPeer(0);
    const anchor = await postSnapshotAt(h, responder.index, 2);
    await h.transition.advanceState({
        count: 1,
        waitForPeers: participants,
        waitForFinalization: true
    });
    const ownFinalHeight = anchor.blockHeight + 1;
    await waitFor(
        async () =>
            (await localFinalizedView(h, spectator.index))?.height ===
            ownFinalHeight,
        h.event.protocolEventTimeoutMs()
    );
    await h.control(spectator).stub.stubDropNetworkConfirmations().request();
    await h.transition.advanceState({
        count: 2,
        waitForPeers: participants,
        waitForFinalization: true
    });
    const payload = await servedPayload(h, responder, forkId);
    const latestHeight = ownFinalHeight + 2;
    expect(
        proofHeights(payload).flat().at(-1),
        "peer 0 proves its tip"
    ).to.equal(latestHeight);
    expect(
        (await localFinalizedView(h, spectator.index))?.height,
        "the spectator's final point stays below"
    ).to.equal(ownFinalHeight);
    return { forkId, anchor, spectator, ownFinalHeight, latestHeight, payload };
}

/**
 * {@link stageUnpostedLeave} (the chain's anchor stays the genesis, which
 * still seats the leaver), then a fresh spectator syncs past the leave and
 * takes no more gossip while the remaining participants author two more
 * final blocks. Returns the spectator, its final height and a copy of the
 * responder's payload that serves its last milestone alone: provable from
 * the spectator's own final point, not from the chain's anchor.
 */
export async function stageTopMilestonePastUnpostedLeave(
    h: MathPeerTestHarness
) {
    const { forkId, remaining, changeHeight } = await stageUnpostedLeave(h);
    const responder = h.getPeer(remaining[0]);
    const spectator = await freshSpectatorSyncedFrom(
        h,
        responder,
        remaining,
        remaining,
        forkId,
        { authorThroughCreation: true }
    );
    const ownFinal = await localFinalizedView(h, spectator.index);
    expect(
        ownFinal?.height,
        "the spectator's final point is past the leave"
    ).to.be.greaterThan(changeHeight);
    await h.control(spectator).stub.stubDropNetworkConfirmations().request();
    await h.transition.advanceState({
        count: 2,
        waitForPeers: remaining,
        waitForFinalization: true
    });
    const served = await servedPayload(h, responder, forkId);
    const heights = proofHeights(served);
    expect(heights[0][0], "the leave is its own milestone").to.equal(
        changeHeight
    );
    expect(heights.length).to.be.greaterThan(1);
    expect((await chainSnapshot(h)).isGenesis, "exit unposted").to.equal(true);
    return {
        forkId: String(forkId),
        responder,
        spectator,
        ownFinalHeight: ownFinal!.height,
        latestHeight: heights.at(-1)!.at(-1)!,
        payload: servingProof(
            served,
            [served.stateProof.milestones.at(-1)!.blockConfirmations],
            [served.milestoneSnapshots.at(-1)!],
            served.latestFinalizedEncodedState
        )
    };
}

type ServedBlock = {
    hash: string;
    author: string;
    signers: string[];
    confirmation: ConfirmationStruct;
    snapshot: SnapshotStruct;
};

/**
 * Peer 0's blocks and full states as {@link advanceCapturing} captured them
 * while peer 0 still retained them: peer 0 prunes every block, snapshot and
 * state below its final point once a later block is final. Keyed by
 * `forkId:height` and by state hash.
 */
const capturedBlocks = new Map<string, ServedBlock>();
const capturedStates = new Map<string, string>();

/** Peer 0's block at `height` as it stores it now, or null when it holds none. */
async function readServedBlock(
    h: MathPeerTestHarness,
    forkId: string,
    height: number
): Promise<ServedBlock | null> {
    const query = h.control(h.getPeer(0)).query;
    const bundle = await query.getBlockByHeight(forkId, height).request();
    if (!bundle) return null;
    const snapshot = await query
        .getStateSnapshotStructByHash(bundle.stateSnapshotHash)
        .request();
    if (!snapshot) return null;
    return {
        hash: bundle.hash,
        author: bundle.author,
        signers: [bundle.author, ...bundle.confirmationSignerAddresses].sort(),
        confirmation: Codec.decode(
            bundle.encodedBlockConfirmation,
            Type.BlockConfirmation
        ),
        snapshot: Codec.decode(snapshot.encodedSnapshot, Type.StateSnapshot)
    };
}

/**
 * `count` more blocks, one at a time (final unless `unfinal`); after each,
 * peer 0's new tip block and its full state are captured for
 * {@link servedBlock} and {@link servedState}.
 */
export async function advanceCapturing(
    h: MathPeerTestHarness,
    options: { count: number; waitForPeers: number[]; unfinal?: boolean }
): Promise<void> {
    const forkId = String(h.activeForkId!);
    const query = h.control(h.getPeer(0)).query;
    for (let step = 0; step < options.count; step++) {
        await h.transition.advanceState({
            count: 1,
            waitForPeers: options.waitForPeers,
            ...(options.unfinal ? {} : { waitForFinalization: true })
        });
        const height = (await query.getLatestBlockHeight(forkId).request())!;
        const block = (await readServedBlock(h, forkId, height))!;
        capturedBlocks.set(`${forkId}:${height}`, block);
        const stateHash = String(
            StateSnapshot.from(block.snapshot).stateMachineStateHash
        );
        const state = await query.getStateMachineState(stateHash).request();
        if (state !== null) capturedStates.set(stateHash, state);
    }
}

/**
 * Peer 0's block at `height`: its confirmation, author and committed
 * snapshot, as stored now or as captured before peer 0 pruned it.
 */
export async function servedBlock(
    h: MathPeerTestHarness,
    forkId: string,
    height: number
): Promise<ServedBlock> {
    const block =
        (await readServedBlock(h, forkId, height)) ??
        capturedBlocks.get(`${forkId}:${height}`);
    if (!block)
        throw new Error(
            `servedBlock: peer 0 holds no block at ${height} of ${forkId} and none was captured`
        );
    return block;
}

/** Peer 0's encoded state that `snapshot` commits, as held now or as captured. */
export async function servedState(
    h: MathPeerTestHarness,
    snapshot: SnapshotStruct
): Promise<string> {
    const stateHash = String(
        StateSnapshot.from(snapshot).stateMachineStateHash
    );
    const state =
        (await h
            .control(h.getPeer(0))
            .query.getStateMachineState(stateHash)
            .request()) ?? capturedStates.get(stateHash);
    expect(state, "peer 0's state, held or captured").to.not.equal(undefined);
    return state!;
}

/** `confirmation` with only the confirmation signatures of `signers`. */
export function keepSignatures(
    confirmation: ConfirmationStruct,
    signers: string[]
): ConfirmationStruct {
    const block = Block.fromBlockConfirmation(confirmation);
    return {
        signedBlock: confirmation.signedBlock,
        signatures: confirmation.signatures.filter((signature) =>
            signers.includes(
                String(block.signatureToAddress(signature as string))
            )
        )
    };
}

/** A copy of `payload` serving `milestones`, their snapshots and `encodedState`. */
export function servingProof(
    payload: SyncPayload,
    milestones: ConfirmationStruct[][],
    milestoneSnapshots: SnapshotStruct[],
    encodedState: SyncPayload["latestFinalizedEncodedState"]
): SyncPayload {
    return {
        ...copyPayload(payload),
        stateProof: {
            milestones: milestones.map((blockConfirmations) => ({
                blockConfirmations
            }))
        },
        milestoneSnapshots,
        latestFinalizedEncodedState: encodedState
    };
}

/**
 * A copy of `payload` serving one milestone: peer 0's stored blocks from the
 * anchor block through `height` - 1, then an authentic block at `height` by
 * that height's author, linked to the stored block before it but committing
 * another snapshot. It conflicts with the stored block at `height`.
 */
export async function servingConflictAt(
    h: MathPeerTestHarness,
    payload: SyncPayload,
    anchor: StateSnapshot,
    height: number
): Promise<SyncPayload> {
    const forkId = String(anchor.forkID);
    const run: ServedBlock[] = [];
    for (let at = anchor.blockHeight; at < height; at++)
        run.push(await servedBlock(h, forkId, at));
    const stored = await servedBlock(h, forkId, height);
    const conflicting = await craftProofBlock(h, {
        authorIndex: h.peers.find((peer) => peer.address === stored.author)!
            .index,
        forkId,
        height,
        stateSnapshotHash: randomHash(),
        previousBlockHash: run.at(-1)!.hash
    });
    expect(conflicting.block.hash).to.not.equal(stored.hash);
    return servingProof(
        payload,
        [[...run.map((block) => block.confirmation), conflicting.confirmation]],
        [anchor.toStruct()],
        payload.latestFinalizedEncodedState
    );
}

/** The distinct authors of `first` and `second`, then the remaining participant. */
function authorsOf(
    h: MathPeerTestHarness,
    first: { author: string },
    second: { author: string }
) {
    expect(first.author).to.not.equal(second.author);
    const third = [0, 1, 2]
        .map((index) => h.getPeer(index).address)
        .find(
            (address) => address !== first.author && address !== second.author
        )!;
    return [first.author, second.author, third];
}

/**
 * `stageAnchoredHistory` with four final blocks a+1..a+4 above the anchor a,
 * served as two separated threshold milestones [a+1, a+2] and [a+4]: a+1
 * keeps its author A and B's signature, a+2 its author B and C's signature,
 * so C's signature on a+2 is indispensable to a+1's threshold. a+3 is never
 * served; the served state is a+4's.
 */
export async function stageSeparatedEvidencePayload(h: MathPeerTestHarness) {
    // Spectator setup happens between final blocks; allow it time before the next author.
    const staged = await stageAnchoredHistory(h, {
        blocksAfter: 4,
        p2pTime: 10
    });
    const { forkId, anchor, latestHeight, payload } = staged;
    expect(proofHeights(payload)).to.deep.equal([[latestHeight]]);
    const first = await servedBlock(h, forkId, anchor.blockHeight + 1);
    const support = await servedBlock(h, forkId, anchor.blockHeight + 2);
    const [a, b, c] = authorsOf(h, first, support);
    return {
        ...staged,
        payload: servingProof(
            payload,
            [
                [
                    keepSignatures(first.confirmation, [b]),
                    keepSignatures(support.confirmation, [c])
                ],
                payload.stateProof.milestones[0].blockConfirmations
            ],
            [first.snapshot, payload.milestoneSnapshots[0]],
            payload.latestFinalizedEncodedState
        ),
        first: {
            height: anchor.blockHeight + 1,
            block: { hash: first.hash, signers: [a, b].sort() }
        },
        support: {
            height: anchor.blockHeight + 2,
            block: { hash: support.hash, signers: [b, c].sort() },
            snapshot: StateSnapshot.from(support.snapshot)
        },
        gapHeight: anchor.blockHeight + 3
    };
}

/**
 * `stageAnchoredHistory` with three final blocks a+1 (author A), a+2 (B) and
 * a+3 (C) served as [a+1 with B's signature, a+2 with C's] and [a+2 with A's
 * signature, a+3 author-signed only]: neither occurrence of a+2 carries every
 * signature, together they do. The served state is a+2's, so a+3 is the
 * replay tail.
 */
export async function stageMergedSignaturePayload(h: MathPeerTestHarness) {
    const staged = await stageAnchoredHistory(h, { blocksAfter: 3 });
    const { forkId, anchor, latestHeight, payload } = staged;
    expect(proofHeights(payload)).to.deep.equal([[latestHeight]]);
    const first = await servedBlock(h, forkId, anchor.blockHeight + 1);
    const support = await servedBlock(h, forkId, anchor.blockHeight + 2);
    const tail = await servedBlock(h, forkId, latestHeight);
    const [a, b, c] = authorsOf(h, first, support);
    expect(tail.author).to.equal(c);
    return {
        ...staged,
        payload: servingProof(
            payload,
            [
                [
                    keepSignatures(first.confirmation, [b]),
                    keepSignatures(support.confirmation, [c])
                ],
                [
                    keepSignatures(support.confirmation, [a]),
                    keepSignatures(tail.confirmation, [])
                ]
            ],
            [first.snapshot, support.snapshot],
            await servedState(h, support.snapshot)
        ),
        first: {
            height: anchor.blockHeight + 1,
            block: { hash: first.hash, signers: [a, b].sort() }
        },
        support: {
            height: anchor.blockHeight + 2,
            block: { hash: support.hash, signers: [a, b, c].sort() }
        },
        tail: { height: latestHeight, hash: tail.hash }
    };
}

/**
 * {@link stageMergedSignaturePayload} whose second occurrence of a+2 is
 * another block at that height: authored by a+2's author, linked to a+1,
 * committing another state and confirmed by the real signature of a+1's
 * author. The second milestone's snapshot entry is that block's own
 * commitment, so only the block contents differ from the merged proof.
 */
export async function stageConflictingOverlapPayload(h: MathPeerTestHarness) {
    const staged = await stageMergedSignaturePayload(h);
    const { forkId, payload, first, support } = staged;
    const [original] = payload.milestoneSnapshots.slice(1);
    const other = StateSnapshot.from({
        ...original,
        snapshotData: {
            ...original.snapshotData,
            stateMachineStateHash: randomHash()
        }
    });
    const peerOf = (address: string) =>
        h.peers.find((peer) => peer.address === address)!;
    const conflicting = await craftProofBlock(h, {
        authorIndex: peerOf(
            String(
                Block.fromBlockConfirmation(
                    payload.stateProof.milestones[0].blockConfirmations[1]
                ).author
            )
        ).index,
        forkId,
        height: support.height,
        stateSnapshotHash: other.hash,
        previousBlockHash: first.block.hash
    });
    const confirmer = peerOf(
        String(
            Block.fromBlockConfirmation(
                payload.stateProof.milestones[0].blockConfirmations[0]
            ).author
        )
    );
    conflicting.confirmation.signatures = [
        await confirmer.signer.signMessage(getBytes(conflicting.block.hash))
    ];
    expect(conflicting.block.hash).to.not.equal(support.block.hash);
    payload.stateProof.milestones[1].blockConfirmations[0] =
        conflicting.confirmation;
    payload.milestoneSnapshots[1] = other.toStruct();
    return staged;
}

/**
 * One run of peer 0's stored blocks `from`..`to` served as the only
 * milestone, its supplied snapshot the one its first block commits, with
 * the state `stateSnapshot` commits: the payload a responder whose local
 * diamond still holds an older anchor serves.
 */
export async function servedRunPayload(
    h: MathPeerTestHarness,
    forkId: string,
    payload: SyncPayload,
    range: { from: number; to: number },
    stateSnapshot: SnapshotStruct
) {
    const run: ServedBlock[] = [];
    for (let height = range.from; height <= range.to; height++)
        run.push(await servedBlock(h, forkId, height));
    return {
        run,
        payload: servingProof(
            payload,
            [run.map((block) => block.confirmation)],
            [run[0].snapshot],
            await servedState(h, stateSnapshot)
        )
    };
}

/**
 * A well-formed block authored and signed by peer `authorIndex` at
 * `height`, linked to `previousBlockHash` (default: nothing), committing
 * `stateSnapshotHash`.
 */
export async function craftProofBlock(
    h: MathPeerTestHarness,
    options: {
        authorIndex: number;
        forkId: string;
        height: number;
        stateSnapshotHash: Hash;
        previousBlockHash?: string;
    }
): Promise<{ confirmation: ConfirmationStruct; block: Block }> {
    const encodedConfirmation = await buildAndEncodeBlock(
        h.getPeer(options.authorIndex).signer,
        {
            header: {
                channelId: h.channelId,
                forkId: options.forkId,
                transactionCnt: options.height
            },
            previousBlockHash: options.previousBlockHash ?? randomHash(),
            stateSnapshotHash: options.stateSnapshotHash
        }
    );
    const { signedBlock } = Codec.decode(
        encodedConfirmation,
        Type.BlockConfirmation
    );
    return {
        confirmation: { signedBlock, signatures: [] },
        block: Block.fromSignedBlock(signedBlock)
    };
}

/** A copy of `snapshot` moved to `height` without `dropped`: a participant-set change. */
export function snapshotWithout(
    snapshot: SnapshotStruct,
    height: number,
    dropped: Address
): StateSnapshot {
    const changed = StateSnapshot.from({
        ...snapshot,
        blockHeight: height,
        snapshotData: {
            ...snapshot.snapshotData,
            participants: snapshot.snapshotData.participants.filter(
                (participant) => participant !== dropped
            )
        }
    });
    expect(changed.snapshotData.participants.length).to.equal(
        snapshot.snapshotData.participants.length - 1
    );
    return changed;
}

/**
 * Peer 0's top-up is force-joined; then two final blocks of peers 0..2
 * consume it.
 */
async function consumeTopUp(h: MathPeerTestHarness): Promise<void> {
    await h.join.forceInboundJoinWait({
        participant: h.getPeer(0).address,
        observePeerIndices: [0, 1, 2]
    });
    await h.transition.advanceState({
        count: 2,
        waitForPeers: [0, 1, 2],
        waitForFinalization: true
    });
}

/**
 * An early requester (see {@link withEarlyHeldRequester}) whose block queue
 * is held: after three blocks peers 0..2 author two more final blocks, and
 * the gossiped first one waits in its queue. The requester then
 * applies peer 0's served compact proof, which installs the head above that
 * block without storing it. The queue is released only after the install;
 * then one more live block follows. Returns the apply outcome, the queued
 * block and what the requester holds after each step.
 */
export async function syncAboveHeldQueuedBlock(h: MathPeerTestHarness) {
    return await withEarlyHeldRequester(
        h,
        { blockCount: 3, gossip: "holdQueue" },
        async (requester, forkId) => {
            const participantQuery = h.control(h.getPeer(0)).query;
            const control = h.control(requester);
            const query = control.query;
            const queuedHeight = await participantQuery
                .getNextBlockHeight(forkId)
                .request();
            await h.transition.advanceState({
                count: 1,
                waitForPeers: [0, 1, 2],
                waitForFinalization: true
            });
            // read while it is peer 0's final point: the next final block
            // prunes it
            const queuedHash = await participantQuery
                .getBlockHashAt(forkId, queuedHeight)
                .request();
            expect(queuedHash, "the authored block").to.not.equal(null);
            await h.transition.advanceState({
                count: 1,
                waitForPeers: [0, 1, 2],
                waitForFinalization: true
            });
            await waitFor(
                async () => await query.isBlockQueued(queuedHash!).request(),
                h.event.protocolEventTimeoutMs()
            );
            const applied = await applyPayloads(h, requester, forkId, [
                "served"
            ]);
            const installed = {
                queuedBlockStored:
                    (await query
                        .getBlockHashAt(forkId, queuedHeight)
                        .request()) !== null,
                stillQueued: await query.isBlockQueued(queuedHash!).request()
            };
            await control.stub.releaseBlockWorkHold().request();
            await waitFor(
                async () => !(await query.isBlockQueued(queuedHash!).request()),
                h.event.protocolEventTimeoutMs()
            );
            const afterDrop = {
                queuedBlockStored:
                    (await query
                        .getBlockHashAt(forkId, queuedHeight)
                        .request()) !== null,
                blacklisted: await Promise.all(
                    [0, 1, 2].map((index) =>
                        query.isBlacklisted(h.getPeer(index).address).request()
                    )
                ),
                closed: runtimeIsClosed(requester.p2pInstance)
            };
            await h.transition.advanceState({
                count: 1,
                waitForPeers: [0, 1, 2],
                waitForFinalization: true
            });
            const liveHash = await participantQuery
                .getLatestBlockHash(forkId)
                .request();
            await waitFor(
                async () =>
                    (await query.getLatestBlockHash(forkId).request()) ===
                    liveHash,
                h.event.protocolEventTimeoutMs()
            );
            return {
                applied,
                queuedHeight,
                installed,
                afterDrop,
                followed: {
                    blacklisted: await Promise.all(
                        [0, 1, 2].map((index) =>
                            query
                                .isBlacklisted(h.getPeer(index).address)
                                .request()
                        )
                    ),
                    closed: runtimeIsClosed(requester.p2pInstance)
                }
            };
        }
    );
}

/**
 * Four participants and two blocks; the next writer leaves in a final block
 * (the change height) and the others author two more final blocks. Every
 * peer's snapshot post is held at its send, so the leaver's exit stays
 * unposted and the change stays above the genesis anchor. `release` lets the
 * held sends go; call it before the test ends.
 */
export async function stageHeldUnpostedLeave(h: MathPeerTestHarness) {
    await h.lifecycle.start(4, 2);
    const forkId = String(h.activeForkId!);
    const holds = await Promise.all(
        [0, 1, 2, 3].map((index) => h.rpcStub.holdSnapshotPostSend(index))
    );
    const release = async () => {
        for (const hold of holds) await hold.release();
    };
    const before = (await h
        .control(h.getPeer(0))
        .query.getLatestBlockHeight(forkId)
        .request())!;
    const leaverIndex = await h.transition.participantLeaveStateTransition();
    const remaining = [0, 1, 2, 3].filter((index) => index !== leaverIndex);
    await h.transition.advanceState({
        count: 2,
        waitForPeers: remaining,
        waitForFinalization: true
    });
    await h.assert.sync.peersInSyncWait({ peerIndices: remaining });
    return { forkId, changeHeight: before + 1, remaining, release };
}

/** Hold one chain read before execution, preserving its real answer and chain state selection. */
export async function holdChainRead(
    h: MathPeerTestHarness,
    peer: Peer,
    read: "verifyMilestones" | "verifyBalanceInvariantCheckSnapshot"
) {
    await h.execOnHost(
        peer,
        (sm, { read }) => {
            const contract = sm.stateChannelManagerContract;
            const method = contract.getFunction(read);
            const original = method.staticCall;
            let release!: () => void;
            const gate = new Promise<void>((resolve) => {
                release = resolve;
            });
            Reflect.set(contract, "heldReadEntered", false);
            Reflect.set(contract, "releaseHeldRead", release);
            const held = async (...args: Parameters<typeof original>) => {
                Reflect.set(contract, "heldReadEntered", true);
                await gate;
                return original(...args);
            };
            const replacement = Object.defineProperties(
                (...args: Parameters<typeof method>) => method(...args),
                {
                    ...Object.getOwnPropertyDescriptors(method),
                    staticCall: { value: held, configurable: true }
                }
            );
            Object.defineProperty(contract, read, {
                value: replacement,
                configurable: true
            });
            return true;
        },
        { read }
    );
    return {
        entered: () =>
            h.execOnHost(
                peer,
                (sm) =>
                    Reflect.get(
                        sm.stateChannelManagerContract,
                        "heldReadEntered"
                    ) === true
            ),
        release: () =>
            h.execOnHost(
                peer,
                (sm, { read }) => {
                    const contract = sm.stateChannelManagerContract;
                    Reflect.get(contract, "releaseHeldRead")?.();
                    Reflect.deleteProperty(contract, read);
                    Reflect.deleteProperty(contract, "heldReadEntered");
                    Reflect.deleteProperty(contract, "releaseHeldRead");
                    return true;
                },
                { read }
            )
    };
}
