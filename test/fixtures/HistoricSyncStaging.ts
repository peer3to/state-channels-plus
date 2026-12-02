// @spec-test-coverage-ignore: anchored sync staging exercised by explicit SpectateService declarations
import { StateSnapshot } from "@/models";
import type { P2pRuntimeHostRoot } from "@/rpc/internal/roots/P2pRuntimeHostRoot";
import type { SyncPayload } from "@/types";
import type { ForkId } from "@/types/types";
import { Codec, Type } from "@/utils";
import type { HarnessControlRpc } from "@test/fixtures/customRpc/harnessControl/HarnessControlRpc";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import { chainSnapshot } from "@test/fixtures/MilestoneSyncStaging";
import { suppressTimeoutChecks } from "@test/fixtures/OlderDisputeStaging";
import type { TestPeer } from "@test/harness/core/types";
import { waitFor } from "@test/utils/waitFor";
import type { MathStateMachine } from "@typechain-types";
import type { MessageBlockStruct } from "@typechain-types/contracts/V1/types/DataTypes";
import { expect } from "chai";
import { id } from "ethers";

/**
 * Chain snapshot strictly between the fork genesis and the proven target on
 * the same fork; returns peer 0's payload for the target and the anchor.
 */
export async function stageAnchoredSyncPayload(h: MathPeerTestHarness) {
    await h.lifecycle.start(3, 3);
    return {
        responder: h.getPeer(0),
        requester: h.getPeer(2),
        ...(await postAnchorAndServePayload(h, h.getPeer(0)))
    };
}

/**
 * `responder` posts the current snapshot and the peers advance two finalized
 * blocks past it; returns the anchor and `responder`'s payload for the tip.
 */
export async function postAnchorAndServePayload(
    h: MathPeerTestHarness,
    responder: TestPeer<
        P2pRuntimeHostRoot<HarnessControlRpc>,
        MathStateMachine
    >,
    waitForPeers?: number[]
) {
    const forkId = h.activeForkId!;
    expect(
        await h.transition.postSnapshotWait({
            peerIndex: responder.index,
            forkId: String(forkId)
        })
    ).to.not.equal(undefined);
    await h.transition.advanceState({
        count: 2,
        waitForPeers,
        waitForFinalization: true
    });
    const latestHeight = await h
        .control(responder)
        .query.getLatestBlockHeight(forkId)
        .request();
    const onChainSnapshot = StateSnapshot.from(
        await h.channelManager.getStateSnapshot(h.channelId)
    );
    expect(onChainSnapshot.forkID).to.equal(forkId);
    expect(onChainSnapshot.blockHeight).to.be.greaterThan(0);
    expect(onChainSnapshot.blockHeight).to.be.lessThan(latestHeight!);

    const served = await h
        .control(responder)
        .spectate.generateSyncPayload(h.channelId, forkId, latestHeight!)
        .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
    expect(served).to.not.equal(null);
    const payload = Codec.decode(served!.encodedSyncPayload, Type.SyncPayload);
    return {
        forkId,
        latestHeight: latestHeight!,
        onChainSnapshot,
        payload
    };
}

/**
 * The staged payload is altered by `mutate` and another participant applies
 * it. Returns the requester's verdict and its recorded rejection reasons.
 */
export async function applyAnchoredSyncPayload(
    h: MathPeerTestHarness,
    mutate: (payload: SyncPayload, onChainSnapshot: StateSnapshot) => void
): Promise<{ accepted: boolean; rejections: string[] }> {
    const {
        forkId,
        responder,
        requester,
        latestHeight,
        onChainSnapshot,
        payload
    } = await stageAnchoredSyncPayload(h);
    mutate(payload, onChainSnapshot);
    return applyPinnedSyncPayload(
        h,
        requester,
        responder,
        forkId,
        latestHeight,
        payload
    );
}

/**
 * {@link applyAnchoredSyncPayload} on a fork whose final points consumed a
 * top-up of peer 0: the served inbound run of the fork is not empty.
 * `mutate` alters the served run; returns also the run's length as served.
 */
export async function applyAnchoredSyncPayloadOverTopUp(
    h: MathPeerTestHarness,
    mutate: (run: MessageBlockStruct[]) => MessageBlockStruct[]
): Promise<{
    accepted: boolean;
    rejections: string[];
    servedRunLength: number;
}> {
    const { forkId, latestHeight, payload } =
        await stageAnchoredPayloadOverTopUp(h);
    const servedRunLength = payload.inboundMessageBlocksOfTheLatestFork.length;
    payload.inboundMessageBlocksOfTheLatestFork = mutate(
        payload.inboundMessageBlocksOfTheLatestFork
    );
    return {
        ...(await applyPinnedSyncPayload(
            h,
            h.getPeer(2),
            h.getPeer(0),
            forkId,
            latestHeight,
            payload
        )),
        servedRunLength
    };
}

/**
 * A blind spectator (`stageHopOverTopUpForBlindSpectator`) applies peer 0's
 * payload, whose hop above the spectator's final point consumes a top-up,
 * while it records the state-mutex task held at each of its inbound-run
 * loads (`recordInboundRunLoads`).
 */
