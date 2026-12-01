import { StateSnapshot } from "@/models";
import { handleDisputeEventWithFailingWindowRead } from "@test/fixtures/DisputeEventReadFailureStaging";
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
        const staged = await stageSnapshots(h);
        const published = await handleSnapshotEvent(h, staged.latestBlock, {
            blockNumber: staged.latestBlock,
            logIndex: staged.latestLogIndex
        });
        expect(published).to.equal(await h.query.getOnChainSnapshotHash());
    });

    it("a snapshot event announced after a newer snapshot landed is not published to membership", async function () {
        const h = TestSession.getHarness();
        const staged = await stageSnapshots(h);
        const published = await handleSnapshotEvent(h, staged.openedBlock, {
            blockNumber: staged.latestBlock,
            logIndex: staged.latestLogIndex
        });
        expect(published).to.equal(null);
    });

    it("an older snapshot event handled after a newer one is not published to membership", async function () {
        const h = TestSession.getHarness();
        const staged = await stageSnapshots(h);
        expect(staged.openedBlock).to.be.lessThan(staged.latestBlock);
        const published = await handleSnapshotEvent(h, staged.openedBlock, {
            blockNumber: staged.openedBlock,
            logIndex: staged.openedLogIndex
        });
        expect(published).to.equal(null);
    });

    it("a closing snapshot, which has no participants, is published to membership although the chain holds a different snapshot", async function () {
        const h = TestSession.getHarness();
        const staged = await stageSnapshots(h);
        const held = StateSnapshot.from(
            await h.channelManager.getStateSnapshot(h.channelId)
        );
        const closing = StateSnapshot.from({
            forkId: held.toStruct().forkId,
            blockHeight: held.toStruct().blockHeight,
            timestamp: held.toStruct().timestamp,
            snapshotData: { ...held.snapshotData, participants: [] }
        });
        const published = await handleSnapshotEvent(
            h,
            staged.latestBlock,
            {
                blockNumber: staged.latestBlock,
                logIndex: staged.latestLogIndex
            },
            true
        );
        expect(closing.hash).to.not.equal(held.hash);
        expect(published).to.equal(closing.hash);
    });

    it("a snapshot event of a block the read node has not reached waits for the node, then publishes the snapshot the chain holds", async function () {
        const h = TestSession.getHarness();
        const staged = await stageSnapshots(h);
        const published = await handleSnapshotEvent(
            h,
            staged.latestBlock,
            {
                blockNumber: staged.latestBlock,
                logIndex: staged.latestLogIndex
            },
            false,
            staged.latestBlock - 1
        );
        expect(published).to.equal(await h.query.getOnChainSnapshotHash());
    });

    it("a snapshot event whose read gets no answer three times waits one, two and four seconds, reads again and publishes the snapshot the chain holds", async function () {
        const h = TestSession.getHarness();
        const staged = await stageSnapshots(h);
        const r = await handleSnapshotEventWithFailingRead(h, staged, {
            kind: "failsThenAnswers",
            failures: 3
        });
        expect(r.ended).to.equal("returned");
        expect(r.failedReads).to.equal(3);
        expect(r.waits).to.deep.equal([1000, 2000, 4000]);
        // one warning per wait: the later attempts are debug lines
        expect(r.warnedWaits).to.deep.equal([1000]);
        expect(r.published).to.equal(r.heldHash);
    });

    it("a snapshot event whose read gets no answer ends without publishing when the handler is disposed during the wait", async function () {
        const h = TestSession.getHarness();
        const staged = await stageSnapshots(h);
        const r = await handleSnapshotEventWithFailingRead(h, staged, {
            kind: "disposedWhileWaiting"
        });
        expect(r.ended).to.equal("returned");
        expect(r.waits).to.deep.equal([1000]);
        expect(r.published).to.equal(null);
    });

    it("a snapshot event whose read reverts is an answer: the handler throws and publishes nothing", async function () {
        const h = TestSession.getHarness();
        const staged = await stageSnapshots(h);
        const r = await handleSnapshotEventWithFailingRead(h, staged, {
            kind: "reverts"
        });
        expect(r.ended).to.equal("threw");
        expect(r.failedReads).to.equal(1);
        expect(r.waits).to.deep.equal([]);
        expect(r.published).to.equal(null);
    });

    it("a snapshot event whose wait for the chain head gets no answer waits one second, reads the head again and publishes the snapshot the chain holds", async function () {
        const h = TestSession.getHarness();
        const staged = await stageSnapshots(h);
        const r = await handleSnapshotEventWithFailingRead(h, staged, {
            kind: "headReadFails"
        });
        expect(r.ended).to.equal("returned");
        // the handler's own read of the snapshot never failed
        expect(r.failedReads).to.equal(0);
        expect(r.waits).to.deep.equal([1000]);
        expect(r.warnedWaits).to.deep.equal([1000]);
        expect(r.published).to.equal(r.heldHash);
    });

    it("a dispute event whose window read gets no answer twice waits one and two seconds, reads again and acts on the window without failing the event", async function () {
        const h = TestSession.getHarness();
        const r = await handleDisputeEventWithFailingWindowRead(h, 2);
        expect(r.ended).to.equal("returned");
        expect(r.read.failed).to.equal(2);
        expect(r.read.passed).to.be.greaterThan(0);
        expect(r.waits).to.deep.equal([1000, 2000]);
        // one warning per wait: the later attempts are debug lines
        expect(r.warnedWaits).to.deep.equal([1000]);
        expect(r.clearedForks).to.equal(1);
    });
});
