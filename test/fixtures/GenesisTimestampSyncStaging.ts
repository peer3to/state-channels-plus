// @spec-test-coverage-ignore: genesis-timestamp sync staging exercised by explicit SpectateService and E2E-Spectate declarations
import { StateSnapshot } from "@/models";
import type { P2pRuntimeHostRoot } from "@/rpc/internal/roots/P2pRuntimeHostRoot";
import type { SyncPayload } from "@/types";
import type { ForkId } from "@/types/types";
import { Codec, Type } from "@/utils";
import type { HarnessControlRpc } from "@test/fixtures/customRpc/harnessControl/HarnessControlRpc";
import {
    applyPinnedSyncPayload,
    applyPinnedSyncResponse,
    postAnchorAndServePayload
} from "@test/fixtures/HistoricSyncStaging";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import {
    applyServedSyncPayload,
    applySyncPayload,
    fetchServedSyncPayload
} from "@test/fixtures/PinnedSyncStaging";
import type { TestPeer } from "@test/harness/core/types";
import { decodeMathState } from "@test/utils/mathHarnessAbi";
import { waitFor } from "@test/utils/waitFor";
import type { MathStateMachine } from "@typechain-types";
import { expect } from "chai";
import { ethers } from "ethers";

/**
 * Channel open with no block on chain or in storage; peer 0 serves a
 * genesis-only payload altered by `mutate` and peer 2 applies it. Returns the
 * verdict, rejection reasons and peer 2's stored genesis hash for the fork.
 */
export async function applyGenesisOnlySyncPayload(
    h: MathPeerTestHarness,
    mutate: (payload: SyncPayload) => void
) {
    await h.lifecycle.start(3, 0);
    const forkId = h.activeForkId!;
    const responder = h.getPeer(0);
    const requester = h.getPeer(2);
    const onChainGenesis = StateSnapshot.from(
        await h.channelManager.getStateSnapshot(h.channelId)
    );
    expect(onChainGenesis.forkID).to.equal(forkId);
    expect(onChainGenesis.blockHeight).to.equal(0);

    const payload = await fetchServedSyncPayload(
        h,
        requester,
        responder,
        forkId
    );
    // empty milestone proof before block zero
    expect(payload.milestoneSnapshots.length).to.equal(0);
    expect(payload.disputeWindows.length).to.equal(0);
    mutate(payload);
    const servedGenesisHash = StateSnapshot.from(
        payload.latestForkGenesisSnapshot
    ).hash;

    const { accepted, rejections } = await applyServedSyncPayload(
        h,
        requester,
        responder,
        forkId,
        payload
    );
    const stored = await h
        .control(requester)
        .dispute.getGenesisSnapshotStruct(forkId)
        .request();
    return {
        accepted,
        rejections,
        responderBlacklisted: await h
            .control(requester)
            .query.isBlacklisted(responder.address)
            .request(),
        onChainGenesisHash: onChainGenesis.hash,
        servedGenesisHash,
        storedGenesisHash: stored
            ? StateSnapshot.decode(stored.encodedSnapshot).hash
            : undefined
    };
}

/** Drop the genesis's last participant and keep its fork id. */
export function forgeGenesisParticipants(payload: SyncPayload): void {
    const genesis = payload.latestForkGenesisSnapshot;
    genesis.snapshotData = {
        ...genesis.snapshotData,
        participants: genesis.snapshotData.participants.slice(0, -1)
    };
}

/**
 * Channel open with no block on chain or in storage; peer 0 serves its
 * genesis-only payload and peer 2 applies the first half of its encoded
 * bytes as peer 0's answer. Returns the verdict, rejection reasons and
 * whether peer 2 blacklisted peer 0.
 */
