// @spec-test-coverage-ignore: re-root verdict staging exercised by explicit ReRootVerdictHandling declarations
import { ReRootVerdict } from "@/stateProof/types";
import type { ForkId } from "@/types/types";
import type { HeldReRootVerdict } from "@test/fixtures/customRpc/harnessControl/services/stub/StubService";
import { moveChainSnapshot } from "@test/fixtures/JoinSnapshotRetryStaging";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import { runtimeIsClosed } from "@test/fixtures/RuntimeRootObservation";
import { storedProofView } from "@test/fixtures/StoredProofStaging";
import { waitFor } from "@test/utils/waitFor";

/**
 * Peer `peerIndex`'s re-roots report `verdict` (the re-root itself still runs), then
 * peers 0..2 post a new chain anchor. With `until: "abort"` returns once
 * `peer` aborted and its runtime closed. With `until: "reRooted"` returns
 * once its stored proof is rooted at the new anchor and one more block of
 * peers 0..2 reached it, so the anchor handling that follows the re-root is
 * done. Returns whether `peer` aborted and, when it did not, its status.
 */
export async function postAnchorWithReRootVerdict(
    h: MathPeerTestHarness,
    peerIndex: number,
    verdict: ReRootVerdict,
    until: "abort" | "reRooted"
) {
    const peer = h.getPeer(peerIndex);
    const isAborted = () => peer.eventSpies.onAbort?.called === true;
    await h.control(peer).stub.stubReRootVerdict(verdict).request();
    try {
        const anchorHash = await moveChainSnapshot(h, { isChainOnly: true });
        if (until === "abort")
            // onAbort fires before the runtime disposes; a request sent in
            // between (the restore below) is cut off by the disposal
            await waitFor(
                async () => isAborted() && runtimeIsClosed(peer.p2pInstance),
                h.event.protocolEventTimeoutMs()
            );
        else {
            await waitFor(
                async () =>
                    (await storedProofView(h, peer.index))?.anchor.hash ===
                    anchorHash,
                h.event.protocolEventTimeoutMs()
            );
            await h.transition.advanceState({
                count: 1,
                waitForPeers: [...new Set([0, 1, 2, peer.index])]
            });
        }
        return {
            isAborted: isAborted(),
            status: isAborted()
                ? null
                : await h.control(peer).query.getStatus().request()
        };
    } finally {
        if (!runtimeIsClosed(peer.p2pInstance))
            await h.control(peer).stub.restoreReRootVerdict().request();
    }
}

/** Until peer `peerIndex`'s held anchor was re-rooted; returns what it had when the anchor arrived. */
async function waitForHeldReRootVerdict(
    h: MathPeerTestHarness,
    peerIndex: number
): Promise<HeldReRootVerdict> {
    const control = h.control(h.getPeer(peerIndex));
    let held: HeldReRootVerdict | null = null;
    await waitFor(async () => {
        held = await control.stub.getHeldReRootVerdict().request();
        return held?.isHeld === true;
    }, h.event.protocolEventTimeoutMs());
    return held!;
}

/**
 * Releases peer `peerIndex`'s held re-root verdict. The verdict is handled in
 * the microtasks of the release, before the peer answers the status read
 * below. Returns whether the peer aborted and, when it did not, its status.
 */
export async function releaseHeldReRootVerdict(
    h: MathPeerTestHarness,
    peerIndex: number
) {
    const peer = h.getPeer(peerIndex);
    await h.control(peer).stub.releaseReRootVerdict().request();
    const status = runtimeIsClosed(peer.p2pInstance)
        ? null
        : await h.control(peer).query.getStatus().request();
    return {
        isAborted: peer.eventSpies.onAbort?.called === true,
        status
    };
}

/**
 * Three participants and a synced spectator. The spectator follows the
 * dispute of an invalid block from chain events only: the block would reach
 * it by gossip, and a spectator drops the feed on it. Returns the observer
 * (a participant that did not write the block).
 */
async function stageSpectatorBeforeDispute(h: MathPeerTestHarness) {
    await h.lifecycle.start(3, 1);
    const participants = [0, 1, 2];
    // no transition is scheduled while the spectator syncs
    const spectatorIndex = (await h.join.addSpectatorWait()).index;
    await h.assert.sync.peersInSyncWait({
        peerIndices: [...participants, spectatorIndex]
    });
    const offenderIndex = (await h.query.getNextPeerToWrite()).index;
    const observerIndex = participants.find(
        (index) => index !== offenderIndex
    )!;
    return {
        forkId: h.activeForkId!,
        spectatorIndex,
        offenderIndex,
        observerIndex
    };
}

