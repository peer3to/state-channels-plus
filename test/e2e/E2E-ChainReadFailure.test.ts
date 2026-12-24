import { CHAIN_READ_FAILED_MESSAGE } from "@test/fixtures/customRpc/harnessControl/services/chainReads/ChainReadsService";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

describe("E2E: failed chain reads", function () {
    it("a block whose timestamp read no RPC provider answers at its only receiver is fatal there through the runtime's error funnel: the receiver does not apply it", async function () {
        const h = TestSession.getHarness();
        // two peers: no third peer can relay a second copy of the block
        await h.lifecycle.start(2, 1);
        const forkId = h.activeForkId!;
        const nextWriter = await h
            .control(h.getPeer(0))
            .query.getNextToWrite()
            .request();
        const writer = h.peers.find((peer) => peer.address === nextWriter)!;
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

        await h.transition.advanceState({ waitForPeers: [writer.index] });
        await waitFor(
            async () =>
                (await observed.observation()).chain.failures.length > 0,
            h.event.protocolEventTimeoutMs()
        );
        await TestSession.settleDetached({
            expectedErrorIncludes: CHAIN_READ_FAILED_MESSAGE
        });

        // the receiver's one timestamp read was refused and not made again
        const observation = await observed.observation();
        await observed.restore();
        expect(observation.chain.failureCodes).to.deep.equal(["ECONNREFUSED"]);
        expect(observation.chain.reads).to.equal(1);
        // block zero is the genesis block: the start's block is 1, this one 2
        expect(
            await h.control(receiver).query.getNextBlockHeight(forkId).request()
        ).to.equal(2);
    });

    it("a snapshot update whose read no RPC provider answers at a peer fails its event there, which is fatal through the runtime's error funnel: the snapshot is not published", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 0);
        const peer = h.getPeer(1);
        const control = h.control(peer);
        await h.transition.advanceState({
            count: 2,
            waitForFinalization: true
        });
        await h.assert.sync.peersInSyncWait();
        await h.event.settleContractEvents(peer.index);
        await control.stub.recordPublishedSnapshots().request();
        const publishedBefore = await control.stub
            .getLastPublishedSnapshotHash()
            .request();
        // the peer's next read of the chain's snapshot, its event's, fails once
        await control.stub.stubFailChainReads("getStateSnapshot", 1).request();
        try {
            // the peer never finishes the update's event: no wait for it
            await h.transition.postSnapshot();
            await waitFor(
                async () =>
                    (await control.stub.getChainReadObservation().request())
                        .failed > 0,
                h.event.protocolEventTimeoutMs()
            );
            await TestSession.settleDetached({
                expectedErrorIncludes:
                    "stubbed chain read failure: getStateSnapshot"
            });
            expect(
                await control.stub.getChainReadObservation().request()
            ).to.deep.equal({ failed: 1, passed: 0 });
            expect(
                await control.stub.getLastPublishedSnapshotHash().request()
            ).to.equal(publishedBefore);
        } finally {
            await control.stub.restoreChainReadFailures().request();
            await control.stub.restorePublishedSnapshots().request();
        }
    });
});