export async function applyTruncatedGenesisOnlySyncPayload(
    h: MathPeerTestHarness
) {
    await h.lifecycle.start(3, 0);
    const forkId = h.activeForkId!;
    const responder = h.getPeer(0);
    const requester = h.getPeer(2);
    const encodedSyncPayload = Codec.encode(
        await fetchServedSyncPayload(h, requester, responder, forkId),
        Type.SyncPayload
    ) as string;
    const { accepted, rejections } = await applyPinnedSyncResponse(
        h,
        requester,
        responder,
        forkId,
        0,
        ethers.dataSlice(
            encodedSyncPayload,
            0,
            Math.floor(ethers.dataLength(encodedSyncPayload) / 2)
        )
    );
    return {
        accepted,
        rejections,
        responderBlacklisted: await h
            .control(requester)
            .query.isBlacklisted(responder.address)
            .request()
    };
}

/**
 * Channel open with no block on chain or in storage; peer 0 serves its
 * genesis-only payload for the active fork and peer 2 applies it unaltered
 * as the answer to a pinned request for `requestedForkId` (the served fork
 * when omitted) at `blockHeight`. Returns the verdict, rejection reasons and
 * whether peer 2 blacklisted peer 0.
 */
export async function applyGenesisOnlySyncPayloadToPinnedRequest(
    h: MathPeerTestHarness,
    request: { requestedForkId?: ForkId; blockHeight: number }
) {
    await h.lifecycle.start(3, 0);
    const forkId = h.activeForkId!;
    const responder = h.getPeer(0);
    const requester = h.getPeer(2);
    const payload = await fetchServedSyncPayload(
        h,
        requester,
        responder,
        forkId
    );
    expect(payload.milestoneSnapshots.length).to.equal(0);
    expect(payload.disputeWindows.length).to.equal(0);
    const { accepted, rejections } = await applyPinnedSyncPayload(
        h,
        requester,
        responder,
        request.requestedForkId ?? forkId,
        request.blockHeight,
        payload
    );
    return {
        accepted,
        rejections,
        responderBlacklisted: await h
            .control(requester)
            .query.isBlacklisted(responder.address)
            .request()
    };
}

/**
 * Block 0's snapshot is on chain: height 0 like the genesis, but not a
 * genesis. Peer 0 serves peer 2 its unaltered latest-state payload. Returns
 * the verdict, rejection reasons and whether peer 2 blacklisted peer 0.
 */
export async function applySyncPayloadOverBlockZeroSnapshot(
    h: MathPeerTestHarness
) {
    await h.lifecycle.start(3, 0);
    const forkId = h.activeForkId!;
    await h.transition.advanceState({ count: 1, waitForFinalization: true });
    expect(
        await h.transition.postSnapshotWait({
            peerIndex: 0,
            forkId: String(forkId)
        })
    ).to.not.equal(undefined);
    const onChainSnapshot = StateSnapshot.from(
        await h.channelManager.getStateSnapshot(h.channelId)
    );
    expect(onChainSnapshot.forkID).to.equal(forkId);
    expect(onChainSnapshot.blockHeight).to.equal(0);
    expect(onChainSnapshot.isGenesis).to.equal(false);
    return applySyncPayload(h, { forkId });
}

/**
 * Channel open with no block yet; a byzantine peer answers sync with the real
 * genesis one second later and the height-0 writer syncs from it. Returns the
 * peers and the on-chain genesis hash once the sync settled.
 */
export async function syncForgedGenesisBeforeFirstBlock(
    h: MathPeerTestHarness
) {
    await h.lifecycle.start(3, 0);
    const forkId = h.activeForkId!;
    const onChainGenesis = StateSnapshot.from(
        await h.channelManager.getStateSnapshot(h.channelId)
    );
    expect(onChainGenesis.forkID).to.equal(forkId);
    expect(onChainGenesis.blockHeight).to.equal(0);

    const writer = await h
        .control(h.getPeer(0))
        .query.getNextToWrite()
        .request();
    const victim = h.peers.find((peer) => peer.address === writer)!;
    expect(victim, "height-0 writer is a channel peer").to.not.equal(undefined);
    const [responder, observer] = h.peers.filter(
        (peer) => peer.address !== victim.address
    );

    const payload = await fetchServedSyncPayload(h, victim, responder, forkId);
    expect(payload.milestoneSnapshots.length).to.equal(0);
    payload.latestForkGenesisSnapshot.timestamp =
        BigInt(payload.latestForkGenesisSnapshot.timestamp) + 1n;
    const forgedGenesisHash = StateSnapshot.from(
        payload.latestForkGenesisSnapshot
    ).hash;
    // same forkId, other hash -> the forgery is invisible to the time-blind genesis check
    expect(payload.latestForkGenesisSnapshot.forkId).to.equal(forkId);
    expect(forgedGenesisHash).to.not.equal(onChainGenesis.hash);

    await serveForgedGenesisAndSettle(h, victim, responder, payload, forkId);
    return {
        forkId,
        victim,
        responder,
        observer,
        onChainGenesisHash: onChainGenesis.hash
    };
}

