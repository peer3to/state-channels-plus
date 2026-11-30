import {
    readsAfterSocketEndAskNode,
    readsAtLaggedHeadAskTheNode,
    readsAtPushedHeadAsksNoNode,
    readsReachingNextBlockDoNotLoop,
    readsWithAtLeastAskNodeOnlyBelowIt
} from "@test/fixtures/ReadAtHeadFixture";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

describe("Unit: EventSyncService.readAtHead", function () {
    it("reads at the head the serving node pushed and sends no eth_blockNumber", async () => {
        const seen = await readsAtPushedHeadAsksNoNode(
            TestSession.getHarness()
        );
        expect(seen.requests).to.equal(0);
        expect(seen.head).to.be.at.least(seen.block);
    });

    it("asks the node each time while its socket pushed no head since it reconnected", async () => {
        const seen = await readsAfterSocketEndAskNode(TestSession.getHarness());
        expect(seen.pushedBefore).to.not.equal(null);
        expect(seen.pushedAfter).to.equal(null);
        expect(seen.perAsk).to.be.greaterThan(0);
        // the first read may also resend its request on the reopened socket
        expect(seen.requests[0]).to.be.at.least(seen.perAsk);
        expect(seen.requests[1]).to.equal(seen.perAsk);
        expect(seen.first).to.be.at.least(seen.pushedBefore!);
        expect(seen.second).to.be.at.least(seen.first);
    });

    it("uses the pushed head for an atLeast it reaches and asks the node once for one above it", async () => {
        const seen = await readsWithAtLeastAskNodeOnlyBelowIt(
            TestSession.getHarness()
        );
        expect(seen.atOrBelow).to.equal(0);
        expect(seen.perAsk).to.be.greaterThan(0);
        expect(seen.above).to.equal(seen.perAsk);
    });

    it("returns a read that must reach the next block once it is mined, without a request loop", async () => {
        const seen = await readsReachingNextBlockDoNotLoop(
            TestSession.getHarness()
        );
        expect(seen.reached).to.be.at.least(seen.target);
        // the wait reads the head at its start and at the block, the read at most once
        expect(seen.requests).to.be.at.most(3);
    });

    it("reads a lagging peer's head at its pinned block, and at the pushed head again once released", async () => {
        const seen = await readsAtLaggedHeadAskTheNode(
            TestSession.getHarness()
        );
        expect(seen.mined).to.be.greaterThan(seen.pinned);
        expect(seen.laggedRead).to.equal(seen.pinned);
        expect(seen.released).to.be.at.least(seen.minedAfterRelease);
        expect(seen.requestsAfterRelease).to.equal(0);
    });
});
