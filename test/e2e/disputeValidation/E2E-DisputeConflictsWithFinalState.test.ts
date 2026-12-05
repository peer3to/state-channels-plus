import Block from "@/models/Block";
import {
    DisputeFraudProofType,
    toSolidityDisputeFraudProofType
} from "@/types/sol-enums";
import { Codec } from "@/utils";
import {
    expectConflictWithAuditorsFinalBlock,
    holdsState,
    localFinalizedHeight,
    replaceStateProof,
    stageBlindPendingBelowRealAnchor,
    stageColludersForkAfterAnchor
} from "@test/fixtures/DisputeAuditStaging";
import {
    forgeBlockSignedBy,
    tailConflictSlashes
} from "@test/fixtures/FinalHistoryCounterStaging";
import { expectOmittedDataUploadRefused } from "@test/fixtures/MilestoneProofStartStaging";
import { readDisputeKill } from "@test/fixtures/OmittedInboundJoinerStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

// Plan 35 "Dispute that conflicts with a final state". Three colluders keep
// the chain anchor as the first block of their last milestone and fork right
// after it; Charlie synced past the anchor over the real final blocks and is
// pending, without the state at the anchor, so he cannot replay their tail.

describe("E2E: dispute validation / dispute that conflicts with a final state", function () {
    it("the colluders' omitted-data dispute that forks right after the chain anchor is killed on chain by pending Charlie's DisputeConflictsWithFinalState from his own final state at a tail block of their last milestone, and exactly the colluders that signed that block or a block linked after it are slashed; the colluder that signed none of them is not", async function () {
        const h = TestSession.getHarness();
        const staged = await stageColludersForkAfterAnchor(h);
        const charlie = h.getPeer(staged.charlieIndex);
        const disputer = h.getPeer(0);
        const finalHeight = await localFinalizedHeight(h, staged.charlieIndex);
        expect(finalHeight ?? -1).to.be.greaterThan(staged.anchor.blockHeight);
        // the colluders hold every state: only Charlie's kill may land
        await Promise.all(
            [0, 1, 2].map((peerIndex) =>
                h.rpcStub.suppressDisputeKill(peerIndex)
            )
        );

        const { dispute } = await h.tamper.postTamperedDispute(0, (tampered) =>
            replaceStateProof(
                tampered,
                staged.dispute.input.stateProof.milestones
            )
        );
        expect(dispute.postedAuditingData).to.equal(false);

        await h.assert.storage.honestPeersStoredDisputeFraudProofWait({
            disputeFraudProofType:
                DisputeFraudProofType.DisputeConflictsWithFinalState,
            peerIndices: [staged.charlieIndex]
        });
        expect(
            await h.control(charlie).query.getDisputeFraudProofTypes().request()
        ).to.deep.equal([
            String(
                toSolidityDisputeFraudProofType(
                    DisputeFraudProofType.DisputeConflictsWithFinalState
                )
            )
        ]);
        await h.event.waitForPeers(
            "onDisputeKilled",
            [1, 2, staged.charlieIndex],
            1,
            { mode: "atLeast" }
        );

        const kill = await readDisputeKill(h, disputer.address);
        expect(kill.killer).to.equal(charlie.address);
        expect(kill.appliedProofTypes).to.deep.equal([
            DisputeFraudProofType.DisputeConflictsWithFinalState
        ]);
        const counter = Codec.decode(
            kill.appliedEncodedProofs[0]!,
            DisputeFraudProofType.DisputeConflictsWithFinalState
        );
        await expectConflictWithAuditorsFinalBlock(h, {
            auditorIndex: staged.charlieIndex,
            dispute,
            proof: counter,
            anchorHeight: staged.anchor.blockHeight,
            auditorFinalHeight: finalHeight!
        });
        // each crafted block is signed by its author alone, peer 0 or 1;
        // all three colluders signed Charlie's final point
        const slashed = await tailConflictSlashes(h, dispute, counter);
        expect(slashed, "premise: the tail has signers").to.not.deep.equal([]);
        expect(slashed).to.not.include(h.getPeer(2).address);
        await h.assert.dispute.slashedOnChainExactly(slashed);
        await h.assert.dispute.mirroredSlashesExactly(
            [1, 2, staged.charlieIndex],
            slashed
        );
        await h.assert.dispute.notBlacklistedBy(
            [staged.charlieIndex],
            h.getPeer(2).address
        );
        // the counter needed no state at the anchor
        expect(
            await holdsState(h, staged.charlieIndex, staged.anchor)
        ).to.equal(false);
    });

    it("the colluders' omitted-data dispute also carries a forged final point at pending Charlie's final height as the first block of an earlier milestone, authored by colluder 1 and confirmed by colluder 2 → the chain cannot check that milestone's threshold, so it refuses the upload of the two-milestone omitted-data dispute (ErrorOmittedAuditingDataMilestoneCount): no commitment, nobody slashed", async function () {
        const h = TestSession.getHarness();
        const staged = await stageColludersForkAfterAnchor(h);
        const finalHeight = await localFinalizedHeight(h, staged.charlieIndex);
        expect(finalHeight ?? -1).to.be.greaterThan(staged.anchor.blockHeight);
        const forgedFinalPoint = await forgeBlockSignedBy(h, {
            height: finalHeight!,
            authorIndex: 1,
            confirmerIndices: [2]
        });
        // premise: exactly colluders 1 and 2 signed the forged block
        expect([
            ...Block.fromBlockConfirmation(forgedFinalPoint).allSignerAddresses
        ]).to.have.members([h.getPeer(1).address, h.getPeer(2).address]);

        await expectOmittedDataUploadRefused(
            h,
            { forkId: staged.forkId, milestoneCount: 2 },
            () =>
                // the forged block is the first block of its own milestone
                // before the last one, which keeps the anchor
                h.tamper.postTamperedDispute(0, (tampered) => {
                    replaceStateProof(tampered, [
                        { blockConfirmations: [forgedFinalPoint] },
                        ...staged.dispute.input.stateProof.milestones
                    ]);
                    expect(tampered.postedAuditingData).to.equal(false);
                })
        );
    });

    it("control: the participants' real history from the chain anchor, audited by a pending auditor that holds no conflicting final block and lacks the anchor state → no conflict counter, the tail is not judged: no throw, no counter, true", async function () {
        const h = TestSession.getHarness();
        const staged = await stageBlindPendingBelowRealAnchor(h);
        expect(staged.dispute.postedAuditingData).to.equal(false);
        expect(
            await h.channelManager.isAuditingDataOmissionAllowed.staticCall(
                staged.dispute
            ),
            "the anchor rule permits omitting the data"
        ).to.equal(true);

        const run = await h.dispute.auditDispute(
            staged.charlieIndex,
            staged.dispute
        );

        expect(run).to.include({ outcome: "returned", isValid: true });
        expect(run.storedProof).to.equal(undefined);
        expect(run.disputeFraudProofCount).to.equal(0);
    });
});