/**
 * A reducible disputed fork with the chain still on it; a byzantine peer
 * serves the successor genesis one second later to the successor's height-0
 * writer, which syncs from it; then another peer reduces and the chain adopts. Returns
 * the peers and the honest successor genesis hash once every peer installed it.
 */
export async function syncForgedSuccessorGenesisBeforeFirstBlock(
    h: MathPeerTestHarness
) {
    const { sourceForkId } = await h.scenario.stageReducibleDisputedFork();
    const honest = [h.getPeer(0), h.getPeer(2), h.getPeer(3)];
    const served = await fetchServedSyncPayload(
        h,
        honest[1],
        honest[0],
        sourceForkId
    );
    expect(served.disputeWindows.length).to.equal(1);
    const successorForkId = String(served.latestForkGenesisSnapshot.forkId);
    const successorGenesisHash = StateSnapshot.from(
        served.latestForkGenesisSnapshot
    ).hash;
    // premise - no block on the successor: its final point is its genesis
    expect(served.stateProof.milestones).to.deep.equal([]);
    const successorState = decodeMathState(
        String(served.latestFinalizedEncodedState)
    );
    const writer =
        successorState.participants[
            Number(successorState.currentTurnIndex) %
                successorState.participants.length
        ];
    const victim = honest.find((peer) => peer.address === writer)!;
    expect(victim, "successor height-0 writer is honest").to.not.equal(
        undefined
    );
    const [responder, observer] = honest.filter(
        (peer) => peer.address !== victim.address
    );

    served.latestForkGenesisSnapshot.timestamp =
        BigInt(served.latestForkGenesisSnapshot.timestamp) + 1n;
    expect(
        StateSnapshot.from(served.latestForkGenesisSnapshot).hash
    ).to.not.equal(successorGenesisHash);
    await serveForgedGenesisAndSettle(
        h,
        victim,
        responder,
        served,
        sourceForkId
    );

    await h.control(observer).stub.startTryReduce(sourceForkId).request();
    await waitFor(async () => {
        const forkIds = await Promise.all(
            [victim, observer].map((peer) =>
                h.control(peer).query.getForkId().request()
            )
        );
        const onChainForkId = StateSnapshot.from(
            await h.channelManager.getStateSnapshot(h.channelId)
        ).forkID;
        return [...forkIds, onChainForkId].every(
            (forkId) => forkId === successorForkId
        );
    }, h.event.protocolEventTimeoutMs());
    return {
        successorForkId,
        victim,
        responder,
        observer,
        successorGenesisHash
    };
}

/**
 * A synced spectator is cut off while the participants post a snapshot past
 * genesis and advance; peer 0 then serves it a proof whose genesis is one
 * second later. Returns the verdict, rejection reasons and the spectator's
 * genesis hash before and after.
 */
