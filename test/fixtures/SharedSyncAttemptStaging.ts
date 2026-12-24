// @spec-test-coverage-ignore: concurrent and left-fork sync staging exercised by explicit SpectateService declarations
import type { SyncResult } from "@/rpc/network/services/spectate/syncVerdict";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import { stageStaleResponder } from "@test/fixtures/SpectateStaleProofStaging";
import { waitFor } from "@test/utils/waitFor";

type Peer = ReturnType<MathPeerTestHarness["getPeer"]>;

/** Two syncs of the requester toward one responder at once: one below its tip, one at its tip height. */
export type ConcurrentSyncs = {
    results: [SyncResult, SyncResult];
    /** the height each request named at the responder */
    requestedHeights: (number | null)[];
    staleHeight: number;
    tipHeight: number;
    /** the requester's blacklist actions on the responder */
    blacklistCount: number;
    strikes: number;
    isBlacklisted: boolean;
};

/**
 * {@link stageStaleResponder}: participant 0 answers every sync with its
 * valid proof of height 2, below the chain's anchor. Participant 1 asks it
 * at once for height 2 (no verdict: the proof ends below the anchor) and for
 * participant 1's own higher tip. The responder counts its requests and the
 * requester records its blacklist actions.
 */
export async function syncStaleResponderAtStaleAndTipHeight(
    h: MathPeerTestHarness
): Promise<ConcurrentSyncs> {
    const { requester, responder, staleHeight } = await stageStaleResponder(h);
    const responderStub = h.control(responder).stub;
    const requesterStub = h.control(requester).stub;
    const query = h.control(requester).query;
    await responderStub.stubCountSpectateRequests().request();
    await requesterStub.stubRecordBlacklists().request();
    try {
        const { results, tipHeight } = await h.execOnHost(
            requester,
            async (sm, a) => {
                const spectate = sm.p2pManager.localRpc.spectateService;
                const tipHeight =
                    sm.stateProof.getNextBlockHeight(sm.forkId) - 1;
                const results = await Promise.all([
                    spectate.requestSync(
                        a.responder,
                        sm.channelId,
                        sm.forkId,
                        a.staleHeight
                    ),
                    spectate.requestSync(
                        a.responder,
                        sm.channelId,
                        sm.forkId,
                        tipHeight
                    )
                ]);
                return { results, tipHeight };
            },
            { responder: responder.address, staleHeight },
            { timeoutMs: h.event.hostExecTimeoutMs() }
        );
        return {
            results,
            requestedHeights: await responderStub
                .getSpectateRequestedHeights()
                .request(),
            staleHeight,
            tipHeight,
            blacklistCount: (
                await requesterStub.getRecordedBlacklists().request()
            ).filter((address) => address === responder.address).length,
            strikes: await query.getStrikes(responder.address).request(),
            isBlacklisted: await query
                .isBlacklisted(responder.address)
                .request()
        };
    } finally {
        await requesterStub.restoreRecordBlacklists().request();
        await responderStub.restoreCountSpectateRequests().request();
    }
}

/** Which height a sync pinned to a disputed fork names. */
export type LeftForkPinnedHeight = "zero" | "aboveSuccessorTip";

/** What a sync pinned to a disputed fork did once its responder serves the successor. */
export type LeftForkPinnedSync = {
    result: SyncResult;
    // the height the sync named, and the successor's tip at the responder
    pinnedHeight: number;
    successorTipHeight: number;
    isSuccessor: boolean;
    observerForkId: string;
    successor: string;
    isSourceBlacklisted: boolean;
};

/**
 * A disputed fork whose reduction submit is held at peer 0 after it
 * installed the successor (block numbering restarts there). Peer 2 asks
 * peer 0 for the disputed fork at `pinnedHeight`: height 0, or peer 2's
 * tip height on the disputed fork, above the successor's tip.
 */
export async function syncPinnedToLeftFork(
    h: MathPeerTestHarness,
    pinnedHeight: LeftForkPinnedHeight
): Promise<LeftForkPinnedSync> {
    const { sourceForkId } = await h.scenario.stageReducibleDisputedFork();
    const source = h.getPeer(0);
    const observer = h.getPeer(2);
    const submit = await h.rpcStub.holdReductionAttempt(source.index, "submit");
    try {
        await h.control(source).stub.startTryReduce(sourceForkId).request();
        await waitFor(async () => (await submit.entered()) === 1);
        const successor = await h.control(source).query.getForkId().request();
        const successorTipHeight =
            (await h
                .control(source)
                .query.getLatestBlockHeight(successor)
                .request()) ?? 0;
        const height =
            pinnedHeight === "zero"
                ? 0
                : (await h
                      .control(observer)
                      .query.getLatestBlockHeight(sourceForkId)
                      .request())!;
        const result = await h.execOnHost(
            observer,
            async (sm, args) =>
                sm.p2pManager.localRpc.spectateService.requestSync(
                    args.source,
                    sm.channelId,
                    args.forkId,
                    args.height
                ),
            { source: source.address, forkId: sourceForkId, height }
        );
        return {
            result,
            pinnedHeight: height,
            successorTipHeight,
            isSuccessor: successor !== sourceForkId,
            observerForkId: await h
                .control(observer)
                .query.getForkId()
                .request(),
            successor,
            isSourceBlacklisted: await h
                .control(observer)
                .query.isBlacklisted(source.address)
                .request()
        };
    } finally {
        await submit.release();
    }
}
