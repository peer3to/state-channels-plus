import Block from "@/models/Block";
import StateSnapshot from "@/models/StateSnapshot";
import { DisputeFraudProofType } from "@/types/sol-enums";
import type { Hash } from "@/types/types";
import { Codec, hash, Type } from "@/utils";
import { hash as randomHash, randomAddress } from "@test/factory";
import { stageConsumedTopUpAfterSetup } from "@test/fixtures/ConsumedInboundStaging";
import { CHAIN_READ_FAILED_MESSAGE } from "@test/fixtures/customRpc/harnessControl/services/chainReads/ChainReadsService";
import {
    backdatedBlockZero,
    blockConfirmationAt,
    craftInvalidBlockAfter,
    craftInvalidLinkedBlock,
    expectInvalidFinalizedState,
    holdsState,
    localFinalizedHeight,
    postSnapshotWaitingForPeers,
    recordAuditorDisputeRequests,
    replaceStateProof,
    runWithInvalidBlock,
    snapshotAt,
    stageAnchorAtLatestBlock,
    stageAuditorBelowAnchor,
    stageFrozenViewBehindDisputeTail,
    stagePendingJoinerMissingHopBase,
    unsignedMilestonesOf
} from "@test/fixtures/DisputeAuditStaging";
import { killSpamDispute } from "@test/fixtures/EvidenceComparisonStaging";
import { stageDisputeFromEarlierHop } from "@test/fixtures/MilestoneProofStartStaging";
import { readDisputeKill } from "@test/fixtures/OmittedInboundJoinerStaging";
import { MathTestSession as TestSession } from "@test/harness";
import type { DisputeStruct } from "@typechain-types/contracts/V1/types/DisputeTypes";
import { expect } from "chai";
import { ethers } from "ethers";

