import { Codec, hash, Type } from "@/utils";
import { EVIDENCE_COMPARISON_FAULT_MESSAGE } from "@test/fixtures/customRpc/harnessControl/services/stub/node/EvidenceComparisonRecorder";
import {
    postReasonlessDispute,
    prepareHigherStateCounterDispute,
    stageEvidenceAuditsOfDisputeRace,
    stageEvidenceComparisonReplacedAfterKill,
    stageHeldHigherStateCounterDispute,
    stageKeptHigherStateComparison,
    stageSequentialEvidenceAudits,
    uploadGenesisDispute,
    waitForCommittedDisputeOf
} from "@test/fixtures/EvidenceComparisonStaging";
import { handleDisputeEventAfterKillPeriod } from "@test/fixtures/ExpiredWindowStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

const MISSING_INBOUND_RUN_MESSAGE =
    "the inbound run is unavailable after event recovery";

// After a dispute passes its audit, a node that has not disputed the fork
// asks DisputeBuilder.canAddEvidence, which compares its own evidence with
// the audited dispute (its own dispute plus two reduce reads).
// Each audited dispute is compared on its own: an answer against one
// dispute says nothing about the next, so no answer is kept per fork. Each
// case audits real committed disputes and counts the audits and comparisons
// with the record-only probe.

