import { StateSnapshot } from "@/models";
import { DisputeFraudProofType } from "@/types/sol-enums";
import { tryDecodeCustomError } from "@/utils";
import { assertReduceLandsAloneThenLatestForkAdopted } from "@test/fixtures/DisputedForkAdoptionStaging";
import {
    assertPromotionDisputeStanding,
    assertUnpublishedPromotionTimeout
} from "@test/fixtures/PromotionStandingFixture";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

/**
 * E2E Tests for State Snapshot Posting
 *
 * Maps to: src/stateManager/StateManager.ts (postStateSnapshot, multicall path)
 *          State snapshot on-chain updates after transitions and fork resolution.
 *
 * Covers: posting snapshot after N transitions, 2 independent snapshot updates
 * after fork resolution, and single multicall (fork + same-fork) update.
 */
describe("E2E: State Snapshots", function () {
    it("unpublished newcomer survives timeout rejection and applies resumed verified history", async () => {
        await assertUnpublishedPromotionTimeout();
    });
    it("chain-eligible participants still open a real timeout dispute", async () => {
        const h = TestSession.getHarness();
        await h.lifecycle.timeoutSetup(3, 2);
        await h.assert.dispute.initiatedWait({ peersIndices: [0, 1] });
        await waitFor(
            async () =>
                Number(
                    await h.channelManager.getDisputeWindowCreationTimestamp(
                        h.channelId,
                        h.activeForkId!
                    )
                ) > 0,
            h.event.protocolEventTimeoutMs()
        );
        expect(
            Number(
                await h.channelManager.getDisputeWindowCreationTimestamp(
                    h.channelId,
                    h.activeForkId!
                )
            )
        ).to.be.greaterThan(0);
    });
    it("a reduce onto a fork disputed while it was pending lands alone; the latest undisputed fork is adopted once that fork reduces", async () => {
        await assertReduceLandsAloneThenLatestForkAdopted();
    });
    it("off-chain promotion gains dispute standing only after snapshot publication", async () => {
        await assertPromotionDisputeStanding();
    });
    const forkTimeConfig = {
        p2pTime: 3,
        agreementTime: 2,
        // The shared 6 s evidence window is used on purpose; the window length is not this suite's subject.
        chainFallbackTime: 2
    };

    it("should post updated state snapshot on-chain after 3 transitions", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 0, { timeConfig: { agreementTime: 4 } });
        // the leaver posts at its exit block's finality; failing its posts
        // keeps this case's post the only one
        for (const peer of h.peers)
            await h.control(peer).stub.failStateSnapshotPost().request();
        // the genesis state is pruned once a later point is final
        const genesisState = await h.assert.snapshot.readOnChainSnapshotState();

        await h.transition.advanceState();
        await h.transition.advanceState({ txFn: (c) => c.leaveChannel() });
        await h.transition.advanceState();

        await h.assert.sync.peersInSyncWait();
        h.event.resetEventSpies();
        await h.contextApi.capturePrePostSnapshotContext();
        await h.assert.snapshot.verifyOnChainChannelBalanceInvariant({
            encodedStateMachineState: genesisState
        });
        await h.transition.postSnapshot();
        await h.event.waitForEventCounts(
            "onStateSnapshotUpdated",
            h.peers.map((peer) => ({ peerId: peer.index, expectedCount: 1 })),
            10000,
            { mode: "atLeast" }
        );
        await h.assert.snapshot.withdrawalDeltaMatchesExpected();
        await h.assert.snapshot.verifyOnChainChannelBalanceInvariant();
        await h.assert.snapshot.snapshotMatchesLocal();
    });

    it("should remove malicious participant after fork and then post updated state snapshot on the reduced fork - 2 independent snapshot updates", async function () {
        const h = TestSession.getHarness();
        await h.scenario.fourPeersDisputeResolutionAndSnapshotUpdateDetached({
            timeConfig: { ...forkTimeConfig, agreementTime: 4 }
        });
        // the reduction's adoption post moves the chain snapshot to the
        // reduced fork once the reduce is mined; the stub below also drops
        // adoption posts, so it must land first
        await h.assert.sync.onChainSnapshotAndPeersSameForkWait();
        // the reduced genesis state is pruned once a later point is final
        const genesisState = await h.assert.snapshot.readOnChainSnapshotState(
            h.getActiveHonestPeers()[0].index
        );
        // the leaver posts at its exit block's finality; failing its posts
        // keeps this case's post the only one
        for (const peer of h.getActiveHonestPeers())
            await h.control(peer).stub.failStateSnapshotPost().request();

        await h.transition.fromHonestPeersOnly((c) => c.add(1));
        await h.transition.fromHonestPeersOnly((c) => c.leaveChannel());
        // the post below proves this tip: it must be final in every view
        await h.transition.fromHonestPeersOnly((c) => c.add(3), {
            waitForFinalization: true
        });
        await h.assert.sync.onlyHonestPeersInSync();
        h.event.resetEventSpies();
        await h.contextApi.capturePrePostSnapshotContext();
        await h.assert.snapshot.verifyOnChainChannelBalanceInvariant({
            encodedStateMachineState: genesisState
        });
        h.event.resetEventSpies();
        await h.transition.postSnapshotWait();
        await h.assert.snapshot.withdrawalDeltaMatchesExpected();
        await h.assert.snapshot.verifyOnChainChannelBalanceInvariant();
        await h.assert.snapshot.snapshotMatchesLocal();
        await h.assert.sync.maliciousPeerExcluded();
    });

    it("should remove malicious participant after fork and then post updated state snapshot on the reduced fork - multicall", async function () {
        const h = TestSession.getHarness();

        //  the point of this test is to exercise the multicall path for fork updates
        await h.scenario.fourPeersDisputeResolution({
            timeConfig: { ...forkTimeConfig, agreementTime: 4 }
        });
        // the reduction's adoption post moves the chain snapshot to the
        // reduced fork once the reduce is mined; the stub below also drops
        // adoption posts, so it must land first
        await h.assert.sync.onChainSnapshotAndPeersSameForkWait();
        // the reduced genesis state is pruned once a later point is final
        const genesisState = await h.assert.snapshot.readOnChainSnapshotState(
            h.getActiveHonestPeers()[0].index
        );
        // the leaver posts at its exit block's finality; failing its posts
        // keeps this case's post the only one
        for (const peer of h.getActiveHonestPeers())
            await h.control(peer).stub.failStateSnapshotPost().request();
        await h.transition.fromHonestPeersOnly((c) => c.add(1));
        await h.transition.fromHonestPeersOnly((c) => c.leaveChannel());
        // the post below proves this tip: it must be final in every view
        await h.transition.fromHonestPeersOnly((c) => c.add(3), {
            waitForFinalization: true
        });

        await h.assert.sync.onlyHonestPeersInSync();
        h.event.resetEventSpies();
        await h.contextApi.capturePrePostSnapshotContext();
        await h.assert.snapshot.verifyOnChainChannelBalanceInvariant({
            encodedStateMachineState: genesisState
        });
        await h.transition.postSnapshotWait();
        await h.assert.snapshot.withdrawalDeltaMatchesExpected();
        await h.assert.snapshot.verifyOnChainChannelBalanceInvariant();
        await h.assert.snapshot.onChainSnapshotOnFork();
        await h.assert.snapshot.snapshotMatchesLocal();
        await h.assert.sync.maliciousPeerExcluded();
    });

    it("should not re-emit setState when a held old-fork reduction timeout runs after snapshot-event reduction", async function () {
        const h = TestSession.getHarness();
        const targetPeerIndex = 0;
        const maliciousPeerIndex = 2;
        const honest = [0, 1, 3];

        // 2 = warm-up transitions the dispute staging needs, not the peer index.
        await h.lifecycle.start(4, 2, {
            timeConfig: { ...forkTimeConfig, agreementTime: 4 }
        });
        await h.assert.sync.peersInSyncWait();

        const targetPeer = h.getPeer(targetPeerIndex);
        // Hold only the reduction timers - the snapshot event must flow and
        // perform the reduction; the held timer replays after it.
        await h.control(targetPeer).stub.stubHoldReductionTasks().request();

        h.event.resetEventSpies();
        const originalForkId = h.activeForkId!;
        await h.scenario.disputeAndResolve({
            maliciousPeerIndex,
            forkId: originalForkId,
            honestPeerIndices: honest,
            resetEventSpies: false
        });

        const heldReductionCount = await h
            .control(targetPeer)
            .stub.getHeldReductionTaskCount()
            .request();
        expect(heldReductionCount).to.be.greaterThan(
            0,
            "target peer should have a pending old-fork reduction timeout held by the test"
        );

        await h.event.waitForPeers("onSetState", [targetPeerIndex], 1, {
            mode: "atLeast"
        });
        expect(
            h.event.getEventCallCount(targetPeerIndex, "onSetState")
        ).to.equal(
            1,
            "target peer should set reduced-fork state once from the snapshot event"
        );

        await h.transition.fromHonestPeersOnly((c) => c.add(1));
        await h.assert.sync.onlyHonestPeersInSync();

        const expectedSum = await h
            .getPeer(targetPeerIndex)
            .contractInstance.getSum();

        // Release: restore scheduling and run the held reduction timers -
        // they must no-op against the already-reduced fork.
        await h.control(targetPeer).stub.restoreReductionTasks(true).request();

        await h.event.waitWhileEventCountsStayAtMost(
            "onSetState",
            [targetPeerIndex],
            {
                durationMs: 5000,
                maxCount: 1
            }
        );
        expect(
            h.event.getEventCallCount(targetPeerIndex, "onSetState")
        ).to.equal(
            1,
            "old-fork reduction timeout should skip after snapshot-event reduction"
        );
        expect(
            await h.getPeer(targetPeerIndex).contractInstance.getSum()
        ).to.equal(expectedSum, "target peer should retain the transition");
    });

    it("should not re-emit setState when a snapshot event joins an already-entered old-fork reduction", async function () {
        const h = TestSession.getHarness();
        const targetPeerIndex = 0;
        const maliciousPeerIndex = 2;
        const reducingHonestPeers = [1, 3];

        // 2 = warm-up transitions the dispute staging needs, not the peer index.
        await h.lifecycle.start(4, 2, {
            timeConfig: {
                ...forkTimeConfig,
                // The target is deliberately paused while the other peers
                // resolve the first dispute. Keep the resulting fork from
                // timing out and opening a second dispute before we release
                // the one shared reduction operation.
                p2pTime: 20,
                agreementTime: 4
            }
        });
        await h.assert.sync.peersInSyncWait();

        const originalForkId = h.activeForkId!;
        const targetPeer = h.getPeer(targetPeerIndex);

        // Keep the scheduled old-fork reduction parked, then explicitly start
        // a second old-fork reduction and pause it after it enters the contract
        // kill-period check. The snapshot event should reduce the peer while
        // this older reduction is already in flight.
        await h.control(targetPeer).stub.stubHoldReductionTasks().request();
        await h
            .control(targetPeer)
            .stub.stubPauseReductionAtKillPeriod(originalForkId)
            .request();

        h.event.resetEventSpies();
        const resolvePromise = h.scenario.disputeAndResolve({
            maliciousPeerIndex,
            forkId: originalForkId,
            honestPeerIndices: reducingHonestPeers,
            resetEventSpies: false
        });

        try {
            await waitFor(
                async () =>
                    (await h
                        .control(targetPeer)
                        .stub.getHeldReductionTaskCount()
                        .request()) > 0,
                h.event.protocolEventTimeoutMs(),
                50
            );
            await h
                .control(targetPeer)
                .dispute.startReduction(originalForkId)
                .request();

            await waitFor(
                async () =>
                    (
                        await h
                            .control(targetPeer)
                            .stub.getPausedReductionStatus()
                            .request()
                    ).entered,
                h.event.protocolEventTimeoutMs(),
                50
            );

            await resolvePromise;

            // The snapshot event has joined the already-entered operation; it
            // cannot create a second reduction attempt. Releasing that one
            // operation lets both entry points settle through one install.
            await h.control(targetPeer).stub.releasePausedReduction().request();
            await waitFor(
                async () =>
                    (
                        await h
                            .control(targetPeer)
                            .stub.getPausedReductionStatus()
                            .request()
                    ).settled,
                h.event.protocolEventTimeoutMs(),
                50
            );
            const reductionStatus = await h
                .control(targetPeer)
                .stub.getPausedReductionStatus()
                .request();
            await h.control(targetPeer).stub.restorePausedReduction().request();
            await h
                .control(targetPeer)
                .stub.restoreReductionTasks(false)
                .request();
            expect(reductionStatus.error).to.equal(undefined);

            await h.event.waitForPeers("onSetState", [targetPeerIndex], 1, {
                mode: "atLeast"
            });
            expect(
                h.event.getEventCallCount(targetPeerIndex, "onSetState")
            ).to.equal(
                1,
                "target peer should set reduced-fork state once from the snapshot event"
            );

            await h.transition.fromHonestPeersOnly((c) => c.add(1));
            await h.assert.sync.onlyHonestPeersInSync();

            const expectedSum = await h
                .getPeer(targetPeerIndex)
                .contractInstance.getSum();

            await h.event.waitWhileEventCountsStayAtMost(
                "onSetState",
                [targetPeerIndex],
                {
                    durationMs: 2000,
                    maxCount: 1
                }
            );
            expect(
                h.event.getEventCallCount(targetPeerIndex, "onSetState")
            ).to.equal(
                1,
                "old-fork reduction already in progress should not set state again"
            );
            expect(
                await h.getPeer(targetPeerIndex).contractInstance.getSum()
            ).to.equal(expectedSum, "target peer should retain the transition");
        } finally {
            // Guarantee the paused in-flight reduction is released on every
            // exit path so it never leaks into teardown.
            await h
                .control(targetPeer)
                .stub.releasePausedReduction()
                .request()
                .catch(() => {});
            await h
                .control(targetPeer)
                .stub.restorePausedReduction()
                .request()
                .catch(() => {});
            await h
                .control(targetPeer)
                .stub.restoreReductionTasks(false)
                .request()
                .catch(() => {});
            await resolvePromise.catch(() => {});
        }
    });

    it("should handle the first snapshot update at block one, the first produced block right above the genesis block zero", async function () {
        const h = TestSession.getHarness();

        await h.lifecycle.start(3, 0, { timeConfig: { agreementTime: 4 } });
        // the leaver posts at its exit block's finality; failing its posts
        // keeps this case's post the only one
        for (const peer of h.peers)
            await h.control(peer).stub.failStateSnapshotPost().request();
        // the genesis state is pruned once block one is final
        const genesisState = await h.assert.snapshot.readOnChainSnapshotState();
        await h.transition.advanceState({ txFn: (c) => c.leaveChannel() });
        await h.assert.sync.peersInSyncWait({ waitForFinalization: true });

        h.event.resetEventSpies();
        await h.contextApi.capturePrePostSnapshotContext();

        await h.assert.snapshot.verifyOnChainChannelBalanceInvariant({
            encodedStateMachineState: genesisState
        });

        await h.transition.postSnapshot();

        await h.event.waitForEventCounts(
            "onStateSnapshotUpdated",
            h.peers.map((peer) => ({ peerId: peer.index, expectedCount: 1 })),
            10000,
            { mode: "atLeast" }
        );

        await h.assert.snapshot.withdrawalDeltaMatchesExpected();
        await h.assert.snapshot.verifyOnChainChannelBalanceInvariant();
        await h.assert.snapshot.snapshotMatchesLocal();
        await h.assert.sync.blockHeight({ expectedHeight: 1 });
    });

    it("should update on-chain snapshot to a new fork genesis after dispute resolution", async function () {
        const h = TestSession.getHarness();

        await h.lifecycle.start(4, 2);
        const forkId = h.activeForkId!;

        await h.byzantine.submitDoubleSignBlock(1);
        await h.dispute.resolveDisputeWait({ forkId });

        const honest = [0, 2, 3];
        await h.event.waitForEventCounts(
            "onStateSnapshotUpdated",
            honest.map((peerId) => ({ peerId, expectedCount: 1 })),
            10000,
            { mode: "atLeast" }
        );

        const snapshotAfter = StateSnapshot.from(
            await h.channelManager.getStateSnapshot(h.channelId)
        );

        // After updateStateSnapshotFork the on-chain snapshot is the genesis of the
        // new fork: its forkId must equal keccak256(snapshotData).
        expect(snapshotAfter.isGenesis).to.be.true,
            "On-chain snapshot must be a genesis snapshot";

        // Fork ID on-chain must match what honest peers converged on.
        expect(snapshotAfter.forkID).to.equal(
            h.activeForkId,
            "On-chain forkId must match local active fork"
        );

        await h.assert.snapshot.snapshotMatchesLocal();
    });

    describe("updateStateSnapshotSameFork during active dispute", function () {
        it("same-fork post on a disputed fork reverts with RaceConditionSnapshotUpdateDisputedFork; the window survives and the kill still resolves", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetup();
            const forkId = h.activeForkId!;

            await h.tamper.postTamperedDispute(1, (dispute) => {
                dispute.input.stateProof.milestones = [];
            });
            const snapshotBefore = await h.query.getOnChainSnapshotHash();

            // a disputed fork only advances by reduction to a new fork
            const refusal = await h.transition
                .postSameForkSnapshotOnlyWait({ peerIndex: 0 })
                .then(
                    () => "posted",
                    (error) => tryDecodeCustomError(error)?.name
                );
            expect(refusal).to.equal("RaceConditionSnapshotUpdateDisputedFork");
            expect(await h.query.getOnChainSnapshotHash()).to.equal(
                snapshotBefore
            );

            await h.event.waitForPeers("onDisputeKilled", [0, 2], 1, {
                mode: "atLeast"
            });
            // an empty proof has no final last milestone and no auditing
            // data: the contract's kill for it
            await h.assert.storage.honestPeersStoredDisputeFraudProofDetached({
                disputeFraudProofType:
                    DisputeFraudProofType.DisputeLastMilestoneNotFinalAndNoAuditingData
            });

            const hostErrors = await h.quiesceHosts();
            expect(hostErrors.map((error) => error.message)).to.deep.equal([]);

            await h.dispute.resolveDisputeWait({ forkId });

            // the reduced fork has no window -> same-fork adoption lands again
            // once the fork update itself is on chain
            await h.assert.sync.onChainSnapshotAndPeersSameForkWait();
            await h.transition.advanceState();
            const posted = await h.transition.postSnapshotWait({
                peerIndex: 0
            });
            expect(posted, "snapshot posted on the reduced fork").to.not.equal(
                undefined
            );
            expect(await h.query.getOnChainSnapshotHash()).to.equal(
                posted!.hash
            );
        });
    });
});
