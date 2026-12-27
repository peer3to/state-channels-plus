import { FraudProofType } from "@/types/sol-enums";
import {
    replaceStateProof,
    stageParticipantForkAfterAnchor
} from "@test/fixtures/DisputeAuditStaging";
import {
    committedDisputeLogs,
    computeLocalReduction,
    holdReductions,
    releaseReductions,
    waitPastKillPeriod
} from "@test/fixtures/DisputeWindowWorkflowStaging";
import { headPoint } from "@test/fixtures/HeadAuditOrderStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

// One participant keeps the chain anchor as the first block of its last
// milestone and forks right after it, above every tip. The honest
// participants pruned the state at the anchor, so they cannot replay the
// fork. Their own final point is above the fork's: the dispute cannot win,
// it is not killed, and its signer is slashed for the two histories.
describe("E2E: dispute validation / fork right after the chain anchor", function () {
    it("one participant's omitted-data dispute forks right after the chain anchor above every tip, and the honest participants pruned the state at the anchor → no kill and no fatal audit; the conflicting-histories proof slashes exactly the submitter, an honest dispute lands, the reduction selects the honest tip and the honest participants author on the successor fork", async function () {
        const h = TestSession.getHarness();
        const staged = await stageParticipantForkAfterAnchor(h);
        const forkId = h.activeForkId!;
        const submitter = h.getPeer(0);
        const honest = [1, 2];
        const honestAddresses = honest.map((index) => h.getPeer(index).address);
        const honestTip = headPoint(
            (await h
                .control(h.getPeer(1))
                .query.getLatestBlockInfo(forkId)
                .request())!
        );
        // the window stays open until the reduction is read below
        await holdReductions(h);

        const { dispute } = await h.tamper.postTamperedDispute(0, (tampered) =>
            replaceStateProof(
                tampered,
                staged.dispute.input.stateProof.milestones
            )
        );
        expect(dispute.postedAuditingData).to.equal(false);
        expect(
            await h.channelManager.isAuditingDataOmissionAllowed.staticCall(
                dispute
            ),
            "the anchor rule permits omitting the data"
        ).to.equal(true);

        // each honest audit proves the two histories and disputes at once
        await h.assert.dispute.initiatedWait({ peersIndices: honest });
        await h.assert.storage.honestPeersStoredFraudProof({
            fraudProofType: FraudProofType.ConflictingHistories,
            maliciousPeerIndex: submitter.index,
            atLeastOneHonestPeer: false
        });
        await h.assert.dispute.committedWait({
            peersIndices: honest,
            expectedCount: 2
        });
        const period = await waitPastKillPeriod(h, forkId, honest[0]!);
        expect(period.isExpired).to.equal(true);
        // no dispute can land any more: both honest uploads can be in
        const disputers = (await committedDisputeLogs(h)).map(
            (log) => log.disputer
        );
        expect(disputers[0]).to.equal(submitter.address);
        expect(disputers.length).to.be.greaterThan(1);
        expect(
            disputers
                .slice(1)
                .filter(
                    (disputer) =>
                        disputer !== honestAddresses[0] &&
                        disputer !== honestAddresses[1]
                ),
            "every later dispute is an honest participant's"
        ).to.deep.equal([]);
        // the fork's dispute survived the kill period
        expect(
            await h.channelManager.queryFilter(
                h.channelManager.filters.DisputeKilled(h.channelId)
            )
        ).to.have.length(0);
        await h.assert.storage.honestPeersStoredNoDisputeFraudProofs();
        const reduction = await computeLocalReduction(h, honest[0]!, forkId);
        expect(reduction.disputeCount).to.equal(disputers.length);
        expect(reduction.latestBlockHeight).to.equal(honestTip.height);
        expect(reduction.latestBlockStateSnapshotHash).to.equal(
            honestTip.stateSnapshotHash
        );
        expect(reduction.slashedParticipants).to.deep.equal([
            submitter.address
        ]);

        await releaseReductions(h);
        const resolved = await h.dispute.resolveDisputeWait({
            forkId,
            honestPeerIndices: honest
        });
        expect(resolved.newForkId).to.equal(reduction.reducedForkId);
        await h.assert.dispute.slashedOnChainExactly([submitter.address]);
        expect(
            [
                ...(await h
                    .control(h.getPeer(honest[0]!))
                    .query.getParticipants()
                    .request())
            ].sort(),
            "the successor keeps the honest participants"
        ).to.deep.equal([...honestAddresses].sort());

        // the honest participants go on: a block on the successor fork
        await h.transition.advanceState({
            count: 1,
            waitForPeers: honest,
            waitForFinalization: true
        });
        await TestSession.settleDetached();
    });
});
