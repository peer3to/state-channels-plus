import {
    assertAbortBeforeMergeTakesNothing,
    assertAbortDuringCommitEffectsKeepsInstall,
    assertAuditDuringUnmergedSyncReadsCanonicalView,
    assertAuditResultSurvivesRejectedSuccessorSync,
    assertFraudInReplayedTailKeepsView,
    assertLiveBlockDuringUnmergedSyncExecutedAtOnce,
    assertMissingReductionCandidateAfterSuccessorSyncStandsDown,
    assertNewerFinalityOfRejectedTailNotKept,
    assertOlderProofBelowTargetRejected,
    assertOlderProofKeepsView,
    assertProofBelowChainAnchorJudgedByTarget,
    assertReductionOfPriorForkDuringUnmergedSuccessorSync,
    assertRejectedContinuationKeepsView,
    assertRejectedSuccessorTailKeepsPriorFork,
    assertRejectedTailFromMemberAborts,
    assertRejectedTailFromUnrelatedPeerKeepsView,
    assertRejectedTailFromUnrelatedPeerOverChainAnchorCompletes,
    assertSignerDuringUnmergedSyncSeesCanonicalView,
    assertSyncAnswerDuringUnmergedSuccessorSync,
    assertSyncAnswerDuringUnmergedSyncServesCanonicalView,
    assertTailBlockOfAnotherForkRejected
} from "@test/fixtures/AtomicSyncStaging";
import {
    latestHeight,
    proofHeights,
    servedPayload,
    syncFromResponder
} from "@test/fixtures/MilestoneSyncStaging";
import { assertStaleBaseKeepsLocalState } from "@test/fixtures/MonotonicSyncInstallStaging";
import { stageFinalSideBranch } from "@test/fixtures/OldBranchTimeoutStaging";
import {
    assertHeldSyncInstallCommits,
    assertDisposalDuringSyncInstall,
    assertInstallReadFailureRestoresVm
} from "@test/fixtures/SyncInstallStaging";
import { stageSpectatorBehindUnfinalizedTail } from "@test/fixtures/SyncReplayBaseStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

// The dry run of a sync starts from a copy of the requester's own proof when
// its tip is at or above the replay base, else from the served base.

