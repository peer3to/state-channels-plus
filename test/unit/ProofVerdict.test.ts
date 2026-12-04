import {
    ConflictBasis,
    ConflictLoser,
    MergeResult,
    ProofTier
} from "@/stateProof/types";
import {
    servedPayload,
    syncFromResponder
} from "@test/fixtures/MilestoneSyncStaging";
import {
    assertHonestProofPassesFromEarlierFinalPoints,
    StagedHistory,
    stageProofBelowFinalPointWithLateSignature
} from "@test/fixtures/MinimalProofStaging";
import { stageSourcesAtTwoFinalPoints } from "@test/fixtures/MonotonicSyncInstallStaging";
import { localFinalizedView } from "@test/fixtures/ProofOwnerStaging";
import {
    applyAndReadFinalPoint,
    applyFinalPointOverOwnSignedTail,
    classifyPayload,
    classifyProof,
    ownProof,
    withMilestone
} from "@test/fixtures/ProofVerdictStaging";
import {
    lastServedBlock,
    servingSignedConflictAt,
    stageAnchoredHistory,
    stageOwnFinalPointBehindMissedTopUp,
    stageOwnHistoryBehindServedInbound,
    stageRelinkedHistoryOverMissedTopUp
} from "@test/fixtures/SyncProofStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