describe("Unit: EventHandler evidence comparison", function () {
    it("disputers never compare; a non-disputer compares each of two audited disputes of the fork on its own", async function () {
        const h = TestSession.getHarness();
        const { auditorIndex, disputerIndices, recorders } =
            await stageEvidenceAuditsOfDisputeRace(h);

        for (const index of disputerIndices)
            expect(
                await recorders.get(index)!.comparisons(),
                `disputer ${index} compared its evidence`
            ).to.deep.equal([]);
        const comparisons = await recorders.get(auditorIndex)!.comparisons();
        expect(
            comparisons.map((comparison) => comparison.outcome)
        ).to.deep.equal(["resolved", "resolved"]);
        expect(
            h.event.getEventCallCount(auditorIndex, "onDisputeCommitted")
        ).to.equal(2);
    });

    it("a failed comparison is not kept: the next audit compares again", async function () {
        const h = TestSession.getHarness();
        const { auditorIndex, first, recorder } =
            await stageSequentialEvidenceAudits(h, "comparisonError");

        expect(first).to.have.length(1);
        expect(first[0]).to.include({
            outcome: "rejected",
            errorName: "EvidenceComparisonFaultError"
        });
        const comparisons = await recorder.comparisons();
        expect(
            comparisons.map((comparison) => comparison.outcome)
        ).to.deep.equal(["rejected", "resolved"]);
        // the failed comparison failed its audit; the retried one completed
        await h.event.waitForPeers("onDisputeCommitted", [auditorIndex], 1);
        await TestSession.expectFirstDetachedError({
            includes: EVIDENCE_COMPARISON_FAULT_MESSAGE,
            timeoutMs: h.event.protocolEventTimeoutMs()
        });
        await TestSession.settleDetached({
            expectedErrorIncludes: EVIDENCE_COMPARISON_FAULT_MESSAGE
        });
    });

    it("a comparison ended by missing own auditing data is not kept: the next audit compares again", async function () {
        const h = TestSession.getHarness();
        const { auditorIndex, first, recorder } =
            await stageSequentialEvidenceAudits(h, "unrecoverableInboundRun");

        expect(first).to.have.length(1);
        // missing own data throws: there is no partial auditing data
        expect(first[0]).to.include({
            outcome: "rejected",
            errorName: "Error"
        });
        const comparisons = await recorder.comparisons();
        expect(
            comparisons.map((comparison) => comparison.outcome)
        ).to.deep.equal(["rejected", "resolved"]);
        // the failed comparison failed its audit; the retried one completed
        await h.event.waitForPeers("onDisputeCommitted", [auditorIndex], 1);
        await TestSession.expectFirstDetachedError({
            includes: MISSING_INBOUND_RUN_MESSAGE,
            timeoutMs: h.event.protocolEventTimeoutMs()
        });
        await TestSession.settleDetached({
            expectedErrorIncludes: MISSING_INBOUND_RUN_MESSAGE
        });
    });

    it("a leaving node audits a valid dispute: it disputes at once with its self-removal, building its dispute once and comparing nothing", async function () {
        const h = TestSession.getHarness();
        const { auditorIndex, quietIndices, recorder } =
            await prepareHigherStateCounterDispute(h);
        const auditor = h.getPeer(auditorIndex);
        await h.control(auditor).dispute.setForceExit(true).request();
        await uploadGenesisDispute(h);

        const own = await waitForCommittedDisputeOf(
            h,
            quietIndices[0],
            auditor.address
        );
        expect(own.input.selfRemovals.length).to.equal(1);
        expect(await recorder.comparisons()).to.deep.equal([]);
        expect((await recorder.audits())[0].answer).to.equal(true);
        expect(await recorder.disputeBuilds()).to.equal(1);
    });

    it("a counter-dispute is built once more from current storage and, with unchanged inputs, equals the dispute its comparison built", async function () {
        const h = TestSession.getHarness();
        const { auditorIndex, quietIndices, recorder, uploads } =
            await stageHeldHigherStateCounterDispute(h);

        await recorder.releaseHeld("forward");
        const own = await waitForCommittedDisputeOf(
            h,
            quietIndices[0],
            h.getPeer(auditorIndex).address
        );

        const comparisons = await recorder.comparisons();
        expect(
            comparisons.map((comparison) => comparison.outcome)
        ).to.deep.equal(["resolved"]);
        expect(hash(Codec.encode(own, Type.Dispute))).to.equal(
            comparisons[0].disputeHash
        );
        expect(await recorder.disputeBuilds()).to.equal(1);
        expect(await uploads.submissions()).to.have.length(1);
    });

    it("a kill of another dispute follows a kept positive comparison: dispute(kill) builds its own dispute with the killed submitter's slash instead of the compared one", async function () {
        const h = TestSession.getHarness();
        const { auditorIndex, quietIndices, recorder, uploads } =
            await stageKeptHigherStateComparison(h);
        const auditor = h.getPeer(auditorIndex);
        const [spammerIndex, observerIndex] = quietIndices;
        // only the auditor kills, with its own dispute
        for (const index of [1, 2, 3])
            await h.rpcStub.suppressDisputeKill(index);
        await h.dispute.restoreDisputeInitiation([auditorIndex]);

        await postReasonlessDispute(h, spammerIndex);
        const own = await waitForCommittedDisputeOf(
            h,
            observerIndex,
            auditor.address
        );

        const [upload] = await uploads.submissions();
        expect(upload.innerMethods).to.include("applyDisputeFraudProofs");
        expect(own.input.onChainSlashes).to.include(
            h.getPeer(spammerIndex).address
        );
        expect(hash(Codec.encode(own, Type.Dispute))).to.not.equal(
            (await recorder.comparisons())[0].disputeHash
        );
        expect(await recorder.disputeBuilds()).to.equal(1);
    });

    it("a comparison dropped by a kill fails later without touching its replacement; asked again, the audit compares again", async function () {
        const h = TestSession.getHarness();
        const { auditorIndex, recorder } =
            await stageEvidenceComparisonReplacedAfterKill(h);

        // the kill dropped the held comparison: the next audit compared again
        expect(
            (await recorder.comparisons()).map(
                (comparison) => comparison.outcome
            )
        ).to.deep.equal(["pending", "resolved"]);
        const replacement = (await recorder.audits()).at(-1)!;
        expect(replacement.outcome).to.equal("resolved");

        // the dropped comparison fails only now
        await recorder.releaseHeld("fail");
        await recorder.waitUntilSettled(2);
        await TestSession.expectFirstDetachedError({
            includes: EVIDENCE_COMPARISON_FAULT_MESSAGE,
            timeoutMs: h.event.protocolEventTimeoutMs()
        });

        // nothing is kept: the repeated audit compares again and reaches
        // the replacement's answer
        const repeated = await recorder.repeatLastAudit();
        expect(repeated).to.include({
            outcome: "resolved",
            answer: replacement.answer
        });
        const comparisons = await recorder.comparisons();
        expect(
            comparisons.map((comparison) => comparison.outcome)
        ).to.deep.equal(["rejected", "resolved", "resolved"]);
        expect(comparisons[0].errorName).to.equal(
            "EvidenceComparisonFaultError"
        );
        expect(
            h.event.getEventCallCount(auditorIndex, "onDisputeKilled")
        ).to.equal(1);
        await TestSession.settleDetached({
            expectedErrorIncludes: EVIDENCE_COMPARISON_FAULT_MESSAGE
        });
    });

    it("no comparison is kept: asked again before and after the committed reduced result, the fork compares again", async function () {
        const h = TestSession.getHarness();
        const { auditorIndex, recorders } =
            await stageEvidenceAuditsOfDisputeRace(h);
        const recorder = recorders.get(auditorIndex)!;

        // before the reduced result: one comparison per audit, the repeat too
        const repeated = await recorder.repeatLastAudit();
        expect(repeated.outcome).to.equal("resolved");
        expect(
            h.event.getEventCallCount(
                auditorIndex,
                "onDisputeReducedResultCommitted"
            )
        ).to.equal(0);
        expect(await recorder.comparisons()).to.have.length(3);

        await h.event.waitForPeers(
            "onDisputeReducedResultCommitted",
            [auditorIndex],
            1
        );

        await recorder.repeatLastAudit();
        const comparisons = await recorder.comparisons();
        expect(comparisons).to.have.length(4);
        expect(comparisons[3].outcome).to.not.equal("pending");
    });

    it("a dispute event handled after the kill period, the audit finds the dispute invalid → no dispute fraud proof and no upload is sent, nobody is slashed; the dispute is kept and its reduction scheduled", async function () {
        expect(
            await handleDisputeEventAfterKillPeriod(TestSession.getHarness())
        ).to.deep.equal({
            isFoundInvalid: true,
            isKept: true,
            isReductionScheduled: true,
            loneKills: [],
            uploads: [],
            slashed: []
        });
    });
});