describe("Unit: SpectateService replay base", function () {
    it("requester's latest height equals the served base height → its own state is the replay base and it syncs to the tip", async function () {
        const h = TestSession.getHarness();
        const { forkId, spectator, responder, tip } =
            await stageSpectatorBehindUnfinalizedTail(h, {
                finalBlocksWhileCutOff: 0
            });
        const baseHeight = proofHeights(
            await servedPayload(h, responder, forkId)
        ).at(-1)![0];
        // premise - the requester stands exactly at the base
        expect(await latestHeight(h, spectator, forkId)).to.equal(baseHeight);
        expect(baseHeight).to.be.lessThan(tip);

        expect(
            await syncFromResponder(h, spectator, responder, forkId, tip)
        ).to.deep.equal({
            synced: true,
            rejections: [],
            blacklisted: false,
            latestHeight: tip
        });
        expect(
            await h
                .control(spectator)
                .query.getLatestStateMachineStateHash(forkId)
                .request()
        ).to.equal(
            await h
                .control(responder)
                .query.getLatestStateMachineStateHash(forkId)
                .request()
        );
    });

    it("requester's latest height one below the served base height → the served base is the replay base and it syncs to the tip", async function () {
        const h = TestSession.getHarness();
        const { forkId, spectator, responder, tip } =
            await stageSpectatorBehindUnfinalizedTail(h, {
                finalBlocksWhileCutOff: 1
            });
        const baseHeight = proofHeights(
            await servedPayload(h, responder, forkId)
        ).at(-1)![0];
        // premise - the requester stands one below the base
        expect(await latestHeight(h, spectator, forkId)).to.equal(
            baseHeight - 1
        );

        expect(
            await syncFromResponder(h, spectator, responder, forkId, tip)
        ).to.deep.equal({
            synced: true,
            rejections: [],
            blacklisted: false,
            latestHeight: tip
        });
        expect(
            await h
                .control(spectator)
                .query.getLatestStateMachineStateHash(forkId)
                .request()
        ).to.equal(
            await h
                .control(responder)
                .query.getLatestStateMachineStateHash(forkId)
                .request()
        );
    });

    it("the served base is below the requester's latest height but consumed more inbound → the served base is the replay base and the sync installs it", async function () {
        const h = TestSession.getHarness();
        const { forkId, bob, charlie, side } = await stageFinalSideBranch(h);

        expect(
            await syncFromResponder(h, bob, charlie, forkId, side.height)
        ).to.deep.equal({
            synced: true,
            rejections: [],
            blacklisted: false,
            latestHeight: side.height
        });
        expect(
            await h.control(bob).query.getLatestBlockHash(forkId).request()
        ).to.equal(side.hash);
    });

    describe("monotonic install", function () {
        it("requester jumped past the base through another source's sync, then a payload based there → local state kept, no install, the next live blocks execute with no fraud proof", async function () {
            await assertStaleBaseKeepsLocalState(
                TestSession.getHarness(),
                false
            );
        });

        it("pending joiner jumped past the base through another source's sync, then a payload based there → local state kept, stays pending, the next live blocks execute with no dispute", async function () {
            await assertStaleBaseKeepsLocalState(
                TestSession.getHarness(),
                true
            );
        });
    });

    describe("atomic outcome", function () {
        it("a spectator's sync whose last tail block, relayed by a participant, the dry run rejects → not synced, the relayer rejected and blacklisted, nothing of the payload kept or emitted, the spectator aborts", async function () {
            await assertRejectedTailFromMemberAborts(TestSession.getHarness());
        });

        it("a spectator's sync whose last tail block, relayed by an unrelated peer, the dry run rejects → not synced, the relayer rejected, blacklisted and disconnected, the view and status unchanged, nothing emitted, no abort; a participant's honest sync reaches the tip", async function () {
            await assertRejectedTailFromUnrelatedPeerKeepsView(
                TestSession.getHarness()
            );
        });

        it("the same rejected tail from an unrelated peer with the chain's anchor on the active fork past genesis → the sync completes: not synced, the relayer rejected and blacklisted, nothing of the payload kept or emitted, no abort", async function () {
            await assertRejectedTailFromUnrelatedPeerOverChainAnchorCompletes(
                TestSession.getHarness()
            );
        });

        it("provable fraud in a pending participant's dry-run tail → the fraud proof stored, the relayer of the invalid tail rejected and blacklisted, the view kept with nothing emitted, still pending; the requested dispute lands on that view with the fraud proof", async function () {
            await assertFraudInReplayedTailKeepsView(TestSession.getHarness());
            await TestSession.settleDetached();
        });

        it("a spectator whose tip is at the served base but whose final point is below the received one, relayed a tail the dry run rejects → not synced, the relayer rejected and blacklisted, neither the newer finality nor the accepted block kept, nothing emitted, no abort", async function () {
            await assertNewerFinalityOfRejectedTailNotKept(
                TestSession.getHarness()
            );
        });

        it("a live block gossiped while a verified sync waits for its merge → the live pipeline executes it at once on the canonical view; the merge then reaches the tip", async function () {
            await assertLiveBlockDuringUnmergedSyncExecutedAtOnce(
                TestSession.getHarness()
            );
        });

        it("an abort while a verified sync waits for its merge → nothing merged, signed, broadcast, reported or announced, no verdict on the responder", async function () {
            await assertAbortBeforeMergeTakesNothing(TestSession.getHarness());
        });

        it("an abort while the effects of an installed sync's accepted blocks run → the committed install is kept and the sync reports the abort, no verdict on the responder", async function () {
            await assertAbortDuringCommitEffectsKeepsInstall(
                TestSession.getHarness()
            );
        });

        it("the application's signer calls while a verified sync waits for its merge (a view call, the channel status, a transaction) → each answers at once from the canonical view, the transaction stamped with the canonical next height", async function () {
            await assertSignerDuringUnmergedSyncSeesCanonicalView(
                TestSession.getHarness()
            );
        });

        it("a peer's sync request while a verified sync waits for its merge → answered at once from the canonical view; after the merge the synced tip is served", async function () {
            await assertSyncAnswerDuringUnmergedSyncServesCanonicalView(
                TestSession.getHarness()
            );
        });

        it("a pending participant's dispute audit while a verified sync waits for its merge → its trusted start is the canonical final point, never the sync's newer one", async function () {
            await assertAuditDuringUnmergedSyncReadsCanonicalView(
                TestSession.getHarness()
            );
        });

        it("a spectator's relayed unfinalized tail block naming another fork than the proof's → the walk rejects the proof before the dry run: milestones invalid, the relayer blacklisted, nothing kept, the spectator aborts", async function () {
            await assertTailBlockOfAnotherForkRejected(
                TestSession.getHarness()
            );
        });

        it("a lagging participant's sync onto a reduced successor whose last tail block the dry run rejects → not synced, the relayer rejected and blacklisted, the fork, view and status unchanged, nothing of the successor held, nothing signed (no signer call) or broadcast, no abort", async function () {
            await assertRejectedSuccessorTailKeepsPriorFork(
                TestSession.getHarness()
            );
        });

        it("a lagging participant asked for the latest state while its own sync of the reduced successor waits for its merge → the disputed fork stays its active fork, it serves the successor computed from the disputed fork's window, the asker syncs, neither side blacklists the other", async function () {
            await assertSyncAnswerDuringUnmergedSuccessorSync(
                TestSession.getHarness()
            );
        });

        it("the chain's final reduction event of a lagging participant's disputed fork arrives while its sync of the successor waits for its merge → the participant reduces the fork itself and installs the successor, the sync then merges into it and the disputed fork is deleted; no abort", async function () {
            await assertReductionOfPriorForkDuringUnmergedSuccessorSync(
                TestSession.getHarness()
            );
        });

        it("a participant's own reduction finds no candidate after a sync installed the reduced successor → the reduction stands down on the left fork: no abort, no fatal error, the participant stays on the successor", async function () {
            await assertMissingReductionCandidateAfterSuccessorSyncStandsDown(
                TestSession.getHarness()
            );
        });

        it("an audit keeps the genesis of a successor a lagging participant does not hold, then its sync of that successor is rejected → the audited genesis stays with its full state, no proof of the successor is held and it is not taken for a fork the participant left", async function () {
            await assertAuditResultSurvivesRejectedSuccessorSync(
                TestSession.getHarness()
            );
        });
    });

    describe("continuation and older proofs", function () {
        it("a spectator holding the served base receives a tail whose first block is accepted and second rejected → the whole proof rejected: the first block not kept, the view unchanged, the relayer blacklisted, no abort", async function () {
            await assertRejectedContinuationKeepsView(TestSession.getHarness());
        });

        it("a participant served a valid proof ending below its own final point, no request target → view unchanged, nothing replayed, the responder not blacklisted", async function () {
            await assertOlderProofKeepsView(TestSession.getHarness());
        });

        it("a participant served a valid proof ending below its request target → proved height is below request, the responder blacklisted, view unchanged", async function () {
            await assertOlderProofBelowTargetRejected(TestSession.getHarness());
        });

        it("a spectator served a valid proof ending below the chain's anchor, no request target → not synced, no verdict on the responder, view unchanged, nothing emitted, no abort", async function () {
            await assertProofBelowChainAnchorJudgedByTarget(
                TestSession.getHarness(),
                false
            );
        });

        it("a spectator served a valid proof ending below the chain's anchor and below its explicit request target → proved height is below request, the responder blacklisted, nothing of the proof kept, the spectator aborts", async function () {
            await assertProofBelowChainAnchorJudgedByTarget(
                TestSession.getHarness(),
                true
            );
        });
    });

    describe("held install", function () {
        it("the held install commits and the sync reaches the tip", async function () {
            await assertHeldSyncInstallCommits(TestSession.getHarness());
        });

        it("runtime disposed while the install is held → nothing reaches the responder or another peer after the cut, the disposal is not held", async function () {
            await assertDisposalDuringSyncInstall(TestSession.getHarness());
        });

        it("a read of the install fails after its VM write → VM restored to the pre-install state, fork unchanged, the sync rejects with that error and no verdict on the responder", async function () {
            await assertInstallReadFailureRestoresVm(TestSession.getHarness());
        });
    });
});