/** The offender's invalid block opens a dispute; the observer reduces past `forkId`. */
async function disputeInvalidBlock(
    h: MathPeerTestHarness,
    staged: {
        forkId: ForkId;
        spectatorIndex: number;
        offenderIndex: number;
        observerIndex: number;
    }
): Promise<void> {
    await h.network.blacklistAndDisconnectPeer(staged.spectatorIndex);
    await h.byzantine.submitInvalidStateTransitionBlock(staged.offenderIndex);
    await h.assert.dispute.committedWait({
        peersIndices: [staged.spectatorIndex, staged.observerIndex],
        expectedCount: 1
    });
    await h.assert.sync.forkChangedWait({
        originalForkId: staged.forkId,
        honestPeerIndices: [staged.observerIndex]
    });
}

/**
 * A spectator's re-root of a snapshot of its own fork reports a conflict,
 * held until `releaseHeldReRootVerdict`; meanwhile the spectator follows a
 * dispute's reduction to the next fork. Returns what the spectator had when
 * the anchor arrived.
 */
export async function stageForkChangeDuringSpectatorReRoot(
    h: MathPeerTestHarness
) {
    const staged = await stageSpectatorBeforeDispute(h);
    await h
        .control(h.getPeer(staged.spectatorIndex))
        .stub.holdReRootVerdict(ReRootVerdict.Conflict, "ownFork")
        .request();
    await moveChainSnapshot(h, { isChainOnly: true });
    const held = await waitForHeldReRootVerdict(h, staged.spectatorIndex);
    await disputeInvalidBlock(h, staged);
    await h.assert.sync.forkChangedWait({
        originalForkId: staged.forkId,
        honestPeerIndices: [staged.spectatorIndex]
    });
    return { ...staged, held };
}

/**
 * A spectator's reduction is held while a dispute reduces the participants
 * to the next fork; their fork adoption post reaches the spectator still on
 * the disputed fork, and its re-root reports a conflict, held until
 * `releaseHeldReRootVerdict`. The spectator then reduces to that fork.
 * Returns what the spectator had when the anchor arrived.
 */
export async function stageSpectatorReductionDuringOtherForkReRoot(
    h: MathPeerTestHarness
) {
    const staged = await stageSpectatorBeforeDispute(h);
    const control = h.control(h.getPeer(staged.spectatorIndex));
    await control.stub.stubHoldReductionTasks().request();
    await control.stub.stubHoldReducedCommitEvents().request();
    await control.stub
        .holdReRootVerdict(ReRootVerdict.Conflict, "otherFork")
        .request();
    await disputeInvalidBlock(h, staged);
    const held = await waitForHeldReRootVerdict(h, staged.spectatorIndex);
    await control.stub.restoreReductionTasks(true).request();
    await control.stub.restoreReducedCommitEvents(true).request();
    await h.assert.sync.forkChangedWait({
        originalForkId: staged.forkId,
        honestPeerIndices: [staged.spectatorIndex]
    });
    return { ...staged, held };
}

/**
 * A participant leaves; the re-root of the snapshot that removes it reports
 * a conflict, held until `releaseHeldReRootVerdict`, while the leave ends
 * and the leaver turns SYNCED. Returns the leaver and what it had when the
 * anchor arrived.
 */
export async function stageRemovalDuringReRoot(h: MathPeerTestHarness) {
    return await stageRemoval(h, false);
}

/**
 * As `stageRemovalDuringReRoot`, but the leaver turns SYNCED after the
 * snapshot that removes it arrived and before its re-root: the mirror update
 * of that snapshot waits until the leave ended.
 */
export async function stageRemovalBeforeReRoot(h: MathPeerTestHarness) {
    return await stageRemoval(h, true);
}

async function stageRemoval(
    h: MathPeerTestHarness,
    isRemovedBeforeReRoot: boolean
) {
    await h.lifecycle.start(3, 1);
    const leaverIndex = (await h.query.getNextPeerToWrite()).index;
    const control = h.control(h.getPeer(leaverIndex));
    await control.stub
        .holdReRootVerdict(ReRootVerdict.Conflict, "withoutSigner")
        .request();
    if (isRemovedBeforeReRoot)
        await control.stub.holdRemovalSnapshotUntilSynced().request();
    await h.transition.participantLeaveWait({ leaverIndex });
    const held = await waitForHeldReRootVerdict(h, leaverIndex);
    return { leaverIndex, held };
}
