import { DisputeFraudProofType } from "@/types/sol-enums";
import {
    postForgedDepositsHead,
    stageBlindPendingAuditor
} from "@test/fixtures/DisputeAuditStaging";
import { readDisputeKill } from "@test/fixtures/OmittedInboundJoinerStaging";
import { MathTestSession as TestSession } from "@test/harness";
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

    it("peer 2 uploads a dispute whose committed snapshot breaks the balance invariant; a pending auditor without a final block at the forged head → DisputeInvalidBalanceInvariant kills it", async function () {
        const h = TestSession.getHarness();
        // Use the approved balance-invariant evidence window.
        await h.scenario.preDisputeSetup({ timeConfig: { evidenceTime: 15 } });
        // the colluders' head is one the pending auditor never finalized
        const { auditorIndex } = await stageBlindPendingAuditor(h, [0, 1, 2]);
        // the participants (the submitter's own node too) hold the real
        // head final: only the auditor's counters may land
        await Promise.all(
            [0, 1, 2].map((index) => h.rpcStub.suppressDisputeKill(index))
        );

        await postForgedDepositsHead(h, 2, [auditorIndex]);

        await h.assert.storage.honestPeersStoredDisputeFraudProofWait({
            disputeFraudProofType:
                DisputeFraudProofType.DisputeInvalidBalanceInvariant,
            peerIndices: [auditorIndex]
        });
        await h.event.waitForPeers("onDisputeKilled", [0, 1], 1, {
            mode: "atLeast"
        });
        const kill = await readDisputeKill(h, h.getPeer(2).address);
        expect(kill.killer).to.equal(h.getPeer(auditorIndex).address);
        expect(kill.appliedProofTypes).to.deep.equal([
            DisputeFraudProofType.DisputeInvalidBalanceInvariant
        ]);
    });

    it("control: the same forged head audited by participants that hold the real final block at that height → DisputeConflictsWithFinalState kills it and slashes exactly the three participants, who signed both heads", async function () {
        const h = TestSession.getHarness();
        await h.scenario.preDisputeSetup();
        const forkId = h.activeForkId!;

        await postForgedDepositsHead(h, 2, []);

        await h.assert.storage.honestPeersStoredDisputeFraudProofWait({
            disputeFraudProofType:
                DisputeFraudProofType.DisputeConflictsWithFinalState,
            peerIndices: [0, 1]
        });
        await h.event.waitForPeers("onDisputeKilled", [0, 1], 1, {
            mode: "atLeast"
        });
        // the forged head is threshold-final only with every participant's
        // signature: all three signed both heads, and no participant is left
        await h.assert.dispute.slashedOnChainExactly(
            [0, 1, 2].map((index) => h.getPeer(index).address)
        );
        expect(
            await h.channelManager.getWindowCommitments(h.channelId, forkId)
        ).to.deep.equal([]);
    });
});
