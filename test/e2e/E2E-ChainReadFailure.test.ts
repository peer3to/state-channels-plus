import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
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

    it("a snapshot update whose read fails once at a peer is still published there and the peer handles the later snapshot update", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 0);
        const peer = h.getPeer(1);
        const control = h.control(peer);
        const watermark = () =>
            h.execOnHost(peer, (sm) =>
                sm.storage.eventSync.getLatestProcessedBlock(sm.channelId)
            );
        const latestUpdateBlock = async () =>
            (
                await h.channelManager.queryFilter(
                    h.channelManager.filters.StateSnapshotUpdated(h.channelId)
                )
            ).at(-1)!.blockNumber;
        await h.transition.advanceState({
            count: 2,
            waitForFinalization: true
        });
        await h.assert.sync.peersInSyncWait();
        await h.event.settleContractEvents(peer.index);
        await control.stub.recordPublishedSnapshots().request();
        // the peer's event read, pinned at the update's block, fails once
        await control.stub
            .stubFailChainReads("getStateSnapshot", 1, { pinnedOnly: true })
            .request();

        await h.transition.postSnapshotWait();
        const updateBlock = await latestUpdateBlock();
        // the first read failed, the read after the wait answered, and the
        // snapshot the chain holds reached membership
        await waitFor(
            async () =>
                (await control.stub
                    .getLastPublishedSnapshotHash()
                    .request()) === (await h.query.getOnChainSnapshotHash())
        );
        expect(
            await control.stub.getChainReadObservation().request()
        ).to.deep.include({
            failed: 1
        });

        // the update's block completed, so a later block passes the watermark
        await h.transition.advanceState({
            count: 2,
            waitForFinalization: true
        });
        await h.transition.postSnapshotWait();
        const nextUpdateBlock = await latestUpdateBlock();
        expect(nextUpdateBlock).to.be.greaterThan(updateBlock);
        await waitFor(
            async () => ((await watermark()) ?? 0) >= nextUpdateBlock
        );
        await control.stub.restoreChainReadFailures().request();
        await control.stub.restorePublishedSnapshots().request();
    });
});