export async function applyForgedGenesisPastChainGenesis(
    h: MathPeerTestHarness
) {
    await h.scenario.spectatorJoinedAndSynced();
    const forkId = h.activeForkId!;
    const responder = h.getPeer(0);
    const spectator = h.getPeer(3);
    const storedGenesisHash = async () => {
        const stored = await h
            .control(spectator)
            .dispute.getGenesisSnapshotStruct(forkId)
            .request();
        return stored
            ? StateSnapshot.decode(stored.encodedSnapshot).hash
            : undefined;
    };
    const heldGenesisHash = await storedGenesisHash();
    expect(heldGenesisHash, "spectator holds the genesis").to.not.equal(
        undefined
    );

    await h.network.blacklistAndDisconnectPeer(spectator.index);
    const { latestHeight, payload } = await postAnchorAndServePayload(
        h,
        responder,
        [0, 1, 2]
    );
    // the spectator is behind the proof -> its persistence runs
    const spectatorHeight =
        (await h
            .control(spectator)
            .query.getLatestBlockHeight(forkId)
            .request()) ?? -1;
    expect(spectatorHeight).to.be.lessThan(
        Number(payload.milestoneSnapshots.at(-1)!.blockHeight)
    );
    payload.latestForkGenesisSnapshot.timestamp =
        BigInt(payload.latestForkGenesisSnapshot.timestamp) + 1n;

    const result = await applyPinnedSyncPayload(
        h,
        spectator,
        responder,
        forkId,
        latestHeight,
        payload
    );
    return {
        ...result,
        heldGenesisHash,
        storedGenesisHash: await storedGenesisHash()
    };
}

/**
 * `responder` serves `payload` to `victim`, which syncs `syncForkId` from it.
 * Resolves once the victim cut the responder or stored the payload's genesis.
 */
async function serveForgedGenesisAndSettle(
    h: MathPeerTestHarness,
    victim: TestPeer<P2pRuntimeHostRoot<HarnessControlRpc>, MathStateMachine>,
    responder: TestPeer<
        P2pRuntimeHostRoot<HarnessControlRpc>,
        MathStateMachine
    >,
    payload: SyncPayload,
    syncForkId: ForkId,
    forgedGenesis = payload.latestForkGenesisSnapshot
) {
    const genesisForkId = String(forgedGenesis.forkId);
    const forgedGenesisHash = StateSnapshot.from(forgedGenesis).hash;
    await h
        .control(responder)
        .stub.stubSpectatePayload(
            Codec.encode(payload, Type.SyncPayload) as string
        )
        .request();
    try {
        await h
            .control(victim)
            .spectate.startSync(responder.address, syncForkId)
            .request();
        // settled either way: the responder is cut or the forged genesis is stored
        await waitFor(async () => {
            if (
                await h
                    .control(victim)
                    .query.isBlacklisted(responder.address)
                    .request()
            )
                return true;
            const stored = await h
                .control(victim)
                .dispute.getGenesisSnapshotStruct(genesisForkId)
                .request();
            return (
                !!stored &&
                StateSnapshot.decode(stored.encodedSnapshot).hash ===
                    forgedGenesisHash
            );
        }, h.event.protocolEventTimeoutMs());
    } finally {
        await h.control(responder).stub.restoreSpectateStaleProof().request();
    }
}

/**
 * Block 0 is the invalid block, so the window's disputes carry no block and its
 * latest state is the fork genesis. With every reduction held, an honest peer
 * serves the unreduced window, `mutate` alters it and another honest
 * participant, which holds the genesis, applies it and reduces the window itself.
 * `clockAhead` keeps the chain's kill period open (long evidence time) while the
 * requester's clock runs past it. Returns the verdict, rejection reasons, whether
 * the requester blacklisted the responder, and its stored and genuine genesis hashes.
 */
