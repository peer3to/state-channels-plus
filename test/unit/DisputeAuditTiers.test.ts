import Block from "@/models/Block";
import StateSnapshot from "@/models/StateSnapshot";
import { DisputeFraudProofType } from "@/types/sol-enums";
import type { Hash } from "@/types/types";
import { Codec, hash, Type } from "@/utils";
import { hash as randomHash, randomAddress } from "@test/factory";
import type { MirrorReadObservation } from "@test/fixtures/customRpc/harnessControl/services/mirror/MirrorService";
import {
    blockConfirmationAt,
    craftInvalidBlockAfter,
    craftInvalidLinkedBlock,
    craftOutsiderBlockAfter,
    postFaultAfterFinalPoint,
    postForgedBlockAtFinalPoint,
    constructForgedFinalHopDispute,
    hasLocalAnchor,
    holdsAuditedState,
    holdsState,
    localFinalizedHeight,
    postSnapshotPastLaggingMirrors,
    replaceStateProof,
    runWithInvalidBlock,
    snapshotAt,
    stageAnchorBehindLaggingMirror,
    stageFrozenViewBehindDisputeTail,
    stageLaggingAuditorBelowAnchor,
    stagePendingJoinerMissingHopBase,
    unsignedOwnMilestonesThrough
} from "@test/fixtures/DisputeAuditStaging";
import { expectOmittedDataUploadRefused } from "@test/fixtures/MilestoneProofStartStaging";
import { stageMirrorMissingConsumedTopUp } from "@test/fixtures/MirrorDivergenceStaging";
import { readDisputeKill } from "@test/fixtures/OmittedInboundJoinerStaging";
import {
    craftConflictingAnchorRun,
    keepFinalPointThrough,
    stageFinalBlocks,
    stageFinalityFromNextBlock,
    stageJoinHopWithLaterFinalPoint,
    stageMirrorMissingTopUp
} from "@test/fixtures/ProofOwnerStaging";
import { waitForPrunedBlock } from "@test/fixtures/PruningStaging";
import { storedProofView } from "@test/fixtures/StoredProofStaging";
import { MathTestSession as TestSession } from "@test/harness";
import type { DisputeStruct } from "@typechain-types/contracts/V1/types/DisputeTypes";
import { expect } from "chai";
import { ethers } from "ethers";

