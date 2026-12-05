import { DisputeFraudProofType } from "@/types/sol-enums";
import { Codec, Type, hash, sleep } from "@/utils";
import { lastInitiatedDispute } from "@test/fixtures/AuditingDataAvailabilityStaging";
import { assertKilledOpenerSubmissionRace } from "@test/fixtures/DisputeSlashRecoveryStaging";
import {
    assertStateOnlyContribution,
    assertMissingWindowRefused
} from "@test/fixtures/DisputeWindowStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

/**
 * E2E Tests for Dispute Management
 *
 * Maps to: src/disputeManager/DisputeManager.ts
 *          src/stateManager/DisputeValidationService.ts
 *          src/stateManager/ValidationService.ts
 *          src/stateManager/validationStrategy/DisputeValidationStrategy.ts
 *
 * Tests dispute creation, validation, resolution, and fraud proof mechanisms.
 */
describe("E2E: Dispute Manager", function () {
    it("an accepted state contribution keeps its reason after the original opener is killed", async function () {
        await assertKilledOpenerSubmissionRace(
            TestSession.getHarness(),
            false,
            { killAfterAcceptance: true }
        );
    });
    it("a closed-window refusal rebuilds from a slash already delivered after construction", async function () {
        await assertKilledOpenerSubmissionRace(TestSession.getHarness(), true, {
            observeSlashBeforeRefusal: true
        });
    });

    it("a held state contribution survives an opener kill while the window stays open", async function () {
        await assertKilledOpenerSubmissionRace(TestSession.getHarness(), false);
    });
    it("a held state contribution refreshes authoritative slashes after the opener is killed and the window closes", async function () {
        await assertKilledOpenerSubmissionRace(TestSession.getHarness(), true);
    });

    it("a state-only contribution is accepted without auditing calldata in an existing window", async function () {
        await assertStateOnlyContribution(TestSession.getHarness(), false);
    });
    it("a state-only contribution is accepted with auditing calldata in an existing window", async function () {
        await assertStateOnlyContribution(TestSession.getHarness(), true);
    });
    it("a state-only contribution without an existing window is refused without a slash", async function () {
        await assertMissingWindowRefused(TestSession.getHarness(), false);
    });
    it("a state-only contribution after the evidence deadline is refused without a slash", async function () {
        await assertMissingWindowRefused(TestSession.getHarness(), true);
    });

    describe("Dispute Resolution and Fork Management", function () {
        it("should reduce invalid state transition disputes and create new fork", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetup({ peerCount: 4 });
            const forkId = h.activeForkId!;
            const nextPeer = await h.query.getNextPeerToWrite();
            await h.byzantine.submitInvalidStateTransitionBlock(nextPeer.index);
            // settled fork -> the dispute is final, no auditing calldata posted
            await h.assert.dispute.initiatedAndCommitedWait({
                initiatedWithAuditingData: false
            });
            const resolved = await h.dispute.resolveDisputeWait({ forkId });

            // every auditor judged the dispute valid and reached the same
            // successor and survivors
            await h.assert.storage.honestPeersStoredNoDisputeFraudProofs();
            await h.assert.dispute.auditorsAgree(resolved.newForkId);

            // the dispute bundled the offender's fraud proof into its multicall,
            // so applying it slashed them on-chain
            expect(await h.query.onChainSlashedParticipants()).to.include(
                nextPeer.address
            );
        });

        it("every honest peer racing to dispute the same invalid block lands its dispute", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetup({ peerCount: 4 });
            const forkId = h.activeForkId!;
            const offender = await h.query.getNextPeerToWrite();
            const disputers = h.peers
                .filter((peer) => peer.index !== offender.index)
                .map((peer) => peer.index);
            // Record each honest peer's upload while still sending it for real.
            const recorders = await Promise.all(
                disputers.map((index) =>
                    h.rpcStub.recordDisputeSubmissions(index, { forward: true })
                )
            );
            try {
                await h.byzantine.submitInvalidStateTransitionBlock(
                    offender.index
                );
                // Every honest disputer lands in the window, including the
                // ones whose transactions execute after another's dispute.
                await h.assert.dispute.initiatedAndCommitedWait({
                    peersIndices: disputers,
                    expectedCount: disputers.length,
                    initiatedWithAuditingData: false
                });
                // A fraud-proof upload carries its estimate plus the replay
                // requirement, so the replayed transition gets its full budget.
                const replayGas =
                    await h.channelManager.getStateTransitionReplayGas();
                for (const recorder of recorders)
                    for (const submission of await recorder.submissions()) {
                        expect(submission.method).to.equal(
                            "multicallBestEffortLast"
                        );
                        expect(submission.gasLimit).to.not.equal(null);
                        expect(
                            BigInt(submission.gasLimit!) > replayGas
                        ).to.equal(true);
                    }
                await h.dispute.resolveDisputeWait({ forkId });
                // the first commitment surfaces the pause ceiling of three
                // chain evidence periods; the later commitments on the fork
                // neither restart nor extend it
                const evidenceTime = Number(
                    await h.channelManager.getEvidenceTime()
                );
                for (const index of disputers) {
                    const started = h.getPeer(index).eventSpies.disputeStarted!;
                    expect(started.callCount).to.equal(1);
                    expect(started.firstCall.args).to.deep.equal([
                        3 * evidenceTime
                    ]);
                }
            } finally {
                await Promise.all(
                    recorders.map((recorder) => recorder.restore())
                );
            }
        });

        it("should post a dispute WITH auditing calldata on a pending-join fork", async function () {
            const h = TestSession.getHarness();
            // "calldata-backed" = the pending inbound join leaves the head
            // not-final-by-everyone, so the dispute's postedAuditingData is true
            // and dispute() takes the with-calldata upload. shorter evidence
            // time keeps the real resolve under budget
            await h.scenario.preDisputeSetupCalldataPath({
                timeConfig: { evidenceTime: 6 }
            });
            const offender = await h.query.getNextPeerToWrite();

            await h.byzantine.submitInvalidStateTransitionBlock(offender.index);
            await h.assert.dispute.initiatedAndCommitedWait({
                initiatedWithAuditingData: true
            });
            await h.dispute.resolveDisputeWait({
                forkId: h.activeForkId!,
                syntheticOnChainParticipants: 1
            });

            expect(await h.query.onChainSlashedParticipants()).to.include(
                offender.address
            );
        });

        it("should post updated state snapshot after fork resolution", async function () {
            const h = TestSession.getHarness();
            await h.scenario.fourPeersDisputeResolutionAndSnapshotUpdateWait();

            await h.assert.sync.onlyHonestPeersInSync();
            // the post below proves this tip: it must be final in every view
            await h.transition.fromHonestPeersOnly((c) => c.add(1), {
                waitForFinalization: true
            });
            h.event.resetEventSpies();
            const expectedSnapshot2 = await h.transition.postSnapshot({
                peerIndex: 0
            });

            await h.assert.snapshot.localSnapshotsChangedDetached({
                expectedSnapshot: expectedSnapshot2
            });
            return;
        });
    });

    describe("Writer Timeout on a Pending-Join Fork", function () {
        // the DisputeManager branch it exercises (no fraud proof + calldata ->
        // uploadDisputeWithCalldata) is pinned directly by
        // test/unit/DisputeManager.test.ts; enable this workflow regression once
        // the reduction race below is handled.
        // skipped: flaky - exposes a real product bug (~10% of runs), not a test
        // defect. see the KNOWN RACE note below: a losing peer's reduceAndFinalize
        // reverts ErrorDisputeInboundMessageBlocksInvalid on the reduction path and
        // it's rethrown into a fire-and-forget promise -> unhandled detached
        // rejection.
        // https://trello.com/c/MUwszX7B
        it.skip("should dispute a timed-out writer on a pending-join fork with auditing calldata", async function () {
            const h = TestSession.getHarness();

            // a pending inbound join leaves the head not-final-by-everyone, so a
            // dispute here carries postedAuditingData=true (auditing calldata)
            await h.scenario.preDisputeSetupCalldataPath({
                timeConfig: { chainFallbackTime: 2 }
            });

            // no block is produced -> the next writer's turn lapses -> the honest
            // peers dispute the timed-out writer. a timeout has no fraud proof, so
            // on this calldata-backed fork dispute() takes the no-multicall +
            // uploadDisputeWithCalldata path (the branch this test covers)
            const darkWriter = await h.query.getNextPeerToWrite();
            const disputers = h.peers
                .filter((p) => p.index !== darkWriter.index)
                .map((p) => p.index);
            await h.assert.dispute.initiatedAndCommitedWait({
                peersIndices: disputers,
                expectedCount: disputers.length,
                initiatedWithAuditingData: true // the calldata upload we wanted
            });

            // after commit every honest peer runs a fire-and-forget reduction to
            // settle the fork; one wins. KNOWN RACE: a losing peer precomputed its
            // reduce, but the on-chain reduceAndFinalize re-reduces against an
            // advanced window and reverts ErrorDisputeInboundMessageBlocksInvalid;
            // the reduction path doesn't handle that error -> it rethrows into a
            // fire-and-forget promise -> unhandled detached rejection (~10% of runs)
            await h.dispute.resolveDisputeWait({
                forkId: h.activeForkId!,
                honestPeerIndices: disputers,
                assertMaliciousRemoved: false,
                syntheticOnChainParticipants: 1
            });
        });
    });

    describe("Fraud Proof Detection", function () {
        it("should kill a spam dispute with no legitimate enforcement basis", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetup({
                timeConfig: { evidenceTime: 6 }
            });
            const forkId = h.activeForkId!;

            // Post a dispute from peer 1 that is internally valid but has no legitimate
            // enforcement basis: no timeout, no on-chain slashes, no self-removal.
            await h.tamper.postTamperedDispute(1, (dispute) => {
                dispute.input.timeout.participant =
                    "0x0000000000000000000000000000000000000000";
                dispute.input.onChainSlashes = [];
                dispute.input.selfRemoval = false;
                dispute.input.requireExistingDisputeWindow = false;
            });

            await h.event.waitForAllPeers("onDisputeKilled", 1, {
                mode: "atLeast"
            });

            await h.assert.storage.honestPeersStoredDisputeFraudProofDetached({
                disputeFraudProofType:
                    DisputeFraudProofType.InvalidDisputeReason
            });

            const resolved = await h.dispute.resolveDisputeWait({ forkId });
            await h.assert.dispute.auditorsAgree(resolved.newForkId);
        });

        it("should reject dispute when auditing data is partial and state proof invalid", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetupCalldataPath();
            const forkId = h.activeForkId!;

            await h.tamper.postTamperedDispute(
                3,
                (dispute, _disputeConfirmation, auditingData) => {
                    if (!auditingData) {
                        throw new Error("Expected dispute auditing data");
                    }
                    if (!dispute.postedAuditingData) {
                        throw new Error(
                            "Expected calldata-backed dispute for partial auditing data test"
                        );
                    }
                    if (dispute.input.stateProof.milestones.length === 0) {
                        throw new Error(
                            "Expected milestone-backed state proof"
                        );
                    }

                    auditingData.milestoneSnapshots = [];
                    dispute.input.disputeAuditingDataHash = hash(
                        Codec.encode(auditingData, Type.DisputeAuditingData)
                    );
                }
            );

            await h.event.waitForPeers("onDisputeKilled", [0], 1, {
                mode: "atLeast"
            });
            await h.assert.storage.honestPeersStoredDisputeFraudProofDetached({
                disputeFraudProofType:
                    DisputeFraudProofType.DisputeInvalidStateProof
            });
            const resolved = await h.dispute.resolveDisputeWait({
                forkId,
                syntheticOnChainParticipants: 1
            });
            await h.assert.dispute.auditorsAgree(resolved.newForkId);
        });

        it("should reject dispute when full auditing data reconstructed but both commitment and state proof are invalid", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetup({
                timeConfig: { evidenceTime: 6 }
            });
            const forkId = h.activeForkId!;
            const dispute = await h.byzantine.tamperedDisputeDoubleFault(1);
            // settled fork -> the dispute posts no auditing calldata
            expect(dispute.postedAuditingData).to.equal(false);
            await h.event.waitForAllPeers("onDisputeKilled", 1, {
                mode: "atLeast"
            });
            await h.assert.storage.honestPeersStoredDisputeFraudProofDetached({
                disputeFraudProofType:
                    DisputeFraudProofType.DisputeInvalidStateProof
            });
            const resolved = await h.dispute.resolveDisputeWait({ forkId });
            await h.assert.dispute.auditorsAgree(resolved.newForkId);
        });
    });

    describe("Partial Syncing via Dispute Validation", function () {
        it("recovers an expired posted-data dispute and reduces from persisted proof data", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetupCalldataPath({
                timeConfig: { evidenceTime: 3 }
            });
            const disputedForkId = h.activeForkId;
            if (!disputedForkId) throw new Error("Expected an active fork");

            const nextPeer = await h.query.getNextPeerToWrite();
            // Keep the next block producer connected so the setup transition
            // advances; account allocation can change which index owns the turn.
            const missedPeerIndex = [2, 3, 0].find(
                (peerIndex) => peerIndex !== nextPeer.index
            );
            if (missedPeerIndex === undefined) {
                throw new Error("Expected a non-producing peer to disconnect");
            }
            const connectedPeerIndices = h.peers
                .map((peer) => peer.index)
                .filter((peerIndex) => peerIndex !== missedPeerIndex);
            for (const peer of h.peers) {
                await h.control(peer).stub.stubHoldReductionTasks().request();
            }
            const restoreEvents = await h.rpcStub.holdDisputeCommittedEvents(
                missedPeerIndex,
                {
                    passFirst: false
                }
            );
            await h.dispute.suppressDisputeInitiation([
                h.getPeer(missedPeerIndex).index
            ]);
            await h.byzantine.blacklistAndDisconnect(missedPeerIndex);
            await h.transition.advanceState({
                waitForPeers: connectedPeerIndices
            });
            await h.byzantine.submitDoubleSignBlock(1);
            await h.event.waitForDisputeFromAnyPeer(connectedPeerIndices);
            const initiatingPeer = connectedPeerIndices
                .map((peerIndex) => h.getPeer(peerIndex))
                .find(
                    (peer) =>
                        (peer.eventSpies.onInitiatingDispute?.callCount ?? 0) >
                        0
                );
            if (!initiatingPeer)
                throw new Error("Expected a dispute initiator");
            const initiatedDispute =
                initiatingPeer.eventSpies.onInitiatingDispute!.lastCall.args[1];
            if (!initiatedDispute.postedAuditingData) {
                throw new Error("Expected a calldata-backed dispute");
            }
            await h.event.waitForPeers(
                "onDisputeCommitted",
                connectedPeerIndices,
                1,
                {
                    mode: "atLeast",
                    timeoutMs: h.event.protocolEventTimeoutMs({
                        withFirstBlockGrace: true
                    })
                }
            );

            await sleep(h.event.evidencePeriodWaitMs());
            // The peer missed the event while disconnected, then reconnects so
            // event recovery can fetch the committed dispute payloads.
            // The missed peer↔connected-peer bans are reversed after the
            // dispute commits so the missed peer can recover its event.
            await h.network.reconnectPeers([missedPeerIndex]);
            await restoreEvents(false);
            const missedPeer = h.getPeer(missedPeerIndex);
            const recoveredCount = await h
                .control(missedPeer)
                .dispute.recoverCommittedDisputes(disputedForkId)
                .request();
            if (recoveredCount === null || recoveredCount < 1) {
                throw new Error("Expected at least one recovered dispute");
            }
            await h.assert.storage.storedDisputeConfirmationsWait({
                peerIndices: [missedPeerIndex],
                forkId: disputedForkId
            });

            for (const peerIndex of connectedPeerIndices) {
                await h
                    .control(h.getPeer(peerIndex))
                    .stub.restoreReductionTasks(false)
                    .request();
            }
            h.event.resetEventSpies();
            await h
                .control(missedPeer)
                .stub.restoreReductionTasks(true)
                .request();
            const reducedForkId = await h
                .control(missedPeer)
                .dispute.awaitReduction(disputedForkId)
                .request();
            if (!reducedForkId || reducedForkId === disputedForkId) {
                throw new Error(
                    "Expected the recovered expired dispute to reduce to a new fork"
                );
            }

            // The recovered peer posts the new-fork snapshot, which starts
            // reduction from the snapshot event on the connected peers. The
            // forwarded hook fires only after each real handler has settled.
            await h.event.waitForPeers(
                "onStateSnapshotUpdated",
                connectedPeerIndices,
                1,
                { mode: "atLeast" }
            );

            const hostErrors = await h.quiesceHosts();
            if (hostErrors.length > 0) throw hostErrors[0];
        });

        it("should have missing state Storage when peer receives dispute with blocks it doesn't have", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);
            await h.assert.sync.peersInSyncWait();
            h.event.resetEventSpies();
            // the reduced fork's genesis would hold the replayed state
            const reduction = await h.rpcStub.holdReductionRace(2);
            await h.byzantine.stubBroadcast(1);
            await h.transition.advanceState({ waitForSync: false });

            await h.assert.sync.peerBlockHeightGreaterThan(1, 2);
            await h.assert.sync.blockHeight({
                expectedHeight: 0,
                peerIndices: [0, 2]
            });
            await h.assert.sync.blockHeight({
                expectedHeight: 1,
                peerIndices: [1]
            });
            const forkId = h.activeForkId;
            await h.byzantine.submitInvalidStateTransitionBlock(0);

            await h.event.waitForPeers("onDisputeCommitted", [1, 2], 2, {
                mode: "atLeast"
            });

            // Height should remain, the same, but the state should be held:
            // in an audit result, the replayed block stays out of storage
            await h.assert.sync.blockHeight({
                expectedHeight: 0,
                peerIndices: [0, 2]
            });
            const { dispute } = lastInitiatedDispute(h, 1);
            await h.assert.storage.honestPeersHoldDisputeLatestStateWait({
                dispute,
                replayingPeerIndices: [2]
            });
            await reduction.release({
                replayEvents: false,
                keepTasksHeld: true
            });
            if (forkId != h.activeForkId) {
                throw new Error("ForkId not the same after sync");
            }
        });

        it("should handle valid dispute when validating peer is missing snapshot data", async function () {
            // TODO
            // This is NOT a good test, since peer 2 will try and timeout peer 0 and while doing so will fetch on-chain block (and run it through the pipeline) while checking race condition (calldata posted)
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 0);
            await h.byzantine.stubCalldataHandler(2);
            // the reduced fork's genesis would hold the replayed state
            const reduction = await h.rpcStub.holdReductionRace(2);
            await h.byzantine.blacklistAndDisconnect(2);
            h.event.resetEventSpies();

            await h.transition.advanceState({ waitForPeers: [0, 1], count: 2 });
            await h.event.waitForDisputeFromAnyPeer([0, 1]);
            const disputerIndex =
                h.event.getEventCallCount(0, "onInitiatingDispute") > 0 ? 0 : 1;
            const { dispute } = lastInitiatedDispute(h, disputerIndex);
            // peer 2 replays the dispute's tail in memory: the latest state is
            // its audit result, its block history gains nothing
            await h.assert.storage.honestPeersHoldDisputeLatestStateWait({
                dispute,
                replayingPeerIndices: [2]
            });
            await reduction.release({
                replayEvents: false,
                keepTasksHeld: true
            });
            await h.byzantine.restoreCalldataHandler(2);
        });
    });
});
