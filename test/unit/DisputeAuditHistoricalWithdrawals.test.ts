import StateSnapshot from "@/models/StateSnapshot";
import { DisputeFraudProofType } from "@/types/sol-enums";
import { Codec, hash, Type } from "@/utils";
import { killedDisputeLogs } from "@test/fixtures/DisputeWindowWorkflowStaging";
import { stageWithdrawnBelowChainHead } from "@test/fixtures/HistoricalWithdrawalsStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

// The disputed latest state commits outbound block 1; the chain has since
// paid out outbound block 2.
describe("Unit: DisputeLatestStateAudit withdrawals at the committed outbound head", function () {
    it("later withdrawals on chain, the auditor holds the outbound block between the two heads -> the honest state is not accused", async function () {
        const staged = await stageWithdrawnBelowChainHead(
            TestSession.getHarness()
        );

        const { run, answers } = await staged.audit(staged.committed);

        expect(answers).to.deep.equal([false]);
        expect(run.storedProof?.disputeFraudProofType).to.not.equal(
            DisputeFraudProofType.DisputeInvalidBalanceInvariant
        );
    });

    it("the state claims one unit less withdrawn than the chain at the committed head -> DisputeInvalidBalanceInvariant carries the outbound block between the two heads, and the chain kills the dispute and slashes its disputer for it", async function () {
        const h = TestSession.getHarness();
        const staged = await stageWithdrawnBelowChainHead(h);
        const forged = staged.withLessWithdrawn(1n, {
            isConserving: true
        });

        const dispute = await staged.commitDisputeOf(forged);

        const { run, answers } = await staged.audit(forged, dispute);

        expect(answers).to.deep.equal([true]);
        expect(run.isValid).to.equal(false);
        expect(run.storedProof?.disputeFraudProofType).to.equal(
            DisputeFraudProofType.DisputeInvalidBalanceInvariant
        );
        const proof = Codec.decode(
            run.storedProof!.encodedProof,
            DisputeFraudProofType.DisputeInvalidBalanceInvariant
        );
        expect(
            proof.laterOutboundMessageBlocks.map((block) =>
                hash(Codec.encode(block, Type.MessageBlock))
            )
        ).to.deep.equal([staged.chainOutboundHead]);
        expect(StateSnapshot.from(proof.latestStateSnapshot).hash).to.equal(
            forged.snapshot.hash
        );
        const { disputer, auditor } = staged;
        await h.tamper.submitForgedFraudProof(
            disputer.index,
            DisputeFraudProofType.DisputeInvalidBalanceInvariant,
            () => proof,
            { submitter: auditor.signer, dispute }
        );
        expect(await killedDisputeLogs(h)).to.have.length(1);
        expect(await h.query.onChainSlashedParticipants()).to.deep.equal([
            disputer.address
        ]);
    });

    it("the same state, but the auditor does not hold the outbound block between the two heads -> no accusation", async function () {
        const staged = await stageWithdrawnBelowChainHead(
            TestSession.getHarness()
        );
        await staged.dropLaterOutboundBlock();

        const { run, answers } = await staged.audit(
            staged.withLessWithdrawn(1n, { isConserving: true })
        );

        expect(answers).to.deep.equal([false]);
        expect(run.storedProof?.disputeFraudProofType).to.not.equal(
            DisputeFraudProofType.DisputeInvalidBalanceInvariant
        );
    });

    it("the auditor does not hold the outbound block between the two heads, but the state does not conserve the deposits -> DisputeInvalidBalanceInvariant", async function () {
        const staged = await stageWithdrawnBelowChainHead(
            TestSession.getHarness()
        );
        await staged.dropLaterOutboundBlock();

        const { run, answers } = await staged.audit(
            staged.withLessWithdrawn(1n, { isConserving: false })
        );

        expect(answers).to.deep.equal([true]);
        expect(run.isValid).to.equal(false);
        expect(run.storedProof?.disputeFraudProofType).to.equal(
            DisputeFraudProofType.DisputeInvalidBalanceInvariant
        );
    });
});
