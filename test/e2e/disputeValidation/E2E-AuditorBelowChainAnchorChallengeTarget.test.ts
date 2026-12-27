import { DisputeFraudProofType } from "@/types/sol-enums";
import {
    BELOW_ANCHOR_AUDITOR,
    appendInvalidTransition,
    appendNonAuthenticBlock,
    expectKilledByChallenge,
    expectLastRunHeights,
    expectNoChallengeThroughKillPeriod,
    onlyAuditorKills,
    prependStoredBlocks,
    reissueBlockByOutsider,
    stageAuditorBelowChainAnchor,
    storedChallengeBlockIndex,
    uploadSelfRemovalDispute,
    withForgedBody
} from "@test/fixtures/ChallengeBoundaryStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

// Peer 2 is cut off and has not handled the anchor's event yet: its own final
// point is block 2 while the chain anchor is block 3, so it audits on the
// chain tier. Peer 1 is a current auditor (final point at block 3, walking
// from its own finalized state). Peer 3 submits.
// Blocks 1 and 2 put in front of the proof are the staging's recorded ones.
// A forged block 2 is signed by a key outside the channel: re-signed by the
// channel keys it would be double signing, which peer 2 (it retains block 2)
// proves and slashes.
const { belowAnchorIndex: LAGGING } = BELOW_ANCHOR_AUDITOR;
const CURRENT = 1;
const SUBMITTER = 3;
const AUDITORS = [LAGGING, 0, CURRENT];
const APPLY =
    DisputeFraudProofType.DisputeInvalidBlockInStateProofApplyFraudProof;

