// @spec-test-coverage-ignore: shared reduction-attempt staging exercised by the mapped ReductionExecutor test declarations
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import type { ForkId } from "@/types/types";
import { INBOUND_GAP_TIME_CONFIG } from "@test/harness/core/testTimeConfig";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

/**
 * Waits out the fork's kill period on the peer, then runs one executor
 * attempt there and reports whether it threw, and the fork and status it
 * left.
 */
export async function tryReduceAfterKillPeriod(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId: ForkId
) {
    // let the kill period lapse - before that the attempt returns at
    // the gate and never reaches the reduce computation
    await waitFor(
        async () =>
            h.execOnHost(
                h.getPeer(peerIndex),
                async (sm, a) => {
                    const { isExpired } =
                        await sm.reductionManager.isKillPeriodExpiredCached(
                            a.forkId
                        );
                    return isExpired;
                },
                { forkId }
            ),
        h.event.protocolEventTimeoutMs()
    );

    // drive the executor directly: ReductionManager.tryReduce returns
    // the shared completion promise, which a deferred attempt leaves
    // pending on purpose
    return await h.execOnHost(
        h.getPeer(peerIndex),
        async (sm, args) => {
            let threw = "";
            try {
                await sm.reductionManager["reductionExecutor"].tryReduce(
                    args.forkId
                );
            } catch (e) {
                threw = e instanceof Error ? e.message : String(e);
            }
            return {
                threw,
                forkIdAfter: String(sm.forkId),
                statusAfter: sm.status
            };
        },
        { forkId },
        {
            timeoutMs: h.event.hostExecTimeoutMs()
        }
    );
}

/** A committed dispute whose reduce input one participant lacks. */
type UnauditedDispute = {
    forkId: ForkId;
    /** a participant that holds the reduce input */
    disputerIndex: number;
    /** the participant without it */
    laggingIndex: number;
};

/**
 * Peer `laggingIndex` lacks what the coming window reduces with, so its audit
 * of the window would fail fatally: the audits are recorded instead of run,
 * its own dispute is suppressed and its reduction entry points are held, so
 * only a hand-driven attempt runs.
 */
async function holdOwnDisputeWork(
    h: MathPeerTestHarness,
    laggingIndex: number
) {
    await h.rpcStub.holdReductionRace(laggingIndex);
    const audits = await h.rpcStub.recordDisputeAudits(laggingIndex);
    await h.dispute.suppressDisputeInitiation([laggingIndex]);
    return audits;
}

/**
 * A committed dispute over an inbound gap: a participant that neither writes
 * the invalid block nor disputes it holds its InboundMessagesProcessed
 * handler, so recovery cannot heal the run either.
 */
export async function stageUnauditedDisputeOverInboundGap(
    h: MathPeerTestHarness
): Promise<UnauditedDispute> {
    await h.setup(3, { timeConfig: INBOUND_GAP_TIME_CONFIG });
    await h.lifecycle.openChannel();
    await h.transition.advanceState({ count: 2, waitForFinalization: true });
    await h.assert.sync.peersInSyncWait();
    const offenderIndex = (await h.query.getNextPeerToWrite()).index;
    const laggingIndex = h.peers
        .map((peer) => peer.index)
        .find((index) => index !== offenderIndex)!;
    await h.rpcStub.holdInboundMessageEvents(laggingIndex);
    const audits = await holdOwnDisputeWork(h, laggingIndex);
    const { forkId, disputerIndex } =
        await h.scenario.stageCommittedDisputeOverInboundGap({ laggingIndex });
    await h.assert.dispute.committedWait({
        peersIndices: [laggingIndex],
        expectedCount: 1
    });
    expect(await audits.auditCount()).to.be.greaterThan(0);
    return { forkId, disputerIndex, laggingIndex };
}

/**
 * A committed dispute whose window reduces to a block one participant never
 * received: it is cut off, the next writer authors that block and the writer
 * after it an invalid one, which opens the dispute.
 */
export async function stageUnauditedDisputeAboveHead(
    h: MathPeerTestHarness
): Promise<UnauditedDispute> {
    await h.lifecycle.start(3, 1, { timeConfig: INBOUND_GAP_TIME_CONFIG });
    const writer = await h.query.getNextPeerToWrite();
    // the turn after the next one is the offender's: the author of the
    // latest block stays out of both
    const { author } = (await h
        .control(writer)
        .query.getLatestBlockInfo(h.activeForkId!)
        .request())!;
    const laggingIndex = h.peers.find((peer) => peer.address === author)!.index;
    await h.rpcStub.suppressTimeoutCheck(laggingIndex);
    const audits = await holdOwnDisputeWork(h, laggingIndex);
    await h.network.blacklistAndDisconnectPeer(laggingIndex);
    const others = h.peers
        .map((peer) => peer.index)
        .filter((index) => index !== laggingIndex);
    await h.transition.advanceState({ count: 1, waitForPeers: others });
    const offender = await h.control(writer).query.getNextToWrite().request();
    const offenderIndex = h.peers.find(
        (peer) => peer.address === offender
    )!.index;
    expect(offenderIndex).to.not.equal(laggingIndex);
    const disputerIndex = writer.index;
    await h.byzantine.submitInvalidStateTransitionBlock(offenderIndex);
    await h.assert.dispute.initiatedAndCommitedWait({
        peersIndices: [disputerIndex],
        expectedCount: 1
    });
    await h.assert.dispute.committedWait({
        peersIndices: [laggingIndex],
        expectedCount: 1
    });
    expect(await audits.auditCount()).to.be.greaterThan(0);
    return { forkId: h.activeForkId!, disputerIndex, laggingIndex };
}
