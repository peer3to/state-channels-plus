import { DisputeFraudProofType } from "@/types/sol-enums";
import {
    postForgedDepositsHead,
    recordAuditorDisputeRequests,
    stageBlindPendingAuditor
} from "@test/fixtures/DisputeAuditStaging";
import {
    assertForgedKilledRealHeadReduces,
    headPoint,
    readAuditorProofView,
    stageParallelHeadAudits,
    waitUntilAuditorKeptHeadState
} from "@test/fixtures/HeadAuditOrderStaging";
import { postSelfRemovalDispute } from "@test/fixtures/MilestoneProofStartStaging";
import { readDisputeKill } from "@test/fixtures/OmittedInboundJoinerStaging";
import { expectSlashedSignerRefused } from "@test/fixtures/SlashedSignerRefusal";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

describe("E2E: dispute validation / balanceInvariant", function () {
    it("an honest dispute with nonzero genesis deposits passes the local balance invariant", async function () {
        const h = TestSession.getHarness();
        await h.scenario.preDisputeSetup();
        await h.control(h.getPeer(0)).dispute.setForceExit(true).request();
        const { dispute, auditingData } =
            await h.dispute.fetchConstructedDispute(0);

        expect(
            BigInt(
                auditingData.latestStateSnapshot.snapshotData.totalDeposits
                    .amount
            )
        ).to.be.greaterThan(0n);

        const run = await h.dispute.auditDispute(1, dispute);

        expect(run).to.include({ outcome: "returned", isValid: true });
        expect(run.disputeFraudProofCount).to.equal(0);
    });

    it("peer 2 uploads a dispute whose committed snapshot breaks the balance invariant, audited by a pending auditor without a final block at the forged head before peer 0's real-head dispute → the forged dispute is killed once with DisputeInvalidBalanceInvariant, the real-head dispute stands, the auditor's active proof is unchanged and the channel reduces to peer 1 and the auditor (forged audited first)", async function () {
        const h = TestSession.getHarness();
        // Use the approved balance-invariant evidence window for both audit orders.
        await h.scenario.preDisputeSetup({ timeConfig: { evidenceTime: 15 } });
        const forkId = h.activeForkId!;
        // the colluders' head is one the pending auditor never finalized
        const { auditorIndex, restoreGossip } = await stageBlindPendingAuditor(
            h,
            [0, 1, 2]
        );
        // the colluders signed both heads: they audit nothing (only the
        // auditor's counters may land) and upload nothing of their own
        // before peer 0's dispute
        await Promise.all(
            [0, 1, 2].map((index) => h.rpcStub.recordDisputeAudits(index))
        );
        await h.dispute.suppressDisputeInitiation([0, 1, 2]);
        const realHead = (await h
            .control(h.getPeer(0))
            .query.getLatestBlockInfo(forkId)
            .request())!;
        const proofBefore = await readAuditorProofView(
            h,
            auditorIndex,
            forkId,
            headPoint(realHead).height
        );

        const forgedHead = await postForgedDepositsHead(h, 2, [auditorIndex]);
        await h.event.waitForPeers("onDisputeKilled", [auditorIndex], 1, {
            mode: "atLeast"
        });
        // peer 0's real-head self-removal dispute comes after the kill; the
        // pending auditor never signed, so its data is posted
        const real = await postSelfRemovalDispute(h, 0, () => {}, {
            malicious: false
        });
        expect(real.dispute.postedAuditingData).to.equal(true);

        await assertForgedKilledRealHeadReduces(h, {
            forkId,
            auditorIndex,
            realHead,
            forgedHead,
            proofBefore,
            restoreGossip
        });
    });

    it("peer 0's real-head dispute audited first by the pending auditor, then peer 2's forged-head dispute → the forged dispute is killed once with DisputeInvalidBalanceInvariant, the real-head dispute stands, the auditor's active proof is unchanged and the channel reduces to peer 1 and the auditor (real audited first)", async function () {
        const h = TestSession.getHarness();
        // The real audit precedes the forged upload and its follow-up disputes.
        await h.scenario.preDisputeSetup({ timeConfig: { evidenceTime: 15 } });
        const forkId = h.activeForkId!;
        const { auditorIndex, restoreGossip } = await stageBlindPendingAuditor(
            h,
            [0, 1, 2]
        );
        // the colluders signed both heads: they audit nothing (only the
        // auditor's counters may land); peer 2 holds back until its forged
        // dispute
        await Promise.all(
            [0, 1, 2].map((index) => h.rpcStub.recordDisputeAudits(index))
        );
        await h.dispute.suppressDisputeInitiation([0, 1, 2]);
        const realHead = (await h
            .control(h.getPeer(0))
            .query.getLatestBlockInfo(forkId)
            .request())!;
        const proofBefore = await readAuditorProofView(
            h,
            auditorIndex,
            forkId,
            headPoint(realHead).height
        );

        // peer 0's real-head self-removal dispute opens the window; the
        // pending auditor never signed, so its data is posted
        const real = await postSelfRemovalDispute(h, 0, () => {}, {
            malicious: false
        });
        expect(real.dispute.postedAuditingData).to.equal(true);
        await waitUntilAuditorKeptHeadState(h, auditorIndex, forkId, realHead);

        const forgedHead = await postForgedDepositsHead(h, 2, [auditorIndex]);

        await assertForgedKilledRealHeadReduces(h, {
            forkId,
            auditorIndex,
            realHead,
            forgedHead,
            proofBefore,
            restoreGossip
        });
    });

    it("the pending auditor audits the forged-head and two real-head disputes at the same time, the forged walk released first → the forged dispute is killed once with DisputeInvalidBalanceInvariant, both real-head disputes stand, the auditor's active proof is unchanged and the channel reduces to peer 1 and the auditor", async function () {
        const h = TestSession.getHarness();
        const staged = await stageParallelHeadAudits(h);
        const { walks, realHead, forgedHead } = staged;

        await walks.release(forgedHead.hash);
        await walks.release(realHead.hash);
        await walks.release(realHead.hash);
        await walks.restore();

        await assertForgedKilledRealHeadReduces(h, staged);
    });

    it("the pending auditor audits the forged-head and two real-head disputes at the same time, the real walks released first → the forged dispute is killed once with DisputeInvalidBalanceInvariant, both real-head disputes stand, the auditor's active proof is unchanged and the channel reduces to peer 1 and the auditor", async function () {
        const h = TestSession.getHarness();
        const staged = await stageParallelHeadAudits(h);
        const { forkId, auditorIndex, walks, realHead, forgedHead } = staged;

        await walks.release(realHead.hash);
        await walks.release(realHead.hash);
        await waitUntilAuditorKeptHeadState(h, auditorIndex, forkId, realHead);
        await walks.release(forgedHead.hash);
        await walks.restore();

        await assertForgedKilledRealHeadReduces(h, staged);
    });

    it("control: the same forged head audited by participants that hold the real final block at that height → DisputeInvalidBalanceInvariant kills it once, and the participants' conflicting-histories proof slashes every signer of both heads", async function () {
        const h = TestSession.getHarness();
        await h.scenario.preDisputeSetup();
        const signers = [0, 1, 2].map((index) => h.getPeer(index).address);

        // the forged head is re-signed with every participant's key, so the
        // auditors slash themselves too. Their proof goes with their kill: a
        // dispute sent for the proof alone would end them before the kill
        await recordAuditorDisputeRequests(h, [0, 1]);
        await postForgedDepositsHead(h, 2, []);

        await h.assert.storage.honestPeersStoredDisputeFraudProofWait({
            disputeFraudProofType:
                DisputeFraudProofType.DisputeInvalidBalanceInvariant,
            peerIndices: [0, 1]
        });
        await h.event.waitForPeers("onDisputeKilled", [0, 1], 1, {
            mode: "atLeast"
        });
        const kill = await readDisputeKill(h, h.getPeer(2).address);
        expect(kill.appliedProofTypes).to.deep.equal([
            DisputeFraudProofType.DisputeInvalidBalanceInvariant
        ]);
        await waitFor(
            async () =>
                (await h.query.onChainSlashedParticipants()).length ===
                signers.length,
            h.event.protocolEventTimeoutMs()
        );
        await h.assert.dispute.slashedOnChainExactly(signers);
        await expectSlashedSignerRefused(h);
    });
});
