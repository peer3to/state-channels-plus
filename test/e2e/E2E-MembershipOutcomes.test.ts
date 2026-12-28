import { Status } from "@/types";
import { Codec, Type } from "@/utils";
import * as factory from "@test/factory";
import {
    type DrainedBalance,
    drainNativeBalance
} from "@test/fixtures/BotConnectionFixesStaging";
import {
    holdReductions,
    releaseReductions
} from "@test/fixtures/DisputeWindowWorkflowStaging";
import {
    readTrackedJoin,
    waitForJoinChecks
} from "@test/fixtures/ForceJoinCountingStaging";
import { postSelfRemovalDispute } from "@test/fixtures/MilestoneProofStartStaging";
import { recordLogs } from "@test/fixtures/RefusedSubmissionStaging";
import {
    assertExitForcedByDispute,
    assertExitPostedOnceFinal,
    checkJoinMissedOn,
    LEAVE_WATCHDOG_TASK,
    stageJoinNearBound,
    stageLeaverDroppedByTail,
    stageOmittedJoin,
    syncJoinerPastBound
} from "@test/fixtures/SyncMembershipStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

/**
 * The outcome of a join or a leave does not depend on how its blocks arrive:
 * a sync and live gossip force an omitted join in, seat an included one, and
 * end a leave by its posted exit or by its self-removal dispute.
 */