// The verdict of a received proof against the node's record (`apply`, its
// install declined).
// Staged histories hold peer 0 (member A) as the node; the channel cases
// stage a member, a spectator and a pending joiner. Cells a role cannot
// reach: a spectator or a pending joiner signs no block (no `lostOwnBlock`)
// and holds no own final history a conflict below its final point can
// lose against before it follows or installs one.
describe("Unit: StateProofModule received proof verdicts", function () {
    describe("a member", function () {
        it("its own proof → known at its final point, nothing to replay, the record stays", async function () {
            const h = TestSession.getHarness();
            const history = await StagedHistory.start(h);
            await history.appendAndAdvance([
                { members: "ABC" },
                { members: "ABC" }
            ]);
            const before = await history.storedRecord();

            const verdict = await classifyProof(
                h,
                h.getPeer(0),
                await ownProof(h, h.getPeer(0))
            );

            expect(verdict).to.deep.include({
                kind: "known",
                isBelowFinalPoint: false,
                tier: ProofTier.LocalFinalized,
                replayHeights: []
            });
            expect(await history.storedRecord()).to.equal(before);
        });

        it("its final block served without its own signature, from before that signature arrived → known at its final point, not compacted", async function () {
            const h = TestSession.getHarness();
            const history = await StagedHistory.start(h);
            await history.append({ members: "ABC", signers: "BC" });
            // the responder's proof: block 0 as the last run, B and C only
            const servedBeforeOwnSignature = await ownProof(h, h.getPeer(0));
            await history.sign(0, "A");
            await history.advance();
            expect(
                await history.finalizedHeight(),
                "premise: block 0 is the own final point"
            ).to.equal(0);
            const before = await history.storedRecord();

            const verdict = await classifyProof(
                h,
                h.getPeer(0),
                servedBeforeOwnSignature
            );

            expect(verdict).to.deep.include({
                kind: "known",
                isBelowFinalPoint: false,
                tier: ProofTier.LocalFinalized,
                replayHeights: []
            });
            expect(await history.storedRecord()).to.equal(before);
        });

        it("a proof without its milestone snapshots → invalid, milestones invalid", async function () {
            const h = TestSession.getHarness();
            const history = await StagedHistory.start(h);
            await history.appendAndAdvance([
                { members: "ABC" },
                { members: "ABC" }
            ]);
            const proof = await ownProof(h, h.getPeer(0));

            const verdict = await classifyProof(h, h.getPeer(0), {
                ...proof,
                encodedMilestoneSnapshots: []
            });

            expect(verdict).to.deep.include({
                kind: "invalid",
                reason: "milestones invalid",
                tier: null
            });
        });

        it("the same final point proven with fewer hops (a late signature lets the exit hop go) → compacted, the record stays until the merge", async function () {
            const h = TestSession.getHarness();
            const history = await StagedHistory.start(h);
            await history.appendAndAdvance([
                { members: "ABC" },
                { members: "AB", signers: "CAB" },
                { members: "AB" },
                { members: "AB" }
            ]);
            const withExitHop = await history.storedRecord();
            await history.sign(3, "C");
            const compactProof = await ownProof(h, h.getPeer(0));
            await history.restoreRecord(withExitHop);

            const verdict = await classifyProof(h, h.getPeer(0), compactProof);

            expect(verdict).to.deep.include({
                kind: "compacted",
                tier: ProofTier.LocalFinalized
            });
            expect(await history.hops()).to.deep.equal(["1 ABC", "3 AB"]);
        });

        it("the same final point proven with more hops than the record → known, not compacted", async function () {
            const h = TestSession.getHarness();
            const history = await StagedHistory.start(h);
            await history.appendAndAdvance([
                { members: "ABC" },
                { members: "AB", signers: "CAB" },
                { members: "AB" },
                { members: "AB" }
            ]);
            const proofWithExitHop = await ownProof(h, h.getPeer(0));
            await history.sign(3, "C");

            const verdict = await classifyProof(
                h,
                h.getPeer(0),
                proofWithExitHop
            );

            expect(verdict).to.deep.include({
                kind: "known",
                isBelowFinalPoint: false
            });
            expect(await history.hops()).to.deep.equal(["3 ABC"]);
        });

        it("a block above its final point that it signed and does not hold → lostOwnBlock at that height", async function () {
            const h = TestSession.getHarness();
            const history = await StagedHistory.start(h);
            await history.appendAndAdvance([
                { members: "ABC" },
                { members: "ABC" }
            ]);
            const proof = await ownProof(h, h.getPeer(0));
            await history.stage({ members: "ABC", signers: "BA" });

            const verdict = await classifyProof(h, h.getPeer(0), proof, [
                history.confirmationOf(2)
            ]);

            expect(verdict).to.deep.include({
                kind: "lostOwnBlock",
                lostHeight: 2,
                replayHeights: [2]
            });
        });

        it("a block above its final point that it did not sign and does not hold → known at its final point, that block to replay", async function () {
            const h = TestSession.getHarness();
            const history = await StagedHistory.start(h);
            await history.appendAndAdvance([
                { members: "ABC" },
                { members: "ABC" }
            ]);
            const proof = await ownProof(h, h.getPeer(0));
            await history.stage({ members: "ABC", signers: "BC" });

            const verdict = await classifyProof(h, h.getPeer(0), proof, [
                history.confirmationOf(2)
            ]);

            expect(verdict).to.deep.include({
                kind: "known",
                isBelowFinalPoint: false,
                replayHeights: [2]
            });
        });

        it("a received final block at the height of an executed tail block, with another hash → conflict from the final point: same height, its own block loses", async function () {
            const h = TestSession.getHarness();
            const history = await StagedHistory.start(h);
            await history.appendAndAdvance([{ members: "ABC" }]);
            const proof = await ownProof(h, h.getPeer(0));
            await history.append({ members: "ABC", signers: "A" });
            const other = await history.alternativeAt(
                { members: "ABC", signers: "BCA" },
                1
            );

            const verdict = await classifyProof(
                h,
                h.getPeer(0),
                withMilestone(proof, other)
            );

            expect(verdict).to.deep.include({
                kind: "conflict",
                basis: ConflictBasis.SameHeight,
                loser: ConflictLoser.Own,
                isFromFinalPoint: true
            });
        });

        it("a proof that ends below its final point → known below the final point", async function () {
            const h = TestSession.getHarness();
            const { payload } = await stageAnchoredHistory(h, {
                blocksAfter: 1
            });
            await h.transition.advanceState({
                count: 2,
                waitForPeers: [0, 1, 2],
                waitForFinalization: true
            });

            const verdict = await classifyPayload(h, h.getPeer(2), payload);

            expect(verdict).to.deep.include({
                kind: "known",
                isBelowFinalPoint: true
            });
        });

        it("a proof that ends below its final point and proves an earlier exit hop with a signature its record lacks → known below the final point, with a compaction one hop smaller; the record stays", async function () {
            const h = TestSession.getHarness();
            const history = await StagedHistory.start(h);
            const proof = await stageProofBelowFinalPointWithLateSignature(
                history,
                h
            );
            const before = await history.storedRecord();

            const verdict = await classifyProof(h, h.getPeer(0), proof);

            expect(verdict).to.deep.include({
                kind: "known",
                isBelowFinalPoint: true,
                compactionHopCount: 2
            });
            expect(await history.storedRecord()).to.equal(before);
        });

        it("a proof that ends below its final point with the same hops as its record there → known below the final point, no compaction", async function () {
            const h = TestSession.getHarness();
            const history = await StagedHistory.start(h);
            await history.appendAndAdvance([
                { members: "ABC" },
                { members: "AB", signers: "CAB" },
                { members: "AB" },
                { members: "A", signers: "BA" }
            ]);
            const proof = await ownProof(h, h.getPeer(0));
            await history.appendAndAdvance([
                { members: "A" },
                { members: "A" }
            ]);
            expect(await history.hops(), "premise").to.deep.equal([
                "1 ABC",
                "3 AB",
                "5 A"
            ]);

            const verdict = await classifyProof(h, h.getPeer(0), proof);

            expect(verdict).to.deep.include({
                kind: "known",
                isBelowFinalPoint: true,
                compactionHopCount: null
            });
        });

        it("a member applies the compaction of a proof below its final point → its record keeps its final point, with the received hop and its own hop above it", async function () {
            const h = TestSession.getHarness();
            const history = await StagedHistory.start(h);
            const proof = await stageProofBelowFinalPointWithLateSignature(
                history,
                h
            );
            const finalHeightBefore = await history.finalizedHeight();

            const verdict = await classifyProof(h, h.getPeer(0), proof, [], {
                applyCompaction: true
            });

            expect(verdict.isCompacted).to.equal(true);
            expect(await history.hops()).to.deep.equal(["3 ABC", "5 A"]);
            expect(await history.finalizedHeight()).to.equal(finalHeightBefore);
        });

        it("a threshold-final block at its own final height that conflicts with its final block, killed in both directions → conflict below the final point, both lose", async function () {
            const h = TestSession.getHarness();
            const { anchor, payload } = await stageAnchoredHistory(h, {
                blocksAfter: 2
            });
            const requester = h.getPeer(2);
            const localFinalized = (await localFinalizedView(
                h,
                requester.index
            ))!;
            const conflicting = await servingSignedConflictAt(
                h,
                payload,
                anchor,
                localFinalized.height
            );

            const verdict = await classifyPayload(
                h,
                requester,
                conflicting.payload
            );

            expect(verdict).to.deep.include({
                kind: "conflict",
                basis: ConflictBasis.SameHeight,
                loser: ConflictLoser.Both,
                isFromFinalPoint: false
            });
        });

        it("a final point at its own final height that consumed a JOIN more → conflict below the final point, both histories lose: the conflict kill compares no inbound heights, so each final point kills the other history", async function () {
            const h = TestSession.getHarness();
            const staged = await stageOwnHistoryBehindServedInbound(h);

            const verdict = await classifyPayload(
                h,
                staged.requester,
                staged.served.payload
            );

            expect(verdict).to.deep.include({
                kind: "conflict",
                loser: ConflictLoser.Both,
                isFromFinalPoint: false
            });
        });
    });

    describe("a spectator", function () {
        it("below both served final points → the later one is extended, walked from its own final point", async function () {
            const h = TestSession.getHarness();
            const { forkId, observer, ahead } =
                await stageSourcesAtTwoFinalPoints(h, false);

            const verdict = await classifyPayload(
                h,
                observer,
                await servedPayload(h, ahead, forkId)
            );

            expect(verdict).to.deep.include({
                kind: "extended",
                tier: ProofTier.LocalFinalized
            });
        });

        it("after installing the later final point, the earlier one → known", async function () {
            const h = TestSession.getHarness();
            const { forkId, observer, ahead, behind, tip } =
                await stageSourcesAtTwoFinalPoints(h, false);
            const behindPayload = await servedPayload(h, behind, forkId);
            await syncFromResponder(h, observer, ahead, forkId, tip);

            const verdict = await classifyPayload(h, observer, behindPayload);

            expect(verdict.kind).to.equal("known");
        });

        it("a continuation it cannot check from its final point, which passes only from the chain's start below it with no kill → undecided", async function () {
            const h = TestSession.getHarness();
            const staged = await stageOwnFinalPointBehindMissedTopUp(h);
            try {
                const verdict = await classifyPayload(
                    h,
                    staged.requester,
                    await servedPayload(h, h.getPeer(0), staged.forkId)
                );

                expect(verdict).to.deep.include({
                    kind: "undecided",
                    tier: ProofTier.Chain
                });
            } finally {
                await staged.hold.release();
                await staged.restoreGossip();
            }
        });

        it("its history relinked with every block signed a second time, with no kill in either direction → conflict at the same heights with no loser", async function () {
            const h = TestSession.getHarness();
            const staged = await stageRelinkedHistoryOverMissedTopUp(h);
            try {
                const verdict = await classifyPayload(
                    h,
                    staged.requester,
                    staged.payload
                );

                expect(verdict).to.deep.include({
                    kind: "conflict",
                    basis: ConflictBasis.SameHeight,
                    loser: null,
                    isFromFinalPoint: false
                });
            } finally {
                await staged.hold.release();
                await staged.restoreGossip();
            }
        });
    });

    describe("a pending joiner", function () {
        it("below both served final points → the later one is extended, walked from its own final point", async function () {
            const h = TestSession.getHarness();
            const { forkId, observer, ahead } =
                await stageSourcesAtTwoFinalPoints(h, true);

            const verdict = await classifyPayload(
                h,
                observer,
                await servedPayload(h, ahead, forkId)
            );

            expect(verdict).to.deep.include({
                kind: "extended",
                tier: ProofTier.LocalFinalized
            });
        });

        it("after installing the later final point, the earlier one → known", async function () {
            const h = TestSession.getHarness();
            const { forkId, observer, ahead, behind, tip } =
                await stageSourcesAtTwoFinalPoints(h, true);
            const behindPayload = await servedPayload(h, behind, forkId);
            await syncFromResponder(h, observer, ahead, forkId, tip);

            const verdict = await classifyPayload(h, observer, behindPayload);

            expect(verdict.kind).to.equal("known");
        });
    });

    describe("the final point never moves down or changes at one height (I3)", function () {
        it("a member applies a proof that ends below its final point → its final point stays", async function () {
            const h = TestSession.getHarness();
            const { payload } = await stageAnchoredHistory(h, {
                blocksAfter: 1
            });
            await h.transition.advanceState({
                count: 2,
                waitForPeers: [0, 1, 2],
                waitForFinalization: true
            });

            const outcome = await applyAndReadFinalPoint(
                h,
                h.getPeer(2),
                payload
            );

            expect(outcome.before!.height, "premise").to.be.greaterThan(
                lastServedBlock(payload).height
            );
            expect(outcome.after).to.deep.equal(outcome.before);
        });

        it("a member applies a final point at its own final height that differs from its final block → not installed, its final point stays", async function () {
            const h = TestSession.getHarness();
            const { anchor, payload } = await stageAnchoredHistory(h, {
                blocksAfter: 2
            });
            const requester = h.getPeer(2);
            const localFinalized = (await localFinalizedView(
                h,
                requester.index
            ))!;
            const conflicting = await servingSignedConflictAt(
                h,
                payload,
                anchor,
                localFinalized.height
            );

            const outcome = await applyAndReadFinalPoint(
                h,
                requester,
                conflicting.payload
            );

            expect(outcome.accepted).to.equal(false);
            expect(outcome.after).to.deep.equal(localFinalized);
        });
    });

    describe("a write never drops a tail block this node signed (I4)", function () {
        it("a final point at the height of a tail block it signed, committing another snapshot → not installed, its own tail block and final point stay", async function () {
            const outcome = await applyFinalPointOverOwnSignedTail(
                TestSession.getHarness()
            );

            expect(outcome.tailBefore?.isSignedByRequester, "premise").to.equal(
                true
            );
            expect(outcome.accepted).to.equal(false);
            expect(outcome.tailAfter).to.deep.equal(outcome.tailBefore);
            expect(outcome.after).to.deep.equal(outcome.before);
        });
    });

    // The verdict is given outside the state mutex and the merge runs under
    // it: what the node executed or stored in between is checked again.
    describe("a merge after the verdict", function () {
        it("an own block executed after the verdict at the height of the received final block → the merge aborts, the own block stays", async function () {
            const h = TestSession.getHarness();
            const history = await StagedHistory.start(h);
            await history.appendAndAdvance([{ members: "ABC" }]);
            const proof = await ownProof(h, h.getPeer(0));
            const other = await history.alternativeAt(
                { members: "ABC", signers: "BCA" },
                1
            );

            const merged = await history.appendBetweenVerdictAndMerge(
                {
                    ...withMilestone(proof, other),
                    encodedFinalizedState: other.encodedState
                },
                { members: "ABC", signers: "A" }
            );

            expect(merged.result, "premise: the verdict installs").to.not.equal(
                null
            );
            expect(merged.result).to.equal(MergeResult.Aborted);
            expect(await history.executedHashAt(1)).to.equal(history.hashOf(1));
        });

        it("the stored proof moves past the received final point while the merge stages its own → merged, the later record stays", async function () {
            const h = TestSession.getHarness();
            const history = await StagedHistory.start(h);
            await history.appendAndAdvance([{ members: "ABC" }]);
            const earlier = await history.storedRecord();
            await history.appendAndAdvance([{ members: "ABC" }]);
            const proof = await ownProof(h, h.getPeer(0));
            await history.appendAndAdvance([{ members: "ABC" }]);
            const later = await history.storedRecord();
            await history.restoreRecord(earlier);

            const merged = await history.mergeWhileRecordMoves(proof, later);

            expect(merged.result).to.equal(MergeResult.Merged);
            expect(await history.storedRecord()).to.equal(later);
        });
    });

    describe("an honest proof passes from every earlier final point (property)", function () {
        it("a random history, seed 5 → the whole proof passes from each earlier final point: never undecided, never a conflict", async function () {
            await assertHonestProofPassesFromEarlierFinalPoints(
                TestSession.getHarness(),
                5
            );
        });

        it("a random history, seed 6 → the whole proof passes from each earlier final point: never undecided, never a conflict", async function () {
            await assertHonestProofPassesFromEarlierFinalPoints(
                TestSession.getHarness(),
                6
            );
        });

        it("a random history, seed 9 → the whole proof passes from each earlier final point: never undecided, never a conflict", async function () {
            await assertHonestProofPassesFromEarlierFinalPoints(
                TestSession.getHarness(),
                9
            );
        });
    });
});
