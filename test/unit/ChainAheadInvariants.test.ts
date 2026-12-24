import { SyncVerdict } from "@/rpc/network/services/spectate/syncVerdict";
import { Status } from "@/types";
import { stageSyncedSpectator } from "@test/fixtures/AnchorAdoptionStaging";
import {
    closeChannelBehindParticipant,
    closingSnapshot,
    deliverAnchorOfReducedFork,
    deliverOpeningEvent,
    deliverSnapshotEvent,
    deliverSnapshotEventToSpectator,
    deliverUpdateOfSupersededFork,
    expectFatal,
    handleSnapshotBeforeOpening,
    ingestBehindAnchor,
    refreshBehindAnchor,
    stageRequesterBelowAnchor,
    syncOpenEnded,
    unknownForkSnapshot
} from "@test/fixtures/ChainAheadStaging";
import { suppressTimeoutChecks } from "@test/fixtures/OlderDisputeStaging";
import { stageObservedPendingJoin } from "@test/fixtures/PendingJoinEligibilityStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";
import { ZeroHash } from "ethers";

// The chain holds a state or a membership this node cannot account for. A
// required signer always knows the state it signed, so a participant or
// pending participant fails fatally; a spectator aborts. No peer is judged.
describe("Unit: chain ahead of the node", function () {
    describe("the chain seats a synced spectator", function () {
        it("a SYNCED spectator's sync finds itself seated by the chain's snapshot → fatal, nothing installed, no abort, no verdict on the responder", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);
            await suppressTimeoutChecks(h, [0, 1, 2]);
            const forkId = h.activeForkId!;
            await h.rpcStub.setPeerStatus(2, Status.SYNCED);

            const outcome = await syncOpenEnded(h, h.getPeer(2), h.getPeer(0));

            expect(outcome).to.deep.include({
                verdict: null,
                status: Status.SYNCED,
                forkId: String(forkId),
                nextHeight: 2,
                isAborted: false,
                rejections: [],
                isResponderBlacklisted: false
            });
            await expectFatal(
                outcome,
                "seats this signer while its status is SYNCED"
            );
        });
    });

    describe("a sync whose proof and requester are both below the chain's anchor", function () {
        it("a participant → fatal, its view unchanged, no verdict on the responder", async function () {
            const h = TestSession.getHarness();
            const { forkId, requester, responder, head } =
                await stageRequesterBelowAnchor(h, "participant");

            const outcome = await syncOpenEnded(h, requester, responder);

            expect(outcome).to.deep.include({
                verdict: null,
                status: Status.PARTICIPATING,
                forkId: String(forkId),
                nextHeight: head + 1,
                isAborted: false,
                rejections: [],
                isResponderBlacklisted: false
            });
            await expectFatal(
                outcome,
                `the chain's anchor at ${head + 1} is ahead of the proof and of this node's state`
            );
        });

        it("a pending participant → fatal, its view unchanged, no verdict on the responder", async function () {
            const h = TestSession.getHarness();
            const { forkId, requester, responder, head } =
                await stageRequesterBelowAnchor(h, "pending participant");

            const outcome = await syncOpenEnded(h, requester, responder);

            expect(outcome).to.deep.include({
                verdict: null,
                status: Status.PENDING_PARTICIPANT,
                forkId: String(forkId),
                nextHeight: head + 1,
                isAborted: false,
                rejections: [],
                isResponderBlacklisted: false
            });
            await expectFatal(
                outcome,
                `the chain's anchor at ${head + 1} is ahead of the proof and of this node's state`
            );
        });
    });

    describe("a snapshot event the node cannot account for", function () {
        it("a participant gets a snapshot of an unknown fork that lists it → fatal, its fork and view unchanged", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);
            const forkId = h.activeForkId!;

            const outcome = await deliverSnapshotEvent(
                h,
                0,
                await unknownForkSnapshot(h, 0)
            );

            expect(outcome).to.deep.include({
                status: Status.PARTICIPATING,
                forkId: String(forkId),
                nextHeight: 2,
                isAborted: false
            });
            await expectFatal(outcome, "unknown snapshot");
        });

        it("a pending participant whose JOIN the chain holds gets a snapshot of an unknown fork → fatal, its fork unchanged", async function () {
            const h = TestSession.getHarness();
            const joiner = await stageObservedPendingJoin(h, 1, async () => {
                await suppressTimeoutChecks(
                    h,
                    h.peers.map((peer) => peer.index)
                );
            });
            const forkId = h.activeForkId!;

            const outcome = await deliverSnapshotEvent(
                h,
                joiner.index,
                await unknownForkSnapshot(h, joiner.index)
            );

            expect(outcome).to.deep.include({
                status: Status.PENDING_PARTICIPANT,
                forkId: String(forkId),
                isAborted: false
            });
            await expectFatal(outcome, "unknown snapshot");
        });

        it("a spectator gets a snapshot of an unknown fork → it aborts, not fatal", async function () {
            const outcome = await deliverSnapshotEventToSpectator(
                TestSession.getHarness(),
                unknownForkSnapshot
            );

            expect(outcome).to.include({ thrown: null, isAborted: true });
            await TestSession.settleDetached();
        });

        it("a spectator gets a closing snapshot it does not hold → it aborts, not fatal", async function () {
            const outcome = await deliverSnapshotEventToSpectator(
                TestSession.getHarness(),
                closingSnapshot
            );

            expect(outcome).to.include({ thrown: null, isAborted: true });
            await TestSession.settleDetached();
        });

        it("a participant gets the event of a closing snapshot it does not hold → its membership ends once, not fatal, not aborted", async function () {
            const h = TestSession.getHarness();
            const { participant, deliverClose } =
                await closeChannelBehindParticipant(h);

            expect(await deliverClose()).to.deep.equal([]);
            await h.event.waitUntilLeftChannel(participant.index);

            expect(
                await h.control(participant).query.getStatus().request()
            ).to.equal(Status.SYNCED);
            expect(
                h.event.getEventCallCount(participant.index, "onLeftChannel")
            ).to.equal(1);
            expect(
                h.event.getEventCallCount(participant.index, "onAbort")
            ).to.equal(0);
            await TestSession.settleDetached();
        });

        it("a participant syncs after the channel closed on chain and before it handles the closing snapshot's event → abstained, its view unchanged, no verdict on the responder", async function () {
            const h = TestSession.getHarness();
            const { forkId, participant, responder } =
                await closeChannelBehindParticipant(h);

            expect(
                await syncOpenEnded(h, participant, responder)
            ).to.deep.equal({
                verdict: SyncVerdict.Abstained,
                thrown: null,
                status: Status.PARTICIPATING,
                forkId: String(forkId),
                nextHeight: 3,
                isAborted: false,
                rejections: [],
                isResponderBlacklisted: false
            });
        });

        it("a participant that reduced its fork gets the delayed event of that fork's anchor while the chain still holds it → ignored: it stays on the successor", async function () {
            const { successorForkId, ...outcome } =
                await deliverAnchorOfReducedFork(TestSession.getHarness());

            expect(outcome).to.deep.equal({
                thrown: null,
                status: Status.PARTICIPATING,
                forkId: successorForkId,
                nextHeight: 1,
                isAborted: false
            });
        });

        it("a participant gets a new snapshot of a fork it left and the chain does not dispute → fatal, it stays on the successor", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            await suppressTimeoutChecks(h, [0, 1, 2]);
            await h.assert.sync.peersInSyncWait({ waitForFinalization: true });

            const outcome = await deliverUpdateOfSupersededFork(h, 2);

            expect(outcome).to.include({
                status: Status.PARTICIPATING,
                forkId: outcome.successorForkId,
                isAborted: false
            });
            await expectFatal(outcome, "unknown snapshot");
        });

        it("a spectator gets a new snapshot of a fork it left and the chain does not dispute → it aborts, not fatal", async function () {
            const h = TestSession.getHarness();
            const { spectatorIndex } = await stageSyncedSpectator(h, {
                isCutOff: false
            });

            const outcome = await deliverUpdateOfSupersededFork(
                h,
                spectatorIndex
            );

            expect(outcome).to.include({ thrown: null, isAborted: true });
            await TestSession.settleDetached();
        });

        it("a spectator's membership refresh for an absent sender finds the chain's snapshot ahead → it aborts at once: no sync request, the block neither queued nor applied", async function () {
            expect(
                await refreshBehindAnchor(TestSession.getHarness())
            ).to.deep.equal({
                isKept: true,
                isAborted: true,
                isQueued: false,
                headMoved: 0,
                syncRequests: 0
            });
        });
    });

    describe("an anchor failure inside block intake", function () {
        it("a participant's membership refresh for an absent sender finds the chain's snapshot ahead → fatal: the block is neither queued nor applied", async function () {
            const message = "is ahead for a participant or pending participant";
            const { thrown, isQueued, headMoved } = await ingestBehindAnchor(
                TestSession.getHarness()
            );
            expect(thrown).to.include(message);
            expect({ isQueued, headMoved }).to.deep.equal({
                isQueued: false,
                headMoved: 0
            });
            await TestSession.settleDetached({
                expectedErrorIncludes: message
            });
        });
    });

    describe("a channel-opened event after a newer snapshot", function () {
        it("an initial participant handles a newer snapshot's event before the opening → the opening is fatal and never installed", async function () {
            const h = TestSession.getHarness();
            const { early, openingErrors } =
                await handleSnapshotBeforeOpening(h);

            expect(early).to.include({ thrown: null, forkId: ZeroHash });
            const message =
                "was published before this initial participant saw the opening";
            expect(openingErrors.join("\n")).to.include(message);
            await TestSession.settleDetached({
                expectedErrorIncludes: message
            });
            expect(
                await h.control(h.getPeer(1)).query.getForkId().request()
            ).to.equal(ZeroHash);
        });

        it("a repeated opening event reaches an initial participant whose final point is above genesis → fatal, its view unchanged", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            await h.assert.sync.peersInSyncWait({ waitForFinalization: true });
            const forkId = h.activeForkId!;

            const outcome = await deliverOpeningEvent(h, 0);

            expect(outcome).to.deep.include({
                status: Status.PARTICIPATING,
                forkId: String(forkId),
                nextHeight: 3
            });
            await expectFatal(outcome, "a repeated opening");
        });

        it("a repeated opening event reaches an initial participant still at genesis → fatal, its view unchanged", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 0);
            const forkId = h.activeForkId!;

            const outcome = await deliverOpeningEvent(h, 0);

            expect(outcome).to.deep.include({
                status: Status.PARTICIPATING,
                forkId: String(forkId),
                nextHeight: 1
            });
            await expectFatal(outcome, "a repeated opening");
        });

        it("the opening event reaches a synced spectator whose final point is above genesis → ignored, its view unchanged", async function () {
            const h = TestSession.getHarness();
            const { spectatorIndex } = await stageSyncedSpectator(h, {
                isCutOff: false
            });
            const forkId = h.activeForkId!;
            const height = await h
                .control(h.getPeer(spectatorIndex))
                .query.getLatestBlockHeight(forkId)
                .request();
            expect(height, "premise - above genesis").to.be.greaterThan(0);

            expect(await deliverOpeningEvent(h, spectatorIndex)).to.deep.equal({
                thrown: null,
                status: Status.SYNCED,
                forkId: String(forkId),
                nextHeight: height! + 1,
                isAborted: false
            });
            await TestSession.settleDetached();
        });
    });
});