export async function applyGenesisCaseWindowSyncPayload(
    h: MathPeerTestHarness,
    options: {
        mutate?: (payload: SyncPayload) => void;
        clockAhead?: boolean;
    } = {}
) {
    const { sourceForkId, maliciousPeerIndex } =
        await h.scenario.stageReducibleDisputedFork({
            transitionCount: 0,
            maliciousPeerIndex: "nextWriter",
            ...(options.clockAhead
                ? {
                      // an inline VM reads the clock per call -> the offset reaches the local mirror
                      configOverrides: {
                          RUN_SDK_IN_THREAD: true,
                          VM_DEDICATED_THREAD: false
                      },
                      timeConfig: { evidenceTime: 30 },
                      skipEvidenceWait: true
                  }
                : {})
        });
    const [responder, requester] = h.peers.filter(
        (_, index) => index !== maliciousPeerIndex
    );
    const genuineGenesis = await h
        .control(requester)
        .dispute.getGenesisSnapshotStruct(sourceForkId)
        .request();
    expect(genuineGenesis, "requester holds the genesis").to.not.equal(null);
    const genuineGenesisHash = StateSnapshot.decode(
        genuineGenesis!.encodedSnapshot
    ).hash;

    const payload = await fetchServedSyncPayload(
        h,
        requester,
        responder,
        sourceForkId
    );
    expect(payload.disputeWindows.length).to.equal(1);
    const windowSnapshot = StateSnapshot.from(
        payload.disputeWindows[0].latestStateSnapshot
    );
    // the disputes carry no block -> the window's latest state is the fork genesis
    expect(windowSnapshot.isGenesis).to.equal(true);
    expect(windowSnapshot.hash).to.equal(genuineGenesisHash);
    options.mutate?.(payload);

    const stub = h.control(requester).stub;
    if (options.clockAhead) await stub.holdClockOffset(60).request();
    const result = await applyServedSyncPayload(
        h,
        requester,
        responder,
        sourceForkId,
        payload
    ).finally(async () => {
        if (options.clockAhead) await stub.releaseClockOffset().request();
    });
    const stored = await h
        .control(requester)
        .dispute.getGenesisSnapshotStruct(sourceForkId)
        .request();
    return {
        ...result,
        sourceForkId,
        responderBlacklisted: await h
            .control(requester)
            .query.isBlacklisted(responder.address)
            .request(),
        storedGenesisHash:
            stored && StateSnapshot.decode(stored.encodedSnapshot).hash,
        genuineGenesisHash
    };
}

/** One second later on the served genesis-case window snapshot only: same data, other hash. */
export function forgeWindowGenesisTimestamp(payload: SyncPayload): void {
    const snapshot = payload.disputeWindows[0].latestStateSnapshot;
    snapshot.timestamp = BigInt(snapshot.timestamp) + 1n;
}

/**
 * The genesis-case window of `applyGenesisCaseWindowSyncPayload`, served by a
 * byzantine responder with its snapshot one second later to an honest
 * participant over the real sync request; then every reduction is released.
 * Returns the peers and the genuine genesis hash once the sync settled.
 */
export async function syncForgedGenesisCaseWindow(h: MathPeerTestHarness) {
    const { sourceForkId, maliciousPeerIndex } =
        await h.scenario.stageReducibleDisputedFork({
            transitionCount: 0,
            maliciousPeerIndex: "nextWriter"
        });
    const honest = h.peers.filter((_, index) => index !== maliciousPeerIndex);
    const [responder, victim] = honest;
    const genuine = await h
        .control(victim)
        .dispute.getGenesisSnapshotStruct(sourceForkId)
        .request();
    const genuineGenesisHash = StateSnapshot.decode(
        genuine!.encodedSnapshot
    ).hash;
    const payload = await fetchServedSyncPayload(
        h,
        victim,
        responder,
        sourceForkId
    );
    expect(payload.disputeWindows.length).to.equal(1);
    forgeWindowGenesisTimestamp(payload);
    const forgedWindowSnapshot = payload.disputeWindows[0].latestStateSnapshot;
    expect(StateSnapshot.from(forgedWindowSnapshot).hash).to.not.equal(
        genuineGenesisHash
    );
    await serveForgedGenesisAndSettle(
        h,
        victim,
        responder,
        payload,
        sourceForkId,
        forgedWindowSnapshot
    );
    for (const peer of h.peers)
        await h.control(peer).stub.restoreReductionTasks(true).request();
    return {
        sourceForkId,
        victim,
        responder,
        honestPeerIndices: honest.map((peer) => peer.index),
        genuineGenesisHash
    };
}