export async function applyAnchoredSyncPayloadOverTopUpRecordingRunLoads(
    h: MathPeerTestHarness
): Promise<{
    accepted: boolean;
    rejections: string[];
    mutexTasks: (string | null)[];
}> {
    const { forkId, spectator, responder, latestHeight, payload } =
        await stageHopOverTopUpForBlindSpectator(h);
    const loads = await h.rpcStub.recordInboundRunLoads(spectator.index);
    try {
        const applied = await applyPinnedSyncPayload(
            h,
            spectator,
            responder,
            forkId,
            latestHeight,
            payload
        );
        return { ...applied, mutexTasks: await loads.mutexTasks() };
    } finally {
        await loads.restore();
    }
}

/**
 * Three participants and a synced spectator that then drops every
 * network-delivered block confirmation. Peer 0 posts the anchor, then final
 * points above it consume a top-up of peer 0: the spectator's final point
 * stays at the anchor, and peer 0's payload for its head carries a hop that
 * consumes the top-up's inbound run.
 */
async function stageHopOverTopUpForBlindSpectator(h: MathPeerTestHarness) {
    await h.lifecycle.start(3, 0);
    const participants = [0, 1, 2];
    // created and synced before block 0 so startup cannot spend the next
    // author's timestamp window
    const spectator = h.getPeer((await h.join.addSpectatorWait()).index);
    await h.transition.advanceState({
        count: 3,
        waitForPeers: participants,
        waitForFinalization: true
    });
    await h.assert.sync.peersInSyncWait({
        peerIndices: [...participants, spectator.index]
    });
    await h.rpcStub.dropNetworkConfirmations(spectator.index);
    const forkId = h.activeForkId!;
    const responder = h.getPeer(0);
    expect(
        await h.transition.postSnapshotWait({
            peerIndex: responder.index,
            forkId: String(forkId)
        })
    ).to.not.equal(undefined);
    await h.join.forceInboundJoinWait({
        participant: responder.address,
        observePeerIndices: participants
    });
    // final points above the anchor that consume the top-up
    await h.transition.advanceState({
        count: 2,
        waitForPeers: participants,
        waitForFinalization: true
    });
    const latestHeight = (await h
        .control(responder)
        .query.getLatestBlockHeight(forkId)
        .request())!;
    expect(
        await h.control(spectator).query.getLatestBlockHeight(forkId).request(),
        "premise: the spectator is behind the served head"
    ).to.be.lessThan(latestHeight);
    const served = await h
        .control(responder)
        .spectate.generateSyncPayload(h.channelId, forkId, latestHeight)
        .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
    expect(served).to.not.equal(null);
    return {
        forkId,
        spectator,
        responder,
        latestHeight,
        payload: Codec.decode(served!.encodedSyncPayload, Type.SyncPayload)
    };
}

/** A fork whose final points consumed a top-up of peer 0; peer 0 serves its payload. */
async function stageAnchoredPayloadOverTopUp(h: MathPeerTestHarness) {
    await h.lifecycle.start(3, 3);
    await h.join.forceInboundJoinWait({
        participant: h.getPeer(0).address,
        observePeerIndices: [0, 1, 2]
    });
    // final points that consume the top-up
    await h.transition.advanceState({
        count: 2,
        waitForPeers: [0, 1, 2],
        waitForFinalization: true
    });
    return await postAnchorAndServePayload(h, h.getPeer(0));
}

/** `requester` applies `payload` as `responder`'s answer to a pinned request; returns the verdict and recorded rejection reasons. */
export async function applyPinnedSyncPayload(
    h: MathPeerTestHarness,
    requester: TestPeer<
        P2pRuntimeHostRoot<HarnessControlRpc>,
        MathStateMachine
    >,
    responder: TestPeer<
        P2pRuntimeHostRoot<HarnessControlRpc>,
        MathStateMachine
    >,
    forkId: ForkId,
    blockHeight: number,
    payload: SyncPayload
): Promise<{ accepted: boolean; rejections: string[] }> {
    return applyPinnedSyncResponse(
        h,
        requester,
        responder,
        forkId,
        blockHeight,
        Codec.encode(payload, Type.SyncPayload) as string
    );
}

/** `requester` applies `encodedSyncPayload` as `responder`'s answer to a pinned request; returns the verdict and recorded rejection reasons. */
export async function applyPinnedSyncResponse(
    h: MathPeerTestHarness,
    requester: TestPeer<
        P2pRuntimeHostRoot<HarnessControlRpc>,
        MathStateMachine
    >,
    responder: TestPeer<
        P2pRuntimeHostRoot<HarnessControlRpc>,
        MathStateMachine
    >,
    forkId: ForkId,
    blockHeight: number,
    encodedSyncPayload: string
): Promise<{ accepted: boolean; rejections: string[] }> {
    const stub = h.control(requester).stub;
    await stub.recordSyncRejections().request();
    try {
        const accepted = await h
            .control(requester)
            .spectate.applySyncResponse(
                responder.address,
                forkId,
                blockHeight,
                encodedSyncPayload
            )
            .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
        return {
            accepted,
            rejections: await stub.restoreRecordedSyncRejections().request()
        };
    } finally {
        await stub.restoreRecordedSyncRejections().request();
    }
}