describe("E2E: dispute validation / auditor below the chain anchor and block-challenge target", function () {
    it("E33: an auditor whose own finalized state is below the chain anchor kills an eligible tail offense on chain at its position from the last milestone's start, the same position an auditor on its own finalized state stores; the chain-tier auditor is not slashed", async function () {
        const h = TestSession.getHarness();
        await stageAuditorBelowChainAnchor(h, {
            tailBlocks: 0,
            isAnchorEventHeldBelow: true
        });
        const walks = await h.chainReads.observe(LAGGING, "verifyMilestones");
        await onlyAuditorKills(h, LAGGING, AUDITORS);

        await uploadSelfRemovalDispute(
            h,
            SUBMITTER,
            async (dispute) => {
                expectLastRunHeights(dispute, [3]);
                await appendInvalidTransition(h, dispute, SUBMITTER);
            },
            { markMalicious: true }
        );

        await expectKilledByChallenge(h, {
            proofType: APPLY,
            auditorIndices: AUDITORS,
            slashedIndices: [SUBMITTER]
        });
        expect(await storedChallengeBlockIndex(h, LAGGING, APPLY)).to.equal(1);
        expect(await storedChallengeBlockIndex(h, CURRENT, APPLY)).to.equal(1);
        // the walk started from the chain's anchor; the local diamond was not read
        const { local, chain } = await walks.observation();
        expect(local.reads).to.equal(0);
        expect(chain.reads).to.be.greaterThan(0);
    });

    it("E33 ext: anchor in the middle of the last milestone → the chain-tier auditor and the one on its own finalized state both target the shifted position (index 3), the chain-tier auditor's kill lands, only the submitter is slashed", async function () {
        const h = TestSession.getHarness();
        await stageAuditorBelowChainAnchor(h, {
            tailBlocks: 0,
            isAnchorEventHeldBelow: true
        });
        await onlyAuditorKills(h, LAGGING, AUDITORS);

        await uploadSelfRemovalDispute(
            h,
            SUBMITTER,
            async (dispute) => {
                await prependStoredBlocks(h, dispute, [1, 2]);
                await appendInvalidTransition(h, dispute, SUBMITTER);
                expectLastRunHeights(dispute, [1, 2, 3, 4]);
            },
            { markMalicious: true }
        );

        await expectKilledByChallenge(h, {
            proofType: APPLY,
            auditorIndices: AUDITORS,
            slashedIndices: [SUBMITTER]
        });
        expect(await storedChallengeBlockIndex(h, LAGGING, APPLY)).to.equal(3);
        expect(await storedChallengeBlockIndex(h, CURRENT, APPLY)).to.equal(3);
    });

    it("E33 ext: structure fault at the position following the boundary (index 3 after the anchor at index 2) → the chain-tier auditor's DisputeInvalidBlockStructure names index 3 and kills the dispute, only the submitter is slashed", async function () {
        const h = TestSession.getHarness();
        await stageAuditorBelowChainAnchor(h, {
            tailBlocks: 0,
            isAnchorEventHeldBelow: true
        });
        await onlyAuditorKills(h, LAGGING, AUDITORS);

        await uploadSelfRemovalDispute(
            h,
            SUBMITTER,
            async (dispute) => {
                await prependStoredBlocks(h, dispute, [1, 2]);
                await appendNonAuthenticBlock(h, dispute, SUBMITTER, 0);
                expectLastRunHeights(dispute, [1, 2, 3, 4]);
            },
            { markMalicious: true }
        );

        await expectKilledByChallenge(h, {
            proofType: DisputeFraudProofType.DisputeInvalidBlockStructure,
            auditorIndices: AUDITORS,
            slashedIndices: [SUBMITTER]
        });
        expect(
            await storedChallengeBlockIndex(
                h,
                LAGGING,
                DisputeFraudProofType.DisputeInvalidBlockStructure
            )
        ).to.equal(3);
    });

    it("E33 ext: forged block below the chain anchor (block 2, so the anchor at the boundary index no longer links) with an honest block after it → the chain tier replays from the anchor: no false accusation, no kill, the submitter is not slashed", async function () {
        const h = TestSession.getHarness();
        const { forkId } = await stageAuditorBelowChainAnchor(h, {
            tailBlocks: 1,
            isAnchorEventHeldBelow: true
        });
        const walks = await h.chainReads.observe(LAGGING, "verifyMilestones");

        await uploadSelfRemovalDispute(
            h,
            SUBMITTER,
            async (dispute) => {
                expectLastRunHeights(dispute, [3, 4]);
                await prependStoredBlocks(h, dispute, [1, 2]);
                await reissueBlockByOutsider(dispute, 1, withForgedBody);
            },
            { markMalicious: true }
        );

        await expectNoChallengeThroughKillPeriod(h, {
            forkId,
            auditorIndices: AUDITORS
        });
        const { local, chain } = await walks.observation();
        expect(local.reads, "the local diamond is not read").to.equal(0);
        expect(
            chain.reads,
            "the chain tier must have decided"
        ).to.be.greaterThan(0);
    });

    it("E33 ext: forged block below the chain anchor plus a genuine invalid transition two blocks after the anchor → the transition counter from the chain anchor names that block (index 4), the chain-tier auditor's kill lands, only the submitter is slashed", async function () {
        const h = TestSession.getHarness();
        await stageAuditorBelowChainAnchor(h, {
            tailBlocks: 1,
            isAnchorEventHeldBelow: true
        });
        await onlyAuditorKills(h, LAGGING, AUDITORS);

        await uploadSelfRemovalDispute(
            h,
            SUBMITTER,
            async (dispute) => {
                expectLastRunHeights(dispute, [3, 4]);
                await prependStoredBlocks(h, dispute, [1, 2]);
                await reissueBlockByOutsider(dispute, 1, withForgedBody);
                await appendInvalidTransition(h, dispute, SUBMITTER);
            },
            { markMalicious: true }
        );

        await expectKilledByChallenge(h, {
            proofType: APPLY,
            auditorIndices: AUDITORS,
            slashedIndices: [SUBMITTER]
        });
        expect(await storedChallengeBlockIndex(h, LAGGING, APPLY)).to.equal(4);
    });

    it("E33 ext: defect below the chain anchor (block 2, at index 1) in a proof ending at the chain anchor → the chain check protects it: no block-specific challenge, no kill", async function () {
        const h = TestSession.getHarness();
        const { forkId } = await stageAuditorBelowChainAnchor(h, {
            tailBlocks: 0,
            isAnchorEventHeldBelow: true
        });
        const walks = await h.chainReads.observe(LAGGING, "verifyMilestones");

        await uploadSelfRemovalDispute(
            h,
            SUBMITTER,
            async (dispute) => {
                expectLastRunHeights(dispute, [3]);
                await prependStoredBlocks(h, dispute, [1, 2]);
                await reissueBlockByOutsider(dispute, 1, withForgedBody);
            },
            { markMalicious: true }
        );

        await expectNoChallengeThroughKillPeriod(h, {
            forkId,
            auditorIndices: AUDITORS
        });
        const { local, chain } = await walks.observation();
        expect(local.reads, "the local diamond is not read").to.equal(0);
        expect(
            chain.reads,
            "the chain tier must have decided"
        ).to.be.greaterThan(0);
    });

    it("E33 ext: the same defect below the chain anchor plus an invalid transition right after the chain cutoff (control) → escalates on chain: the chain-tier auditor's transition counter names index 3, only the submitter is slashed", async function () {
        const h = TestSession.getHarness();
        await stageAuditorBelowChainAnchor(h, {
            tailBlocks: 0,
            isAnchorEventHeldBelow: true
        });
        await onlyAuditorKills(h, LAGGING, AUDITORS);

        await uploadSelfRemovalDispute(
            h,
            SUBMITTER,
            async (dispute) => {
                expectLastRunHeights(dispute, [3]);
                await prependStoredBlocks(h, dispute, [1, 2]);
                await reissueBlockByOutsider(dispute, 1, withForgedBody);
                await appendInvalidTransition(h, dispute, SUBMITTER);
            },
            { markMalicious: true }
        );

        await expectKilledByChallenge(h, {
            proofType: APPLY,
            auditorIndices: AUDITORS,
            slashedIndices: [SUBMITTER]
        });
        expect(await storedChallengeBlockIndex(h, LAGGING, APPLY)).to.equal(3);
    });
});
