import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

describe("E2E: failed chain reads", function () {
    it("a block whose timestamp read fails once at its only receiver is still applied from the queue and the channel progresses", async function () {
        const h = TestSession.getHarness();
        // two peers: no third peer can relay a second copy of the block
        await h.lifecycle.start(2, 1);
        const forkId = h.activeForkId!;
        const nextWriter = await h
            .control(h.getPeer(0))
            .query.getNextToWrite()
            .request();
        const receiver = h.peers.find((peer) => peer.address !== nextWriter)!;
        const observed = await h.chainReads.observe(
            receiver.index,
            "hasInvalidTimestamp"
        );
        await h.chainReads.failNextChainRead(
            receiver.index,
            "hasInvalidTimestamp",
            "transport"
        );

        await h.transition.advanceState();
        await h.assert.sync.peersInSyncWait();

        // the receiver's first timestamp read was refused, a later one answered
        const observation = await observed.observation();
        await observed.restore();
        expect(observation.chain.failureCodes).to.deep.equal(["ECONNREFUSED"]);
        expect(observation.chain.reads).to.be.greaterThan(1);
        const heights = await Promise.all(
            h.peers.map((peer) =>
                h.control(peer).query.getNextBlockHeight(forkId).request()
            )
        );
        expect(heights).to.deep.equal([2, 2]);
        // the receiver's own queue applied the block: no peer had to post it as calldata
        h.assert.calldata.noCalldataPosted();

        // the channel keeps progressing
        await h.transition.advanceState();
        await h.assert.sync.peersInSyncWait();
    });
});