// The auditor verifies a dispute's proof and replays its tail from the latest
// locally finalized state, then the chain's anchor. Each case observes the
// auditor's `verifyMilestones` walks: the chain tier reads the chain, the
// first tier reads neither, and the local diamond is never read.
describe("Unit: DisputeValidationService trusted-start tiers", function () {
    describe("tier order", function () {
        it("U26: the latest locally finalized state verifies the proof -> accepted there, no chain walk, true", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            expect(
                await localFinalizedHeight(h, 1),
                "the auditor knows a final point"
            ).to.not.equal(null);
            const walks = await h.chainReads.observe(1, "verifyMilestones");
            const trustedWalks = await h.chainReads.observe(
                1,
                "verifyMilestonesFromTrustedStart"
            );

            const run = await h.dispute.auditDispute(1, dispute);

            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.disputeFraudProofCount).to.equal(0);
            const { local, chain } = await walks.observation();
            expect(local.reads).to.equal(0);
            expect(chain.reads).to.equal(0);
            // the first tier walks the dispute's proof once from the local
            // final point: the maintained proof's final point needs no
            // re-proof, and the conflict-only check is gone
            const trusted = (await trustedWalks.observation()).chain;
            expect(trusted.reads).to.equal(1);
            expect(trusted.answers.at(-1)).to.equal(true);
        });

        it("U27: no locally finalized state -> the chain's walk accepts, true", async function () {
            const h = TestSession.getHarness();
            // nothing is final while peer 2 is away
            await h.scenario.preDisputeSetupDisconnectedPeer();
            await h.control(h.getPeer(3)).dispute.setForceExit(true).request();
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(3);
            expect(await localFinalizedHeight(h, 0)).to.equal(null);
            const walks = await h.chainReads.observe(0, "verifyMilestones");

            const run = await h.dispute.auditDispute(0, dispute, auditingData);

            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.disputeFraudProofCount).to.equal(0);
            const { local, chain } = await walks.observation();
            expect(local.reads).to.equal(0);
            expect(chain.reads).to.equal(1);
            expect(chain.failures).to.deep.equal([]);
        });

        it("U28 (audit entry): an auditor whose own finalized state is below the chain anchor -> the chain's anchor walk accepts, true", async function () {
            const h = TestSession.getHarness();
            const { anchor, belowAnchorIndex } =
                await stageAuditorBelowAnchor(h);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            expect(dispute.postedAuditingData).to.equal(false);
            const head = Block.fromBlockConfirmation(
                dispute.input.stateProof.milestones
                    .at(-1)!
                    .blockConfirmations.at(-1)!
            );
            expect(head.height).to.equal(anchor.blockHeight);
            const walks = await h.chainReads.observe(
                belowAnchorIndex,
                "verifyMilestones"
            );

            const run = await h.dispute.auditDispute(belowAnchorIndex, dispute);

            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.disputeFraudProofCount).to.equal(0);
            const { local, chain } = await walks.observation();
            expect(local.reads).to.equal(0);
            expect(chain.answers).to.deep.equal([true]);
        });

        it("U29: every walked tier rejects the proof (the posted snapshot of the last milestone's first block, the base above the auditor's final point, is the genesis) -> invalid at the chain, false + DisputeInvalidStateProof", async function () {
            const h = TestSession.getHarness();
            // Charlie's own final point is below the base: every tier walks to
            // the base with the posted milestone snapshot, which a genesis
            // milestone would not consult
            const staged = await stagePendingJoinerMissingHopBase(h);
            const { dispute, auditingData } = staged;
            expect(dispute.postedAuditingData).to.equal(true);
            const genesisStruct = await h
                .control(h.getPeer(0))
                .dispute.getGenesisSnapshotStruct(h.activeForkId!)
                .request();
            // the disputer commits to evidence its base block does not commit
            auditingData.milestoneSnapshots[
                auditingData.milestoneSnapshots.length - 1
            ] = Codec.decode(
                genesisStruct!.encodedSnapshot,
                Type.StateSnapshot
            );
            dispute.input.disputeAuditingDataHash = hash(
                Codec.encode(auditingData, Type.DisputeAuditingData)
            );
            const walks = await h.chainReads.observe(
                staged.charlieIndex,
                "verifyMilestones"
            );

            const run = await h.dispute.auditDispute(
                staged.charlieIndex,
                dispute,
                auditingData
            );

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidStateProof
            );
            const { local, chain } = await walks.observation();
            expect(local.reads).to.equal(0);
            expect(chain.reads).to.equal(1);
        });
    });

    describe("thrown errors are fatal", function () {
        it("U30: the chain's walk cannot reach the RPC node -> the audit throws it, no proof", async function () {
            const h = TestSession.getHarness();
            // nothing is final while peer 2 is away: the chain tier is asked
            await h.scenario.preDisputeSetupDisconnectedPeer();
            await h.control(h.getPeer(3)).dispute.setForceExit(true).request();
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(3);
            expect(await localFinalizedHeight(h, 0)).to.equal(null);
            const walks = await h.chainReads.observe(0, "verifyMilestones");
            await h.chainReads.failNextChainRead(
                0,
                "verifyMilestones",
                "transport"
            );

            const run = await h.dispute.auditDispute(0, dispute, auditingData);

            expect(run.outcome).to.equal("threw");
            expect(run.disputeFraudProofCount).to.equal(0);
            const { local, chain } = await walks.observation();
            expect(local.reads).to.equal(0);
            expect(chain.failures).to.have.length(1);
            expect(chain.failureCodes).to.not.include("CALL_EXCEPTION");
            await TestSession.settleDetached({
                expectedErrorIncludes: CHAIN_READ_FAILED_MESSAGE
            });
        });
    });

    describe("trusted start and earlier history", function () {
        it("U31: an unproven earlier hop below the auditor's final point -> the auditor walks from its final point, never reads it, true", async function () {
            const h = TestSession.getHarness();
            const { setupView } = await stageConsumedTopUpAfterSetup(h);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            // peer 0's own proof at the setup's tip (block 2), unsigned
            const invalidPrefix = unsignedMilestonesOf(setupView);
            dispute.input.stateProof.milestones = [
                ...invalidPrefix,
                ...dispute.input.stateProof.milestones
            ];
            // premise: peer 2 knows a final point above the invalid hop
            expect(await localFinalizedHeight(h, 2)).to.be.greaterThan(2);
            const walks = await h.chainReads.observe(2, "verifyMilestones");
            const trustedWalks = await h.chainReads.observe(
                2,
                "verifyMilestonesFromTrustedStart"
            );

            const run = await h.dispute.auditDispute(2, dispute);

            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.disputeFraudProofCount).to.equal(0);
            const { local, chain } = await walks.observation();
            expect(local.reads).to.equal(0);
            expect(chain.reads).to.equal(0);
            // the walk from the final point ran once and accepted the proof:
            // the maintained proof's final point needs no re-proof
            const trusted = (await trustedWalks.observation()).chain;
            expect(trusted.reads).to.equal(1);
            expect(trusted.answers.at(-1)).to.equal(true);
        });

        it("U32: an unproven prefix above the pending joiner auditor's own final point (chain anchor still the genesis) -> false + DisputeInvalidStateProof whose evidence the chain accepts", async function () {
            const h = TestSession.getHarness();
            const staged = await stagePendingJoinerMissingHopBase(h);
            const { auditingData } = staged;
            const forkId = h.activeForkId!;
            const disputer = h.getPeer(0);
            // every peer's live audit stores its counter but sends no kill
            const kills = await Promise.all(
                h.peers.map((peer) => h.rpcStub.suppressDisputeKill(peer.index))
            );
            const invalidPrefix = unsignedMilestonesOf(staged.belowBaseView);
            const { dispute } = await h.tamper.postTamperedDispute(
                disputer.index,
                (posted) => {
                    posted.input.stateProof.milestones = [
                        ...invalidPrefix,
                        ...posted.input.stateProof.milestones
                    ];
                }
            );
            // premise - the unproven prefix is above Charlie's final point
            expect(
                await localFinalizedHeight(h, staged.charlieIndex)
            ).to.be.within(1, staged.baseHeight - 2);

            const run = await h.dispute.auditDispute(
                staged.charlieIndex,
                dispute,
                auditingData
            );

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidStateProof
            );
            // the counter points inside the prefix, with no block index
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
            // the auditor's own kill transaction lands on chain
            await kills[staged.charlieIndex]!.restore();
            await killSpamDispute(
                h,
                staged.charlieIndex,
                disputer.address,
                forkId
            );
            const landed = await readDisputeKill(h, disputer.address);
            expect(landed.killer).to.equal(
                h.getPeer(staged.charlieIndex).address
            );
            expect(landed.appliedProofTypes).to.deep.equal([
                DisputeFraudProofType.DisputeInvalidStateProof
            ]);
            await h.assert.dispute.slashedOnChain(disputer.address);
        });

        it("U42: a hop whose committed snapshot no tier can supply, at a height the auditor holds no block for, with omitted data -> the audit throws, no unsupported counter", async function () {
            const h = TestSession.getHarness();
            await stageConsumedTopUpAfterSetup(h, {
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
                previous,
                notAuthor: real.author
            });
            dispute.input.stateProof.milestones = [
                { blockConfirmations: [forgedHop] },
                ...dispute.input.stateProof.milestones
            ];

            const lagging = await h.dispute.auditDispute(1, dispute);

            expect(lagging.outcome).to.equal("threw");
            expect(
                lagging.outcome === "threw" ? lagging.threwMessage : ""
            ).to.contain("lacks the milestone snapshots");
            expect(lagging.disputeFraudProofCount).to.equal(0);
        });

        it("a valid dispute with omitted data starts its last milestone at a final block the auditors pruned: they hold a later final point and never held that hop's proof -> accepted, no throw, no counter", async function () {
            const h = TestSession.getHarness();
            const { hopHeight, finalHeight, newer, submitter, dispute } =
                await stageDisputeFromEarlierHop(h);
            const { forkId, stateProof } = dispute.input;
            expect(dispute.postedAuditingData).to.equal(false);
            expect(
                stateProof.milestones
                    .at(-1)!
                    .blockConfirmations.map(
                        (confirmation) =>
                            Block.fromBlockConfirmation(confirmation).height
                    )
            ).to.deep.equal([hopHeight, finalHeight]);

            for (const auditor of [newer, submitter]) {
                expect(
                    await localFinalizedHeight(h, auditor),
                    "premise - the auditor's own hop is the later block"
                ).to.equal(finalHeight);
                expect(
                    await h
                        .control(h.getPeer(auditor))
                        .query.getBlockByHeight(String(forkId), hopHeight)
                        .request(),
                    "premise - the auditor pruned the dispute's hop"
                ).to.equal(null);
                expect(
                    await h.dispute.auditDispute(auditor, dispute)
                ).to.include({
                    outcome: "returned",
                    isValid: true,
                    disputeFraudProofCount: 0
                });
            }
        });

        it("U42 ext: the same hop without its snapshot, followed by a block that does not link to it, with omitted data -> false + DisputeInvalidStateProof pointed at the unlinked block, which the chain accepts", async function () {
            const h = TestSession.getHarness();
            await stageConsumedTopUpAfterSetup(h, {
                suppressWriterTimeouts: true
            });
            const forkId = h.activeForkId!;
            if ((await h.query.getNextPeerToWrite()).index === 1)
                await h.transition.advanceState({
                    count: 1,
                    waitForFinalization: true
                });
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
            const previousConfirmation = await blockConfirmationAt(
                h,
                0,
                hopHeight - 1
            );
            const previous = Block.fromBlockConfirmation(previousConfirmation);
            const real = Block.fromBlockConfirmation(
                await blockConfirmationAt(h, 0, hopHeight)
            );
            const forgedHop = await craftInvalidLinkedBlock(h, {
                previous,
                notAuthor: real.author
            });
            // block 1 goes back a height: it does not link to the hop
            dispute.input.stateProof.milestones = [
                { blockConfirmations: [forgedHop, previousConfirmation] },
                ...dispute.input.stateProof.milestones
            ];

            const run = await h.dispute.auditDispute(1, dispute);

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidStateProof
            );
            const evidence = Codec.decode(
                run.storedProof!.encodedProof,
                DisputeFraudProofType.DisputeInvalidStateProof
            );
            expect(Number(evidence.milestoneIndex)).to.equal(0);
            expect(evidence.hasBlockIndex).to.equal(true);
            expect(Number(evidence.blockIndex)).to.equal(1);
            expect(
                await h.channelManager.isStateProofStepInvalid.staticCall(
                    dispute,
                    evidence
                )
            ).to.equal(true);
        });
    });

    describe("independent checks after a successful walk", function () {
        it("U33/U90: the proof verifies at the first tier, but the dispute names an earlier real state as its latest -> false + DisputeInvalidStateProof", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            const walks = await h.chainReads.observe(1, "verifyMilestones");
            const honest = await h.dispute.auditDispute(1, dispute);
            expect(honest).to.include({ outcome: "returned", isValid: true });
            const honestWalks = await walks.observation();
            expect(honestWalks.local.reads + honestWalks.chain.reads).to.equal(
                0
            );

            // the genesis snapshot: an earlier real state every peer holds
            const genesisStruct = await h
                .control(h.getPeer(0))
                .dispute.getGenesisSnapshotStruct(h.activeForkId!)
                .request();
            const genesisSnapshot = StateSnapshot.from(
                Codec.decode(genesisStruct!.encodedSnapshot, Type.StateSnapshot)
            );
            const substituted: DisputeStruct =
                globalThis.structuredClone(dispute);
            substituted.input.latestStateSnapshotHash = genesisSnapshot.hash;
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
            const walks = await h.chainReads.observe(1, "verifyMilestones");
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
            const walks = await h.chainReads.observe(1, "verifyMilestones");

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
            // the genesis snapshot: an earlier real state every peer holds
            const genesisStruct = await h
                .control(h.getPeer(0))
                .dispute.getGenesisSnapshotStruct(h.activeForkId!)
                .request();
            const genesisSnapshot = StateSnapshot.from(
                Codec.decode(genesisStruct!.encodedSnapshot, Type.StateSnapshot)
            );
            auditingData.latestStateSnapshot = genesisSnapshot.toStruct();
            dispute.input.disputeAuditingDataHash = hash(
                Codec.encode(auditingData, Type.DisputeAuditingData)
            );

            const run = await h.dispute.auditDispute(1, dispute, auditingData);

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidStateProof
            );
        });

        it("U90: a genesis proof (block zero alone) names a later real snapshot as the latest state -> false + DisputeInvalidStateProof", async function () {
            const h = TestSession.getHarness();
            // peer 2 is away and signed no block: its genesis view is no
            // older-state offense
            await h.scenario.preDisputeSetupDisconnectedPeer();
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            dispute.input.disputer = h.getPeer(2).address;
            const genesisStruct = await h
                .control(h.getPeer(0))
                .dispute.getGenesisSnapshotStruct(h.activeForkId!)
                .request();
            const genesisSnapshot = StateSnapshot.from(
                Codec.decode(genesisStruct!.encodedSnapshot, Type.StateSnapshot)
            );
            // proofs are never empty: the genesis proof is block zero alone
            dispute.input.stateProof.milestones = [
                {
                    blockConfirmations: [
                        Block.genesis(h.channelId, genesisSnapshot)
                            .blockConfirmationStruct
                    ]
                }
            ];
            // the real latest snapshot, block 2's
            dispute.input.latestStateSnapshotHash = (
                await snapshotAt(h, 0, 2)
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
            // the genesis snapshot: another real state every peer holds
            const genesisStruct = await h
                .control(h.getPeer(0))
                .dispute.getGenesisSnapshotStruct(h.activeForkId!)
                .request();
            const other = StateSnapshot.from(
                Codec.decode(genesisStruct!.encodedSnapshot, Type.StateSnapshot)
            );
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

        it("U90: a genesis proof (block zero alone) names the genesis snapshot with another state's application-state bytes -> false + DisputeInvalidStateProof", async function () {
            const h = TestSession.getHarness();
            // peer 2 is away and signed no block: its genesis view is no
            // older-state offense
            await h.scenario.preDisputeSetupDisconnectedPeer();
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            dispute.input.disputer = h.getPeer(2).address;
            const genesis = await h
                .control(h.getPeer(0))
                .dispute.getGenesisSnapshotStruct(h.activeForkId!)
                .request();
            if (!genesis) throw new Error("peer 0 holds no genesis snapshot");
            const genesisSnapshot = StateSnapshot.from(
                Codec.decode(genesis.encodedSnapshot, Type.StateSnapshot)
            );
            // the real latest snapshot, block 2's
            const other = await snapshotAt(h, 0, 2);
            expect(other.stateMachineStateHash).to.not.equal(
                genesisSnapshot.stateMachineStateHash
            );
            // proofs are never empty: the genesis proof is block zero alone
            dispute.input.stateProof.milestones = [
                {
                    blockConfirmations: [
                        Block.genesis(h.channelId, genesisSnapshot)
                            .blockConfirmationStruct
                    ]
                }
            ];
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
            // the tail replayed from the verified posted state; only the
            // accepted latest state is kept for reduction, not the base
            expect(
                await holdsState(h, staged.charlieIndex, staged.baseSnapshot)
            ).to.equal(false);
            expect(
                await holdsState(
                    h,
                    staged.charlieIndex,
                    await snapshotAt(h, 0, staged.hopHeight)
                )
            ).to.equal(true);
        });

        it("U124: posted finalized-state bytes of another state at that height, whose real state the auditor never held -> false + DisputeInvalidFinalizedState, which the chain accepts", async function () {
            const h = TestSession.getHarness();
            const staged = await stagePendingJoinerMissingHopBase(h);
            expect(
                await holdsState(h, staged.charlieIndex, staged.baseSnapshot)
            ).to.equal(false);

            await expectInvalidFinalizedState(h, staged, staged.charlieIndex);
        });

        it("U124: posted finalized-state bytes of another state at that height, whose real state the auditor holds -> false + DisputeInvalidFinalizedState, which the chain accepts", async function () {
            const h = TestSession.getHarness();
            const staged = await stagePendingJoinerMissingHopBase(h);
            expect(await holdsState(h, 1, staged.baseSnapshot)).to.equal(true);

            await expectInvalidFinalizedState(h, staged, 1);
        });
    });

    describe("block zero other than the derived one", function () {
        it("a genesis proof whose block zero commits the genesis with an earlier timestamp, omitted data -> the chain's walk rejects it, false + DisputeInvalidStateProof at the first step, which the chain accepts", async function () {
            const h = TestSession.getHarness();
            // peer 2 is away and signed no block: its genesis view is no
            // older-state offense
            await h.scenario.preDisputeSetupDisconnectedPeer();
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            dispute.input.disputer = h.getPeer(2).address;
            replaceStateProof(dispute, [
                { blockConfirmations: [await backdatedBlockZero(h, 0)] }
            ]);
            expect(dispute.input.latestStateSnapshotHash).to.equal(
                (await snapshotAt(h, 0, 0)).hash
            );
            // the block still commits the genesis: the data may be omitted
            // and the latest state is the proof's
            expect(
                await h.channelManager.isAuditingDataOmissionAllowed.staticCall(
                    dispute
                )
            ).to.equal(true);
            expect(
                await h.channelManager.isCorrectLatestState(dispute)
            ).to.equal(true);
            const walks = await h.chainReads.observe(1, "verifyMilestones");

            const run = await h.dispute.auditDispute(1, dispute);

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.disputeFraudProofCount).to.equal(1);
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidStateProof
            );
            const { local, chain } = await walks.observation();
            expect(local.reads).to.equal(0);
            expect(chain.answers).to.deep.equal([false]);
            const evidence = Codec.decode(
                run.storedProof!.encodedProof,
                DisputeFraudProofType.DisputeInvalidStateProof
            );
            expect(Number(evidence.milestoneIndex)).to.equal(0);
            expect(evidence.hasBlockIndex).to.equal(false);
            expect(
                await h.channelManager.isStateProofStepInvalid.staticCall(
                    dispute,
                    evidence
                )
            ).to.equal(true);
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
            await postSnapshotWaitingForPeers(h);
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
            const lastRun =
                staged.dispute.input.stateProof.milestones.at(
                    -1
                )!.blockConfirmations;
            const tail = lastRun.filter(
                (confirmation) =>
                    Block.fromBlockConfirmation(confirmation).height >
                    staged.frozenHeight
            );
            const tailHashes = tail.map((confirmation) =>
                String(Block.fromBlockConfirmation(confirmation).hash)
            );
            // a real signature over the block by a participant that is not
            // its author: the uploaded proof carries no tail confirmation
            // its finality does not need, so a
            // live non-author participant signs it here
            const target = tail[0];
            expect(target, "a tail block").to.not.be.undefined;
            const block = Block.fromBlockConfirmation(target);
            const signer = h.peers.find(
                (peer) =>
                    staged.live.includes(peer.index) &&
                    peer.address !== block.author
            )!;
            target.signedBlock.signature = (await block.sign(
                signer.signer
            )) as string;

            const run = await h.dispute.auditDispute(
                staged.frozenIndex,
                staged.dispute,
                staged.auditingData
            );

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidBlockStructure
            );
            const evidence = Codec.decode(
                run.storedProof!.encodedProof,
                DisputeFraudProofType.DisputeInvalidBlockStructure
            );
            expect(
                Number(evidence.blockIndex),
                "the challenged block is the re-signed tail block"
            ).to.equal(lastRun.indexOf(target));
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
            const { anchorHeight } = await stageAnchorAtLatestBlock(h);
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
        it("U88: a fault right after the chain anchor, audited by an auditor on its own finalized state and by one on the chain tier, after pruning below the anchor -> both challenge last-milestone position 1", async function () {
            const h = TestSession.getHarness();
            const { anchor, currentIndex, belowAnchorIndex } =
                await stageAuditorBelowAnchor(h);
            const forkId = h.activeForkId!;
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            const run = [await blockConfirmationAt(h, 0, anchor.blockHeight)];
            run.push(await craftInvalidBlockAfter(h, run));
            replaceStateProof(dispute, [{ blockConfirmations: run }]);
            // premise - only the current auditor pruned below the anchor,
            // when it adopted it: the cut-off auditor's own final point
            // (block 2) is below it, and a node never prunes its final point
            for (let height = 0; height < anchor.blockHeight; height++)
                expect(
                    await h
                        .control(h.getPeer(currentIndex))
                        .query.getBlockHashAt(forkId, height)
                        .request(),
                    `the current auditor holds no block at ${height}`
                ).to.equal(null);
            const isEligible = (blockIndex: number) =>
                h.channelManager.isBlockChallengeEligible.staticCall(
                    dispute,
                    blockIndex
                );
            expect(await isEligible(0)).to.equal(false);
            expect(await isEligible(1)).to.equal(true);
            expect(await isEligible(2)).to.equal(false);
            const disputeRequests = await recordAuditorDisputeRequests(h, [
                currentIndex,
                belowAnchorIndex
            ]);
            try {
                // both replay from the chain's anchor
                for (const index of [currentIndex, belowAnchorIndex]) {
                    const walks = await h.chainReads.observe(
                        index,
                        "verifyMilestones"
                    );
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
                    expect(local.reads).to.equal(0);
                    expect(chain.answers).to.deep.equal([true]);
                    // the run from the anchor contradicts no retained block
                    expect(
                        await disputeRequests.requestedForks(index),
                        `auditor ${index} requests no dispute`
                    ).to.deep.equal([]);
                }
            } finally {
                await disputeRequests.restore();
            }
        });

        it("U88: an invalid block below the chain anchor inside one genesis-linked last milestone -> the chain tier replays from the anchor; neither auditor challenges, true", async function () {
            const h = TestSession.getHarness();
            const { anchor, currentIndex, belowAnchorIndex } =
                await stageAuditorBelowAnchor(h);
            const forkId = h.activeForkId!;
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
            const disputeRequests = await recordAuditorDisputeRequests(h, [
                currentIndex,
                belowAnchorIndex
            ]);
            try {
                // both replay from the chain's anchor
                for (const index of [currentIndex, belowAnchorIndex]) {
                    const walks = await h.chainReads.observe(
                        index,
                        "verifyMilestones"
                    );
                    const audit = await h.dispute.auditDispute(index, dispute);
                    expect(audit).to.include({
                        outcome: "returned",
                        isValid: true
                    });
                    expect(audit.disputeFraudProofCount).to.equal(0);
                    const { local, chain } = await walks.observation();
                    expect(local.reads).to.equal(0);
                    expect(chain.answers).to.deep.equal([true]);
                    // the relinked run contradicts the auditor's retained history
                    expect(
                        await disputeRequests.requestedForks(index),
                        `auditor ${index} requests one conflicting-histories dispute`
                    ).to.deep.equal([forkId]);
                }
            } finally {
                await disputeRequests.restore();
            }
        });

        it("U88: the chain anchor in the middle of the last milestone, an invalid block before it and a fault after it -> both auditors challenge the fault's position, never the protected block", async function () {
            const h = TestSession.getHarness();
            const { anchor, currentIndex, belowAnchorIndex } =
                await stageAuditorBelowAnchor(h);
            const forkId = h.activeForkId!;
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
            const disputeRequests = await recordAuditorDisputeRequests(h, [
                currentIndex,
                belowAnchorIndex
            ]);
            try {
                for (const index of [currentIndex, belowAnchorIndex]) {
                    const walks = await h.chainReads.observe(
                        index,
                        "verifyMilestones"
                    );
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
                    expect(local.reads).to.equal(0);
                    expect(chain.answers).to.deep.equal([true]);
                    // the relinked run contradicts the auditor's retained history
                    expect(
                        await disputeRequests.requestedForks(index),
                        `auditor ${index} requests one conflicting-histories dispute`
                    ).to.deep.equal([forkId]);
                }
            } finally {
                await disputeRequests.restore();
            }
        });
    });

    // The replay runs from the chain's anchor, and only that replay can accuse.
    describe("replay precedence", function () {
        it("an invalid block below the chain anchor, audited by an auditor whose own finalized state is below it -> the chain tier replays from the anchor's verified state, no accusation, true", async function () {
            const h = TestSession.getHarness();
            // peer 2 is cut off below the chain anchor: its own finalized
            // state is below it
            const { anchor, belowAnchorIndex } =
                await stageAuditorBelowAnchor(h);
            const forkId = h.activeForkId!;
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            // one genesis-linked run whose invalid block lies below the anchor
            const run = await runWithInvalidBlock(h, {
                fromHeight: 0,
                invalidHeight: 1,
                toHeight: anchor.blockHeight
            });
            replaceStateProof(dispute, [{ blockConfirmations: run }]);
            expect(dispute.input.latestStateSnapshotHash).to.equal(anchor.hash);
            const disputeRequests = await recordAuditorDisputeRequests(h, [
                belowAnchorIndex
            ]);
            try {
                const walks = await h.chainReads.observe(
                    belowAnchorIndex,
                    "verifyMilestones"
                );

                const audit = await h.dispute.auditDispute(
                    belowAnchorIndex,
                    dispute
                );

                expect(audit).to.include({
                    outcome: "returned",
                    isValid: true
                });
                expect(audit.disputeFraudProofCount).to.equal(0);
                const { local, chain } = await walks.observation();
                expect(local.reads).to.equal(0);
                expect(chain.reads).to.equal(1);
                // the relinked run contradicts the auditor's retained history
                expect(
                    await disputeRequests.requestedForks(belowAnchorIndex)
                ).to.deep.equal([forkId]);
            } finally {
                await disputeRequests.restore();
            }
        });

        it("the same run with a fault after the chain anchor, audited on the chain tier -> the chain tier's replay accuses, at the fault's position", async function () {
            const h = TestSession.getHarness();
            const { anchor, belowAnchorIndex } =
                await stageAuditorBelowAnchor(h);
            const forkId = h.activeForkId!;
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            const run = await runWithInvalidBlock(h, {
                fromHeight: 0,
                invalidHeight: 1,
                toHeight: anchor.blockHeight
            });
            run.push(await craftInvalidBlockAfter(h, run));
            replaceStateProof(dispute, [{ blockConfirmations: run }]);
            const disputeRequests = await recordAuditorDisputeRequests(h, [
                belowAnchorIndex
            ]);
            try {
                const audit = await h.dispute.auditDispute(
                    belowAnchorIndex,
                    dispute
                );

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
                expect(Number(evidence.blockIndex)).to.equal(run.length - 1);
                // the relinked run contradicts the auditor's retained history
                expect(
                    await disputeRequests.requestedForks(belowAnchorIndex)
                ).to.deep.equal([forkId]);
            } finally {
                await disputeRequests.restore();
            }
        });
    });
});