describe("E2E: membership outcomes of synced and live blocks", function () {
    it("a sync takes a pending joiner past its block bound with no block that seats it → one force-join dispute, and the reduction seats it", async function () {
        const h = TestSession.getHarness();
        const { forkId, joiner, uploads, includeAgain, ...run } =
            await syncJoinerPastBound(h, { isSeated: false });
        // premise: no block reached the joiner before the sync
        expect(run.before.tip).to.equal(run.joinerTip);
        expect(run.before.join).to.not.have.property("latestCountedHeight");
        expect(run.before.uploads).to.equal(0);
        expect(run.tip).to.be.greaterThan(run.boundHeight);
        expect(run.sync).to.include({ synced: true, latestHeight: run.tip });

        await waitFor(
            async () => (await uploads.submissions()).length > 0,
            h.event.protocolEventTimeoutMs()
        );
        await includeAgain();
        await h.dispute.resolveDisputeWait({ forkId });

        const [submission, ...rest] = await uploads.submissions();
        expect(rest).to.deep.equal([]);
        expect(submission.waited).to.equal(true);
        expect(
            Codec.decode(submission.encodedDispute, Type.Dispute).input.disputer
        ).to.equal(joiner.address);
        expect(await h.control(joiner).query.getStatus().request()).to.equal(
            Status.PARTICIPATING
        );
        expect(
            await h.control(joiner).query.getParticipants().request()
        ).to.include(joiner.address);
        expect(await readTrackedJoin(h, joiner)).to.equal(null);
    });

    it("the last block of a sync past the block bound seats the pending joiner → no force-join dispute, and the joiner authors its turn on the same fork", async function () {
        const h = TestSession.getHarness();
        const { forkId, joiner, uploads, ...run } = await syncJoinerPastBound(
            h,
            { isSeated: true }
        );
        expect(run.before.tip).to.equal(run.joinerTip);
        expect(run.tip).to.be.greaterThan(run.boundHeight);
        expect(run.sync).to.include({ synced: true, latestHeight: run.tip });

        expect(await h.control(joiner).query.getStatus().request()).to.equal(
            Status.PARTICIPATING
        );
        expect(await readTrackedJoin(h, joiner)).to.equal(null);
        await waitForJoinChecks(h, joiner);
        await h.transition.advanceState({ count: h.peers.length });
        expect(await h.peerForkIds()).to.deep.equal(h.peers.map(() => forkId));
        expect(await uploads.submissions()).to.deep.equal([]);
        h.assert.dispute.noDisputes();
    });

    it("a live block seats the pending joiner one block below its block bound → no force-join dispute once the blocks pass the bound", async function () {
        const h = TestSession.getHarness();
        const { forkId, joiner, uploads, includeAgain } =
            await stageJoinNearBound(h, { blocksBelowBound: 1 });
        expect(await uploads.submissions()).to.deep.equal([]);

        await includeAgain();
        await h.transition.advanceState({ count: h.peers.length });

        expect(await h.control(joiner).query.getStatus().request()).to.equal(
            Status.PARTICIPATING
        );
        expect(await readTrackedJoin(h, joiner)).to.equal(null);
        await waitForJoinChecks(h, joiner);
        expect(await h.peerForkIds()).to.deep.equal(h.peers.map(() => forkId));
        expect(await uploads.submissions()).to.deep.equal([]);
        h.assert.dispute.noDisputes();
    });

    it("a sync ends with a tail that drops the leaver and is not final → nothing is posted; the sync that makes it final posts the exit once, and the leave ends with no dispute", async function () {
        await assertExitPostedOnceFinal(TestSession.getHarness(), "sync");
    });

    it("a live tail drops the leaver and is not final → nothing is posted; the signatures that make it final post the exit once, and the leave ends with no dispute", async function () {
        await assertExitPostedOnceFinal(TestSession.getHarness(), "live");
    });

    it("a sync ends with a tail that drops the leaver, and the chain does not remove it → its watchdog's self-removal dispute lands and the reduction removes it", async function () {
        await assertExitForcedByDispute(TestSession.getHarness(), "sync");
    });

    it("a live tail drops the leaver, and the chain does not remove it → its watchdog's self-removal dispute lands and the reduction removes it", async function () {
        await assertExitForcedByDispute(TestSession.getHarness(), "live");
    });

    it("a leaver syncs the block above its exit while its leave runs → the leave watchdog armed before the sync stays armed: not cancelled, not started again", async function () {
        const h = TestSession.getHarness();
        const { leaver, restore } = await stageLeaverDroppedByTail(h, "sync");
        try {
            const { stub } = h.control(leaver);
            expect(
                await stub
                    .getHeldScheduledTaskCount(LEAVE_WATCHDOG_TASK)
                    .request()
            ).to.equal(1);
            expect(
                await stub
                    .getCancelledHeldScheduledTaskCount(LEAVE_WATCHDOG_TASK)
                    .request()
            ).to.equal(0);
        } finally {
            await restore();
        }
    });

    it("the force-join dispute is in flight → the join is not marked as disputed; it is once the chain accepted the dispute", async function () {
        const h = TestSession.getHarness();
        const { joiner, uploads } = await stageJoinNearBound(h, {
            blocksBelowBound: 0,
            holdUpload: true
        });
        await uploads.waitUntilHeld();
        expect(await readTrackedJoin(h, joiner)).to.include({
            isDisputeStarted: false
        });

        await holdReductions(h);
        await uploads.release();
        await waitForJoinChecks(h, joiner);
        expect((await uploads.submissions())[0].waited).to.equal(true);
        expect(await readTrackedJoin(h, joiner)).to.include({
            isDisputeStarted: true
        });
    });

    // FIND-CALLDATA-1-SZ02TK: the node refuses a force-join dispute it will not admit
    it("the force-join dispute is refused at submission, the joiner unable to pay its fee → not fatal, and the join neither counts as disputed nor as missed while it is sent again on the next block; once the joiner can pay, it lands and the join is marked as disputed", async function () {
        const h = TestSession.getHarness();
        const { joiner, uploads } = await stageJoinNearBound(h, {
            blocksBelowBound: 0,
            holdUpload: true
        });
        const logs = await recordLogs(h, joiner, ["disputeManager"]);
        const REFUSED =
            "dispute: the node refused the transaction at submission";
        let drained: DrainedBalance | undefined;
        try {
            await uploads.waitUntilHeld();
            drained = await drainNativeBalance(h, joiner);
            await holdReductions(h);
            await uploads.release();
            await waitFor(
                async () => (await logs.count(REFUSED)) >= 2,
                h.event.protocolEventTimeoutMs()
            );
            const pending = await readTrackedJoin(h, joiner);
            expect(pending).to.include({ isDisputeStarted: false });
            expect(pending?.missedForkId).to.equal(undefined);
            expect(TestSession.getFirstDetachedError()).to.equal(undefined);

            await drained.refund();
            await waitForJoinChecks(h, joiner);
            await waitFor(
                async () =>
                    (await readTrackedJoin(h, joiner))?.isDisputeStarted ===
                    true,
                h.event.protocolEventTimeoutMs()
            );
            expect((await readTrackedJoin(h, joiner))?.missedForkId).to.equal(
                undefined
            );
            // no detached error: settleDetached throws on one
            await TestSession.settleDetached();
        } finally {
            await drained?.refund();
            await logs.restore();
        }
    });

    it("the chain refuses the force-join dispute with an error no rule covers → fatal, and the join is not marked as disputed", async function () {
        const h = TestSession.getHarness();
        const { joiner, uploads } = await stageJoinNearBound(h, {
            blocksBelowBound: 0,
            refuseUpload: "unhandledCustomError"
        });
        await waitFor(
            () => TestSession.getFirstDetachedError() !== undefined,
            h.event.protocolEventTimeoutMs()
        );
        const submissions = await uploads.submissions();
        expect(submissions.map(({ revert }) => revert?.name)).to.deep.equal([
            "ErrorDisputerNotMsgSender"
        ]);
        expect(await readTrackedJoin(h, joiner)).to.include({
            isDisputeStarted: false
        });
        await TestSession.settleDetached({
            expectedErrorIncludes: "ErrorDisputerNotMsgSender"
        });
    });

    it("the evidence period closes while the force-join dispute is in flight → not fatal and not marked as disputed; the successor fork seats the joiner, and the join is not forced again", async function () {
        const h = TestSession.getHarness();
        const { forkId, joiner, uploads } = await stageJoinNearBound(h, {
            blocksBelowBound: 0,
            holdUpload: true
        });
        await uploads.waitUntilHeld();
        await holdReductions(h);
        // the window opens after the joiner's precheck found none
        await postSelfRemovalDispute(h, 0, () => {}, { malicious: false });
        const { evidenceTime } = await h.execOnHost(
            joiner,
            (sm) => sm.timeConfig
        );
        await h.event.waitUntilTimestamp(
            Number(
                await h.channelManager.getDisputeWindowCreationTimestamp(
                    h.channelId,
                    forkId
                )
            ) +
                evidenceTime +
                1
        );
        await uploads.release();
        await waitFor(
            async () =>
                (await readTrackedJoin(h, joiner))?.missedForkId === forkId,
            h.event.protocolEventTimeoutMs()
        );
        expect(await readTrackedJoin(h, joiner)).to.include({
            isDisputeStarted: false
        });

        await releaseReductions(h);
        const { newForkId } = await h.dispute.resolveDisputeWait({
            forkId,
            honestPeerIndices: [1, 2, joiner.index]
        });
        expect(newForkId).to.not.equal(forkId);
        await waitForJoinChecks(h, joiner);
        expect(await h.control(joiner).query.getStatus().request()).to.equal(
            Status.PARTICIPATING
        );
        expect(await readTrackedJoin(h, joiner)).to.equal(null);
        expect(
            (await uploads.submissions()).map(({ revert }) => revert?.name)
        ).to.deep.equal(["RaceConditionDisputeEvidencePeriodExpired"]);
    });

    it("a join whose force-join dispute missed the evidence period of a left fork is still pending on the active fork → it is forced there at once, with no block bound or deadline; on the missed fork itself nothing is sent", async function () {
        const h = TestSession.getHarness();
        const { forkId, joiner, uploads } = await stageOmittedJoin(h);
        expect(await checkJoinMissedOn(h, joiner, forkId)).to.equal(false);
        expect(await uploads.submissions()).to.deep.equal([]);

        await holdReductions(h);
        expect(await checkJoinMissedOn(h, joiner, factory.hash())).to.equal(
            true
        );
        const submissions = await uploads.submissions();
        expect(submissions).to.have.length(1);
        expect(
            Codec.decode(submissions[0].encodedDispute, Type.Dispute).input
                .forkId
        ).to.equal(forkId);
    });
});
