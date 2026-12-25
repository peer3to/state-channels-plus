import MathPeerTestHarness from "@test/fixtures/MathPeerTestHarness";
import { runtimeIsClosed } from "@test/fixtures/RuntimeRootObservation";
import { MathTestSession as TestSession } from "@test/harness";
import { OPENING_DATA_MATH_HARNESS_DEPLOYMENT } from "@test/harness/core/defaultMathHarnessDeployment";
import { slotAccountIndex } from "@test/harness/core/slotAccounts";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ethers } from "ethers";

// The chain stores only the hash of the genesis its participants signed. Every
// runtime rebuilds the genesis from the opening's JOIN block and opening data
// and installs it only when it has that hash.
describe("Unit: EventHandler.onChannelOpened genesis rebuild", function () {
    it("installs the genesis it rebuilds from the genesis join block and the opening data", async function () {
        const h = TestSession.getHarness();
        const observer = 2;
        await h.setup(3, {
            autoConnect: false,
            channelId: "channel-opened-rebuild-install"
        });
        const observerStub = h.control(h.getPeer(observer)).stub;
        await observerStub.stubCountChainLogQueries().request();

        await h.lifecycle.openChannelForParticipants([0, 1]);

        const snapshot = await h.channelManager.getStateSnapshot(h.channelId);
        // the join log of the same open already stored the join block
        expect(await observerStub.getChainLogQueryCount().request()).to.equal(
            0
        );
        const query = h.control(h.getPeer(observer)).query;
        expect(await query.getForkId().request()).to.equal(snapshot.forkId);
        expect(await query.getLiveStateMachineStateHash().request()).to.equal(
            snapshot.snapshotData.stateMachineStateHash
        );
        expect(
            await query.getGenesisSnapshotHash(snapshot.forkId).request()
        ).to.not.equal(null);
        expect(h.event.getEventCallCount(observer, "onChannelOpened")).to.equal(
            1
        );
    });

    it("installs a genesis that depends on the opening data the open signed", async function () {
        // a standalone harness: its consumer folds the opening data into the genesis
        const h = new MathPeerTestHarness(OPENING_DATA_MATH_HARNESS_DEPLOYMENT);
        try {
            const observer = 2;
            await h.setup(3, {
                autoConnect: false,
                channelId: "channel-opened-rebuild-opening-data"
            });

            await h.lifecycle.openChannelForParticipants([0, 1]);

            const snapshot = await h.channelManager.getStateSnapshot(
                h.channelId
            );
            const recordedHash = snapshot.snapshotData.stateMachineStateHash;
            // premise - the recorded genesis is the one of the signed data 0x00, not of empty data
            const joins = snapshot.snapshotData.participants.map(
                (participant) => ({
                    channelId: h.channelId,
                    participant,
                    deadlineTimestamp: 0,
                    balance: { amount: 500, data: "0x00" }
                })
            );
            expect(
                ethers.keccak256(
                    await h.channelManager.openChannelGenesis(joins, "0x00")
                )
            ).to.equal(recordedHash);
            expect(
                ethers.keccak256(
                    await h.channelManager.openChannelGenesis(joins, "0x")
                )
            ).to.not.equal(recordedHash);
            const query = h.control(h.getPeer(observer)).query;
            expect(await query.getForkId().request()).to.equal(snapshot.forkId);
            expect(
                await query.getLiveStateMachineStateHash().request()
            ).to.equal(recordedHash);
            expect(
                h.event.getEventCallCount(observer, "onChannelOpened")
            ).to.equal(1);
        } finally {
            await h.cleanup();
        }
    });

    it("recovers a genesis join block it never received and installs", async function () {
        const h = TestSession.getHarness();
        await h.setup(2, {
            autoConnect: false,
            channelId: "channel-opened-rebuild-recovery"
        });
        await h.lifecycle.openChannelForParticipants([0, 1]);
        const snapshot = await h.channelManager.getStateSnapshot(h.channelId);
        const genesisJoinBlockHash =
            snapshot.snapshotData.latestInboundMessageBlockHash;
        // selects the channel only after it opened: it saw neither open log
        const observerIndex = h.peers.length;
        await h.createPeer(
            observerIndex,
            h.signerFor(slotAccountIndex(observerIndex))
        );
        const control = h.control(h.getPeer(observerIndex));
        await control.lifecycle.stageChannelId(String(h.channelId)).request();
        // premise - the genesis join block is not stored
        expect(
            await control.query
                .getInboundMessageBlock(genesisJoinBlockHash)
                .request()
        ).to.equal(null);

        expect(
            await h.lifecycle.applyChannelOpenedEvent(observerIndex)
        ).to.equal(true);

        expect(
            await control.query
                .getInboundMessageBlock(genesisJoinBlockHash)
                .request()
        ).to.not.equal(null);
        expect(await control.query.getForkId().request()).to.equal(
            snapshot.forkId
        );
        expect(
            await control.query.getLiveStateMachineStateHash().request()
        ).to.equal(snapshot.snapshotData.stateMachineStateHash);
    });

    it("a genesis join block no recovery finds → fatal, nothing installed", async function () {
        const h = TestSession.getHarness();
        const lagging = 2;
        await h.setup(3, {
            autoConnect: false,
            channelId: "channel-opened-rebuild-unavailable"
        });
        // the handler swallows the genesis join log, so neither the live
        // dispatch nor a recovery query stores it
        const held = await h.rpcStub.holdInboundMessageEvents(lagging);

        await h.lifecycle.openChannelForParticipants([0, 1], {
            observePeerIndices: [0, 1]
        });
        await TestSession.expectFirstDetachedError({
            includes: "is unavailable",
            timeoutMs: h.event.protocolEventTimeoutMs()
        });
        await TestSession.settleDetached({
            expectedErrorIncludes: "is unavailable"
        });

        const snapshot = await h.channelManager.getStateSnapshot(h.channelId);
        for (const index of [0, 1]) {
            expect(
                await h.control(h.getPeer(index)).query.getForkId().request(),
                `peer ${index} installed the genesis`
            ).to.equal(snapshot.forkId);
        }
        expect(h.event.getEventCallCount(lagging, "onAbort")).to.equal(0);
        expect(runtimeIsClosed(h.getPeer(lagging).p2pInstance)).to.equal(false);
        expect(h.event.getEventCallCount(lagging, "onChannelOpened")).to.equal(
            0
        );
        expect(h.event.getEventCallCount(lagging, "onSetState")).to.equal(0);
        await held.release({ replay: false });
    });

    it("a genesis hook run that fails outside the local EVM → fatal, nothing installed, the others install", async function () {
        const h = TestSession.getHarness();
        const failing = 2;
        await h.setup(3, {
            autoConnect: false,
            channelId: "channel-opened-rebuild-executor-failure"
        });
        // only this participant's local executor fails the hook, not the EVM
        await h
            .control(h.getPeer(failing))
            .stub.stubFailGenesisHook("genesis executor down", "executor")
            .request();

        await h.lifecycle.openChannelForParticipants([0, 1, failing], {
            observePeerIndices: [0, 1]
        });
        await TestSession.expectFirstDetachedError({
            includes: "genesis executor down",
            timeoutMs: h.event.protocolEventTimeoutMs()
        });
        await TestSession.settleDetached({
            expectedErrorIncludes: "genesis executor down"
        });

        const snapshot = await h.channelManager.getStateSnapshot(h.channelId);
        for (const index of [0, 1]) {
            expect(
                await h.control(h.getPeer(index)).query.getForkId().request(),
                `peer ${index} installed the genesis`
            ).to.equal(snapshot.forkId);
        }
        expect(h.event.getEventCallCount(failing, "onChannelOpened")).to.equal(
            0
        );
        expect(h.event.getEventCallCount(failing, "onSetState")).to.equal(0);
    });

    it("a participant whose genesis hook reverts → fatal, nothing installed, the others install", async function () {
        const h = TestSession.getHarness();
        const failing = 2;
        await h.setup(3, {
            autoConnect: false,
            channelId: "channel-opened-rebuild-hook-revert"
        });
        // only this participant's local hook execution reverts
        await h
            .control(h.getPeer(failing))
            .stub.stubFailGenesisHook("genesis hook revert", "revert")
            .request();

        await h.lifecycle.openChannelForParticipants([0, 1, failing], {
            observePeerIndices: [0, 1]
        });
        await TestSession.expectFirstDetachedError({
            includes: "does not derive from its opening",
            timeoutMs: h.event.protocolEventTimeoutMs()
        });
        await TestSession.settleDetached({
            expectedErrorIncludes: "does not derive from its opening"
        });

        const snapshot = await h.channelManager.getStateSnapshot(h.channelId);
        for (const index of [0, 1]) {
            expect(
                await h.control(h.getPeer(index)).query.getForkId().request(),
                `peer ${index} installed the genesis`
            ).to.equal(snapshot.forkId);
        }
        expect(h.event.getEventCallCount(failing, "onChannelOpened")).to.equal(
            0
        );
        expect(h.event.getEventCallCount(failing, "onSetState")).to.equal(0);
    });

    it("an opened hash that no genesis derives → fatal for the participants, any other runtime installs nothing and keeps running", async function () {
        const h = TestSession.getHarness();
        const outsider = 2;
        await h.setup(3, {
            autoConnect: false,
            channelId: "channel-opened-rebuild-mismatch"
        });
        const junkHash = ethers.id("no genesis derives from this");

        const receipt = await h.lifecycle.openChannelWithGenesisHashWait(
            [0, 1],
            junkHash
        );

        expect(receipt?.status).to.equal(1);
        const [isOpen, snapshot] = await h.channelManager.isChannelOpen(
            h.channelId
        );
        expect(isOpen).to.equal(true);
        expect(snapshot.snapshotData.stateMachineStateHash).to.equal(junkHash);
        const participants = [h.getPeer(0), h.getPeer(1)];
        await TestSession.expectFirstDetachedError({
            includes: "does not derive from its opening",
            timeoutMs: h.event.protocolEventTimeoutMs()
        });
        await TestSession.settleDetached({
            expectedErrorIncludes: "does not derive from its opening"
        });
        for (const peer of participants) {
            expect(
                h.event.getEventCallCount(peer.index, "onChannelOpened"),
                `peer ${peer.index} completed the open`
            ).to.equal(0);
            expect(
                h.event.getEventCallCount(peer.index, "onSetState"),
                `peer ${peer.index} installed a state`
            ).to.equal(0);
        }
        // a runtime outside the opened set installs nothing and keeps running
        await waitFor(
            () => h.event.getEventCallCount(outsider, "onChannelOpened") === 1,
            h.event.protocolEventTimeoutMs()
        );
        expect(h.event.getEventCallCount(outsider, "onAbort")).to.equal(0);
        expect(h.event.getEventCallCount(outsider, "onSetState")).to.equal(0);
        expect(runtimeIsClosed(h.getPeer(outsider).p2pInstance)).to.equal(
            false
        );
        expect(
            await h.control(h.getPeer(outsider)).query.getForkId().request()
        ).to.not.equal(snapshot.forkId);
    });
});
