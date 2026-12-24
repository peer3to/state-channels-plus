// @spec-test-coverage-ignore: retained-slash staging exercised by the mapped unit declarations

import type { SyncResult } from "@/rpc/network/services/spectate/syncVerdict";
import { SourceEligibility } from "@/stateManager/membership/MembershipService";
import { Status } from "@/types";
import { FraudProofType, toSolidityFraudProofType } from "@/types/sol-enums";
import type { ForkId } from "@/types/types";
import { Codec } from "@/utils";
import { committedDisputeLogs } from "@test/fixtures/DisputeWindowWorkflowStaging";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import {
    encodePayload,
    latestHeight,
    servedPayload,
    type SyncFromResponderOutcome,
    syncFromServedPayload
} from "@test/fixtures/MilestoneSyncStaging";
import {
    openSelfRemovalDispute,
    reduceWindowOnChain
} from "@test/fixtures/PinnedSyncStaging";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

/**
 * Peer `slashedIndex` sends a conflicting-histories proof without histories:
 * the chain judges it invalid and records the sender's own slash at the
 * current chain time.
 */
export async function recordSelfSlashOnChain(
    h: MathPeerTestHarness,
    slashedIndex: number
): Promise<void> {
    const peer = h.getPeer(slashedIndex);
    h.contextApi.markMaliciousPeer({ maliciousPeerIndex: slashedIndex });
    const tx = await h.channelManager.connect(peer.signer).applyFraudProofs(
        [
            {
                proofType: toSolidityFraudProofType(
                    FraudProofType.ConflictingHistories
                ),
                slashes: [],
                encodedProof: Codec.encode(
                    { historyA: [], historyB: [] },
                    FraudProofType.ConflictingHistories
                )
            }
        ],
        { channelId: h.channelId }
    );
    await tx.wait();
}

/**
 * Three peers, two blocks. Reduction timers are held on every peer and peer
 * 0's timeout checks are off. Peer 1's valid self-removal dispute opens the
 * window; once its kill period is over, peer 2 records its own slash, which
 * is past the reduction cutoff. Peer 0 then reduces on chain; every peer
 * installs the successor through the real reduction completion. Returns the
 * disputed fork and the successor once peer 0 runs on it.
 */
export async function stageSlashRecordedAfterKillPeriod(
    h: MathPeerTestHarness
): Promise<{ forkId: ForkId; successor: ForkId; slashedIndex: number }> {
    const slashedIndex = 2;
    await h.lifecycle.start(3, 0);
    await h.transition.advanceState({ count: 2 });
    await h.assert.sync.peersInSyncWait();
    const forkId = h.activeForkId!;
    for (const peer of h.peers)
        await h.control(peer).stub.stubHoldReductionTasks().request();
    await h.rpcStub.suppressTimeoutCheck(0);
    await openSelfRemovalDispute(h);
    await waitFor(
        async () => (await h.query.killPeriod(forkId)).isExpired,
        h.event.protocolEventTimeoutMs() * 2
    );
    await recordSelfSlashOnChain(h, slashedIndex);
    await reduceWindowOnChain(h, 0, forkId);
    const successor = (await h.query.reducedForkOnChain(forkId)) as ForkId;
    await waitFor(
        async () =>
            (await h.control(h.getPeer(0)).query.getForkId().request()) ===
            successor,
        h.event.protocolEventTimeoutMs()
    );
    return { forkId, successor, slashedIndex };
}

/**
 * The retained-slash staging with a fourth node that reaches the successor
 * only by sync: a participant (`isSpectator` false), whose reduction entry
 * points are held, or a fresh spectator, created after the reduction and not
 * connected yet (a spectator that sees an active dispute aborts). Its
 * retained-slash checks are recorded. Peers 0-2 run as in
 * `stageSlashRecordedAfterKillPeriod`, except that their dispute initiation
 * is suppressed before the late slash, so none of their own installs
 * disputes the successor. Returns once peer 0 runs on the successor.
 */
async function stageSuccessorBehindFourthNode(
    h: MathPeerTestHarness,
    isSpectator: boolean,
    options: {
        /** Runs on the undisputed fork, before the dispute opens. */
        beforeDispute?: (forkId: ForkId) => Promise<void>;
    } = {}
): Promise<{
    forkId: ForkId;
    successor: ForkId;
    slashedIndex: number;
    syncerIndex: number;
}> {
    const slashedIndex = 2;
    const syncerIndex = 3;
    await h.lifecycle.start(isSpectator ? 3 : 4, 0);
    await h.transition.advanceState({ count: 2 });
    await h.assert.sync.peersInSyncWait();
    const forkId = h.activeForkId!;
    for (const peer of h.peers.slice(0, syncerIndex))
        await h.control(peer).stub.stubHoldReductionTasks().request();
    if (!isSpectator) await h.rpcStub.holdReductionRace(syncerIndex);
    await h.rpcStub.suppressTimeoutCheck(0);
    await options.beforeDispute?.(forkId);
    await openSelfRemovalDispute(h);
    await waitFor(
        async () => (await h.query.killPeriod(forkId)).isExpired,
        h.event.protocolEventTimeoutMs() * 2
    );
    for (const peer of h.peers.slice(0, syncerIndex))
        await h.control(peer).stub.stubSuppressDisputeInitiation().request();
    await recordSelfSlashOnChain(h, slashedIndex);
    await reduceWindowOnChain(h, 0, forkId);
    const successor = (await h.query.reducedForkOnChain(forkId)) as ForkId;
    await waitFor(
        async () =>
            (await h.control(h.getPeer(0)).query.getForkId().request()) ===
            successor,
        h.event.protocolEventTimeoutMs()
    );
    if (isSpectator) await h.join.createSpectatorPeer();
    await h
        .control(h.getPeer(syncerIndex))
        .stub.stubRecordRetainedSlashChecks()
        .request();
    return { forkId, successor, slashedIndex, syncerIndex };
}