// The auditor verifies a dispute's proof and replays its tail from the latest
// locally finalized state, then the local diamond's anchor, then the chain's
// anchor. Each case observes the auditor's `verifyMilestones` walks: the
// local-diamond tier reads the local diamond, the chain tier reads the chain;
// the first tier reads neither.
describe("Unit: DisputeValidationService trusted-start tiers", function () {
    it("FR1: a conflict at a virtually final point, in a last milestone that starts at a block the auditor pruned, whose disputer also signed a later block → the auditor compares the block at its final point's height and kills the dispute on chain with DisputeConflictsWithFinalState", async function () {
        const h = TestSession.getHarness();
        const { observerIndex } = await stageFinalityFromNextBlock(h);
        const stateProof = await craftConflictingAnchorRun(h, {
            observerIndex,
            anchorHeight: 1,
            linked: true
        });
        const { dispute, disputeConfirmation } =
            await h.dispute.fetchConstructedDispute(0);
        await h.dispute.suppressDisputeInitiation([0, 1, 2]);
        await h.rpcStub.suppressDisputeKill(0);
        await h.rpcStub.suppressDisputeKill(2);
        replaceStateProof(dispute, stateProof.milestones);
        // the auditor's final point is block 2: it holds no snapshot of
        // block 1, but the milestone's block at height 2 commits another
        // snapshot, so it needs none
        const audit = await h.dispute.auditDispute(observerIndex, dispute);
        expect(audit).to.include({ outcome: "returned", isValid: false });
        expect(audit.storedProof?.disputeFraudProofType).to.equal(
            DisputeFraudProofType.DisputeConflictsWithFinalState
        );
        dispute.input.selfRemoval = true;
        dispute.input.requireExistingDisputeWindow = false;
        await h.tamper.resignDispute(
            h.getPeer(0).signer,
            dispute,
            disputeConfirmation
        );
        await (
            await h
                .getPeer(0)
                .p2pInstance.stateChannelManagerContract.uploadDispute(
                    disputeConfirmation
                )
        ).wait();
        await h.event.waitForPeers("onDisputeKilled", [observerIndex], 1, {
            mode: "atLeast"
        });
        const kill = await readDisputeKill(h, h.getPeer(0).address);
        expect(kill.killer).to.equal(h.getPeer(observerIndex).address);
        expect(kill.appliedProofTypes).to.deep.equal([
            DisputeFraudProofType.DisputeConflictsWithFinalState
        ]);
    });

    describe("tier order", function () {
        it("U26: the latest locally finalized state verifies the proof -> accepted there, no local-diamond or chain walk, true", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            expect(
                await localFinalizedHeight(h, 1),
                "the auditor knows a final point"
            ).to.not.equal(null);
            const walks = await h.mirror.observe(1, "verifyMilestones");
            const trustedWalks = await h.mirror.observe(
                1,
                "verifyMilestonesFromTrustedStart"
            );

            const run = await h.dispute.auditDispute(1, dispute);

            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.disputeFraudProofCount).to.equal(0);
            const { local, chain } = await walks.observation();
            expect(local.reads).to.equal(0);
            expect(chain.reads).to.equal(0);
            // the first tier walks the dispute's proof from the local final
            // point; no final proof is built: the dispute holds no block at a
            // final point of the auditor and skips no JOIN
            const trusted = (await trustedWalks.observation()).local;
            expect(trusted.answers).to.deep.equal([true]);
        });

        it("U27: no locally finalized state -> the local diamond's walk accepts, no chain walk, true", async function () {
            const h = TestSession.getHarness();
            // nothing is final while peer 2 is away
            await h.scenario.preDisputeSetupDisconnectedPeer();
            await h.control(h.getPeer(3)).dispute.setForceExit(true).request();
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(3);
            expect(await localFinalizedHeight(h, 0)).to.equal(null);
            const walks = await h.mirror.observe(0, "verifyMilestones");

            const run = await h.dispute.auditDispute(0, dispute, auditingData);

            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.disputeFraudProofCount).to.equal(0);
            const { local, chain } = await walks.observation();
            expect(local.reads).to.equal(1);
            expect(local.failures).to.deep.equal([]);
            expect(chain.reads).to.equal(0);
        });

        it("U28: the local diamond misses the inbound run a hop consumes -> no local tier proves it, the chain's walk accepts, true", async function () {
            const h = TestSession.getHarness();
            await stageMirrorMissingConsumedTopUp(h, 1, {
                keepFinalPointBelowTopUp: true
            });
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            expect(dispute.postedAuditingData).to.equal(false);
            const walks = await h.mirror.observe(1, "verifyMilestones");

            const run = await h.dispute.auditDispute(1, dispute);

            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.disputeFraudProofCount).to.equal(0);
            const { local, chain } = await walks.observation();
            expect(local.answers).to.deep.equal([false]);
            expect(chain.answers).to.deep.equal([true]);
        });

        it("an honest dispute that fails only from the auditor's final point (its local diamond misses the inbound run a hop consumes) -> no final-history counter is offered and no final proof is built: true, no proof", async function () {
            const h = TestSession.getHarness();
            await stageMirrorMissingConsumedTopUp(h, 1, {
                keepFinalPointBelowTopUp: true
            });
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            const trustedWalks = await h.mirror.observe(
                1,
                "verifyMilestonesFromTrustedStart"
            );
            const walks = await h.mirror.observe(1, "verifyMilestones");
            const conflicts = await h.mirror.observe(
                1,
                "isDisputeConflictingWithFinalState"
            );
            const regressions = await h.mirror.observe(
                1,
                "isDisputeFinalPointRegression"
            );

            const run = await h.dispute.auditDispute(1, dispute);

            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.disputeFraudProofCount).to.equal(0);
            // premise: the walk from the final point fails, the chain's accepts
            expect((await walks.observation()).chain.answers).to.deep.equal([
                true
            ]);
            // the only trusted-start walk is the dispute's own, which fails
            expect(
                (await trustedWalks.observation()).local.answers
            ).to.deep.equal([false]);
            expect((await conflicts.observation()).chain.reads).to.equal(0);
            expect((await regressions.observation()).chain.reads).to.equal(0);
        });

        it("an honest dispute, its data posted, that no local tier proves (the auditor holds no final point of its own, its local diamond misses the inbound run a hop consumes) -> the chain's walk accepts it, true, and the accepted proof does not merge: the auditor still holds no final point", async function () {
            const h = TestSession.getHarness();
            await stageMirrorMissingConsumedTopUp(h, 1);
            const forkId = h.activeForkId!;
            // only the local diamond's walk is local: no final point of its own
            await keepFinalPointThrough(h, 1, -1);
            const before = await storedProofView(h, 1, forkId);
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(0);
            dispute.postedAuditingData = true;
            const disputer = await storedProofView(h, 0, forkId);
            // premise: the proof ends at a final point above the auditor's,
            // and the posted state could base its install
            expect(disputer!.finalized.height).to.be.greaterThan(
                before!.finalized.height
            );
            const walks = await h.mirror.observe(1, "verifyMilestones");

            const run = await h.dispute.auditDispute(1, dispute, auditingData);

            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.disputeFraudProofCount).to.equal(0);
            // premise: no local tier proves it, the chain's walk accepts
            const { local, chain } = await walks.observation();
            expect(local.answers).to.deep.equal([false]);
            expect(chain.answers).to.deep.equal([true]);
            expect(await localFinalizedHeight(h, 1)).to.equal(null);
            expect(
                (await storedProofView(h, 1, forkId))!.finalized
            ).to.deep.equal(before!.finalized);
        });

        it("D4: an authentic block conflicts with the local final point -> the conflict counter is stored before any tier walk", async function () {
            const h = TestSession.getHarness();
            const { anchor } = await stageFinalBlocks(h, {
                postAnchor: true,
                finalBlocks: 1
            });
            expect(await localFinalizedHeight(h, 0)).to.equal(
                anchor!.height + 1
            );
            // the author of anchor + 1 also signed a different, linked block
            const stateProof = await craftConflictingAnchorRun(h, {
                observerIndex: 0,
                anchorHeight: anchor!.height,
                linked: true
            });
            const { dispute } = await h.dispute.fetchConstructedDispute(1);
            replaceStateProof(dispute, stateProof.milestones);
            const walks = await h.mirror.observe(0, "verifyMilestones");
            const trustedWalks = await h.mirror.observe(
                0,
                "verifyMilestonesFromTrustedStart"
            );

            const run = await h.dispute.auditDispute(0, dispute);

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeConflictsWithFinalState
            );
            const { local, chain } = await walks.observation();
            expect(local.reads + chain.reads).to.equal(0);
            // only the local final point's own proofs ran, never a walk of
            // the dispute's proof from it
            const trusted = (await trustedWalks.observation()).local;
            expect(trusted.answers.every((answer) => answer === true)).to.equal(
                true
            );
        });

        it("U28 (audit entry): the mirror holds no same-fork anchor (it walks from the genesis) and its walk fails -> the chain's anchor walk accepts, true", async function () {
            const h = TestSession.getHarness();
            const lagging = 2;
            const { anchor } = await stageMirrorMissingTopUp(h, {
                laggingIndex: lagging,
                anchorAfterTopUp: true,
                keepFinalPointBelowTopUp: true
            });
            expect(await hasLocalAnchor(h, lagging)).to.equal(false);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            expect(dispute.postedAuditingData).to.equal(false);
            const head = Block.fromBlockConfirmation(
                dispute.input.stateProof.milestones
                    .at(-1)!
                    .blockConfirmations.at(-1)!
            );
            expect(head.height).to.equal(anchor!.height);
            const walks = await h.mirror.observe(lagging, "verifyMilestones");

            const run = await h.dispute.auditDispute(lagging, dispute);

            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.disputeFraudProofCount).to.equal(0);
            const { local, chain } = await walks.observation();
            expect(local.answers).to.deep.equal([false]);
            expect(chain.answers).to.deep.equal([true]);
        });

        it("U29: every tier rejects the proof (the posted snapshot of block 0 is block 1's) -> invalid at the chain, false + DisputeInvalidStateProof", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetupDisconnectedPeer();
            await h.control(h.getPeer(3)).dispute.setForceExit(true).request();
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(3);
            expect(dispute.input.stateProof.milestones).to.have.length(1);
            // the disputer commits to evidence its block 0 does not commit
            auditingData.milestoneSnapshots[0] = (
                await snapshotAt(h, 3, 1)
            ).toStruct();
            dispute.input.disputeAuditingDataHash = hash(
                Codec.encode(auditingData, Type.DisputeAuditingData)
            );
            const walks = await h.mirror.observe(0, "verifyMilestones");

            const run = await h.dispute.auditDispute(0, dispute, auditingData);

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidStateProof
            );
            const { local, chain } = await walks.observation();
            expect(local.reads).to.equal(1);
            expect(chain.reads).to.equal(1);
        });
    });

    describe("thrown errors are fatal", function () {
        it("U30: the local diamond's walk fails in its executor (no verdict) -> the audit throws it, no chain walk, no proof", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetupDisconnectedPeer();
            await h.control(h.getPeer(3)).dispute.setForceExit(true).request();
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(3);
            const walks = await h.mirror.observe(0, "verifyMilestones");
            await h.mirror.failNextLocalRead(
                0,
                "verifyMilestones",
                "transport"
            );

            const run = await h.dispute.auditDispute(0, dispute, auditingData);

            expect(run.outcome).to.equal("threw");
            expect(run.outcome === "threw" ? run.threwMessage : "").to.contain(
                "Malformed RPC request"
            );
            expect(run.disputeFraudProofCount).to.equal(0);
            const { local, chain } = await walks.observation();
            expect(local.failures).to.have.length(1);
            expect(chain.reads).to.equal(0);
        });

        it("U30: the local diamond's walk reverts -> the audit throws it, no chain walk, no proof", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetupDisconnectedPeer();
            await h.control(h.getPeer(3)).dispute.setForceExit(true).request();
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(3);
            const walks = await h.mirror.observe(0, "verifyMilestones");
            await h.mirror.failNextLocalRead(0, "verifyMilestones", "revert");

            const run = await h.dispute.auditDispute(0, dispute, auditingData);

            expect(run.outcome).to.equal("threw");
            expect(run.outcome === "threw" ? run.threwMessage : "").to.contain(
                "Local EVM execution failed"
            );
            expect(run.disputeFraudProofCount).to.equal(0);
            const { local, chain } = await walks.observation();
            expect(local.failures).to.have.length(1);
            expect(chain.reads).to.equal(0);
        });

        it("U30 (audit entry): the block below a participant change, below the local final point, is pruned -> the audit does not need it, its final point comes from the stored proof: the first tier accepts, no local-diamond or chain walk, true", async function () {
            const h = TestSession.getHarness();
            const { forkId, joinHeight, observerIndex } =
                await stageJoinHopWithLaterFinalPoint(h, { postAnchor: true });
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(observerIndex);
            await waitForPrunedBlock(h, observerIndex, forkId, joinHeight - 1);
            const walks = await h.mirror.observe(
                observerIndex,
                "verifyMilestones"
            );

            const run = await h.dispute.auditDispute(
                observerIndex,
                dispute,
                dispute.postedAuditingData ? auditingData : undefined
            );

            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.disputeFraudProofCount).to.equal(0);
            const { local, chain } = await walks.observation();
            expect(local.reads + chain.reads).to.equal(0);
        });

        it("U30: the chain's walk cannot reach the RPC node -> the audit throws it, no proof", async function () {
            const h = TestSession.getHarness();
            // the local tiers cannot prove the hop: the chain tier is asked
            await stageMirrorMissingConsumedTopUp(h, 1, {
                keepFinalPointBelowTopUp: true
            });
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            const walks = await h.mirror.observe(1, "verifyMilestones");
            await h.mirror.failNextChainRead(
                1,
                "verifyMilestones",
                "transport"
            );

            const run = await h.dispute.auditDispute(1, dispute);

            expect(run.outcome).to.equal("threw");
            expect(run.disputeFraudProofCount).to.equal(0);
            const { local, chain } = await walks.observation();
            expect(local.reads).to.equal(1);
            expect(chain.failures).to.have.length(1);
            expect(chain.failureCodes).to.not.include("CALL_EXCEPTION");
        });
    });

    describe("trusted start and earlier history", function () {
        it("U31: an unproven earlier hop below the auditor's final point -> the auditor walks from its final point, never reads it, true", async function () {
            const h = TestSession.getHarness();
            await stageMirrorMissingConsumedTopUp(h, 1);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            const invalidPrefix = await unsignedOwnMilestonesThrough(h, 0, 1);
            dispute.input.stateProof.milestones = [
                ...invalidPrefix,
                ...dispute.input.stateProof.milestones
            ];
            // premise: peer 2 knows a final point above the invalid hop
            expect(await localFinalizedHeight(h, 2)).to.be.greaterThan(1);
            const walks = await h.mirror.observe(2, "verifyMilestones");
            const trustedWalks = await h.mirror.observe(
                2,
                "verifyMilestonesFromTrustedStart"
            );

            const run = await h.dispute.auditDispute(2, dispute);

            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.disputeFraudProofCount).to.equal(0);
            const { local, chain } = await walks.observation();
            expect(local.reads).to.equal(0);
            expect(chain.reads).to.equal(0);
            // the walk from the final point ran and accepted the proof
            const trusted = (await trustedWalks.observation()).local;
            expect(trusted.answers).to.deep.equal([true]);
        });

        it("U32: the same unproven hop above the auditor's trusted start (chain anchor still the genesis) -> false + DisputeInvalidStateProof whose evidence the chain accepts; the chain refuses the upload of that two-milestone omitted-data dispute (ErrorOmittedAuditingDataMilestoneCount)", async function () {
            const h = TestSession.getHarness();
            // peer 1's mirror cannot prove the top-up hop: it walks from the
            // genesis, below the unproven hop
            await stageMirrorMissingConsumedTopUp(h, 1, {
                keepFinalPointBelowTopUp: true
            });
            const forkId = h.activeForkId!;
            const disputer = h.getPeer(0);
            const { dispute: honest, auditingData: honestData } =
                await h.dispute.fetchConstructedDispute(0);
            const invalidPrefix = await unsignedOwnMilestonesThrough(h, 0, 1);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            dispute.input.stateProof.milestones = [
                ...invalidPrefix,
                ...dispute.input.stateProof.milestones
            ];

            const run = await h.dispute.auditDispute(1, dispute);

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidStateProof
            );
            // the omitted-data counter points at an unproven hop of the
            // prefix, and the chain judges that step failed with its evidence
            const evidence = Codec.decode(
                run.storedProof!.encodedProof,
                DisputeFraudProofType.DisputeInvalidStateProof
            );
            expect(Number(evidence.milestoneIndex)).to.be.lessThan(
                invalidPrefix.length
            );
            expect(evidence.hasBlockIndex).to.equal(false);
            expect(
                await h.channelManager.isStateProofStepInvalid.staticCall(
                    dispute,
                    evidence
                )
            ).to.equal(true);
            // control: the honest proof walks with the same genesis data
            const control = await h.channelManager.verifyMilestones.staticCall({
                channelId: honest.input.channelId,
                forkId: honest.input.forkId,
                stateProof: honest.input.stateProof,
                genesisStateSnapshotData:
                    evidence.auditingData.genesisStateSnapshotData,
                milestoneSnapshots: honestData.milestoneSnapshots
            });
            expect(control.valid).to.equal(true);
            expect(
                await h.channelManager.isCorrectLatestState.staticCall(
                    honest,
                    evidence.auditingData.genesisStateSnapshotData
                )
            ).to.equal(true);
            // the chain admits no such dispute: an omitted-data dispute
            // carries one milestone
            expect(dispute.postedAuditingData).to.equal(false);
            await expectOmittedDataUploadRefused(
                h,
                {
                    forkId,
                    milestoneCount: dispute.input.stateProof.milestones.length
                },
                () =>
                    h.tamper.postTamperedDispute(disputer.index, (posted) => {
                        posted.input.stateProof.milestones = [
                            ...invalidPrefix,
                            ...posted.input.stateProof.milestones
                        ];
                    })
            );
        });

        it("U42: a hop whose committed snapshot no tier can supply, at a height the auditor holds no block for, with omitted data -> the proof is not judged: no throw, no unsupported counter, true", async function () {
            const h = TestSession.getHarness();
            await stageMirrorMissingConsumedTopUp(h, 1, {
                suppressWriterTimeouts: true
            });
            const forkId = h.activeForkId!;
            // peer 1 must not author the hop's height: a peer always holds
            // its own block. Round-robin puts another author after it.
            if ((await h.query.getNextPeerToWrite()).index === 1)
                await h.transition.advanceState({
                    count: 1,
                    waitForFinalization: true
                });
            // peer 1 stops receiving blocks: the next height is one it never
            // holds, so no final block of its own conflicts with the hop
            await h.rpcStub.dropNetworkConfirmations(1);
            await h.transition.advanceState({
                count: 1,
                waitForPeers: [0, 2],
                waitForFinalization: false
            });
            const hopHeight = Number(
                await h
                    .control(h.getPeer(0))
                    .query.getLatestBlockHeight(forkId)
                    .request()
            );
            expect(
                await h
                    .control(h.getPeer(1))
                    .query.getBlockHashAt(forkId, hopHeight)
                    .request(),
                "the auditor holds no block at the hop's height"
            ).to.equal(null);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            const previous = Block.fromBlockConfirmation(
                await blockConfirmationAt(h, 0, hopHeight - 1)
            );
            const real = Block.fromBlockConfirmation(
                await blockConfirmationAt(h, 0, hopHeight)
            );
            expect(
                real.author,
                "another peer authored the hop's height"
            ).to.not.equal(h.getPeer(1).address);
            // a hop committing a snapshot nobody holds
            const forgedHop = await craftInvalidLinkedBlock(h, {
                height: hopHeight,
                previousBlockHash: previous.hash,
                notAuthor: real.author
            });
            dispute.input.stateProof.milestones = [
                { blockConfirmations: [forgedHop] },
                ...dispute.input.stateProof.milestones
            ];

            const lagging = await h.dispute.auditDispute(1, dispute);

            expect(lagging).to.include({ outcome: "returned", isValid: true });
            expect(lagging.storedProof).to.equal(undefined);
            expect(lagging.disputeFraudProofCount).to.equal(0);
        });

        it("U42: an auditor holding a final block at the hop's height finds DisputeConflictsWithFinalState, which the chain accepts and which slashes the forged hop's signer: the forged hop is the first block of an earlier milestone, whose threshold the chain cannot check from the dispute, so its own signers and those of the blocks linked after it count; and the chain refuses the upload of that two-milestone omitted-data dispute (ErrorOmittedAuditingDataMilestoneCount)", async function () {
            const h = TestSession.getHarness();
            const {
                forkId,
                disputer,
                dispute,
                prependForgedHop,
                forgedHopSigner
            } = await constructForgedFinalHopDispute(h);
            // premise: the disputer is in the final point's signer set but
            // did not sign the forged hop, so slashing it would be wrong
            expect(forgedHopSigner).to.not.equal(disputer.address);
            const walks = await h.mirror.observe(2, "verifyMilestones");

            const run = await h.dispute.auditDispute(2, dispute);

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeConflictsWithFinalState
            );
            const proof = Codec.decode(
                run.storedProof!.encodedProof,
                DisputeFraudProofType.DisputeConflictsWithFinalState
            );
            expect(Number(proof.milestoneIndex)).to.equal(0);
            expect(Number(proof.blockIndex)).to.equal(0);
            // the conflict needs no walk of the dispute's proof
            const { local, chain } = await walks.observation();
            expect(local.reads + chain.reads).to.equal(0);
            // premise: the forged hop's author signed the auditor's final
            // point, so a slash of it would show here
            const finalWalk =
                await h.channelManager.verifyMilestones.staticCall(
                    proof.finalProof
                );
            expect([...finalWalk.finalizedSignerSet]).to.include(
                forgedHopSigner
            );
            // the dispute does not prove an earlier milestone's threshold,
            // so the chain accepts the conflict at its first block and
            // slashes the final point's signers that signed it
            const [isKill, slashes] =
                await h.channelManager.isDisputeConflictingWithFinalState.staticCall(
                    dispute,
                    proof
                );
            expect(isKill).to.equal(true);
            expect([...slashes]).to.deep.equal([forgedHopSigner]);
            // so the chain admits no such dispute: an omitted-data dispute
            // carries one milestone
            expect(dispute.postedAuditingData).to.equal(false);
            await expectOmittedDataUploadRefused(
                h,
                {
                    forkId,
                    milestoneCount: dispute.input.stateProof.milestones.length
                },
                () =>
                    h.tamper.postTamperedDispute(disputer.index, (posted) =>
                        prependForgedHop(posted)
                    )
            );
        });

        it("the same forged hop, but the conflict's kill does not fit the auditor's per-transaction calldata limit -> the audit does not stop at the conflict: it walks the proof, which cannot finish without the omitted data, so the unsendable counter is stored: false + DisputeConflictsWithFinalState", async function () {
            const h = TestSession.getHarness();
            // no kill fits: the final-history counter is unsendable
            const { dispute } = await constructForgedFinalHopDispute(h, {
                auditorTransactionBytes: 1
            });
            const conflicts = await h.mirror.observe(
                2,
                "isDisputeConflictingWithFinalState"
            );
            const walks = await h.mirror.observe(2, "verifyMilestones");

            const run = await h.dispute.auditDispute(2, dispute);

            // premise: the conflict was found and proven on the chain
            const conflictChecks = (await conflicts.observation()).chain;
            expect(conflictChecks.answers, "the conflict is proven").to.include(
                true
            );
            // U42 stops at the sendable conflict without a walk; here the
            // audit goes on and walks the proof
            const { local, chain } = await walks.observation();
            expect(
                local.reads + chain.reads,
                "the audit walked the proof"
            ).to.be.greaterThan(0);
            // the walk finds no other counter: the unsendable one is stored,
            // so the auditor still uploads its own dispute
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.disputeFraudProofCount).to.equal(1);
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeConflictsWithFinalState
            );
        });
    });

    describe("independent checks after a successful walk", function () {
        it("U33/U90: the proof verifies at the first tier, but the dispute names an earlier real state as its latest -> false + DisputeInvalidStateProof", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            const walks = await h.mirror.observe(1, "verifyMilestones");
            const honest = await h.dispute.auditDispute(1, dispute);
            expect(honest).to.include({ outcome: "returned", isValid: true });
            const honestWalks = await walks.observation();
            expect(honestWalks.local.reads + honestWalks.chain.reads).to.equal(
                0
            );

            const substituted: DisputeStruct =
                globalThis.structuredClone(dispute);
            substituted.input.latestStateSnapshotHash = (
                await snapshotAt(h, 0, 1)
            ).hash;
            const run = await h.dispute.auditDispute(1, substituted);

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidStateProof
            );
        });

        it("U33: the proof verifies at the first tier, but the auditing data is omitted without the omission rule -> false + DisputeLastMilestoneNotFinalAndNoAuditingData", async function () {
            const h = TestSession.getHarness();
            // the pending joiner never signs: the data must be posted
            await h.scenario.preDisputeSetupCalldataPath();
            await h.control(h.getPeer(0)).dispute.setForceExit(true).request();
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(0);
            expect(dispute.postedAuditingData).to.equal(true);
            const walks = await h.mirror.observe(1, "verifyMilestones");
            const posted = await h.dispute.auditDispute(
                1,
                dispute,
                auditingData
            );
            expect(posted).to.include({ outcome: "returned", isValid: true });
            const postedWalks = await walks.observation();
            expect(postedWalks.local.reads + postedWalks.chain.reads).to.equal(
                0
            );

            const omitted: DisputeStruct = globalThis.structuredClone(dispute);
            omitted.postedAuditingData = false;
            const run = await h.dispute.auditDispute(1, omitted);

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeLastMilestoneNotFinalAndNoAuditingData
            );
        });

        it("U33: the first tier accepts the proof, but the dispute's slash list names an unslashed address -> false + DisputeOnChainSlashesNotSubset", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            dispute.input.onChainSlashes = [
                ...dispute.input.onChainSlashes,
                randomAddress()
            ];
            const walks = await h.mirror.observe(1, "verifyMilestones");

            const run = await h.dispute.auditDispute(1, dispute);

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeOnChainSlashesNotSubset
            );
            const { local, chain } = await walks.observation();
            expect(local.reads + chain.reads).to.equal(0);
        });
    });

    describe("substituted latest state", function () {
        it("U90: posted auditing data names an earlier real snapshot as the latest state -> false + DisputeInvalidStateProof", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetupCalldataPath();
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(0);
            dispute.input.requireExistingDisputeWindow = true;
            expect(dispute.postedAuditingData).to.equal(true);
            auditingData.latestStateSnapshot = (
                await snapshotAt(h, 0, 0)
            ).toStruct();
            dispute.input.disputeAuditingDataHash = hash(
                Codec.encode(auditingData, Type.DisputeAuditingData)
            );

            const run = await h.dispute.auditDispute(1, dispute, auditingData);

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidStateProof
            );
        });

        it("U90: an empty genesis proof names a later real snapshot as the latest state -> false + DisputeInvalidStateProof", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            dispute.input.stateProof.milestones = [];
            dispute.input.latestStateSnapshotHash = (
                await snapshotAt(h, 0, 1)
            ).hash;

            const run = await h.dispute.auditDispute(1, dispute);

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidStateProof
            );
        });

        it("U90: posted auditing data names the real latest snapshot with another state's application-state bytes -> false + DisputeInvalidStateProof", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetupCalldataPath();
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(0);
            dispute.input.requireExistingDisputeWindow = true;
            expect(dispute.postedAuditingData).to.equal(true);
            const latest = StateSnapshot.from(auditingData.latestStateSnapshot);
            const other = await snapshotAt(h, 0, 0);
            expect(other.stateMachineStateHash).to.not.equal(
                latest.stateMachineStateHash
            );
            auditingData.latestStateSnapshot = h.byzantine.withStateHash(
                latest,
                other.stateMachineStateHash
            );
            dispute.input.latestStateSnapshotHash = StateSnapshot.from(
                auditingData.latestStateSnapshot
            ).hash;
            dispute.input.disputeAuditingDataHash = hash(
                Codec.encode(auditingData, Type.DisputeAuditingData)
            );

            const run = await h.dispute.auditDispute(1, dispute, auditingData);

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidStateProof
            );
        });

        it("U90: an empty genesis proof names the genesis snapshot with another state's application-state bytes -> false + DisputeInvalidStateProof", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            const genesis = await h
                .control(h.getPeer(0))
                .dispute.getGenesisSnapshotStruct(h.activeForkId!)
                .request();
            if (!genesis) throw new Error("peer 0 holds no genesis snapshot");
            const genesisSnapshot = StateSnapshot.from(
                Codec.decode(genesis.encodedSnapshot, Type.StateSnapshot)
            );
            const other = await snapshotAt(h, 0, 1);
            expect(other.stateMachineStateHash).to.not.equal(
                genesisSnapshot.stateMachineStateHash
            );
            dispute.input.stateProof.milestones = [];
            dispute.input.latestStateSnapshotHash = StateSnapshot.from(
                h.byzantine.withStateHash(
                    genesisSnapshot,
                    other.stateMachineStateHash
                )
            ).hash;

            const run = await h.dispute.auditDispute(1, dispute);

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidStateProof
            );
        });

        it("U124: posted finalized-state bytes of the state the walk proves, which the auditor never held -> the replay starts from those verified bytes, no accusation, true", async function () {
            const h = TestSession.getHarness();
            const staged = await stagePendingJoinerMissingHopBase(h);

            const run = await h.dispute.auditDispute(
                staged.charlieIndex,
                staged.dispute,
                staged.auditingData
            );

            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.disputeFraudProofCount).to.equal(0);
            // the tail replayed from the verified posted state
            expect(
                await holdsAuditedState(
                    h,
                    staged.charlieIndex,
                    await snapshotAt(h, 0, staged.hopHeight)
                )
            ).to.equal(true);
        });

        it("U124: posted finalized-state bytes of another state at that height, which the auditor never held -> the bytes are not used, the tail is not judged: no throw, no accusation, true", async function () {
            const h = TestSession.getHarness();
            const staged = await stagePendingJoinerMissingHopBase(h);
            const { dispute, auditingData } = staged;
            // the disputer commits other state bytes for the final point
            const real = String(
                auditingData.latestFinalizedStateStateMachineState
            );
            auditingData.latestFinalizedStateStateMachineState =
                real.slice(0, -2) + (real.endsWith("00") ? "01" : "00");
            expect(
                hash(auditingData.latestFinalizedStateStateMachineState)
            ).to.not.equal(staged.baseSnapshot.stateMachineStateHash);
            dispute.input.disputeAuditingDataHash = hash(
                Codec.encode(auditingData, Type.DisputeAuditingData)
            );

            const run = await h.dispute.auditDispute(
                staged.charlieIndex,
                dispute,
                auditingData
            );

            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.storedProof).to.equal(undefined);
            expect(run.disputeFraudProofCount).to.equal(0);
            expect(
                await holdsState(h, staged.charlieIndex, staged.baseSnapshot)
            ).to.equal(false);
            // no tail block was replayed from another base
            expect(
                await holdsAuditedState(
                    h,
                    staged.charlieIndex,
                    await snapshotAt(h, 0, staged.hopHeight)
                )
            ).to.equal(false);
        });

        it("an advance moves the auditor's final point and prunes the old final point's state while its audit is between the walk start and the replay -> the replay starts from the state read with the walk start: the latest state is the audit result, and the auditor, now past the dispute's latest block, counters with DisputeNotLatestState", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const auditorIndex = 1;
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            // omitted data: no posted final state can stand in for the held one
            expect(dispute.postedAuditingData).to.equal(false);
            const lastMilestone =
                dispute.input.stateProof.milestones.at(-1)!.blockConfirmations;
            const finalBlock = Block.fromBlockConfirmation(lastMilestone[0]!);
            const latestBlock = Block.fromBlockConfirmation(
                lastMilestone.at(-1)!
            );
            const final = await snapshotAt(h, auditorIndex, finalBlock.height);
            const latest = await snapshotAt(h, 0, latestBlock.height);
            expect(await localFinalizedHeight(h, auditorIndex)).to.equal(
                finalBlock.height
            );
            const walks = await h.rpcStub.holdProofWalks(auditorIndex, {
                firstOnly: true,
                afterWalkStart: true
            });
            const audit = h.dispute.auditDispute(auditorIndex, dispute);
            audit.catch(() => undefined);
            let lowerTierWalks:
                | { observation: () => Promise<MirrorReadObservation> }
                | undefined;
            try {
                await walks.waitUntilHeld([String(latestBlock.hash)]);
                await h.transition.advanceState({
                    count: 3,
                    waitForFinalization: true
                });
                // premise: the final point moved and its old state is gone
                expect(
                    await localFinalizedHeight(h, auditorIndex)
                ).to.be.greaterThan(finalBlock.height);
                expect(await holdsState(h, auditorIndex, final)).to.equal(
                    false
                );
                lowerTierWalks = await h.mirror.observe(
                    auditorIndex,
                    "verifyMilestones"
                );
                await walks.release(String(latestBlock.hash));
            } finally {
                await walks.restore();
            }

            const run = await audit;

            // the replay ran from the state read with the walk start: the
            // dispute's latest state is the audit result
            expect(await holdsAuditedState(h, auditorIndex, latest)).to.equal(
                true
            );
            // the advance took the auditor past the dispute's latest block
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeNotLatestState
            );
            // the trusted-start walk replayed: no tier below it walked
            const { local, chain } = await lowerTierWalks!.observation();
            expect(local.reads + chain.reads).to.equal(0);
        });
    });

    describe("malformed retained proof material", function () {
        it("U96/U116: an undecodable block after the last milestone's head, posted auditing data -> false + DisputeInvalidStateProof, no crash", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetupCalldataPath();
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(0);
            dispute.input.requireExistingDisputeWindow = true;
            expect(dispute.postedAuditingData).to.equal(true);
            const run0 = dispute.input.stateProof.milestones.at(-1)!;
            const head = run0.blockConfirmations.at(-1)!;
            run0.blockConfirmations.push({
                signedBlock: {
                    encodedBlock: randomHash(),
                    signature: head.signedBlock.signature
                },
                signatures: []
            });

            const run = await h.dispute.auditDispute(1, dispute, auditingData);

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidStateProof
            );
        });

        it("U96/U116: an undecodable block after the anchor of an anchored last milestone, omitted auditing data -> false + DisputeInvalidStateProof, no crash", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            await postSnapshotPastLaggingMirrors(h, []);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            expect(dispute.postedAuditingData).to.equal(false);
            const run0 = dispute.input.stateProof.milestones.at(-1)!;
            const head = run0.blockConfirmations.at(-1)!;
            run0.blockConfirmations.push({
                signedBlock: {
                    encodedBlock: randomHash(),
                    signature: head.signedBlock.signature
                },
                signatures: []
            });

            const run = await h.dispute.auditDispute(1, dispute);

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidStateProof
            );
        });

        it("U96: a tail block whose author signature is another participant's real signature over it, audited by a participant that missed the tail -> false + DisputeInvalidBlockStructure at that block, no crash, nothing of the tail stored", async function () {
            const h = TestSession.getHarness();
            const staged = await stageFrozenViewBehindDisputeTail(h);
            const tail = staged.dispute.input.stateProof.milestones
                .at(-1)!
                .blockConfirmations.filter(
                    (confirmation) =>
                        Block.fromBlockConfirmation(confirmation).height >
                        staged.frozenHeight
                );
            const tailHashes = tail.map((confirmation) =>
                String(Block.fromBlockConfirmation(confirmation).hash)
            );
            // a real signature over the block by a participant that is not its author
            const target = tail.find((confirmation) => {
                const block = Block.fromBlockConfirmation(confirmation);
                return confirmation.signatures.some(
                    (signature) =>
                        block.signatureToAddress(signature as string) !==
                        block.author
                );
            });
            expect(target, "a tail block with a non-author signature").to.not.be
                .undefined;
            const block = Block.fromBlockConfirmation(target!);
            target!.signedBlock.signature = target!.signatures.find(
                (signature) =>
                    block.signatureToAddress(signature as string) !==
                    block.author
            )!;

            const run = await h.dispute.auditDispute(
                staged.frozenIndex,
                staged.dispute,
                staged.auditingData
            );

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidBlockStructure
            );
            const query = h.control(h.getPeer(staged.frozenIndex)).query;
            for (const blockHash of tailHashes)
                expect(
                    await query.getBlockByHash(blockHash as Hash).request(),
                    `tail block ${blockHash} is not stored`
                ).to.be.null;
        });

        it("U96: the last milestone's first block carries a confirmation signature that recovers no signer, audited by a participant that missed the tail -> false + DisputeInvalidStateProof, no crash, nothing of the tail stored", async function () {
            const h = TestSession.getHarness();
            const staged = await stageFrozenViewBehindDisputeTail(h);
            const lastRun =
                staged.dispute.input.stateProof.milestones.at(
                    -1
                )!.blockConfirmations;
            const tailHashes = lastRun
                .map((confirmation) =>
                    Block.fromBlockConfirmation(confirmation)
                )
                .filter((block) => block.height > staged.frozenHeight)
                .map((block) => String(block.hash));
            expect(tailHashes).to.not.be.empty;
            expect(lastRun[0].signatures.length).to.be.greaterThan(0);
            // 65 bytes that are no ECDSA signature
            lastRun[0].signatures[0] = ethers.concat([
                ethers.id("not a signature"),
                ethers.id("not a signature either"),
                "0x05"
            ]);

            const run = await h.dispute.auditDispute(
                staged.frozenIndex,
                staged.dispute,
                staged.auditingData
            );

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidStateProof
            );
            const query = h.control(h.getPeer(staged.frozenIndex)).query;
            for (const blockHash of tailHashes)
                expect(
                    await query.getBlockByHash(blockHash as Hash).request(),
                    `tail block ${blockHash} is not stored`
                ).to.be.null;
        });

        it("U96: an undecodable inner block of a milestone wholly below the chain anchor -> skipped history, true", async function () {
            const h = TestSession.getHarness();
            const { anchorHeight } = await stageAnchorBehindLaggingMirror(h);
            expect(anchorHeight).to.be.greaterThan(1);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            const block0 = await blockConfirmationAt(h, 0, 0);
            const block1 = await blockConfirmationAt(h, 0, 1);
            dispute.input.stateProof.milestones = [
                {
                    blockConfirmations: [
                        block0,
                        {
                            signedBlock: {
                                encodedBlock: randomHash(),
                                signature: block0.signedBlock.signature
                            },
                            signatures: []
                        },
                        block1
                    ]
                },
                ...dispute.input.stateProof.milestones
            ];

            const run = await h.dispute.auditDispute(1, dispute);

            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.disputeFraudProofCount).to.equal(0);
        });
    });

    // A block-specific challenge names its block by its position from the
    // start of the last milestone; the chain's anchor protects it and every
    // block before it.
    describe("block-specific challenge target", function () {
        it("U88: a fault right after the chain anchor, audited from a current mirror and from a mirror that walks from the genesis, after pruning below the anchor -> both challenge last-milestone position 1", async function () {
            const h = TestSession.getHarness();
            const { anchor, currentIndex, laggingIndex } =
                await stageLaggingAuditorBelowAnchor(h);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            const run = [await blockConfirmationAt(h, 0, anchor.blockHeight)];
            run.push(await craftInvalidBlockAfter(h, run));
            replaceStateProof(dispute, [{ blockConfirmations: run }]);
            const isEligible = (blockIndex: number) =>
                h.channelManager.isBlockChallengeEligible.staticCall(
                    dispute,
                    blockIndex
                );
            expect(await isEligible(0)).to.equal(false);
            expect(await isEligible(1)).to.equal(true);
            expect(await isEligible(2)).to.equal(false);
            // the current mirror replays from the anchor; the lagging one
            // cannot prove the anchor's hop from the genesis
            const expectedWalks = new Map([
                [currentIndex, { local: [true], chain: [true] }],
                [laggingIndex, { local: [false], chain: [true] }]
            ]);

            for (const [index, expected] of expectedWalks) {
                const walks = await h.mirror.observe(index, "verifyMilestones");
                const audit = await h.dispute.auditDispute(index, dispute);
                expect(audit).to.include({
                    outcome: "returned",
                    isValid: false
                });
                expect(audit.storedProof?.disputeFraudProofType).to.equal(
                    DisputeFraudProofType.DisputeInvalidBlockInStateProofApplyFraudProof
                );
                const evidence = Codec.decode(
                    audit.storedProof!.encodedProof,
                    DisputeFraudProofType.DisputeInvalidBlockInStateProofApplyFraudProof
                );
                expect(Number(evidence.blockIndex)).to.equal(1);
                const { local, chain } = await walks.observation();
                expect(local.answers).to.deep.equal(expected.local);
                expect(chain.answers).to.deep.equal(expected.chain);
            }
        });

        it("an invalid block after the auditor's final point, omitted data, the last milestone's first block below that final point and above the fork genesis -> false + DisputeInvalidBlockInStateProofApplyFraudProof at the block's position, which the chain accepts and which slashes the disputer", async function () {
            const h = TestSession.getHarness();
            const staged = await postFaultAfterFinalPoint(
                h,
                craftInvalidBlockAfter
            );

            const audit = await h.dispute.auditDispute(1, staged.dispute);

            expect(audit).to.include({ outcome: "returned", isValid: false });
            expect(audit.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidBlockInStateProofApplyFraudProof
            );
            const evidence = Codec.decode(
                audit.storedProof!.encodedProof,
                DisputeFraudProofType.DisputeInvalidBlockInStateProofApplyFraudProof
            );
            expect(Number(evidence.blockIndex)).to.equal(staged.faultIndex);
            const kill = await staged.kill();
            expect(kill.appliedProofTypes).to.deep.equal([
                DisputeFraudProofType.DisputeInvalidBlockInStateProofApplyFraudProof
            ]);
            await h.assert.dispute.slashedOnChainExactly([
                staged.disputer.address
            ]);
        });

        it("the block after the auditor's final point is authored by an outsider and commits a snapshot the auditor holds -> false + DisputeInvalidBlockInStateProofApplyFraudProof, which the chain accepts and which slashes the disputer", async function () {
            const h = TestSession.getHarness();
            const staged = await postFaultAfterFinalPoint(
                h,
                craftOutsiderBlockAfter
            );

            const audit = await h.dispute.auditDispute(1, staged.dispute);

            expect(audit).to.include({ outcome: "returned", isValid: false });
            expect(audit.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidBlockInStateProofApplyFraudProof
            );
            const kill = await staged.kill();
            expect(kill.appliedProofTypes).to.deep.equal([
                DisputeFraudProofType.DisputeInvalidBlockInStateProofApplyFraudProof
            ]);
            await h.assert.dispute.slashedOnChainExactly([
                staged.disputer.address
            ]);
        });

        it("an omitted-data dispute whose one milestone starts at block 1, below the auditor's final point Y, whose snapshot the auditor no longer holds, and ends in a block at Y's height that commits another snapshot -> false + DisputeConflictsWithFinalState that carries no snapshot of the milestone, which the chain accepts and which slashes exactly the forged block's author", async function () {
            const h = TestSession.getHarness();
            const staged = await postForgedBlockAtFinalPoint(h);

            const audit = await h.dispute.auditDispute(1, staged.dispute);

            expect(audit).to.include({ outcome: "returned", isValid: false });
            expect(audit.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeConflictsWithFinalState
            );
            const proof = Codec.decode(
                audit.storedProof!.encodedProof,
                DisputeFraudProofType.DisputeConflictsWithFinalState
            );
            // the run starts at height 1: the forged block is its last
            expect(Number(proof.milestoneIndex)).to.equal(0);
            expect(Number(proof.blockIndex)).to.equal(staged.finalHeight - 1);
            const finalWalk =
                await h.channelManager.verifyMilestones.staticCall(
                    proof.finalProof
                );
            expect(
                Number(finalWalk.finalizedSnapshot.blockHeight),
                "F is the auditor's final point Y"
            ).to.equal(staged.finalHeight);
            const kill = await staged.kill();
            expect(kill.appliedProofTypes).to.deep.equal([
                DisputeFraudProofType.DisputeConflictsWithFinalState
            ]);
            // Y is signed by every participant; the forged block only by its author
            await h.assert.dispute.slashedOnChainExactly([staged.forgedAuthor]);
        });

        it("U88: an invalid block below the chain anchor inside one genesis-linked last milestone -> the genesis-start mirror replays into it and fails, the chain tier replays from the anchor; neither mirror challenges, true", async function () {
            const h = TestSession.getHarness();
            const { anchor, currentIndex, laggingIndex } =
                await stageLaggingAuditorBelowAnchor(h);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            const run = await runWithInvalidBlock(h, {
                fromHeight: 0,
                invalidHeight: 1,
                toHeight: anchor.blockHeight
            });
            replaceStateProof(dispute, [{ blockConfirmations: run }]);
            expect(dispute.input.latestStateSnapshotHash).to.equal(anchor.hash);
            for (let blockIndex = 0; blockIndex < run.length; blockIndex++)
                expect(
                    await h.channelManager.isBlockChallengeEligible.staticCall(
                        dispute,
                        blockIndex
                    )
                ).to.equal(false);
            // the current mirror's anchor run has no tail; the lagging
            // mirror's genesis walk accepts the run, its replay reaches the
            // invalid block and fails, so the chain tier is asked
            const expectedWalks = new Map([
                [currentIndex, { local: [true], chain: [] as boolean[] }],
                [laggingIndex, { local: [true], chain: [true] }]
            ]);

            for (const [index, expected] of expectedWalks) {
                const walks = await h.mirror.observe(index, "verifyMilestones");
                const audit = await h.dispute.auditDispute(index, dispute);
                expect(audit).to.include({
                    outcome: "returned",
                    isValid: true
                });
                expect(audit.disputeFraudProofCount).to.equal(0);
                const { local, chain } = await walks.observation();
                expect(local.answers).to.deep.equal(expected.local);
                expect(chain.answers).to.deep.equal(expected.chain);
            }
        });

        it("U88: the chain anchor in the middle of the last milestone, an invalid block before it and a fault after it -> both mirrors challenge the fault's position, never the protected block", async function () {
            const h = TestSession.getHarness();
            const { anchor, currentIndex, laggingIndex } =
                await stageLaggingAuditorBelowAnchor(h);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            const run = await runWithInvalidBlock(h, {
                fromHeight: 0,
                invalidHeight: 1,
                toHeight: anchor.blockHeight
            });
            run.push(await craftInvalidBlockAfter(h, run));
            replaceStateProof(dispute, [{ blockConfirmations: run }]);
            const faultIndex = run.length - 1;
            const isEligible = (blockIndex: number) =>
                h.channelManager.isBlockChallengeEligible.staticCall(
                    dispute,
                    blockIndex
                );
            // the boundary position, the one after it, and past the run
            expect(await isEligible(faultIndex - 1)).to.equal(false);
            expect(await isEligible(faultIndex)).to.equal(true);
            expect(await isEligible(faultIndex + 1)).to.equal(false);
            const expectedWalks = new Map([
                [currentIndex, { local: [true], chain: [true] }],
                [laggingIndex, { local: [true], chain: [true] }]
            ]);

            for (const [index, expected] of expectedWalks) {
                const walks = await h.mirror.observe(index, "verifyMilestones");
                const audit = await h.dispute.auditDispute(index, dispute);
                expect(audit).to.include({
                    outcome: "returned",
                    isValid: false
                });
                expect(audit.storedProof?.disputeFraudProofType).to.equal(
                    DisputeFraudProofType.DisputeInvalidBlockInStateProofApplyFraudProof
                );
                const evidence = Codec.decode(
                    audit.storedProof!.encodedProof,
                    DisputeFraudProofType.DisputeInvalidBlockInStateProofApplyFraudProof
                );
                expect(Number(evidence.blockIndex)).to.equal(faultIndex);
                const { local, chain } = await walks.observation();
                expect(local.answers).to.deep.equal(expected.local);
                expect(chain.answers).to.deep.equal(expected.chain);
            }
        });
    });

    // A replay failure from a lower tier's start is no verdict: the replay
    // runs again from the chain's anchor, and only that replay can accuse.
    describe("replay precedence", function () {
        it("an invalid block below the chain anchor makes the local diamond's replay fail -> the chain tier replays from the anchor's verified state, no accusation, true", async function () {
            const h = TestSession.getHarness();
            // peer 1: no locally finalized state from the top-up on (it lost
            // those blocks and its mirror cannot prove the top-up hop) and a
            // mirror anchored at the genesis
            await stageMirrorMissingConsumedTopUp(h, 1, {
                keepFinalPointBelowTopUp: true
            });
            const anchor = await postSnapshotPastLaggingMirrors(h, [1]);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            // one genesis-linked run: the local diamond replays it from block 0
            const run = await runWithInvalidBlock(h, {
                fromHeight: 0,
                invalidHeight: 1,
                toHeight: anchor.blockHeight
            });
            replaceStateProof(dispute, [{ blockConfirmations: run }]);
            expect(dispute.input.latestStateSnapshotHash).to.equal(anchor.hash);
            const walks = await h.mirror.observe(1, "verifyMilestones");

            const audit = await h.dispute.auditDispute(1, dispute);

            expect(audit).to.include({ outcome: "returned", isValid: true });
            expect(audit.disputeFraudProofCount).to.equal(0);
            const { local, chain } = await walks.observation();
            expect(local.reads).to.equal(1);
            expect(chain.reads).to.equal(1);
        });

        it("an invalid block between the auditor's own final point and a chain anchor its mirror misses -> the chain protects it, so the replay from the own final point does not accuse and the chain tier replays from the anchor, true", async function () {
            const h = TestSession.getHarness();
            await stageMirrorMissingConsumedTopUp(h, 1, {
                keepFinalPointBelowTopUp: true
            });
            await keepFinalPointThrough(h, 1, 0);
            expect(await localFinalizedHeight(h, 1)).to.equal(0);
            const anchor = await postSnapshotPastLaggingMirrors(h, [1]);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            const run = await runWithInvalidBlock(h, {
                fromHeight: 0,
                invalidHeight: 1,
                toHeight: anchor.blockHeight
            });
            replaceStateProof(dispute, [{ blockConfirmations: run }]);
            const eligibility = await h.mirror.observe(
                1,
                "isBlockChallengeEligible"
            );
            const walks = await h.mirror.observe(1, "verifyMilestones");

            const audit = await h.dispute.auditDispute(1, dispute);

            expect(audit).to.include({ outcome: "returned", isValid: true });
            expect(audit.disputeFraudProofCount).to.equal(0);
            // the replay from the own final point asked the chain, which
            // protects the block
            expect(
                (await eligibility.observation()).chain.answers
            ).to.deep.equal([false]);
            const { local, chain } = await walks.observation();
            expect(local.answers).to.deep.equal([true]);
            expect(chain.answers).to.deep.equal([true]);
        });

        it("the same run with a fault after the chain anchor -> only the chain tier's replay accuses, at the fault's position", async function () {
            const h = TestSession.getHarness();
            await stageMirrorMissingConsumedTopUp(h, 1);
            const anchor = await postSnapshotPastLaggingMirrors(h, [1]);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            const run = await runWithInvalidBlock(h, {
                fromHeight: 0,
                invalidHeight: 1,
                toHeight: anchor.blockHeight
            });
            run.push(await craftInvalidBlockAfter(h, run));
            replaceStateProof(dispute, [{ blockConfirmations: run }]);

            const audit = await h.dispute.auditDispute(1, dispute);

            expect(audit).to.include({ outcome: "returned", isValid: false });
            expect(audit.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidBlockInStateProofApplyFraudProof
            );
            const evidence = Codec.decode(
                audit.storedProof!.encodedProof,
                DisputeFraudProofType.DisputeInvalidBlockInStateProofApplyFraudProof
            );
            expect(Number(evidence.blockIndex)).to.equal(run.length - 1);
        });
    });
});
