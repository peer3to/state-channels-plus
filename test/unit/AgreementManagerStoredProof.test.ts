import { localFinalizedView } from "@test/fixtures/ProofOwnerStaging";
import {
    assertAbortedInstallPublishesNoStoredProof,
    assertAuditKeepsStoredProof,
    assertGenesisResetStartsStoredProof,
    assertHeldReRootKeepsSuccessorStoredProof,
    assertNonChangeAdvanceKeepsOneHop,
    assertOldForkAdvanceKeepsActiveStoredProof,
    assertReRootKeepsHopAboveAnchor,
    assertSideBlockKeepsStagedStoredProof,
    assertStaleAbortKeepsResponder,
    assertSyncAdvancesStoredProof,
    assertSyncFoldsNonChangeHop,
    assertSyncKeepsNotNewerStoredProof
} from "@test/fixtures/StoredProofStaging";
import {
    readReceivedFinalHistory,
    servingSignedConflictAt,
    stageAnchoredHistory
} from "@test/fixtures/SyncProofStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

describe("Unit: AgreementManager stored proof", function () {
    it("S4: a sync to a later final point than the stored one → the install stores the served final point with its state", async function () {
        await assertSyncAdvancesStoredProof(TestSession.getHarness());
    });

    it("a sync from the own final point whose last hop changes no membership → the served final point replaces that hop, the stored proof holds one hop", async function () {
        await assertSyncFoldsNonChangeHop(TestSession.getHarness());
    });

    it("final points with no membership change → each replaces the last hop, the stored proof holds one hop at the latest final point", async function () {
        await assertNonChangeAdvanceKeepsOneHop(TestSession.getHarness());
    });

    it("S5: a sync to the final point already stored → the stored proof is unchanged", async function () {
        await assertSyncKeepsNotNewerStoredProof(TestSession.getHarness());
    });

    it("S6: a dispute audit stores a conflicting side block after the stored proof was staged → the install publishes the staged proof", async function () {
        await assertSideBlockKeepsStagedStoredProof(TestSession.getHarness());
    });

    it("S6: the stored proof changes after the sync staged its own → the install aborts, the state is not published and the staged proof is not written", async function () {
        await assertAbortedInstallPublishesNoStoredProof(
            TestSession.getHarness()
        );
    });

    it("S6: an install aborted because the stored proof changed meanwhile → no rejection, the responder is not blacklisted", async function () {
        await assertStaleAbortKeepsResponder(TestSession.getHarness());
    });

    it("A4: an audit verifies a later final point than the auditor's own → the stored proof is unchanged", async function () {
        await assertAuditKeepsStoredProof(TestSession.getHarness());
    });

    it("an advance of the old fork's stored proof after a fork change → nothing is written, the new fork's stored proof stays", async function () {
        await assertOldForkAdvanceKeepsActiveStoredProof(
            TestSession.getHarness()
        );
    });

    it("a re-root of the old fork's stored proof held across the successor fork's genesis install → nothing is written, the successor's stored proof stays", async function () {
        await assertHeldReRootKeepsSuccessorStoredProof(
            TestSession.getHarness()
        );
    });

    it("a re-root at the snapshot below the stored final point while the anchor's state and the blocks below the final point are pruned → the re-root from the stored own hop passes: the anchor moves there, the hop and the final point with its state are kept", async function () {
        await assertReRootKeepsHopAboveAnchor(TestSession.getHarness());
    });

    it("a reset at the genesis of a reduced fork → its stored proof is that genesis alone with its state, and the old fork's is gone", async function () {
        await assertGenesisResetStartsStoredProof(TestSession.getHarness());
    });

    it("the final history of a served proof that verified only from the anchor → its hop point above the anchor for both kills, proved exactly by its hop prefix; no other height is proved, and nothing is stored", async function () {
        const h = TestSession.getHarness();
        const { forkId, anchor, payload } = await stageAnchoredHistory(h, {
            blocksAfter: 2
        });
        const requester = h.getPeer(2);
        const localFinalized = (await localFinalizedView(h, requester.index))!;
        const served = await servingSignedConflictAt(
            h,
            payload,
            anchor,
            localFinalized.height
        );

        const history = await readReceivedFinalHistory(
            h,
            requester,
            forkId,
            served.payload,
            localFinalized.height - 1
        );

        expect(history).to.deep.equal({
            points: [
                {
                    height: localFinalized.height,
                    hash: String(served.finalSnapshot.hash),
                    proved: true
                }
            ],
            regressionHeights: [localFinalized.height],
            otherProved: false,
            unchanged: true
        });
    });
});