/**
 * `stageSuccessorBehindFourthNode` with a participant as the fourth node,
 * which syncs the latest state from peer 0 and installs it.
 */
export async function stageSuccessorInstalledBySync(
    h: MathPeerTestHarness
): Promise<{
    forkId: ForkId;
    successor: ForkId;
    slashedIndex: number;
    syncerIndex: number;
    syncResult: SyncResult;
}> {
    const staged = await stageSuccessorBehindFourthNode(h, false);
    const syncResult = await h.execOnHost(
        h.getPeer(staged.syncerIndex),
        async (sm, args) =>
            sm.p2pManager.localRpc.spectateService.requestSync(
                args.source,
                sm.channelId
            ),
        { source: h.getPeer(0).address }
    );
    return { ...staged, syncResult };
}

/**
 * `stageSuccessorBehindFourthNode` with a fresh spectator as the fourth
 * node, whose initial sync installs the successor.
 */
export async function stageSuccessorInstalledByFreshSpectator(
    h: MathPeerTestHarness
): Promise<{
    successor: ForkId;
    slashedIndex: number;
    syncerIndex: number;
}> {
    const staged = await stageSuccessorBehindFourthNode(h, true);
    const spectator = h.getPeer(staged.syncerIndex);
    await h.join.connectSpectator(spectator);
    await h.event.waitUntilPeerStatus(spectator.index, Status.SYNCED);
    return staged;
}

/**
 * `stageSuccessorBehindFourthNode` with a participant as the fourth node.
 * Peer 0 records its payload of the successor; the fourth node then stops
 * following chain events and peer 0 opens a valid self-removal dispute of
 * the successor, so the successor is no longer the latest fork (the chain
 * holds a dispute of it) and the fourth node never saw that dispute. The
 * fourth node then asks for the successor, pinned to it, and gets peer 0's
 * recorded payload. Returns the sync's outcome.
 */
export async function stageDisputedForkServedToSync(
    h: MathPeerTestHarness
): Promise<{
    forkId: ForkId;
    successor: ForkId;
    syncerIndex: number;
    synced: SyncFromResponderOutcome;
}> {
    const staged = await stageSuccessorBehindFourthNode(h, false);
    const { successor, syncerIndex } = staged;
    const source = h.getPeer(0);
    const syncer = h.getPeer(syncerIndex);
    const height = await latestHeight(h, source, successor);
    const served = encodePayload(await servedPayload(h, source, successor));
    await h.control(syncer).validation.clearChannelListener().request();
    await h.control(source).dispute.setForceExit(true).request();
    await h.tamper.postTamperedDispute(source.index, () => {}, {
        forkId: successor,
        markMalicious: false
    });
    const synced = await syncFromServedPayload(
        h,
        syncer,
        source,
        served,
        successor,
        height
    );
    return { forkId: staged.forkId, successor, syncerIndex, synced };
}

/**
 * `stageSuccessorBehindFourthNode` with a participant as the fourth node.
 * Peer 0's payload of the older fork is recorded before the dispute; once
 * peer 0 runs on the successor, the fourth node syncs the older fork, which
 * it is still on, from that payload. Returns the sync's outcome.
 */
export async function stageOlderForkServedToSync(
    h: MathPeerTestHarness
): Promise<{
    forkId: ForkId;
    successor: ForkId;
    slashedIndex: number;
    syncerIndex: number;
    synced: SyncFromResponderOutcome;
}> {
    let served: string | undefined;
    const staged = await stageSuccessorBehindFourthNode(h, false, {
        beforeDispute: async (forkId) => {
            served = encodePayload(
                await servedPayload(h, h.getPeer(0), forkId)
            );
        }
    });
    const syncer = h.getPeer(staged.syncerIndex);
    const synced = await syncFromServedPayload(
        h,
        syncer,
        h.getPeer(0),
        served!,
        staged.forkId,
        await latestHeight(h, syncer, staged.forkId)
    );
    return { ...staged, synced };
}

