import { StateSnapshot } from "@/models";
import { CHAIN_READ_FAILED_MESSAGE } from "@test/fixtures/customRpc/harnessControl/services/chainReads/ChainReadsService";
import {
    handleDisputeEventWithFailingWindowRead,
    persistDisputeWithFailingWindowsRead
} from "@test/fixtures/DisputeEventReadFailureStaging";
import {
    handleSnapshotEvent,
    handleSnapshotEventWithFailingRead,
    stageSnapshots
} from "@test/fixtures/SnapshotMembershipStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

describe("Unit: EventHandler snapshot event membership publish", function () {
    it("a snapshot event whose snapshot the chain still holds is published to membership", async function () {
        const h = TestSession.getHarness();
        const { latest } = await stageSnapshots(h);
        expect(await handleSnapshotEvent(h, latest)).to.equal(latest.hash);
    });

    it("a snapshot event handled after a newer snapshot landed publishes the chain's latest snapshot, never the event's older one", async function () {
        const h = TestSession.getHarness();
        const { opened, latest } = await stageSnapshots(h);
        expect(opened.hash).to.not.equal(latest.hash);
        expect(await handleSnapshotEvent(h, opened)).to.equal(latest.hash);
    });

    it("a closing snapshot, which has no participants, is published to membership although the chain holds a different snapshot", async function () {
        const h = TestSession.getHarness();
        const { latest } = await stageSnapshots(h);
        const closing = StateSnapshot.from({
            ...latest.toStruct(),
            snapshotData: { ...latest.snapshotData, participants: [] }
        });
        expect(closing.hash).to.not.equal(latest.hash);
        expect(await handleSnapshotEvent(h, closing)).to.equal(closing.hash);
    });

    it("a snapshot event ahead of the read node publishes the event's snapshot, not the older one the node still holds", async function () {
        const h = TestSession.getHarness();
        const { latest, latestBlock } = await stageSnapshots(h);
        expect(
            await handleSnapshotEvent(h, latest, {
                lagAtBlock: latestBlock - 1
            })
        ).to.equal(latest.hash);
    });

    it("a snapshot event whose read no RPC provider answers fails the event, which is fatal: it throws the chain read failure, reads once and publishes nothing", async function () {
        const h = TestSession.getHarness();
        await stageSnapshots(h);
        const r = await handleSnapshotEventWithFailingRead(h, "fails");
        expect(r.ended).to.include(CHAIN_READ_FAILED_MESSAGE);
        expect(r.failedReads).to.equal(1);
        expect(r.published).to.equal(null);
        await TestSession.settleDetached({
            expectedErrorIncludes: CHAIN_READ_FAILED_MESSAGE
        });
    });
    it("a snapshot event whose read reverts is an answer: the handler throws and publishes nothing", async function () {
        const h = TestSession.getHarness();
        await stageSnapshots(h);
        const r = await handleSnapshotEventWithFailingRead(h, "reverts");
        expect(r.ended).to.include("CALL_EXCEPTION");
        expect(r.failedReads).to.equal(1);
        expect(r.published).to.equal(null);
    });
    it("a dispute event whose window read no RPC provider answers fails the event, which is fatal: it throws the chain read failure, reads once and does not act on the window", async function () {
        const h = TestSession.getHarness();
        const r = await handleDisputeEventWithFailingWindowRead(h);
        expect(r.ended).to.include(CHAIN_READ_FAILED_MESSAGE);
        expect(r.read).to.deep.equal({ failed: 1, passed: 0 });
        // acting on the window asks for the dispute's acknowledgment first
        expect(r.acknowledgmentRequests).to.equal(0);
        await TestSession.settleDetached({
            expectedErrorIncludes: CHAIN_READ_FAILED_MESSAGE
        });
    });
    it("a dispute event whose surviving-commitments read no RPC provider answers fails the event, which is fatal: it throws the chain read failure", async function () {
        const h = TestSession.getHarness();
        const r = await persistDisputeWithFailingWindowsRead(h, false);
        expect(r.ended).to.include(CHAIN_READ_FAILED_MESSAGE);
        expect(r.read).to.deep.equal({ failed: 1, passed: 0 });
        await TestSession.settleDetached({
            expectedErrorIncludes: CHAIN_READ_FAILED_MESSAGE
        });
    });
    it("a dispute event whose surviving-commitments read fails with any other error fails the event with that error", async function () {
        const h = TestSession.getHarness();
        const r = await persistDisputeWithFailingWindowsRead(h, true);
        expect(r.ended).to.include(
            "stubbed local read failure: getDisputeWindows"
        );
        expect(r.read).to.deep.equal({ failed: 1, passed: 0 });
    });
});
