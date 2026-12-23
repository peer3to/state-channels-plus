import { DisputeFraudProofType } from "@/types/sol-enums";
import { Codec, hash, Type } from "@/utils";
import { hash as randomHash } from "@test/factory";
import { stageStaleGenesisDispute } from "@test/fixtures/ConsumedInboundStaging";
import { CHAIN_READ_FAILED_MESSAGE } from "@test/fixtures/customRpc/harnessControl/services/chainReads/ChainReadsService";
import {
    constructTimeoutOfCalldataPostedBlock,
    stageBlindPendingAuditor
} from "@test/fixtures/DisputeAuditStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

// The auditor's checks read the chain, never the local diamond. Each case observes
// the auditor's local diamond and chain reads record-only; the reads still reach the
// real contracts.
describe("Unit: DisputeValidationService chain reads", function () {
    // a mismatch is judged only on challenge-eligible blocks, which the
    // anchor decides
    describe("hasStateProofHeaderMismatch", function () {
        it("matching header -> one chain read, no local diamond read, true, no proof", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            const reads = await h.chainReads.observe(
                1,
                "hasStateProofHeaderMismatch"
            );

            const run = await h.dispute.auditDispute(1, dispute);

            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.disputeFraudProofCount).to.equal(0);
            const { local, chain } = await reads.observation();
            expect(local.reads).to.equal(0);
            expect(chain.answers).to.deep.equal([false]);
        });

        it("milestones[-1].blockConfirmations[-1] header.forkId = random -> one chain read, false + DisputeStateProofHeaderMismatch", async function () {
            const h = TestSession.getHarness();
            // no block is final while peer 2 is away: the proof is one
            // genesis-linked run from block 0, so its last block is eligible;
            // the implicitly final genesis lets it omit auditing data
            await h.scenario.preDisputeSetupDisconnectedPeer();
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(3);
            expect(dispute.postedAuditingData).to.equal(false);
            await h.tamper.mismatchLastMilestoneHeader(dispute, {
                forkId: randomHash()
            });
            const reads = await h.chainReads.observe(
                1,
                "hasStateProofHeaderMismatch"
            );

            const run = await h.dispute.auditDispute(1, dispute, auditingData);

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeStateProofHeaderMismatch
            );
            const { local, chain } = await reads.observation();
            expect(local.reads).to.equal(0);
            expect(chain.answers).to.deep.equal([true]);
        });
    });

    describe("isAuditingDataOmissionAllowed", function () {
        it("chain final -> one chain read, no local diamond read, true, no proof", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            expect(dispute.postedAuditingData).to.equal(false);
            const reads = await h.chainReads.observe(
                1,
                "isAuditingDataOmissionAllowed"
            );

            const run = await h.dispute.auditDispute(1, dispute);

            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.disputeFraudProofCount).to.equal(0);
            const { local, chain } = await reads.observation();
            expect(local.reads).to.equal(0);
            expect(chain.answers).to.deep.equal([true]);
        });

        it("chain not final -> one chain read, no local diamond read, false + DisputeLastMilestoneNotFinalAndNoAuditingData", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetupCalldataPath();
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            expect(dispute.postedAuditingData).to.equal(true);
            dispute.postedAuditingData = false;
            const reads = await h.chainReads.observe(
                1,
                "isAuditingDataOmissionAllowed"
            );

            const run = await h.dispute.auditDispute(1, dispute);

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeLastMilestoneNotFinalAndNoAuditingData
            );
            const { local, chain } = await reads.observation();
            expect(local.reads).to.equal(0);
            expect(chain.answers).to.deep.equal([false]);
        });

        it("chain view before the join final -> one chain read, no local diamond read, the chain answer wins, no DisputeLastMilestoneNotFinalAndNoAuditingData", async function () {
            const h = TestSession.getHarness();
            // peer 3 joins late: the head milestone waits for its signature
            await h.scenario.preDisputeSetupCalldataPath();
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            dispute.postedAuditingData = false;
            const reads = await h.chainReads.observe(
                1,
                "isAuditingDataOmissionAllowed"
            );
            // the chain view is served from before the join, so
            // the pre-join participants who signed the milestone are everyone
            await h.chainReads.serveChainReadsBefore(
                1,
                "isAuditingDataOmissionAllowed",
                "InboundMessagesProcessed"
            );

            const run = await h.dispute.auditDispute(1, dispute);

            const { local, chain } = await reads.observation();
            expect(local.reads).to.equal(0);
            expect(chain.answers).to.deep.equal([true]);
            expect(run.outcome).to.equal("returned");
            expect(run.storedProof?.disputeFraudProofType).to.not.equal(
                DisputeFraudProofType.DisputeLastMilestoneNotFinalAndNoAuditingData
            );
        });

        it("chain RPC refuses the connection -> the audit throws it, no local diamond read, no proof", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetupCalldataPath();
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            dispute.postedAuditingData = false;
            const reads = await h.chainReads.observe(
                1,
                "isAuditingDataOmissionAllowed"
            );
            await h.chainReads.failNextChainRead(
                1,
                "isAuditingDataOmissionAllowed",
                "transport"
            );

            const run = await h.dispute.auditDispute(1, dispute);

            const { local, chain } = await reads.observation();
            expect(local.reads).to.equal(0);
            expect(chain.failures).to.have.length(1);
            expect(chain.failureCodes).to.not.include("CALL_EXCEPTION");
            expect(run.outcome).to.equal("threw");
            expect(run.disputeFraudProofCount).to.equal(0);
            await TestSession.settleDetached({
                expectedErrorIncludes: CHAIN_READ_FAILED_MESSAGE
            });
        });
    });

    describe("isCorrectLatestState", function () {
        it("chain correct -> one chain read, no local diamond read, true, no proof", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            expect(dispute.postedAuditingData).to.equal(false);
            const reads = await h.chainReads.observe(1, "isCorrectLatestState");

            const run = await h.dispute.auditDispute(1, dispute);

            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.disputeFraudProofCount).to.equal(0);
            const { local, chain } = await reads.observation();
            expect(local.reads).to.equal(0);
            expect(chain.answers).to.deep.equal([true]);
        });

        it("dispute.input.latestStateSnapshotHash = random: chain incorrect -> one chain read, no local diamond read, false + DisputeInvalidStateProof", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            dispute.input.latestStateSnapshotHash = randomHash();
            const reads = await h.chainReads.observe(1, "isCorrectLatestState");

            const run = await h.dispute.auditDispute(1, dispute);

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidStateProof
            );
            const { local, chain } = await reads.observation();
            expect(local.reads).to.equal(0);
            expect(chain.answers).to.deep.equal([false]);
        });

        it("stale genesis dispute after a same-fork snapshot post -> false + DisputeStateProofBelowOnChainAnchor, no isCorrectLatestState read", async function () {
            const h = TestSession.getHarness();
            const { dispute } = await stageStaleGenesisDispute(h);
            expect(dispute.postedAuditingData).to.equal(false);
            const reads = await h.chainReads.observe(1, "isCorrectLatestState");

            const run = await h.dispute.auditDispute(1, dispute);

            // the chain's anchor is above the genesis claim: that counter
            // kills it before the data obligation and the latest-state check
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.disputeFraudProofCount).to.equal(1);
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeStateProofBelowOnChainAnchor
            );
            const { local, chain } = await reads.observation();
            expect(local.reads).to.equal(0);
            expect(chain.reads).to.equal(0);
        });

        it("dispute.input.latestStateSnapshotHash = random: chain RPC refuses the connection -> the audit throws it, no local diamond read, no proof", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            dispute.input.latestStateSnapshotHash = randomHash();
            const reads = await h.chainReads.observe(1, "isCorrectLatestState");
            await h.chainReads.failNextChainRead(
                1,
                "isCorrectLatestState",
                "transport"
            );

            const run = await h.dispute.auditDispute(1, dispute);

            const { local, chain } = await reads.observation();
            expect(local.reads).to.equal(0);
            expect(chain.failures).to.have.length(1);
            expect(chain.failureCodes).to.not.include("CALL_EXCEPTION");
            expect(run.outcome).to.equal("threw");
            expect(run.disputeFraudProofCount).to.equal(0);
            await TestSession.settleDetached({
                expectedErrorIncludes: CHAIN_READ_FAILED_MESSAGE
            });
        });
    });

    describe("isBalanceInvariantBroken", function () {
        it("chain not broken -> one chain read, no local diamond read, true, no proof", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            const reads = await h.chainReads.observe(
                1,
                "isBalanceInvariantBroken"
            );

            const run = await h.dispute.auditDispute(1, dispute);

            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.disputeFraudProofCount).to.equal(0);
            const { local, chain } = await reads.observation();
            expect(local.reads).to.equal(0);
            expect(chain.answers).to.deep.equal([false]);
        });

        it("forged totalDeposits, audited by a pending auditor without a final block at the forged head: chain broken -> one chain read, no local diamond read, false + DisputeInvalidBalanceInvariant", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetup();
            // the colluders' head is one the auditor never finalized
            const { auditorIndex } = await stageBlindPendingAuditor(
                h,
                [0, 1, 2]
            );
            const forged = await h.tamper.buildForgedSnapshot(
                2,
                (ctx) => ({
                    snapshotData: {
                        ...ctx.originalSnapshotData,
                        totalDeposits: {
                            ...ctx.originalSnapshotData.totalDeposits,
                            amount:
                                BigInt(
                                    ctx.originalSnapshotData.totalDeposits
                                        .amount
                                ) + 1n
                        }
                    }
                }),
                { withoutSignerIndices: [auditorIndex] }
            );
            // forged head block + forged snapshot committed by the dispute
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(2);
            // premise: the head is final, so it is the last milestone's
            // only block and no replayed tail meets the forged block
            const milestone = dispute.input.stateProof.milestones.at(-1)!;
            expect(milestone.blockConfirmations).to.have.length(1);
            milestone.blockConfirmations[0] =
                forged.forgedBlock.blockConfirmationStruct;
            auditingData.milestoneSnapshots[
                auditingData.milestoneSnapshots.length - 1
            ] = forged.forgedSnapshot.toStruct();
            auditingData.latestStateSnapshot = forged.forgedSnapshot.toStruct();
            dispute.input.latestStateSnapshotHash = forged.forgedSnapshot.hash;
            dispute.input.disputeAuditingDataHash = hash(
                Codec.encode(auditingData, Type.DisputeAuditingData)
            );
            dispute.postedAuditingData = true;
            const reads = await h.chainReads.observe(
                auditorIndex,
                "isBalanceInvariantBroken"
            );

            const run = await h.dispute.auditDispute(
                auditorIndex,
                dispute,
                auditingData
            );

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidBalanceInvariant
            );
            const { local, chain } = await reads.observation();
            expect(local.reads).to.equal(0);
            expect(chain.answers).to.deep.equal([true]);
        });
    });

    describe("validateTimeoutCalldataPostedProof", function () {
        it("chain valid -> one chain read, no local diamond read, false + TimeoutCalldataPosted", async function () {
            const h = TestSession.getHarness();
            const { dispute, auditorIndex } =
                await constructTimeoutOfCalldataPostedBlock(h, {
                    blocksBefore: 2
                });
            dispute.input.timeout.isForced = true;
            const reads = await h.chainReads.observe(
                auditorIndex,
                "validateTimeoutCalldataPostedProof"
            );

            const run = await h.dispute.auditDispute(auditorIndex, dispute);

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.TimeoutCalldataPosted
            );
            const { local, chain } = await reads.observation();
            expect(local.reads).to.equal(0);
            expect(chain.answers).to.deep.equal([true]);
        });

        it("the store's posting time of the accused block differs from the chain's: chain invalid -> one chain read, no local diamond read, true, no proof", async function () {
            const h = TestSession.getHarness();
            const { dispute, auditorIndex, forkId } =
                await constructTimeoutOfCalldataPostedBlock(h, {
                    blocksBefore: 2
                });
            dispute.input.timeout.isForced = true;
            const auditor = h.control(h.getPeer(auditorIndex));
            const accused = await auditor.query
                .getBlockByHeight(
                    forkId,
                    Number(dispute.input.timeout.blockHeight)
                )
                .request();
            await auditor.validation
                .stageBlockCalldata(accused!.encodedSignedBlock, 1)
                .request();
            const reads = await h.chainReads.observe(
                auditorIndex,
                "validateTimeoutCalldataPostedProof"
            );

            const run = await h.dispute.auditDispute(auditorIndex, dispute);

            const { local, chain } = await reads.observation();
            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.storedProof).to.equal(undefined);
            expect(local.reads).to.equal(0);
            expect(chain.answers).to.deep.equal([false]);
        });

        it("chain RPC refuses the connection -> the audit throws it, no local diamond read, no proof", async function () {
            const h = TestSession.getHarness();
            const { dispute, auditorIndex } =
                await constructTimeoutOfCalldataPostedBlock(h, {
                    blocksBefore: 2
                });
            dispute.input.timeout.isForced = true;
            const reads = await h.chainReads.observe(
                auditorIndex,
                "validateTimeoutCalldataPostedProof"
            );
            await h.chainReads.failNextChainRead(
                auditorIndex,
                "validateTimeoutCalldataPostedProof",
                "transport"
            );

            const run = await h.dispute.auditDispute(auditorIndex, dispute);

            const { local, chain } = await reads.observation();
            expect(local.reads).to.equal(0);
            expect(chain.failureCodes).to.not.include("CALL_EXCEPTION");
            expect(run.outcome).to.equal("threw");
            expect(run.disputeFraudProofCount).to.equal(0);
            await TestSession.settleDetached({
                expectedErrorIncludes: CHAIN_READ_FAILED_MESSAGE
            });
        });
    });

    describe("getOnChainSlashedParticipants", function () {
        it("a valid dispute -> the auditor reads the slashed participants from the chain, not the local diamond, true, no proof", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            const reads = await h.chainReads.observe(
                1,
                "getOnChainSlashedParticipants"
            );

            const run = await h.dispute.auditDispute(1, dispute);

            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.disputeFraudProofCount).to.equal(0);
            const { local, chain } = await reads.observation();
            await reads.restore();
            expect(local.reads).to.equal(0);
            expect(chain.reads).to.be.greaterThan(0);
        });
    });
});