/**
 * The retained-slash staging through a threshold-final installation. Four
 * peers, four blocks; peer 3 double-signs and peer 0 uploads the
 * threshold-final dispute, whose event peer 0 holds with its reduction
 * entry points, so it stays on the disputed fork. Every peer's own dispute
 * initiation is suppressed (the honest ones by submitFinalDispute). Peer
 * 2 then records its own slash, after the final upload's cutoff, so the
 * successor keeps it. Peer 0's dispute initiation is restored and its held
 * final event replayed: it installs the successor through the
 * threshold-final completion, as peers 1 and 2 do through theirs. Returns
 * the final upload's block timestamp.
 */
export async function stageSlashRetainedThroughThresholdFinal(
    h: MathPeerTestHarness
): Promise<{
    forkId: ForkId;
    successor: ForkId;
    slashedIndex: number;
    finalUploadTimestamp: number;
}> {
    const finalAuthorIndex = 0;
    const slashedIndex = 2;
    await h.lifecycle.start(4, 0);
    // every peer authors a block: the double signer re-signs its own
    await h.transition.advanceState({ count: 4 });
    await h.assert.sync.peersInSyncWait();
    const forkId = h.activeForkId!;
    const author = h.control(h.getPeer(finalAuthorIndex)).stub;
    // only the held final event installs the successor on the author: its
    // reduction entry points stay held
    await h.rpcStub.holdReductionRace(finalAuthorIndex);
    await author.stubHoldFinalDisputeCommittedEvents().request();
    const submitted = await h.dispute.submitFinalDispute({
        maliciousPeerIndex: 3,
        finalAuthorPeerIndex: finalAuthorIndex
    });
    const successor = submitted.finalResolution.forkId;
    await waitFor(
        async () =>
            (await author.getHeldFinalDisputeCommittedCount().request()) === 1,
        h.event.protocolEventTimeoutMs()
    );
    // the double signer, cut from the successor, still runs: it would
    // dispute the successor on the slash event
    await h
        .control(h.getPeer(3))
        .stub.stubSuppressDisputeInitiation()
        .request();
    // the author installs right after the slash: a late install would also
    // find the successor's first writer timed out
    await recordSelfSlashOnChain(h, slashedIndex);
    await author.restoreDisputeInitiation().request();
    await author.restoreFinalDisputeCommittedEvents(true).request();
    await waitFor(
        async () =>
            (
                await Promise.all(
                    [finalAuthorIndex, 1, slashedIndex].map((index) =>
                        h.control(h.getPeer(index)).query.getForkId().request()
                    )
                )
            ).every((id) => id === successor),
        h.event.protocolEventTimeoutMs()
    );
    const finalLog = (await committedDisputeLogs(h)).find(
        (log) => log.forkId === forkId
    )!;
    const finalBlock = await h.provider.getBlock(finalLog.blockNumber);
    return {
        forkId,
        successor,
        slashedIndex,
        finalUploadTimestamp: finalBlock!.timestamp
    };
}

/**
 * Peer 2 records its own slash on an undisputed fork, and a snapshot that was
 * final before is posted: it still seats peer 2, so the chain clears the
 * channel's storage and keeps the record. Peer 0, which handled the slash,
 * still counts it as handled and its participant as slashed, and a repeated
 * recovery needs no chain log. Every peer's timeout checks and disputes are
 * off, so nothing disputes the fork before the post.
 */
export async function assertKeptSlashSurvivesStorageClearing(
    h: MathPeerTestHarness
): Promise<void> {
    const slashedIndex = 2;
    await h.lifecycle.start(3, 0);
    await h.transition.advanceState({ count: 3, waitForFinalization: true });
    for (const { index } of h.peers) {
        await h.rpcStub.suppressTimeoutCheck(index);
        await h.dispute.suppressDisputeInitiation([index]);
    }
    const observer = h.getPeer(0);
    const slashed = h.getPeer(slashedIndex).address;
    const { query, stub } = h.control(observer);
    await recordSelfSlashOnChain(h, slashedIndex);
    await waitFor(
        async () => observer.eventSpies.onChainSlashed?.called === true,
        h.event.protocolEventTimeoutMs()
    );
    await h.transition.postSnapshot({ peerIndex: observer.index });
    await waitFor(
        async () =>
            observer.eventSpies.onChannelStorageCleared?.called === true,
        h.event.protocolEventTimeoutMs()
    );
    // premise - the chain kept the record through the clearing
    expect(await h.query.onChainSlashedParticipants()).to.deep.equal([slashed]);

    expect(await query.getSourceEligibility(slashed).request()).to.equal(
        SourceEligibility.SLASHED
    );
    await stub.stubCountChainLogQueries().request();
    try {
        const isChanged = await h.execOnHost(observer, (sm) =>
            sm.eventSyncService.recoverOnChainSlashes(sm.channelId)
        );
        expect(isChanged).to.equal(false);
        expect(await stub.getChainLogQueryCount().request()).to.equal(0);
    } finally {
        await stub.restoreChainLogQueries().request();
    }
}