/** A forged outbound block that does not link to the on-chain outbound head. */
export function forgedOutboundBlock(
    payload: SyncPayload
): SyncPayload["outboundMessageBlocksOfTheLatestFork"][number] {
    const latest =
        payload.milestoneSnapshots.at(-1) ?? payload.latestForkGenesisSnapshot;
    return {
        previousBlockHash: id("not the on-chain outbound head"),
        blockHeight:
            BigInt(latest.snapshotData.latestOutboundMessageBlockHeight) + 1n,
        messages: [],
        totalBalance: latest.snapshotData.totalWithdrawals,
        timestamp: 1n
    };
}

/**
 * Four participants, blocks 0..1 final. The next writer leaves: its exit is
 * the fork's first outbound block and its exit snapshot lands as the chain
 * anchor. The next writer after it leaves with its exit post held: its exit
 * is the second outbound block, above the anchor. Then `finalBlocks` more
 * final blocks by the two remaining peers. `heldPost` releases the held post.
 */
export async function stageOutboundAroundAnchor(
    h: MathPeerTestHarness,
    options: { finalBlocks: number }
) {
    // Each exit waits agreementTime and then its snapshot post and chain
    // event before the next writer authors; under load that idles longer
    // than p2pTime + agreementTime, and the late block fails the time check.
    await h.lifecycle.start(4, 2, { timeConfig: { p2pTime: 15 } });
    await suppressTimeoutChecks(h, [0, 1, 2, 3]);
    let remaining = [0, 1, 2, 3];
    const anchoredLeaver = await h.query.getNextPeerToWrite();
    await h.transition.participantLeaveStateTransition({
        leaverIndex: anchoredLeaver.index,
        waitForPeers: remaining
    });
    remaining = remaining.filter((index) => index !== anchoredLeaver.index);
    await waitFor(
        async () =>
            (await chainSnapshot(h)).latestOutboundMessageBlockHeight === 1,
        h.event.protocolEventTimeoutMs()
    );
    const anchor = await chainSnapshot(h);
    const heldLeaver = await h.query.getNextPeerToWrite();
    const heldPost = await h.rpcStub.holdSnapshotPostSend(heldLeaver.index);
    await h.transition.participantLeaveStateTransition({
        leaverIndex: heldLeaver.index,
        waitForPeers: remaining
    });
    remaining = remaining.filter((index) => index !== heldLeaver.index);
    await h.transition.advanceState({
        count: options.finalBlocks,
        waitForPeers: remaining,
        waitForFinalization: true
    });
    await h.assert.sync.peersInSyncWait({ peerIndices: remaining });
    expect(
        (await chainSnapshot(h)).hash,
        "the first exit snapshot stays the chain anchor"
    ).to.equal(anchor.hash);
    return {
        forkId: h.activeForkId!,
        anchor,
        remaining,
        heldLeaver: heldLeaver.index,
        heldPost
    };
}

/**
 * `stageOutboundAroundAnchor`, then the held exit post lands: the chain anchor
 * and the remaining peers' local diamonds move to the second exit's snapshot.
 * Returns the chain block just before that post, where the chain still holds
 * the first exit's anchor.
 */
export async function stageAnchorAdvancedPastFirstExit(
    h: MathPeerTestHarness,
    options: { finalBlocks: number }
) {
    const staged = await stageOutboundAroundAnchor(h, options);
    await staged.heldPost.waitUntilHeld();
    expect(await staged.heldPost.release()).to.equal(null);
    await waitFor(
        async () =>
            (await chainSnapshot(h)).latestOutboundMessageBlockHeight === 2,
        h.event.protocolEventTimeoutMs()
    );
    const posts = await h.channelManager.queryFilter(
        h.channelManager.filters.StateSnapshotUpdated(h.channelId)
    );
    const blockBeforePost = posts.at(-1)!.blockNumber - 1;
    for (const index of staged.remaining)
        await waitFor(
            async () =>
                (await h.execOnHost(
                    h.getPeer(index),
                    async (sm, args) =>
                        Number(
                            (
                                await sm.diamondStateMachine.localDiamondContract.getStateSnapshot(
                                    args.channelId
                                )
                            ).snapshotData.latestOutboundMessageBlockHeight
                        ),
                    { channelId: h.channelId }
                )) === 2,
            h.event.protocolEventTimeoutMs()
        );
    return { ...staged, blockBeforePost };
}

/** The latest outbound block height of `peer`'s local diamond snapshot. */
export async function localDiamondOutboundHeight(
    h: MathPeerTestHarness,
    peer: { index: number }
): Promise<number> {
    return await h.execOnHost(
        h.getPeer(peer.index),
        async (sm, args) =>
            Number(
                (
                    await sm.diamondStateMachine.localDiamondContract.getStateSnapshot(
                        args.channelId
                    )
                ).snapshotData.latestOutboundMessageBlockHeight
            ),
        { channelId: h.channelId }
    );
}
