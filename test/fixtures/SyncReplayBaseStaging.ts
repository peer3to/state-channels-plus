// @spec-test-coverage-ignore: sync replay-base staging exercised by explicit unit declarations
import { SyncVerdict } from "@/rpc/network/services/spectate/syncVerdict";
import { Status } from "@/types";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import {
    latestHeight,
    nextWriters,
    waitForMutualConnection
} from "@test/fixtures/MilestoneSyncStaging";
import {
    assertServedPastBound,
    lowerMilestoneBoundAfterAdmission
} from "@test/fixtures/StateProofModuleStaging";
import { expect } from "chai";

/**
 * Three participants and a synced spectator. The spectator is cut off, the
 * participants author `finalBlocksWhileCutOff` final blocks, then two blocks
 * the third writer neither sees nor signs (an unfinalized tail). The spectator
 * is reconnected to the first tail writer, the responder. Its latest height
 * is the served proof's final point (0 final blocks while cut off) or one
 * below it (1 final block). With `withUnrelatedPeer`, a second spectator
 * (no participant, never pending) follows the channel too and is connected
 * to the first one. With `withChainAnchor`, peer 0 posts the fork's
 * snapshot after the first two final blocks, before the cut: the chain's
 * anchor on the active fork is past genesis; the spectator misses the
 * post's live snapshot event, so its proof does not start at that anchor
 * until a chain read adopts it.
 */
export async function stageSpectatorBehindUnfinalizedTail(
    h: MathPeerTestHarness,
    options: {
        finalBlocksWhileCutOff: 0 | 1;
        withUnrelatedPeer?: boolean;
        withChainAnchor?: boolean;
    }
) {
    // a slow chain fallback keeps the participants from disputing the
    // silent writer inside the test
    await h.lifecycle.start(3, 0, {
        timeConfig: { chainFallbackTime: 60 }
    });
    const participants = [0, 1, 2];
    // Create and sync the spectator before block 0 so startup cannot spend
    // the next author's timestamp window.
    const spectator = h.getPeer((await h.join.addSpectatorWait()).index);
    const unrelated = options.withUnrelatedPeer
        ? h.getPeer((await h.join.addSpectatorWait()).index)
        : undefined;
    await h.transition.advanceState({
        count: 2,
        waitForPeers: participants,
        waitForFinalization: true
    });
    await h.assert.sync.peersInSyncWait({
        peerIndices: [
            ...participants,
            spectator.index,
            ...(unrelated ? [unrelated.index] : [])
        ]
    });
    const forkId = h.activeForkId!;
    // the post's wait must not let a participant timeout dispute the fork
    const suppressTimeouts = async () => {
        for (const index of participants)
            await h.rpcStub.suppressTimeoutCheck(index);
    };
    if (options.withChainAnchor) {
        await suppressTimeouts();
        // the spectator misses the post's live snapshot event: the anchor
        // reaches it only through a later chain read
        await h
            .control(spectator)
            .stub.stubHoldSnapshotUpdatedEvents()
            .request();
        expect(
            await h
                .control(h.getPeer(0))
                .transition.postStateSnapshot(forkId)
                .request({ timeoutMs: h.event.protocolEventTimeoutMs() }),
            "premise - peer 0 posts the fork's snapshot"
        ).to.not.equal(null);
        await h.event.waitForSnapshotLogHandled([
            ...participants,
            ...(unrelated ? [unrelated.index] : [])
        ]);
        // the held event is dropped, not replayed
        await h
            .control(spectator)
            .stub.restoreSnapshotUpdatedEvents(false)
            .request();
    }

    await h.network.blacklistAndDisconnectPeer(spectator.index);
    if (options.finalBlocksWhileCutOff > 0)
        await h.transition.advanceState({
            count: options.finalBlocksWhileCutOff,
            waitForPeers: participants,
            waitForFinalization: true
        });
    const [first, second, silent] = await nextWriters(h, 0, 3);
    if (!options.withChainAnchor) await suppressTimeouts();
    await h.rpcStub.dropNetworkConfirmations(silent);
    // nobody posts the unfinalized tail on chain: the spectator would apply
    // a posted block before its sync
    for (const index of participants)
        await h
            .control(h.getPeer(index))
            .stub.stubSuppressMaybePostBlockOnChain()
            .request();
    await h.transition.advanceState({
        count: 2,
        waitForPeers: [first, second],
        waitForFinalization: false
    });
    const responder = h.getPeer(first);
    const tip = await latestHeight(h, responder, forkId);

    await h.network.reconnectPeers([spectator.index]);
    if (unrelated) await waitForMutualConnection(h, spectator, unrelated);
    return { forkId, spectator, responder, tip, unrelated };
}

/**
 * A synced spectator one height below the served base syncs from the honest
 * responder. After the proof's admission its milestone block bound is
 * lowered to 2 (the base and one tail block). The whole tail passes the dry
 * run, but the merge takes it only up to the bound: the base and its child,
 * without the tip. The spectator, which does not dispute, aborts after the
 * merge, with no verdict on the responder: the view at its abort event is
 * the taken progress (`stub.recordAbortViews`). Its disposal is held after
 * the cut, so the sync's own host call still reads the view.
 */
export async function assertSpectatorSyncPastBoundAborts(
    h: MathPeerTestHarness
): Promise<void> {
    const { forkId, spectator, responder, tip } =
        await stageSpectatorBehindUnfinalizedTail(h, {
            finalBlocksWhileCutOff: 1
        });
    const baseHeight = await assertServedPastBound(
        h,
        spectator,
        responder,
        forkId,
        tip
    );
    const control = h.control(spectator);
    const releaseDisposal = await h.rpcStub.holdRuntimeDisposal(
        spectator.index
    );
    await control.stub.recordAbortViews(forkId).request();
    await lowerMilestoneBoundAfterAdmission(h, spectator.index, 2);
    try {
        const observed = await control.stub
            .observeSync(responder.address, forkId, tip)
            .request({ timeoutMs: h.event.protocolEventTimeoutMs() });

        expect(
            observed.replay.map(({ isAccepted }) => isAccepted),
            "premise - the dry run takes the base's child and the tip"
        ).to.deep.equal([true, true]);
        expect(observed.result).to.deep.equal({ verdict: SyncVerdict.Aborted });
        expect(observed.rejections).to.deep.equal([]);
        expect(observed.blacklisted).to.equal(false);
        expect(observed.before.status).to.equal(Status.SYNCED);
        await h.event.waitForPeers("onAbort", [spectator.index], 1);
        const views = await control.stub.getAbortViews().request();
        expect(views, "one abort").to.have.lengthOf(1);
        expect(
            views[0].latestHeight,
            "at its abort event the spectator holds the progress up to the bound"
        ).to.equal(baseHeight + 1);
        expect(views[0].finalized?.height).to.equal(baseHeight);
    } finally {
        await control.stub.restoreAbortViewRecording().request();
        await releaseDisposal();
    }
}
