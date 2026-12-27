import { SyncVerdict } from "@/rpc/network/services/spectate/syncVerdict";
import { Status } from "@/types";
import { INITIAL_SYNC_RETRY_TASK } from "@test/fixtures/AbortDuringInitialSyncStaging";
import {
    answerStillSyncing,
    changedAt,
    connectWithHeldFirstPass,
    endGracePeriodIn,
    expectOutdatedForkVerdicts,
    expectSpectatorAbortedOnce,
    holdFinalAskAndDeadline,
    waitForFinalAskHeld,
    openSelfRemovalDisputeOn,
    serveDisputedFork,
    stagePendingJoinerOnDisputedFork,
    stageSpectatorAcrossReduction,
    stageSpectatorAfterClearedWindow
} from "@test/fixtures/SpectatorPostDisputeSyncStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

// Once a spectator's initial sync crossed a reduction, only a "still
// syncing" reply is no failure: every participant is asked once, then the
// first that replied so once more, one agreement time after its reply. An
// answer that still serves the replaced fork is ignored for one agreement
// time from the fork change. Any other result without success aborts at once.
describe("Unit: spectator initial sync across a reduction", function () {
    it("every participant answers still syncing in the first pass, then can serve → each is asked once, the first replier once more at least one agreement time after its reply, and the spectator syncs: no abort, no blacklist", async function () {
        const h = TestSession.getHarness();
        const staged = await stageSpectatorAcrossReduction(h);
        const restore = await answerStillSyncing(h, staged.remaining);
        try {
            await h.join.connectSpectator(staged.joiner);
            await waitFor(
                async () =>
                    (await staged.arrivals()).every(
                        (atMs) => atMs.length === 1
                    ),
                h.event.protocolEventTimeoutMs()
            );
        } finally {
            await restore();
        }
        await h.event.waitUntilPeerStatus(staged.joiner.index, Status.SYNCED);
        const arrivals = await staged.arrivals();
        const [first, ...others] = [...arrivals].sort((a, b) => a[0] - b[0]);
        expect(first, "the first replier is asked twice").to.have.length(2);
        expect(first[1] - first[0]).to.be.at.least(staged.agreementMs);
        expect(others.map((atMs) => atMs.length)).to.deep.equal([1, 1]);
        expect(staged.aborts()).to.equal(0);
        expect(await staged.blacklistedByJoiner()).to.deep.equal([
            false,
            false,
            false
        ]);
        await staged.release();
        await TestSession.settleDetached();
    });

    it("every participant keeps answering still syncing → the first replier's second still-syncing answer aborts the spectator; nobody is blacklisted", async function () {
        const h = TestSession.getHarness();
        const staged = await stageSpectatorAcrossReduction(h);
        const restore = await answerStillSyncing(h, staged.remaining);
        try {
            await h.join.connectSpectator(staged.joiner);
            await expectSpectatorAbortedOnce(h, staged);
            expect(
                (await staged.arrivals()).map((atMs) => atMs.length).sort()
            ).to.deep.equal([1, 1, 2]);
        } finally {
            await restore();
            await staged.release();
        }
        await TestSession.settleDetached({
            expectedErrorIncludes: `connectToChannel failed for ${h.channelId}`
        });
    });

    it("the first replier is still syncing at its final ask but disconnected → the spectator aborts at once, no other participant is asked instead", async function () {
        const h = TestSession.getHarness();
        const staged = await stageSpectatorAcrossReduction(h);
        const restore = await answerStillSyncing(h, staged.remaining);
        try {
            await h.join.connectSpectator(staged.joiner);
            await waitFor(
                async () =>
                    (await staged.arrivals()).every(
                        (atMs) => atMs.length === 1
                    ),
                h.event.protocolEventTimeoutMs()
            );
            const arrivals = await staged.arrivals();
            const firstAt = Math.min(...arrivals.map(([atMs]) => atMs));
            const first =
                staged.remaining[
                    arrivals.findIndex(([atMs]) => atMs === firstAt)
                ];
            await h
                .control(first)
                .network.blacklistAndDisconnectPeerByAddress(
                    staged.joiner.address
                )
                .request();
            await expectSpectatorAbortedOnce(h, staged);
            expect(
                (await staged.arrivals()).map((atMs) => atMs.length)
            ).to.deep.equal([1, 1, 1]);
        } finally {
            await restore();
            await staged.release();
        }
        await TestSession.settleDetached({
            expectedErrorIncludes: `connectToChannel failed for ${h.channelId}`
        });
    });

    it("the first participant answers still syncing and the next one serves → the next one is asked at once, not after an agreement time, and the spectator syncs; the first is not asked again", async function () {
        const h = TestSession.getHarness();
        const staged = await stageSpectatorAcrossReduction(h);
        const retry = await h.rpcStub.holdScheduledTasks(
            staged.joiner.index,
            INITIAL_SYNC_RETRY_TASK
        );
        const pass = await connectWithHeldFirstPass(h, staged);
        const restore = await answerStillSyncing(h, [pass.first]);
        for (const peer of pass.others) await pass.answer(peer);
        await pass.answer(pass.first);
        // the retry after an agreement time never runs: the pass alone syncs
        await h.event.waitUntilPeerStatus(staged.joiner.index, Status.SYNCED);
        const arrivals = await staged.arrivals();
        const requestsAt = (peer: (typeof staged.remaining)[number]) =>
            arrivals[staged.remaining.indexOf(peer)].length;
        expect(requestsAt(pass.first)).to.equal(1);
        expect(pass.others.map(requestsAt).sort()).to.deep.equal([0, 1]);
        expect(staged.aborts()).to.equal(0);
        expect(await staged.blacklistedByJoiner()).to.deep.equal([
            false,
            false,
            false
        ]);
        await retry.release(false);
        await restore();
        await staged.release();
        await TestSession.settleDetached();
    });

    it("both connected participants answered still syncing, then a third one connects before the final ask → it is asked at once and the spectator syncs from it", async function () {
        const h = TestSession.getHarness();
        const staged = await stageSpectatorAcrossReduction(h);
        const late = staged.remaining[2];
        const connected = staged.remaining.slice(0, 2);
        for (const [from, to] of [
            [staged.joiner, late],
            [late, staged.joiner]
        ])
            await h
                .control(from)
                .network.blacklistAndDisconnectPeerByAddress(to.address)
                .request();
        const finalAsk = await h.rpcStub.holdScheduledTasks(
            staged.joiner.index,
            INITIAL_SYNC_RETRY_TASK
        );
        const restore = await answerStillSyncing(h, connected);
        try {
            await h.join.connectSpectator(staged.joiner);
            await waitFor(
                async () =>
                    (await staged.arrivals()).filter(
                        (atMs) => atMs.length === 1
                    ).length === 2 && (await finalAsk.heldCount()) === 1,
                h.event.protocolEventTimeoutMs()
            );
            await h.network.restorePairDiscovery(
                late.index,
                staged.joiner.index
            );
            await h.event.waitUntilPeerStatus(
                staged.joiner.index,
                Status.SYNCED
            );
        } finally {
            await restore();
            await finalAsk.release(false);
        }
        expect(
            (await staged.arrivals()).map((atMs) => atMs.length)
        ).to.deep.equal([1, 1, 1]);
        expect(staged.aborts()).to.equal(0);
        await staged.release();
        await TestSession.settleDetached();
    });

    it("the second participant of the first pass disconnects while its answer is awaited → the spectator aborts at once: the third participant is never asked and nobody is blacklisted", async function () {
        const h = TestSession.getHarness();
        const staged = await stageSpectatorAcrossReduction(h);
        const pass = await connectWithHeldFirstPass(h, staged);
        const restore = await answerStillSyncing(h, [pass.first]);
        try {
            await pass.answer(pass.first);
            await waitFor(
                async () => (await pass.asked()).length === 2,
                h.event.protocolEventTimeoutMs()
            );
            const second = (await pass.asked()).find(
                (peer) => peer !== pass.first
            )!;
            await h
                .control(second)
                .network.blacklistAndDisconnectPeerByAddress(
                    staged.joiner.address
                )
                .request();
            await expectSpectatorAbortedOnce(h, staged);
            expect((await pass.asked()).length).to.equal(2);
        } finally {
            for (const peer of pass.others) await pass.answer(peer);
            await restore();
            await staged.release();
        }
        await TestSession.settleDetached({
            expectedErrorIncludes: `connectToChannel failed for ${h.channelId}`
        });
    });

    it("within the grace period the first participant serves the old fork with a chain block ahead of the spectator's head → ignored: the next one is asked at once and the spectator syncs from it; no abort, no blacklist, no strike", async function () {
        const h = TestSession.getHarness();
        const staged = await stageSpectatorAcrossReduction(h);
        const restore = await serveDisputedFork(h, staged, 1_000_000);
        const settles = await h.rpcStub.recordSpectateSync(
            staged.joiner.index,
            { forward: true }
        );
        const verdicts = async () =>
            (await h.rpcStub.spectateSyncSettles(staged.joiner.index)).map(
                ({ result }) => result.verdict
            );
        await endGracePeriodIn(
            h,
            staged.joiner,
            await changedAt(h, staged),
            60
        );
        const pass = await connectWithHeldFirstPass(h, staged);
        await restore(pass.others);
        await pass.answer(pass.first);
        // the spectator waits for its next chain block before it judges
        await waitFor(async () => {
            await h.rpcStub.mineTransferBlock();
            return (await verdicts()).length > 0;
        }, h.event.protocolEventTimeoutMs());
        await h.event.waitUntilPeerStatus(staged.joiner.index, Status.SYNCED);
        // the sync's result is recorded after its install set the status
        await waitFor(
            async () => (await verdicts()).length === 2,
            h.event.protocolEventTimeoutMs()
        );
        expect(await verdicts()).to.deep.equal([
            SyncVerdict.OutdatedFork,
            SyncVerdict.Verified
        ]);
        expect(staged.aborts()).to.equal(0);
        expect(await staged.blacklistedByJoiner()).to.deep.equal([
            false,
            false,
            false
        ]);
        expect(
            await h
                .control(staged.joiner)
                .query.getStrikes(pass.first.address)
                .request()
        ).to.equal(0);
        await settles();
        await restore();
        await staged.release();
        await TestSession.settleDetached();
    });

    it("every participant serves the old fork within the grace period and the latest one after it → each is asked once, one of them again when the grace period ends, and the spectator syncs: no abort, no blacklist", async function () {
        const h = TestSession.getHarness();
        const staged = await stageSpectatorAcrossReduction(h);
        const restore = await serveDisputedFork(h, staged);
        const settles = await h.rpcStub.recordSpectateSync(
            staged.joiner.index,
            { forward: true }
        );
        const synced = () => h.rpcStub.spectateSyncSettles(staged.joiner.index);
        const graceEndMs = await endGracePeriodIn(
            h,
            staged.joiner,
            await changedAt(h, staged),
            10
        );
        await h.join.connectSpectator(staged.joiner);
        await waitFor(
            async () => (await synced()).length === 3,
            h.event.protocolEventTimeoutMs()
        );
        await restore();
        await h.event.waitUntilPeerStatus(staged.joiner.index, Status.SYNCED);
        // the sync's result is recorded after its install set the status
        await waitFor(
            async () => (await synced()).length === 4,
            h.event.protocolEventTimeoutMs()
        );
        const asks = await synced();
        expect(asks.map(({ result }) => result.verdict)).to.deep.equal([
            SyncVerdict.OutdatedFork,
            SyncVerdict.OutdatedFork,
            SyncVerdict.OutdatedFork,
            SyncVerdict.Verified
        ]);
        expect(asks[3].startedAt).to.be.at.least(graceEndMs - 1000);
        const targets = await h.rpcStub.spectateSyncTargetsWait(
            staged.joiner.index,
            4
        );
        expect(new Set(targets.slice(0, 3)).size).to.equal(3);
        // the three asks are due at the same time, in no fixed order
        expect(targets.slice(0, 3)).to.include(targets[3]);
        expect(staged.aborts()).to.equal(0);
        expect(await staged.blacklistedByJoiner()).to.deep.equal([
            false,
            false,
            false
        ]);
        await settles();
        await staged.release();
        await TestSession.settleDetached();
    });

    it("the first participant serves the old fork within the grace period and the others answer still syncing → the pass asks it once more at once, then again when the grace period ends, before the final ask, and the spectator syncs from it: no abort, no blacklist", async function () {
        const h = TestSession.getHarness();
        const staged = await stageSpectatorAcrossReduction(h);
        const restore = await serveDisputedFork(h, staged);
        const settles = await h.rpcStub.recordSpectateSync(
            staged.joiner.index,
            { forward: true }
        );
        const verdicts = async () =>
            (await h.rpcStub.spectateSyncSettles(staged.joiner.index)).map(
                ({ result }) => result.verdict
            );
        await endGracePeriodIn(
            h,
            staged.joiner,
            await changedAt(h, staged),
            10
        );
        const pass = await connectWithHeldFirstPass(h, staged);
        await restore(pass.others);
        const serve = await answerStillSyncing(h, pass.others);
        try {
            await pass.answer(pass.first);
            await waitFor(
                async () => (await verdicts()).length === 4,
                h.event.protocolEventTimeoutMs()
            );
            const [first, second, ...rest] = await verdicts();
            expect([first, second]).to.deep.equal([
                SyncVerdict.OutdatedFork,
                SyncVerdict.ResponderSyncing
            ]);
            expect(rest).to.have.members([
                SyncVerdict.OutdatedFork,
                SyncVerdict.ResponderSyncing
            ]);
            await restore([pass.first]);
            await h.event.waitUntilPeerStatus(
                staged.joiner.index,
                Status.SYNCED
            );
        } finally {
            await serve();
        }
        const targets = await h.rpcStub.spectateSyncTargetsWait(
            staged.joiner.index,
            5
        );
        expect(targets[0]).to.equal(pass.first.address);
        expect(targets.slice(1, 4)).to.have.members(
            staged.remaining.map(({ address }) => address)
        );
        expect(targets.slice(4)).to.deep.equal([pass.first.address]);
        expect(staged.aborts()).to.equal(0);
        expect(await staged.blacklistedByJoiner()).to.deep.equal([
            false,
            false,
            false
        ]);
        await settles();
        await staged.release();
        await TestSession.settleDetached();
    });

    it("the first participant that served the old fork is disconnected when its grace period ends → it is skipped with no abort, another one is asked again and the spectator syncs from it", async function () {
        const h = TestSession.getHarness();
        const staged = await stageSpectatorAcrossReduction(h);
        const restore = await serveDisputedFork(h, staged);
        const settles = await h.rpcStub.recordSpectateSync(
            staged.joiner.index,
            { forward: true }
        );
        await endGracePeriodIn(
            h,
            staged.joiner,
            await changedAt(h, staged),
            10
        );
        await h.join.connectSpectator(staged.joiner);
        await waitFor(
            async () =>
                (await h.rpcStub.spectateSyncSettles(staged.joiner.index))
                    .length === 3,
            h.event.protocolEventTimeoutMs()
        );
        const [first, ...others] = await h.rpcStub.spectateSyncTargetsWait(
            staged.joiner.index,
            3
        );
        await h
            .control(staged.remaining.find(({ address }) => address === first)!)
            .network.blacklistAndDisconnectPeerByAddress(staged.joiner.address)
            .request();
        await restore();
        await h.event.waitUntilPeerStatus(staged.joiner.index, Status.SYNCED);
        // the asks are due at the same time, in no fixed order
        const [, , , ...askedAgain] = await h.rpcStub.spectateSyncTargetsWait(
            staged.joiner.index,
            4
        );
        expect(askedAgain).to.have.length(1);
        expect(others).to.include(askedAgain[0]);
        expect(staged.aborts()).to.equal(0);
        expect(await staged.blacklistedByJoiner()).to.deep.equal([
            false,
            false,
            false
        ]);
        await settles();
        await staged.release();
        await TestSession.settleDetached();
    });

    it("every participant answers still syncing and the sync deadline passes before the first replier's final ask → the spectator aborts once, asks nobody again and blacklists nobody", async function () {
        const h = TestSession.getHarness();
        const staged = await stageSpectatorAcrossReduction(h);
        await staged.allowDeadline();
        const { retry, deadline } = await holdFinalAskAndDeadline(h, staged);
        const restore = await answerStillSyncing(h, staged.remaining);
        try {
            await h.join.connectSpectator(staged.joiner);
            await waitForFinalAskHeld(h, staged, retry);
            expect(await deadline.runHeld()).to.deep.equal({
                ran: 1,
                errors: []
            });
            await expectSpectatorAbortedOnce(h, staged);
            expect(await retry.cancelledCount()).to.equal(1);
            expect(
                (await staged.arrivals()).map((atMs) => atMs.length)
            ).to.deep.equal([1, 1, 1]);
        } finally {
            await restore();
            await retry.release(false);
            await staged.release();
        }
        await TestSession.settleDetached({
            expectedErrorIncludes: `connectToChannel failed for ${h.channelId}`
        });
    });

    it("the first replier's final ask starts before the sync deadline and is answered after it → its result counts: the spectator syncs, no abort, no blacklist", async function () {
        const h = TestSession.getHarness();
        const staged = await stageSpectatorAcrossReduction(h);
        await staged.allowDeadline();
        const { retry, deadline } = await holdFinalAskAndDeadline(h, staged);
        const restore = await answerStillSyncing(h, staged.remaining);
        try {
            await h.join.connectSpectator(staged.joiner);
            await waitForFinalAskHeld(h, staged, retry);
        } finally {
            await restore();
        }
        for (const peer of staged.remaining)
            await h
                .control(peer)
                .stub.holdSpectateResponses(false, true)
                .request();
        const heldCounts = () =>
            Promise.all(
                staged.remaining.map((peer) =>
                    h
                        .control(peer)
                        .stub.getHeldSpectateResponseCount()
                        .request()
                )
            );
        expect(await retry.runHeld()).to.deep.equal({ ran: 1, errors: [] });
        await waitFor(
            async () => (await heldCounts()).some((count) => count > 0),
            h.event.protocolEventTimeoutMs()
        );
        expect(await deadline.runHeld()).to.deep.equal({ ran: 1, errors: [] });
        expect(staged.aborts()).to.equal(0);
        for (const peer of staged.remaining)
            await h.control(peer).stub.releaseSpectateResponses().request();
        await h.event.waitUntilPeerStatus(staged.joiner.index, Status.SYNCED);
        expect(
            (await staged.arrivals()).map((atMs) => atMs.length).sort()
        ).to.deep.equal([1, 1, 2]);
        expect(staged.aborts()).to.equal(0);
        expect(await staged.blacklistedByJoiner()).to.deep.equal([
            false,
            false,
            false
        ]);
        await staged.release();
        await TestSession.settleDetached();
    });

    it("every participant serves the old fork and the grace period ends after the initial sync's deadline → the spectator aborts once at the deadline, each participant asked once and nobody blacklisted", async function () {
        const h = TestSession.getHarness();
        const staged = await stageSpectatorAcrossReduction(h);
        await staged.allowDeadline();
        const restore = await serveDisputedFork(h, staged);
        const settles = await h.rpcStub.recordSpectateSync(
            staged.joiner.index,
            { forward: true }
        );
        const pass = await connectWithHeldFirstPass(h, staged);
        // the deadline is armed; the grace period now outlives it
        await endGracePeriodIn(
            h,
            staged.joiner,
            await changedAt(h, staged),
            60
        );
        try {
            for (const peer of staged.remaining) await pass.answer(peer);
            await expectSpectatorAbortedOnce(h, staged);
            expect(
                (await h.rpcStub.spectateSyncSettles(staged.joiner.index)).map(
                    ({ result }) => result.verdict
                )
            ).to.deep.equal([
                SyncVerdict.OutdatedFork,
                SyncVerdict.OutdatedFork,
                SyncVerdict.OutdatedFork
            ]);
        } finally {
            await settles();
            await restore();
            await staged.release();
        }
        await TestSession.settleDetached({
            expectedErrorIncludes: `connectToChannel failed for ${h.channelId}`
        });
    });

    it("the participants serve the old fork within the grace period and again after it → the first one asked again is blacklisted and the spectator aborts at once without asking another", async function () {
        const h = TestSession.getHarness();
        const staged = await stageSpectatorAcrossReduction(h);
        await endGracePeriodIn(
            h,
            staged.joiner,
            await changedAt(h, staged),
            10
        );
        await expectOutdatedForkVerdicts(h, staged, [
            SyncVerdict.OutdatedFork,
            SyncVerdict.OutdatedFork,
            SyncVerdict.OutdatedFork,
            SyncVerdict.Rejected
        ]);
        await staged.release();
        await TestSession.settleDetached({
            expectedErrorIncludes: `connectToChannel failed for ${h.channelId}`
        });
    });

    it("the first answer after the grace period serves the old fork → its sender is blacklisted and the spectator aborts at once without asking another", async function () {
        const h = TestSession.getHarness();
        const staged = await stageSpectatorAcrossReduction(h);
        await h.event.waitPastAgreementTime(
            staged.joiner.index,
            await changedAt(h, staged)
        );
        await expectOutdatedForkVerdicts(h, staged, [SyncVerdict.Rejected]);
        await staged.release();
        await TestSession.settleDetached({
            expectedErrorIncludes: `connectToChannel failed for ${h.channelId}`
        });
    });

    it("the successor's posted snapshot cleared the old fork's window, and a newer one is posted during the grace period → the grace period of the first answer stays: an old-fork answer after it is blacklisted and the spectator aborts", async function () {
        const h = TestSession.getHarness();
        const staged = await stageSpectatorAfterClearedWindow(h);
        await endGracePeriodIn(h, staged.joiner, staged.postedAt, 15);
        await expectOutdatedForkVerdicts(
            h,
            staged,
            [
                SyncVerdict.OutdatedFork,
                SyncVerdict.OutdatedFork,
                SyncVerdict.OutdatedFork,
                SyncVerdict.Rejected
            ],
            async () => {
                expect(await staged.postAgain()).to.be.greaterThan(
                    staged.postedAt
                );
            }
        );
        await staged.release();
        await TestSession.settleDetached({
            expectedErrorIncludes: `connectToChannel failed for ${h.channelId}`
        });
    });

    it("the reduced fork has an active dispute of its own → the spectator aborts at once on its first answer, which gets no verdict", async function () {
        const h = TestSession.getHarness();
        const staged = await stageSpectatorAcrossReduction(h);
        // the responders serve the reduced fork from before its dispute
        for (const peer of staged.remaining) {
            const served = await h
                .control(peer)
                .spectate.generateSyncPayload(
                    h.channelId,
                    staged.reducedForkId,
                    0
                )
                .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
            await h
                .control(peer)
                .stub.stubSpectatePayload(served!.encodedSyncPayload)
                .request();
        }
        const restoreRecorder = await h.rpcStub.recordSpectateSync(
            staged.joiner.index,
            { forward: true }
        );
        try {
            await openSelfRemovalDisputeOn(h, 2, staged.reducedForkId);
            await h.join.connectSpectator(staged.joiner);
            await expectSpectatorAbortedOnce(h, staged);
            expect(
                (await h.rpcStub.spectateSyncSettles(staged.joiner.index)).map(
                    ({ result }) => result
                )
            ).to.deep.equal([{ verdict: SyncVerdict.Aborted }]);
        } finally {
            await restoreRecorder();
            for (const peer of staged.remaining)
                await h
                    .control(peer)
                    .stub.restoreSpectateStaleProof()
                    .request();
            await staged.release();
        }
        await TestSession.settleDetached({
            expectedErrorIncludes: `connectToChannel failed for ${h.channelId}`
        });
    });

    it("a locally pending participant whose sync meets a window the chain has not reduced yet → the sync abstains once, without waiting or asking again; it stays pending and the responder is not blacklisted", async function () {
        const h = TestSession.getHarness();
        const { joiner, responder, join, releaseJoin } =
            await stagePendingJoinerOnDisputedFork(h);
        const { query } = h.control(joiner);
        try {
            const result = await h.execOnHost(
                joiner,
                (sm, args) =>
                    sm.p2pManager.localRpc.spectateService.requestSync(
                        args.responder,
                        sm.channelId
                    ),
                { responder: responder.address },
                { timeoutMs: h.event.hostExecTimeoutMs() }
            );
            expect(result).to.deep.equal({ verdict: SyncVerdict.Abstained });
            expect(await query.getStatus().request()).to.equal(
                Status.PENDING_PARTICIPANT
            );
            expect(joiner.eventSpies.onAbort?.called ?? false).to.equal(false);
            expect(
                await query.isBlacklisted(responder.address).request()
            ).to.equal(false);
        } finally {
            await releaseJoin();
        }
        await join;
        await TestSession.settleDetached();
    });
});
