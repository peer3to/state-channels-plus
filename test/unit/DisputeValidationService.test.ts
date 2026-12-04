import Block from "@/models/Block";
import StateSnapshot from "@/models/StateSnapshot";
import { timeoutWaitTime } from "@/types";
import { DisputeFraudProofType } from "@/types/sol-enums";
import { Hash } from "@/types/types";
import { Codec, hash, Type } from "@/utils";
import {
    hash as randomHash,
    randomAddress,
    blockStructWithTransactionHeader
} from "@test/factory";
import {
    auditTimeoutOfCalldataPostedBlock,
    holdReplayOnPredecessorState,
    localFinalizedHeight,
    makeProofUnjudgeable,
    makeReplayBaseUnheld,
    postEarlyTimeoutOnCopyOfPostedBlock,
    postEarlyTimeoutOnPrunedBlock,
    postEarlyTimeoutWithForfeitSignature,
    postTimelyNextWriterTimeout,
    postTimeoutAboveAuditorHead,
    stageBlindPendingAuditor
} from "@test/fixtures/DisputeAuditStaging";
import {
    stageExitPointAboveJoin,
    stageTailConflictAboveBypassHop
} from "@test/fixtures/FinalHistoryCounterStaging";
import { stageMissingParticipantSignature } from "@test/fixtures/LateSignatureStaging";
import {
    constructJoinerBypassDispute,
    readLocalFinalSnapshot,
    readPreJoinHeightAboveAnchor,
    stageSeatedJoinerHistory
} from "@test/fixtures/OmittedInboundJoinerStaging";
import { storedFinalPointHeights } from "@test/fixtures/StoredProofStaging";
import { stageSpectatorOnSideChain } from "@test/fixtures/SyncProofStaging";
import {
    authorUntilTurnOf,
    leaveUnposted
} from "@test/fixtures/UnpostedExitStaging";
import {
    MathTestSession as TestSession,
    resolveTestTimeConfig
} from "@test/harness";
import { DisputeTampering } from "@test/harness/actions/DisputeTamperingActions";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { hexlify, ZeroHash } from "ethers";

// the auditor's contract: verdict + the exact stored fraud proof. the
// kill/counter-dispute/slash cascades stay owned by test/e2e/disputeValidation.
describe("Unit: DisputeValidationService", function () {
    describe("inbound hash", function () {
        it("dispute.input.latestInboundMessageBlockHash = random -> false + DisputeInboundHashNotInChain", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);

            dispute.input.latestInboundMessageBlockHash = randomHash();

            const run = await h.dispute.auditDispute(1, dispute);
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInboundHashNotInChain
            );
            expect(run.storedProof?.proofParticipant).to.equal(
                h.getPeer(0).address
            );
            expect(run.disputeFraudProofCount).to.equal(1);
        });
    });

    describe("state proof decode", function () {
        it("milestones[0].blockConfirmations[0].signedBlock.encodedBlock = junk AND postedAuditingData false -> false + DisputeLastMilestoneNotFinalAndNoAuditingData", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            expect(dispute.postedAuditingData).to.equal(false);

            const bc =
                dispute.input.stateProof.milestones[0].blockConfirmations[0];
            bc.signedBlock.encodedBlock = randomHash(); // 32 junk bytes -> Block decode throws

            const run = await h.dispute.auditDispute(1, dispute);
            // the proof carries no data from us: the chain recomputes finality
            // from the committed dispute, and an undecodable block can never be
            // final by everyone
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeLastMilestoneNotFinalAndNoAuditingData
            );
            expect(run.disputeFraudProofCount).to.equal(1);
        });
    });

    describe("header + structure", function () {
        it("milestones[-1].blockConfirmations[-1] header.channelId = random -> false + DisputeStateProofHeaderMismatch", async function () {
            const h = TestSession.getHarness();
            // no block is final while peer 2 is away: the proof is one
            // genesis-linked run from block 0, so its last block is eligible
            await h.scenario.preDisputeSetupDisconnectedPeer();
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(3);
            expect(dispute.postedAuditingData).to.equal(true);

            const bc = dispute.input.stateProof.milestones
                .at(-1)!
                .blockConfirmations.at(-1)!;
            const block = Codec.decode(bc.signedBlock.encodedBlock, Type.Block);
            // sanity: the honest header matches dispute.input before the tamper
            expect(block.transaction.header.channelId).to.equal(
                dispute.input.channelId
            );
            const author = h.peers.find(
                (p) => p.address === block.transaction.header.participant
            )!;
            bc.signedBlock = (
                await Block.fromBlockStruct(
                    blockStructWithTransactionHeader(block, {
                        channelId: randomHash()
                    }),
                    author.signer
                )
            ).signedBlock;

            const run = await h.dispute.auditDispute(1, dispute, auditingData);
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeStateProofHeaderMismatch
            );
        });

        it("milestones[-1].blockConfirmations[-1] header.forkId = random -> false + DisputeStateProofHeaderMismatch", async function () {
            const h = TestSession.getHarness();
            // no block is final while peer 2 is away: the proof is one
            // genesis-linked run from block 0, so its last block is eligible
            await h.scenario.preDisputeSetupDisconnectedPeer();
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(3);
            expect(dispute.postedAuditingData).to.equal(true);

            const bc = dispute.input.stateProof.milestones
                .at(-1)!
                .blockConfirmations.at(-1)!;
            const block = Codec.decode(bc.signedBlock.encodedBlock, Type.Block);
            // sanity: the honest header matches dispute.input before the tamper
            expect(block.transaction.header.forkId).to.equal(
                dispute.input.forkId
            );
            const author = h.peers.find(
                (p) => p.address === block.transaction.header.participant
            )!;
            bc.signedBlock = (
                await Block.fromBlockStruct(
                    blockStructWithTransactionHeader(block, {
                        forkId: randomHash()
                    }),
                    author.signer
                )
            ).signedBlock;

            const run = await h.dispute.auditDispute(1, dispute, auditingData);
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeStateProofHeaderMismatch
            );
        });

        it("milestones[-1].blockConfirmations += copy signed by a confirmer -> false + DisputeInvalidBlockStructure at blockIndex 1", async function () {
            const h = TestSession.getHarness();
            // unfinalized head (pending inbound join) -> auditing data is
            // posted, and the appended copy is after the protected head
            await h.scenario.preDisputeSetupCalldataPath();
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(0);
            // Conditional admission supplies a reason, never an exception to proof validation.
            dispute.input.requireExistingDisputeWindow = true;
            expect(dispute.postedAuditingData).to.equal(true);

            const confirmations =
                dispute.input.stateProof.milestones.at(-1)!.blockConfirmations;
            expect(confirmations.length).to.equal(1);
            const source = confirmations.at(-1)!;
            // author signature swapped for a confirmation signature -> invalid
            expect(source.signatures[0]).to.not.equal(
                source.signedBlock.signature
            );
            confirmations.push({
                signedBlock: {
                    encodedBlock: source.signedBlock.encodedBlock,
                    signature: source.signatures[0]
                },
                signatures: []
            });

            const run = await h.dispute.auditDispute(1, dispute, auditingData);
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidBlockStructure
            );
            const evidence = Codec.decode(
                run.storedProof!.encodedProof,
                DisputeFraudProofType.DisputeInvalidBlockStructure
            );
            // counted from the last milestone's start: the appended copy
            // follows its head
            expect(Number(evidence.blockIndex)).to.equal(
                confirmations.length - 1
            );
        });
    });

    describe("other checks", function () {
        it("dispute.input.latestStateSnapshotHash = random -> false + DisputeInvalidStateProof", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);

            dispute.input.latestStateSnapshotHash = randomHash();

            const run = await h.dispute.auditDispute(1, dispute);
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidStateProof
            );
        });

        it("dispute.input.onChainSlashes += unslashed address -> false + DisputeOnChainSlashesNotSubset", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);

            const outsider = randomAddress();
            dispute.input.onChainSlashes = [
                ...dispute.input.onChainSlashes,
                outsider
            ];

            const run = await h.dispute.auditDispute(1, dispute);
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeOnChainSlashesNotSubset
            );
        });

        it("stateProof truncated below the disputer's latest signed block -> false + DisputeNotLatestState carrying that block", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 5);
            const forkId = h.activeForkId!;

            // truncate host-side so input hashes stay consistent with the
            // shorter proof (same recipe as the notLatestState e2e)
            await h.tamper.stubConstructDispute(
                0,
                async (dispute, sm) => {
                    await sm.p2pManager.localRpc.dispute.truncateStateProofToHeight(
                        dispute,
                        2
                    );
                },
                { autoRestore: true }
            );
            const { dispute } = await h.dispute.fetchConstructedDispute(0);

            // sanity: the auditor knows a newer block signed by the disputer
            const disputer = h.getPeer(0).address;
            const seen = await h.execOnHost(
                h.getPeer(1),
                async (sm, args) => {
                    const result =
                        sm.agreementManager.getLatestSignedBlockByParticipant(
                            args.forkId,
                            args.disputer
                        );
                    return { height: result ? result.block.height : -1 };
                },
                { forkId, disputer }
            );
            expect(seen.height).to.be.greaterThan(2);

            const run = await h.dispute.auditDispute(1, dispute);
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeNotLatestState
            );
            // the evidence embeds the newer block + the disputer's signature
            const evidence = Codec.decode(
                run.storedProof!.encodedProof,
                DisputeFraudProofType.DisputeNotLatestState
            );
            const newerBlock = Codec.decode(evidence.encodedBlock, Type.Block);
            expect(
                Number(newerBlock.transaction.header.transactionCnt)
            ).to.equal(seen.height);
            const recovered = await Block.fromSignedBlock({
                encodedBlock: evidence.encodedBlock,
                signature: evidence.signature
            }).signatureToAddress(evidence.signature as string);
            expect(recovered).to.equal(disputer);
        });

        it("disputer's latest signed height == latestStateSnapshot.blockHeight -> not flagged, true", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const forkId = h.activeForkId!;
            // self-removal gives the dispute a genuine reason (hasDisputeReason)
            // without needing an on-chain timeout window
            await h.control(h.getPeer(0)).dispute.setForceExit(true).request();
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(0);
            expect(dispute.input.selfRemoval).to.equal(true);

            // sanity: exactly at the boundary the strict `>` must not flag
            const disputer = h.getPeer(0).address;
            const seen = await h.execOnHost(
                h.getPeer(1),
                async (sm, args) => {
                    const result =
                        sm.agreementManager.getLatestSignedBlockByParticipant(
                            args.forkId,
                            args.disputer
                        );
                    return { height: result ? result.block.height : -1 };
                },
                { forkId, disputer }
            );
            expect(seen.height).to.equal(
                Number(auditingData.latestStateSnapshot.blockHeight)
            );

            const run = await h.dispute.auditDispute(1, dispute);
            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.disputeFraudProofCount).to.equal(0);
        });

        it("untampered dispute over real history -> true, no proof", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 5);
            // self-removal is the dispute's stated reason (see boundary test)
            await h.control(h.getPeer(0)).dispute.setForceExit(true).request();
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            expect(dispute.input.selfRemoval).to.equal(true);

            const run = await h.dispute.auditDispute(1, dispute);
            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.storedProof).to.equal(undefined);
            expect(run.disputeFraudProofCount).to.equal(0);
        });
    });

    describe("posted auditing data", function () {
        it("milestones[0].blockConfirmations[0].signedBlock.encodedBlock = junk AND postedAuditingData true -> false + DisputeInvalidStateProof", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetupCalldataPath();
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(0);
            // Conditional admission supplies a reason, never an exception to proof validation.
            dispute.input.requireExistingDisputeWindow = true;
            expect(dispute.postedAuditingData).to.equal(true);

            const bc =
                dispute.input.stateProof.milestones[0].blockConfirmations[0];
            bc.signedBlock.encodedBlock = randomHash(); // junk -> Block decode throws

            const run = await h.dispute.auditDispute(1, dispute, auditingData);
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidStateProof
            );
            expect(run.disputeFraudProofCount).to.equal(1);
        });

        it("postedAuditingData true + matching auditingData -> the chain accepts the proof, true", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetupCalldataPath();
            // self-removal is the dispute's stated reason (hasDisputeReason)
            await h.control(h.getPeer(0)).dispute.setForceExit(true).request();
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(0);
            expect(dispute.postedAuditingData).to.equal(true);

            const run = await h.dispute.auditDispute(1, dispute, auditingData);
            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.disputeFraudProofCount).to.equal(0);
        });

        it("auditingData.latestStateSnapshot.timestamp += 1, committed by the dispute (its posted latest snapshot is not the proof's latest state) -> false + DisputeInvalidStateProof, which the chain accepts", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetupCalldataPath();
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(0);
            // Conditional admission supplies a reason, never an exception to proof validation.
            dispute.input.requireExistingDisputeWindow = true;
            expect(dispute.postedAuditingData).to.equal(true);

            auditingData.latestStateSnapshot.timestamp =
                Number(auditingData.latestStateSnapshot.timestamp) + 1;
            // posted data always is the committed data: the disputer commits
            // the tampered data, whose latest snapshot is not the dispute's
            dispute.input.disputeAuditingDataHash = hash(
                Codec.encode(auditingData, Type.DisputeAuditingData)
            );
            expect(
                StateSnapshot.from(auditingData.latestStateSnapshot).hash
            ).to.not.equal(dispute.input.latestStateSnapshotHash);

            const run = await h.dispute.auditDispute(1, dispute, auditingData);
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidStateProof
            );
            expect(
                await h.channelManager.isStateProofStepInvalid.staticCall(
                    dispute,
                    Codec.decode(
                        run.storedProof!.encodedProof,
                        DisputeFraudProofType.DisputeInvalidStateProof
                    )
                )
            ).to.equal(true);
        });

        it("dispute.postedAuditingData = false on an unfinalized head -> false + DisputeLastMilestoneNotFinalAndNoAuditingData", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetupCalldataPath();
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            expect(dispute.postedAuditingData).to.equal(true);

            dispute.postedAuditingData = false;

            const run = await h.dispute.auditDispute(1, dispute);
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeLastMilestoneNotFinalAndNoAuditingData
            );
        });

        it("auditingData.latestStateSnapshot.snapshotData.totalDeposits.amount += 1, audited by a pending auditor without a final block at the forged head -> false + DisputeInvalidBalanceInvariant", async function () {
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

            // same re-stitch as the balanceInvariant e2e: forged head block +
            // forged snapshot committed by the dispute's hashes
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

            const run = await h.dispute.auditDispute(
                auditorIndex,
                dispute,
                auditingData
            );
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidBalanceInvariant
            );
        });

        it("auditingData.inboundMessageBlocks nonempty (real join) -> chain verified, true", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetupCalldataPath();
            await h.control(h.getPeer(0)).dispute.setForceExit(true).request();
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(0);
            // premise: the join really put messages on the inbound chain
            expect(auditingData.inboundMessageBlocks.length).to.be.greaterThan(
                0
            );

            const run = await h.dispute.auditDispute(1, dispute, auditingData);
            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.disputeFraudProofCount).to.equal(0);
        });

        // the general shape: a real earlier inbound block, so
        // _isDisputeInboundHashValid still accepts it as an ancestor, while
        // snapshotData.latestInboundMessageBlockHeight already moved past it
        it("dispute.input.lastInboundMessageBlockHeight = an earlier real inbound block below snapshotData.latestInboundMessageBlockHeight -> false + DisputeInboundAnchorBehindLatestState", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetupConsumedInboundTopUp();
            await h.control(h.getPeer(0)).dispute.setForceExit(true).request();
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(0);

            const control = h.control(h.getPeer(0));
            const headHash = (await control.query
                .getLatestInboundMessageHash()
                .request()) as Hash;
            const headHeight = (await control.query
                .getInboundLatestHeight()
                .request())!;
            const head = Codec.decode(
                (await control.query
                    .getInboundMessageBlock(headHash)
                    .request())!.encodedMessageBlock,
                Type.MessageBlock
            );
            const previousHash = head.previousBlockHash as Hash;
            const previousHeight = headHeight - 1;
            // premise: an earlier inbound block really exists, and the pinned
            // snapshot already sits on the head above it
            expect(previousHeight).to.be.greaterThan(0);
            expect(
                Number(
                    auditingData.latestStateSnapshot.snapshotData
                        .latestInboundMessageBlockHeight
                )
            ).to.equal(headHeight);

            dispute.input.latestInboundMessageBlockHash = previousHash;
            dispute.input.lastInboundMessageBlockHeight = previousHeight;

            const run = await h.dispute.auditDispute(1, dispute);
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInboundAnchorBehindLatestState
            );
            expect(run.storedProof?.proofParticipant).to.equal(
                h.getPeer(0).address
            );
            expect(run.disputeFraudProofCount).to.equal(1);
        });

        // boundary of the same rule: height 0 is the pre-genesis value, below
        // every snapshot (channel open already appends inbound block 1)
        it("dispute.input.latestInboundMessageBlockHash = ZeroHash AND lastInboundMessageBlockHeight = 0 -> false + DisputeInboundAnchorBehindLatestState", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            await h.control(h.getPeer(0)).dispute.setForceExit(true).request();
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(0);
            // premise: the channel-open join left a nonzero inbound head
            expect(dispute.input.latestInboundMessageBlockHash).to.not.equal(
                ZeroHash
            );
            // premise: the pinned snapshot is already past the claimed height
            expect(
                Number(
                    auditingData.latestStateSnapshot.snapshotData
                        .latestInboundMessageBlockHeight
                )
            ).to.be.greaterThan(0);

            dispute.input.latestInboundMessageBlockHash = ZeroHash;
            dispute.input.lastInboundMessageBlockHeight = 0;

            const run = await h.dispute.auditDispute(1, dispute);
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInboundAnchorBehindLatestState
            );
            // pinned: the type is appended last, so its value must not move
            expect(
                DisputeFraudProofType.DisputeInboundAnchorBehindLatestState
            ).to.equal(217);
            expect(run.storedProof?.proofParticipant).to.equal(
                h.getPeer(0).address
            );
            expect(run.disputeFraudProofCount).to.equal(1);
        });

        // the other route into verifyDisputeOutput: validateDispute's
        // postedAuditingData branch instead of its else branch
        it("the same ZeroHash + height 0 pair on the posted-auditing-data path -> false + DisputeInboundAnchorBehindLatestState", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetupCalldataPath();
            await h.control(h.getPeer(0)).dispute.setForceExit(true).request();
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(0);
            expect(dispute.postedAuditingData).to.equal(true);
            expect(dispute.input.latestInboundMessageBlockHash).to.not.equal(
                ZeroHash
            );

            dispute.input.latestInboundMessageBlockHash = ZeroHash;
            dispute.input.lastInboundMessageBlockHeight = 0;

            const run = await h.dispute.auditDispute(1, dispute, auditingData);
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInboundAnchorBehindLatestState
            );
            expect(run.disputeFraudProofCount).to.equal(1);
        });
    });

    describe("milestone finality + state proof anchor", function () {
        // tripwire for the skip below: a peer that joined mid-history still
        // syncs the pre-join blocks, so it holds the last milestone's first
        // block even though it never signed that milestone, and audits for real
        it("dispute.input.latestInboundMessageBlockHash = pre-join head -> joiner still holds milestones[-1].blockConfirmations[0], audits it", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetupCalldataPath(); // peer 3 joins late
            const { dispute } = await h.dispute.fetchConstructedDispute(0);

            // claim the pre-join inbound head: still a real chain entry
            // (StateChannelCommon.sol:583-592), so the expected participant set
            // is the pre-join one and peer 3 is not part of it
            const inboundHead = await h
                .control(h.getPeer(0))
                .query.getInboundMessageBlock(
                    dispute.input.latestInboundMessageBlockHash
                )
                .request();
            expect(inboundHead, "expected the inbound head in storage").to.not
                .be.null;
            const headBlock = Codec.decode(
                inboundHead!.encodedMessageBlock,
                Type.MessageBlock
            );
            dispute.input.latestInboundMessageBlockHash =
                headBlock.previousBlockHash;
            dispute.input.lastInboundMessageBlockHeight =
                Number(headBlock.blockHeight) - 1;
            dispute.postedAuditingData = false;

            const lastMilestoneFirstBlock = Codec.decode(
                dispute.input.stateProof.milestones.at(-1)!
                    .blockConfirmations[0].signedBlock.encodedBlock,
                Type.Block
            );
            const joinerHas = await h
                .control(h.getPeer(3))
                .query.getBlockByHeight(
                    h.activeForkId!,
                    Number(
                        lastMilestoneFirstBlock.transaction.header
                            .transactionCnt
                    )
                )
                .request();
            expect(joinerHas, "joiner synced the pre-join block").to.not.be
                .null;

            // holding that block, the joiner runs the same audit as a peer that
            // signed the milestone - no skip
            const joiner = await h.dispute.auditDispute(3, dispute);
            const inSync = await h.dispute.auditDispute(1, dispute);
            expect(joiner.outcome).to.equal("returned");
            expect(joiner).to.deep.include({
                outcome: inSync.outcome,
                isValid: inSync.outcome === "returned" ? inSync.isValid : null
            });
        });

        // the auditor rebuilds the inbound run the dispute names from its own
        // store, on both the settled and the posted path
        describe("inbound run the auditor does not hold", function () {
            /** A settled-path dispute naming an inbound head peer 2 misses. */
            const stageLaggingAuditor = async (
                h: ReturnType<typeof TestSession.getHarness>,
                laggingIndex: number
            ) => {
                await h.join.forceInboundJoinWait({
                    participant: h.getPeer(0).address,
                    observePeerIndices: h.peers
                        .map((peer) => peer.index)
                        .filter((index) => index !== laggingIndex)
                });
                await h
                    .control(h.getPeer(0))
                    .dispute.setForceExit(true)
                    .request();
                const { dispute } = await h.dispute.fetchConstructedDispute(0);
                expect(dispute.postedAuditingData).to.equal(false);
                const statedHead = dispute.input
                    .latestInboundMessageBlockHash as Hash;
                expect(
                    await h
                        .control(h.getPeer(laggingIndex))
                        .query.getInboundMessageBlock(statedHead)
                        .request(),
                    "auditor must not hold the stated inbound head"
                ).to.equal(null);
                return { dispute, statedHead };
            };

            it("settled path, unrecoverable gap -> the audit throws, zero proofs", async function () {
                const h = TestSession.getHarness();
                await h.setup(3);
                await h.lifecycle.openChannel();
                const lagging = 2;
                const held = await h.rpcStub.holdInboundMessageEvents(lagging);
                const { dispute } = await stageLaggingAuditor(h, lagging);

                const run = await h.dispute.auditDispute(lagging, dispute);

                // missing required data is fatal, not an abstention
                expect(run.outcome).to.equal("threw");
                expect(
                    run.outcome === "threw" ? run.threwMessage : ""
                ).to.contain(
                    "the inbound run is unavailable after event recovery"
                );
                // our own missing history is nobody's fraud
                expect(run.disputeFraudProofCount).to.equal(0);
                await held.release({ replay: false });
            });

            it("settled path, recoverable gap -> full audit, zero proofs, the run is now held", async function () {
                const h = TestSession.getHarness();
                await h.setup(3);
                await h.lifecycle.openChannel();
                const lagging = 2;
                const dropped = await h.rpcStub.dropInboundMessageLogs(lagging);
                const { dispute, statedHead } = await stageLaggingAuditor(
                    h,
                    lagging
                );
                await dropped.waitUntilDropped();

                const run = await h.dispute.auditDispute(lagging, dispute);

                expect(run).to.include({ outcome: "returned", isValid: true });
                expect(run.disputeFraudProofCount).to.equal(0);
                // it audited for real instead of abstaining
                expect(
                    await h
                        .control(h.getPeer(lagging))
                        .query.getInboundMessageBlock(statedHead)
                        .request(),
                    "the audit must have recovered the stated inbound head"
                ).to.not.equal(null);
                await dropped.release();
            });

            it("posted path with an emptied posted run + gap -> the audit throws, zero proofs", async function () {
                const h = TestSession.getHarness();
                const lagging = 1;
                const { releaseLaggingInbound } =
                    await h.scenario.preDisputeSetupCalldataPath({
                        laggingInboundPeerIndex: lagging
                    });
                const { dispute, disputeConfirmation, auditingData } =
                    await h.dispute.fetchConstructedDispute(0);
                expect(dispute.postedAuditingData).to.equal(true);
                expect(
                    await h
                        .control(h.getPeer(lagging))
                        .query.getInboundMessageBlock(
                            dispute.input.latestInboundMessageBlockHash
                        )
                        .request(),
                    "auditor must not hold the stated inbound head"
                ).to.equal(null);

                // the attacker hands the auditor nothing: the proof check never
                // binds the posted run to the dispute's stated head
                DisputeTampering.emptyPostedInboundRun(
                    dispute,
                    disputeConfirmation,
                    auditingData
                );

                const run = await h.dispute.auditDispute(
                    lagging,
                    dispute,
                    auditingData
                );

                // missing required data is fatal, not an abstention
                expect(run.outcome).to.equal("threw");
                expect(
                    run.outcome === "threw" ? run.threwMessage : ""
                ).to.contain(
                    "the inbound run is unavailable after event recovery"
                );
                expect(run.disputeFraudProofCount).to.equal(0);
                await releaseLaggingInbound?.();
            });
        });

        it("stateProof.milestones = [] -> stored genesis snapshot + forkId == snapshotDataHash, true", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 0); // no blocks -> empty proof
            const forkId = h.activeForkId!;
            await h.control(h.getPeer(0)).dispute.setForceExit(true).request();
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            expect(dispute.input.stateProof.milestones.length).to.equal(0);

            // premises for the genesis branches: the dispute pins the genesis
            // snapshot and the forkId is its snapshot-data hash
            const genesisResult = await h
                .control(h.getPeer(1))
                .dispute.getGenesisSnapshotStruct(forkId)
                .request();
            const genesis = StateSnapshot.from(
                Codec.decode(genesisResult!.encodedSnapshot, Type.StateSnapshot)
            );
            expect(dispute.input.latestStateSnapshotHash).to.equal(
                genesis.hash
            );
            expect(dispute.input.forkId).to.equal(genesis.snapshotDataHash);

            const run = await h.dispute.auditDispute(1, dispute);
            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.disputeFraudProofCount).to.equal(0);
        });

        it("one genesis-linked run from block 0 (partial-signature fork) -> true", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetupDisconnectedPeer();
            await h.control(h.getPeer(3)).dispute.setForceExit(true).request();
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(3);
            // no block is final while peer 2 is away: the unfinalized run
            // builds on genesis from block 0, and peer 2's missing signature
            // makes the auditing data required
            expect(dispute.input.stateProof.milestones.length).to.equal(1);
            const firstBlock = Codec.decode(
                dispute.input.stateProof.milestones[0].blockConfirmations[0]
                    .signedBlock.encodedBlock,
                Type.Block
            );
            expect(
                Number(firstBlock.transaction.header.transactionCnt)
            ).to.equal(0);
            expect(dispute.postedAuditingData).to.equal(true);

            const run = await h.dispute.auditDispute(0, dispute, auditingData);
            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.disputeFraudProofCount).to.equal(0);
        });

        it("dispute.input.forkId = random on an empty stateProof -> no stored genesis, the audit throws", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 0); // empty proof -> genesis snapshot branch
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            dispute.input.requireExistingDisputeWindow = false;
            // no reason stated -> the audited path ends in InvalidDisputeReason
            const audited = await h.dispute.auditDispute(1, dispute);
            expect(audited).to.include({ outcome: "returned", isValid: false });
            expect(audited.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.InvalidDisputeReason
            );

            // an unknown fork keeps passing the channel-scoped inbound check
            // but has no stored genesis: the proof evidence cannot be read,
            // and missing data is fatal instead of a skipped audit
            dispute.input.forkId = randomHash();
            const unknownFork = await h.dispute.auditDispute(1, dispute);
            expect(unknownFork.outcome).to.equal("threw");
            expect(
                unknownFork.outcome === "threw" ? unknownFork.threwMessage : ""
            ).to.contain("Fork not found");
            expect(unknownFork.disputeFraudProofCount).to.equal(1); // from the audit above
        });

        it("localDiamond.isDisputeInboundHashValid false + RPC true -> no DisputeInboundHashNotInChain", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(4, 2);
            // the auditor stops applying inbound messages to its in-memory EVM
            // before the join, so only its local diamond falls behind
            await h
                .control(h.getPeer(1))
                .stub.stubLocalDiamondInboundMessages()
                .request();
            await h.join.forceInboundJoinWait();
            await h.control(h.getPeer(0)).dispute.setForceExit(true).request();
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(0);

            // premise: the two sources genuinely disagree on this dispute
            const sources = await h
                .control(h.getPeer(1))
                .dispute.probeDisputeInboundHashSources(
                    Codec.encode(dispute, Type.Dispute) as string
                )
                .request({
                    timeoutMs: h.event.hostExecTimeoutMs()
                });
            expect(sources).to.deep.equal({ local: false, rpc: true });

            const run = await h.dispute.auditDispute(1, dispute, auditingData);
            expect(run.outcome).to.equal("returned");
            expect(run.storedProof?.disputeFraudProofType).to.not.equal(
                DisputeFraudProofType.DisputeInboundHashNotInChain
            );
        });
    });

    describe("pipeline", function () {
        it("milestones[-1].blockConfirmations[-1] = forged head committing a forged snapshot -> false + DisputeInvalidBlockInStateProofApplyFraudProof", async function () {
            const h = TestSession.getHarness();
            // no block is final while peer 2 is away: the proof is one
            // genesis-linked run from block 0, replayed from genesis
            await h.scenario.preDisputeSetupDisconnectedPeer();
            const forged = await h.tamper.buildForgedSnapshot(3, (ctx) => ({
                snapshotData: {
                    ...ctx.originalSnapshotData,
                    totalDeposits: {
                        ...ctx.originalSnapshotData.totalDeposits,
                        amount:
                            BigInt(
                                ctx.originalSnapshotData.totalDeposits.amount
                            ) + 1n
                    }
                }
            }));
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(3);
            expect(dispute.input.stateProof.milestones.length).to.equal(1);
            // the forged head is authentic and linked, so structure stays
            // valid and only the replay catches it
            const run0 = dispute.input.stateProof.milestones[0];
            run0.blockConfirmations[run0.blockConfirmations.length - 1] =
                forged.forgedBlock.blockConfirmationStruct;
            auditingData.latestStateSnapshot = forged.forgedSnapshot.toStruct();
            dispute.input.latestStateSnapshotHash = forged.forgedSnapshot.hash;
            dispute.input.disputeAuditingDataHash = hash(
                Codec.encode(auditingData, Type.DisputeAuditingData)
            );
            dispute.postedAuditingData = true;

            const run = await h.dispute.auditDispute(0, dispute, auditingData);
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidBlockInStateProofApplyFraudProof
            );
        });

        // Disposition: unreachable, kept skipped. Predecessor invariant: with
        // the dispute strategy, onBlockConfirmationStruct returns false only
        // from DisputeValidationStrategy.interpretFinalValidationResult(DISPUTE);
        // SUCCESS and DUPLICATE return true and every other result throws
        // inside the strategy. Every strategy path that returns DISPUTE stores
        // its dispute fraud proof first, so "false with an empty proof store"
        // has no producer. Evidence: each replay rejection in this file asserts
        // false together with its stored proof ("milestones[-1].blockConfirmations[-1]
        // = forged head committing a forged snapshot -> false +
        // DisputeInvalidBlockInStateProofApplyFraudProof" above, and the
        // "state proof decode" and "header + structure" cases).
        it.skip("onBlockConfirmationStruct false with an empty disputeFraudProofs store -> throw", function () {});
    });

    describe("dispute output", function () {
        it("dispute.outputSnapshotDataHash = random -> false + DisputeInvalidOutputState", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            await h.control(h.getPeer(0)).dispute.setForceExit(true).request();
            const { dispute } = await h.dispute.fetchConstructedDispute(0);

            dispute.outputSnapshotDataHash = randomHash();

            const run = await h.dispute.auditDispute(1, dispute);
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidOutputState
            );
        });

        it("requireExistingDisputeWindow true with no other reason -> valid without a fraud proof", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            expect(dispute.input.timeout.participant).to.equal(
                "0x0000000000000000000000000000000000000000"
            );
            expect(dispute.input.onChainSlashes).to.have.length(0);
            expect(dispute.input.selfRemoval).to.equal(false);
            dispute.input.requireExistingDisputeWindow = true;
            const run = await h.dispute.auditDispute(1, dispute);
            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.disputeFraudProofCount).to.equal(0);
        });

        it("timeout.participant = 0 AND onChainSlashes = [] AND selfRemoval false -> false + InvalidDisputeReason", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            dispute.input.requireExistingDisputeWindow = false;
            // premise: nothing states a reason
            expect(dispute.input.timeout.participant).to.equal(
                "0x0000000000000000000000000000000000000000"
            );
            expect(dispute.input.onChainSlashes.length).to.equal(0);
            expect(dispute.input.selfRemoval).to.equal(false);

            const run = await h.dispute.auditDispute(1, dispute);
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.InvalidDisputeReason
            );
        });

        it("successor fork dispute lists the on-chain slash of a participant only the ancestor fork had -> false + InvalidDisputeReason, whatever its other reasons", async function () {
            const h = TestSession.getHarness();
            const { newForkId, maliciousPeerIndices, honestPeerIndices } =
                await h.scenario.fourPeersDisputeResolution();
            const removed = h.getPeer(maliciousPeerIndices[0]!).address;
            const [disputerIndex, auditorIndex] = honestPeerIndices as [
                number,
                number
            ];
            // premise: the ancestor's slash is still recorded on chain
            expect(
                await h.channelManager.isParticipantSlashedOnChain(
                    h.channelId,
                    removed
                )
            ).to.equal(true);
            const { dispute } = await h.dispute.fetchConstructedDispute(
                disputerIndex,
                newForkId
            );
            dispute.input.onChainSlashes = [removed];
            dispute.input.requireExistingDisputeWindow = true;

            const run = await h.dispute.auditDispute(auditorIndex, dispute);
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.InvalidDisputeReason
            );
        });

        // verifyDisputeOutput's unlinked-auditing-data kill is covered under
        // "posted auditing data" by the two ZeroHash + height 0 cases
    });

    describe("replay", function () {
        it("same invalid dispute audited twice -> false both times, disputeFraudProofs stays at 1", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 5);
            await h.tamper.stubConstructDispute(
                0,
                async (dispute, sm) => {
                    await sm.p2pManager.localRpc.dispute.truncateStateProofToHeight(
                        dispute,
                        2
                    );
                },
                { autoRestore: true }
            );
            const { dispute } = await h.dispute.fetchConstructedDispute(0);

            const first = await h.dispute.auditDispute(1, dispute);
            expect(first).to.include({ outcome: "returned", isValid: false });
            expect(first.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeNotLatestState
            );
            expect(first.disputeFraudProofCount).to.equal(1);

            // replay: the store is keyed by dispute hash -> idempotent
            const second = await h.dispute.auditDispute(1, dispute);
            expect(second).to.include({ outcome: "returned", isValid: false });
            expect(second.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeNotLatestState
            );
            expect(second.disputeFraudProofCount).to.equal(1);
        });
    });

    describe("final point regression", function () {
        it("only milestone = hop from the chain anchor above seated Charlie's final point, signed without him, inbound head below his JOIN -> false + DisputeFinalPointRegression over Charlie's final point, which the chain accepts", async function () {
            const h = TestSession.getHarness();
            const history = await stageSeatedJoinerHistory(h);
            const { dispute, auditingData, hopSnapshot } =
                await constructJoinerBypassDispute(h, history);

            const run = await h.dispute.auditDispute(
                history.charlieIndex,
                dispute,
                auditingData
            );

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.disputeFraudProofCount).to.equal(1);
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeFinalPointRegression
            );
            const proof = Codec.decode(
                run.storedProof!.encodedProof,
                DisputeFraudProofType.DisputeFinalPointRegression
            );
            expect(
                StateSnapshot.from(proof.agreedSnapshot).hash,
                "B is the hop's block"
            ).to.equal(hopSnapshot.hash);
            const final = await h.channelManager.verifyMilestones.staticCall(
                proof.finalProof
            );
            expect(
                StateSnapshot.from(final.finalizedSnapshot).hash,
                "F is Charlie's own final point"
            ).to.equal(history.charlieFinal.hash);
            expect(
                (
                    await h.channelManager.isDisputeFinalPointRegression.staticCall(
                        dispute,
                        proof
                    )
                )[0]
            ).to.equal(true);
        });

        it("the same hop committing Charlie's seated head state (inbound head = his JOIN), signed by all three -> no regression, no DisputeFinalPointRegression", async function () {
            const h = TestSession.getHarness();
            const history = await stageSeatedJoinerHistory(h);
            const { dispute, auditingData, hopBlock, hopSnapshot } =
                await constructJoinerBypassDispute(h, history, {
                    inbound: "join"
                });
            expect(hopBlock.height).to.be.greaterThan(
                history.charlieFinal.blockHeight
            );
            expect(hopSnapshot.latestInboundMessageBlockHash).to.equal(
                history.charlieFinal.latestInboundMessageBlockHash
            );

            const run = await h.dispute.auditDispute(
                history.charlieIndex,
                dispute,
                auditingData
            );

            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.storedProof).to.equal(undefined);
            expect(run.disputeFraudProofCount).to.equal(0);
        });

        it("the hop names an inbound head the chain never held -> Charlie asks the chain once, which cannot read the hop's inbound run, so B is not proven final and no regression is offered; the audit continues: the walk's DisputeInvalidStateProof is stored instead", async function () {
            const h = TestSession.getHarness();
            const history = await stageSeatedJoinerHistory(h);
            const { dispute, auditingData } =
                await constructJoinerBypassDispute(h, history, {
                    inbound: "unknown"
                });
            const regressions = await h.mirror.observe(
                history.charlieIndex,
                "isDisputeFinalPointRegression"
            );

            const run = await h.dispute.auditDispute(
                history.charlieIndex,
                dispute,
                auditingData
            );

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.disputeFraudProofCount).to.equal(1);
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidStateProof
            );
            const { chain } = await regressions.observation();
            // Charlie does not hold the head, so only the chain can judge it
            expect(chain.answers, "no regression is offered").to.deep.equal([
                false
            ]);
        });

        it("the hop sits at Charlie's final height, commits another snapshot and names an inbound head the chain never held -> that head counts as no extra inbound, so the chain's conflict check accepts: false + DisputeConflictsWithFinalState", async function () {
            const h = TestSession.getHarness();
            const history = await stageSeatedJoinerHistory(h);
            const charlie = h.getPeer(history.charlieIndex);
            const { dispute, auditingData, hopSnapshot } =
                await constructJoinerBypassDispute(h, history, {
                    inbound: "unknown",
                    height: history.charlieFinal.blockHeight
                });
            expect(hopSnapshot.hash).to.not.equal(history.charlieFinal.hash);
            const conflicts = await h.mirror.observe(
                charlie.index,
                "isDisputeConflictingWithFinalState"
            );

            const run = await h.dispute.auditDispute(
                charlie.index,
                dispute,
                auditingData
            );

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.disputeFraudProofCount).to.equal(1);
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeConflictsWithFinalState
            );
            const { chain } = await conflicts.observation();
            expect(chain.reads, "the conflict is offered").to.be.greaterThan(0);
            expect(
                chain.failureErrorNames,
                "no offer reverts on the unknown inbound head"
            ).to.deep.equal([]);
        });

        it("the hop sits at Charlie's final height and commits another snapshot, and the chain view of the conflict check lags before Charlie's JOIN was stored -> the check reverts with ErrorInboundMessageBlockNotStored, the candidate is skipped without a conflict proof, and the audit goes on to the walk: false + DisputeInvalidStateProof", async function () {
            const h = TestSession.getHarness();
            const history = await stageSeatedJoinerHistory(h);
            const charlie = h.getPeer(history.charlieIndex);
            const { dispute, auditingData, hopSnapshot } =
                await constructJoinerBypassDispute(h, history, {
                    inbound: "unknown",
                    height: history.charlieFinal.blockHeight
                });
            expect(hopSnapshot.hash).to.not.equal(history.charlieFinal.hash);
            const conflicts = await h.mirror.observe(
                charlie.index,
                "isDisputeConflictingWithFinalState"
            );
            // Charlie's final point consumed his JOIN: the chain view before
            // that block was stored cannot walk the hop that proves it
            await h.mirror.serveChainReadsBefore(
                charlie.index,
                "isDisputeConflictingWithFinalState",
                "InboundMessagesProcessed"
            );

            const run = await h.dispute.auditDispute(
                charlie.index,
                dispute,
                auditingData
            );

            const { chain } = await conflicts.observation();
            expect(chain.reads, "the conflict is offered").to.be.greaterThan(0);
            expect(
                chain.failureErrorNames,
                "every offer reverts on the missing inbound block"
            ).to.deep.equal(
                Array(chain.reads).fill("ErrorInboundMessageBlockNotStored")
            );
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.disputeFraudProofCount).to.equal(1);
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidStateProof
            );
        });

        it("untampered dispute over seated Charlie's history -> true, no proof, and his stored inbound blocks rule the regression out without a chain read", async function () {
            const h = TestSession.getHarness();
            const history = await stageSeatedJoinerHistory(h);
            await h
                .control(h.getPeer(history.aliceIndex))
                .dispute.setForceExit(true)
                .request();
            const { dispute } = await h.dispute.fetchConstructedDispute(
                history.aliceIndex
            );
            const regressions = await h.mirror.observe(
                history.charlieIndex,
                "isDisputeFinalPointRegression"
            );

            const run = await h.dispute.auditDispute(
                history.charlieIndex,
                dispute
            );

            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.storedProof).to.equal(undefined);
            expect(run.disputeFraudProofCount).to.equal(0);
            expect(
                (await regressions.observation()).chain.reads,
                "no regression read reaches the chain"
            ).to.equal(0);
        });

        it("auditing data omitted and onChainSlashes = [Charlie], which drops him from the threshold set that allows the omission, Charlie lacking the hop's snapshot -> false + DisputeOnChainSlashesNotSubset before any walk", async function () {
            const h = TestSession.getHarness();
            const history = await stageSeatedJoinerHistory(h);
            const charlie = h.getPeer(history.charlieIndex);
            const { dispute, hopSnapshot } = await constructJoinerBypassDispute(
                h,
                history
            );
            dispute.postedAuditingData = false;
            dispute.input.onChainSlashes = [charlie.address];
            expect(
                await h.channelManager.isAuditingDataOmissionAllowed.staticCall(
                    dispute
                ),
                "without Charlie, Alice and Bob alone make the hop final"
            ).to.equal(true);
            expect(
                await h
                    .control(charlie)
                    .query.getStateSnapshotStructByHash(hopSnapshot.hash)
                    .request(),
                "Charlie never held the hop's snapshot"
            ).to.equal(null);
            const walks = await h.mirror.observe(
                charlie.index,
                "verifyMilestones"
            );

            const run = await h.dispute.auditDispute(charlie.index, dispute);

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.disputeFraudProofCount).to.equal(1);
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeOnChainSlashesNotSubset
            );
            const { local, chain } = await walks.observation();
            expect(local.reads + chain.reads, "no walk ran").to.equal(0);
        });

        it("auditing data omitted, the hop also signed by Charlie so the omission is allowed, and Charlie holds the hop's snapshot -> false + DisputeFinalPointRegression with B the hop, over his stored snapshot of it", async function () {
            const h = TestSession.getHarness();
            const history = await stageSeatedJoinerHistory(h);
            const charlie = h.getPeer(history.charlieIndex);
            const { dispute, hopSnapshot } = await constructJoinerBypassDispute(
                h,
                history,
                { signedByCharlie: true }
            );
            dispute.postedAuditingData = false;
            expect(
                await h.channelManager.isAuditingDataOmissionAllowed.staticCall(
                    dispute
                )
            ).to.equal(true);
            await h
                .control(charlie)
                .validation.storeStateSnapshotFixture(
                    hexlify(
                        Codec.encode(hopSnapshot.toStruct(), Type.StateSnapshot)
                    )
                )
                .request();

            const run = await h.dispute.auditDispute(charlie.index, dispute);

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.disputeFraudProofCount).to.equal(1);
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeFinalPointRegression
            );
            const proof = Codec.decode(
                run.storedProof!.encodedProof,
                DisputeFraudProofType.DisputeFinalPointRegression
            );
            expect(StateSnapshot.from(proof.agreedSnapshot).hash).to.equal(
                hopSnapshot.hash
            );
            expect(
                (
                    await h.channelManager.isDisputeFinalPointRegression.staticCall(
                        dispute,
                        proof
                    )
                )[0]
            ).to.equal(true);
        });

        it("B at Charlie's latest final height, where he cannot prove the conflict -> false + DisputeFinalPointRegression over a final point of his stored proof below B", async function () {
            const h = TestSession.getHarness();
            const history = await stageSeatedJoinerHistory(h);
            const charlie = h.getPeer(history.charlieIndex);
            const exitHeight = await stageExitPointAboveJoin(h, history);
            await h.transition.advanceState({
                count: 3,
                waitForPeers: [history.aliceIndex, charlie.index],
                waitForFinalization: true
            });
            const latestFinal = await readLocalFinalSnapshot(
                h,
                charlie.index,
                history.forkId
            );
            expect(
                latestFinal.blockHeight,
                "a final point past the JOIN lies below the latest one"
            ).to.be.greaterThan(exitHeight);
            const { dispute, auditingData, hopSnapshot } =
                await constructJoinerBypassDispute(h, history, {
                    height: latestFinal.blockHeight
                });
            await h.rpcStub.makeFinalPointUnprovable(
                charlie.index,
                latestFinal.blockHeight
            );

            const run = await h.dispute.auditDispute(
                charlie.index,
                dispute,
                auditingData
            );

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeFinalPointRegression
            );
            const proof = Codec.decode(
                run.storedProof!.encodedProof,
                DisputeFraudProofType.DisputeFinalPointRegression
            );
            const walk = await h.channelManager.verifyMilestones.staticCall(
                proof.finalProof
            );
            const final = StateSnapshot.from(walk.finalizedSnapshot);
            expect(final.blockHeight, "F is below B").to.be.lessThan(
                hopSnapshot.blockHeight
            );
            expect(
                await storedFinalPointHeights(h, charlie.index, history.forkId),
                "F is a final point of Charlie's stored proof"
            ).to.include(final.blockHeight);
            expect(
                final.latestInboundMessageBlockHash,
                "F is past Charlie's JOIN"
            ).to.equal(history.charlieFinal.latestInboundMessageBlockHash);
            expect(
                (
                    await h.channelManager.isDisputeFinalPointRegression.staticCall(
                        dispute,
                        proof
                    )
                )[0]
            ).to.equal(true);
        });

        it("B at Charlie's latest final height, where he cannot prove the conflict, and two final points of his stored proof below B past his JOIN (Bob's exit and Dave's) -> both regressions kill: false + the DisputeFinalPointRegression over the point with fewer hops", async function () {
            const h = TestSession.getHarness();
            const history = await stageSeatedJoinerHistory(h);
            const charlie = h.getPeer(history.charlieIndex);
            // Bob leaves, then Dave joins and leaves: both exit hops stay
            await stageExitPointAboveJoin(h, history);
            const remaining = [history.aliceIndex, charlie.index];
            const { peer: dave } = await h.join.addSpectatorAuthoring({
                authoringPeerIndices: remaining,
                minimumBlocks: 1,
                maximumBlocks: 20,
                waitForFinalization: true
            });
            await h.scenario.joinUntilPromotedWait({
                joiner: dave,
                authoringPeerIndices: remaining
            });
            await leaveUnposted(h, dave.index, [...remaining, dave.index]);
            await h.transition.advanceState({
                count: 3,
                waitForPeers: remaining,
                waitForFinalization: true
            });
            const latestFinal = await readLocalFinalSnapshot(
                h,
                charlie.index,
                history.forkId
            );
            expect(
                latestFinal.latestInboundMessageBlockHeight,
                "Charlie's latest final point consumed Dave's JOIN"
            ).to.equal(
                history.charlieFinal.latestInboundMessageBlockHeight + 1
            );
            const { dispute, auditingData, hopSnapshot } =
                await constructJoinerBypassDispute(h, history, {
                    height: latestFinal.blockHeight
                });
            await h.rpcStub.makeFinalPointUnprovable(
                charlie.index,
                latestFinal.blockHeight
            );
            const regressions = await h.mirror.observe(
                charlie.index,
                "isDisputeFinalPointRegression"
            );

            const run = await h.dispute.auditDispute(
                charlie.index,
                dispute,
                auditingData
            );

            // premise: both final points below B qualify
            expect(
                (await regressions.observation()).chain.answers
            ).to.deep.equal([true, true]);
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeFinalPointRegression
            );
            const proof = Codec.decode(
                run.storedProof!.encodedProof,
                DisputeFraudProofType.DisputeFinalPointRegression
            );
            const walk = await h.channelManager.verifyMilestones.staticCall(
                proof.finalProof
            );
            const final = StateSnapshot.from(walk.finalizedSnapshot);
            expect(final.blockHeight).to.be.lessThan(hopSnapshot.blockHeight);
            expect(
                final.latestInboundMessageBlockHash,
                "F is Bob's exit: past Charlie's JOIN, before Dave's"
            ).to.equal(history.charlieFinal.latestInboundMessageBlockHash);
        });

        it("the hop commits Charlie's seated state at a height where he holds a final block before his JOIN, and that height is no final point of his stored proof -> no conflict is offered, no final-history proof", async function () {
            const h = TestSession.getHarness();
            const history = await stageSeatedJoinerHistory(h);
            const charlie = h.getPeer(history.charlieIndex);
            const height = await readPreJoinHeightAboveAnchor(h, history);
            // premise: Charlie holds another final block at the hop's height,
            // and his stored proof has no final point there
            expect(
                await storedFinalPointHeights(h, charlie.index, history.forkId)
            ).to.not.include(height);
            const { dispute, auditingData, hopSnapshot } =
                await constructJoinerBypassDispute(h, history, {
                    inbound: "join",
                    height
                });
            expect(hopSnapshot.latestInboundMessageBlockHash).to.equal(
                history.charlieFinal.latestInboundMessageBlockHash
            );
            const conflicts = await h.mirror.observe(
                charlie.index,
                "isDisputeConflictingWithFinalState"
            );

            const run = await h.dispute.auditDispute(
                charlie.index,
                dispute,
                auditingData
            );

            // the hop sits below Alice's head, so Charlie holds her signature
            // on newer blocks: that is the one proof the audit stores
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.disputeFraudProofCount).to.equal(1);
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeNotLatestState
            );
            const stored = await h
                .control(charlie)
                .query.getBlockHashAt(history.forkId, height)
                .request();
            expect(stored, "Charlie holds a block at the hop's height").to
                .exist;
            expect(
                (await conflicts.observation()).chain.reads,
                "no conflict is offered"
            ).to.equal(0);
        });

        it("the chain's regression read reverts for another reason than an unknown inbound height -> the audit throws, no proof", async function () {
            const h = TestSession.getHarness();
            const history = await stageSeatedJoinerHistory(h);
            const charlie = h.getPeer(history.charlieIndex);
            const { dispute, auditingData } =
                await constructJoinerBypassDispute(h, history);
            const regressions = await h.mirror.observe(
                charlie.index,
                "isDisputeFinalPointRegression"
            );
            await h.mirror.failNextChainRead(
                charlie.index,
                "isDisputeFinalPointRegression",
                "revert"
            );

            const run = await h.dispute.auditDispute(
                charlie.index,
                dispute,
                auditingData
            );

            expect(run.outcome).to.equal("threw");
            expect(run.storedProof).to.equal(undefined);
            expect(run.disputeFraudProofCount).to.equal(0);
            const { chain } = await regressions.observation();
            expect(chain.failures).to.have.length(1);
        });

        it("B right above the chain anchor, where Charlie cannot prove the conflict -> no final point of his lies between the anchor and B: no regression read, only the DisputeNotLatestState counter", async function () {
            const h = TestSession.getHarness();
            const history = await stageSeatedJoinerHistory(h);
            const charlie = h.getPeer(history.charlieIndex);
            const height = history.anchor.blockHeight + 1;
            const { dispute, auditingData } =
                await constructJoinerBypassDispute(h, history, { height });
            await h.rpcStub.makeFinalPointUnprovable(charlie.index, height);
            const regressions = await h.mirror.observe(
                charlie.index,
                "isDisputeFinalPointRegression"
            );

            const run = await h.dispute.auditDispute(
                charlie.index,
                dispute,
                auditingData
            );

            expect(run.outcome).to.equal("returned");
            // Charlie holds states above B: only the not-latest counter
            expect(
                run.storedProof?.disputeFraudProofType,
                "the not-latest counter, not a regression"
            ).to.equal(DisputeFraudProofType.DisputeNotLatestState);
            expect((await regressions.observation()).chain.reads).to.equal(0);
        });

        it("B above Charlie's latest final point, which he cannot prove -> no regression read, no DisputeFinalPointRegression", async function () {
            const h = TestSession.getHarness();
            const history = await stageSeatedJoinerHistory(h);
            const charlie = h.getPeer(history.charlieIndex);
            const { dispute, auditingData, hopSnapshot } =
                await constructJoinerBypassDispute(h, history);
            const latestFinal = await readLocalFinalSnapshot(
                h,
                charlie.index,
                history.forkId
            );
            expect(hopSnapshot.blockHeight).to.be.greaterThan(
                latestFinal.blockHeight
            );
            await h.rpcStub.makeFinalPointUnprovable(
                charlie.index,
                latestFinal.blockHeight
            );
            const regressions = await h.mirror.observe(
                charlie.index,
                "isDisputeFinalPointRegression"
            );

            const run = await h.dispute.auditDispute(
                charlie.index,
                dispute,
                auditingData
            );

            expect(run.outcome).to.equal("returned");
            expect(run.storedProof, "no counter is stored").to.equal(undefined);
            expect((await regressions.observation()).chain.reads).to.equal(0);
        });

        it("the dispute's last milestone starts at block 0 of a genesis start -> no final point lies below it: no regression read, true", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);
            const forkId = h.activeForkId!;
            await h.control(h.getPeer(0)).dispute.setForceExit(true).request();
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(0);
            const firstBlock = Codec.decode(
                dispute.input.stateProof.milestones.at(-1)!
                    .blockConfirmations[0].signedBlock.encodedBlock,
                Type.Block
            );
            expect(
                Number(firstBlock.transaction.header.transactionCnt),
                "premise: the last milestone starts at block 0"
            ).to.equal(0);
            // premise: the auditor holds a final point (this throws without
            // one), so the audit looks for a final point below the last milestone
            await readLocalFinalSnapshot(h, 1, forkId);
            const regressions = await h.mirror.observe(
                1,
                "isDisputeFinalPointRegression"
            );

            const run = await h.dispute.auditDispute(1, dispute, auditingData);

            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.disputeFraudProofCount).to.equal(0);
            expect((await regressions.observation()).chain.reads).to.equal(0);
        });

        it("the hop skips Charlie's JOIN three blocks above his head, his final point is unprovable, and new blocks are final while the audit's outbound run is parked -> the hop now conflicts with his stored block, and the re-check proves the regression: false + DisputeFinalPointRegression", async function () {
            const h = TestSession.getHarness();
            const history = await stageSeatedJoinerHistory(h);
            const charlie = h.getPeer(history.charlieIndex);
            const seated = [
                history.aliceIndex,
                history.bobIndex,
                charlie.index
            ];
            // Bob writes the first block of the parked audit: his exit
            await authorUntilTurnOf(h, history.bobIndex, seated);
            const height =
                (await h
                    .control(charlie)
                    .query.getNextBlockHeight(history.forkId)
                    .request()) + 2;
            const { dispute, auditingData, hopBlock } =
                await constructJoinerBypassDispute(h, history, { height });
            const latestFinal = await readLocalFinalSnapshot(
                h,
                charlie.index,
                history.forkId
            );
            // before the hold, only this final point lies below the hop
            await h.rpcStub.makeFinalPointUnprovable(
                charlie.index,
                latestFinal.blockHeight
            );
            // Charlie's own block at the hop's height will be final: its
            // conflict stays unprovable, so only the regression can kill
            await h.rpcStub.makeFinalPointUnprovable(charlie.index, height);
            const regressions = await h.mirror.observe(
                charlie.index,
                "isDisputeFinalPointRegression"
            );
            const outbound = await h.rpcStub.probeOutboundRunVerification(
                charlie.index,
                { holdFirst: true }
            );
            const audit = h.dispute.auditDispute(
                charlie.index,
                dispute,
                auditingData
            );
            audit.catch(() => undefined);
            try {
                await outbound.waitUntilHeld();
                expect(
                    (await regressions.observation()).chain.reads,
                    "before the hold, Charlie proves no final point below the hop: no chain read"
                ).to.equal(0);
                await stageExitPointAboveJoin(h, history);
                await h.transition.advanceState({
                    count: 2,
                    waitForPeers: [history.aliceIndex, charlie.index],
                    waitForFinalization: true
                });
                const stored = await h
                    .control(charlie)
                    .query.getBlockHashAt(history.forkId, height)
                    .request();
                expect(stored, "Charlie holds a block at the hop's height").to
                    .exist;
                expect(stored).to.not.equal(String(hopBlock.hash));
                expect(
                    (
                        await readLocalFinalSnapshot(
                            h,
                            charlie.index,
                            history.forkId
                        )
                    ).blockHeight,
                    "the block below the hop is final"
                ).to.be.at.least(height - 1);
                await outbound.release();
            } finally {
                await outbound.restore();
            }

            const run = await audit;

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.disputeFraudProofCount).to.equal(1);
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeFinalPointRegression
            );
            expect(
                (await regressions.observation()).chain.answers
            ).to.deep.equal([true]);
        });

        it("the hop commits Charlie's seated state far above his final point, and a new joiner's JOIN is consumed and final while the audit's walk is parked -> before the walk B's inbound head is his final point's, so no regression read; the read after the walk is true: false + DisputeFinalPointRegression", async function () {
            const h = TestSession.getHarness();
            const history = await stageSeatedJoinerHistory(h);
            const charlie = h.getPeer(history.charlieIndex);
            const seated = [
                history.aliceIndex,
                history.bobIndex,
                charlie.index
            ];
            const { dispute, auditingData, hopBlock } =
                await constructJoinerBypassDispute(h, history, {
                    inbound: "join",
                    height: history.charlieFinal.blockHeight + 64
                });
            const regressions = await h.mirror.observe(
                charlie.index,
                "isDisputeFinalPointRegression"
            );
            const walks = await h.rpcStub.holdProofWalks(charlie.index);
            const audit = h.dispute.auditDispute(
                charlie.index,
                dispute,
                auditingData
            );
            audit.catch(() => undefined);
            try {
                await walks.waitUntilHeld([String(hopBlock.hash)]);
                expect(
                    (await regressions.observation()).chain.reads,
                    "before the walk, Charlie's final point has B's inbound head: no chain read"
                ).to.equal(0);
                const { peer: dave } = await h.join.addSpectatorAuthoring({
                    authoringPeerIndices: seated,
                    minimumBlocks: 1,
                    maximumBlocks: 20,
                    waitForFinalization: true
                });
                await h.scenario.joinUntilPromotedWait({
                    joiner: dave,
                    authoringPeerIndices: seated
                });
                await h.transition.advanceState({
                    count: 4,
                    waitForFinalization: true
                });
                const final = await readLocalFinalSnapshot(
                    h,
                    charlie.index,
                    history.forkId
                );
                expect(
                    final.snapshotData.participants,
                    "Charlie's final point consumed Dave's JOIN"
                ).to.include(dave.address);
                expect(final.blockHeight).to.be.lessThan(hopBlock.height);
                await walks.release(String(hopBlock.hash));
            } finally {
                await walks.restore();
            }

            const run = await audit;

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeFinalPointRegression
            );
            expect(
                (await regressions.observation()).chain.answers
            ).to.deep.equal([true]);
        });

        it("the hop commits Charlie's seated state far above his final point, and only Alice's top-up is consumed and final while the audit's walk is parked -> before the walk B's inbound head is his final point's, so no regression read; after it his final point consumed more inbound, a top-up as much as a JOIN, and the read is true: false + DisputeFinalPointRegression", async function () {
            const h = TestSession.getHarness();
            const history = await stageSeatedJoinerHistory(h);
            const charlie = h.getPeer(history.charlieIndex);
            const { dispute, auditingData, hopBlock } =
                await constructJoinerBypassDispute(h, history, {
                    inbound: "join",
                    height: history.charlieFinal.blockHeight + 16
                });
            const regressions = await h.mirror.observe(
                charlie.index,
                "isDisputeFinalPointRegression"
            );
            const walks = await h.rpcStub.holdProofWalks(charlie.index);
            const audit = h.dispute.auditDispute(
                charlie.index,
                dispute,
                auditingData
            );
            audit.catch(() => undefined);
            try {
                await walks.waitUntilHeld([String(hopBlock.hash)]);
                expect(
                    (await regressions.observation()).chain.reads,
                    "before the walk, Charlie's final point has B's inbound head: no chain read"
                ).to.equal(0);
                await h.join.forceInboundJoinWait({
                    participant: h.getPeer(history.aliceIndex).address
                });
                await h.transition.advanceState({
                    count: 3,
                    waitForFinalization: true
                });
                const final = await readLocalFinalSnapshot(
                    h,
                    charlie.index,
                    history.forkId
                );
                expect(
                    final.latestInboundMessageBlockHash,
                    "Charlie's final point consumed the top-up"
                ).to.not.equal(
                    history.charlieFinal.latestInboundMessageBlockHash
                );
                expect(final.snapshotData.participants).to.deep.equal(
                    history.charlieFinal.snapshotData.participants
                );
                expect(final.blockHeight).to.be.lessThan(hopBlock.height);
                await walks.release(String(hopBlock.hash));
            } finally {
                await walks.restore();
            }

            const run = await audit;

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeFinalPointRegression
            );
            expect(
                (await regressions.observation()).chain.answers
            ).to.deep.equal([true]);
        });

        it("B one block below Charlie's latest final point, where he cannot prove the conflict, and a tail block at that final point -> the tail block's conflict slashes nobody, so the chain refuses it, and the regression slashes Alice and Bob: false + the DisputeFinalPointRegression is stored", async function () {
            const h = TestSession.getHarness();
            const { history, charlie, bypass } =
                await stageTailConflictAboveBypassHop(h);
            const [alice, bob] = [history.aliceIndex, history.bobIndex].map(
                (index) => h.getPeer(index)
            );
            const { dispute, auditingData, hopBlock, hopSnapshot } = bypass;
            const conflicts = await h.mirror.observe(
                charlie.index,
                "isDisputeConflictingWithFinalState"
            );
            const regressions = await h.mirror.observe(
                charlie.index,
                "isDisputeFinalPointRegression"
            );

            const run = await h.dispute.auditDispute(
                charlie.index,
                dispute,
                auditingData
            );

            // the tail block's conflict slashes nobody: no kill
            expect(
                (await conflicts.observation()).chain.answers,
                "the chain refuses the tail block's conflict"
            ).to.deep.equal([false]);
            expect(
                (await regressions.observation()).chain.answers
            ).to.deep.equal([true]);
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.disputeFraudProofCount).to.equal(1);
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeFinalPointRegression
            );
            const proof = Codec.decode(
                run.storedProof!.encodedProof,
                DisputeFraudProofType.DisputeFinalPointRegression
            );
            expect(
                StateSnapshot.from(proof.agreedSnapshot).hash,
                "B is the hop's block"
            ).to.equal(hopSnapshot.hash);
            const walk = await h.channelManager.verifyMilestones.staticCall(
                proof.finalProof
            );
            const final = StateSnapshot.from(walk.finalizedSnapshot);
            expect(final.blockHeight, "F is below B").to.be.lessThan(
                hopBlock.height
            );
            expect(
                await storedFinalPointHeights(h, charlie.index, history.forkId),
                "F is a final point of Charlie's stored proof"
            ).to.include(final.blockHeight);
            expect(
                final.latestInboundMessageBlockHash,
                "F is past Charlie's JOIN"
            ).to.equal(history.charlieFinal.latestInboundMessageBlockHash);
            // the tail block's only signer, Bob, left before Charlie's latest
            // final point, so its conflict slashes nobody and is refused; the
            // stored regression slashes the signers of B and the blocks linked after
            // it that
            // are in F's signer set
            const [isKill, slashes] =
                await h.channelManager.isDisputeFinalPointRegression.staticCall(
                    dispute,
                    proof
                );
            expect(isKill).to.equal(true);
            expect([...slashes]).to.have.members([alice.address, bob.address]);
        });

        it("the same tail conflict and regression, and the regression's kill does not fit Charlie's per-transaction calldata limit -> the audit does not stop at the unsendable counter: the replay of the tail block fails, so false + the DisputeInvalidBlockInStateProofApplyFraudProof, not a final-history counter", async function () {
            const h = TestSession.getHarness();
            const { charlie, bypass } =
                await stageTailConflictAboveBypassHop(h);
            const { dispute, auditingData } = bypass;
            // no kill fits one transaction: the regression is unsendable
            await h.rpcStub.limitTransactionBytes(charlie.index, 1);
            const conflicts = await h.mirror.observe(
                charlie.index,
                "isDisputeConflictingWithFinalState"
            );
            const regressions = await h.mirror.observe(
                charlie.index,
                "isDisputeFinalPointRegression"
            );

            const run = await h.dispute.auditDispute(
                charlie.index,
                dispute,
                auditingData
            );

            // premise: the chain refuses the tail block's conflict, which
            // slashes nobody, and accepts the regression
            expect(
                (await conflicts.observation()).chain.answers,
                "the chain refuses the tail block's conflict"
            ).to.not.include(true);
            expect(
                (await regressions.observation()).chain.answers,
                "the chain accepts the regression"
            ).to.include(true);
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.disputeFraudProofCount).to.equal(1);
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidBlockInStateProofApplyFraudProof
            );
        });

        it("a spectator that installed the colluders' side chain past seated Charlie's JOIN audits Charlie's honest dispute, whose block at the side chain's final height commits another snapshot -> the conflict is offered and the chain refuses it, since Charlie's agreed block consumed his JOIN, an address outside the side chain's participants: no final-history kill is stored", async function () {
            const h = TestSession.getHarness();
            const { history, spectator, finalSnapshot } =
                await stageSpectatorOnSideChain(h);
            const charlie = h.getPeer(history.charlieIndex);
            await h.control(charlie).dispute.setForceExit(true).request();
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(
                    charlie.index,
                    history.forkId
                );
            const atFinalHeight = dispute.input.stateProof.milestones
                .flatMap((milestone) => milestone.blockConfirmations)
                .map((confirmation) =>
                    Block.fromBlockConfirmation(confirmation)
                )
                .find((block) => block.height === finalSnapshot.blockHeight);
            expect(
                atFinalHeight?.stateSnapshotHash,
                "premise: Charlie's block at the side chain's final height commits another snapshot"
            ).to.exist.and.not.equal(finalSnapshot.hash);
            const conflicts = await h.mirror.observe(
                spectator.index,
                "isDisputeConflictingWithFinalState"
            );
            const regressions = await h.mirror.observe(
                spectator.index,
                "isDisputeFinalPointRegression"
            );

            const run = await h.dispute.auditDispute(
                spectator.index,
                dispute,
                auditingData
            );

            const offered = await conflicts.observation();
            expect(
                offered.chain.answers,
                "the spectator offers the conflict"
            ).to.not.deep.equal([]);
            expect(
                offered.chain.answers,
                "the chain refuses every conflict offer"
            ).to.not.include(true);
            expect(
                (await regressions.observation()).chain.answers,
                "no regression holds"
            ).to.not.include(true);
            expect(run.storedProof?.disputeFraudProofType).to.not.be.oneOf([
                DisputeFraudProofType.DisputeConflictsWithFinalState,
                DisputeFraudProofType.DisputeFinalPointRegression
            ]);
        });
    });

    describe("timeout checks", function () {
        it("dispute.input.timeout.blockHeight += 1 -> false + TimeoutNotLinkedToLatestState", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            await h.tamper.plantFreshTimeoutForNextWriter(0);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            expect(dispute.input.timeout.participant).to.not.equal(
                "0x0000000000000000000000000000000000000000"
            );

            dispute.input.timeout.blockHeight =
                Number(dispute.input.timeout.blockHeight) + 1;

            const run = await h.dispute.auditDispute(1, dispute);
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.TimeoutNotLinkedToLatestState
            );
        });

        it("dispute.input.timeout.participant = a peer that is not next to write -> false + TimeoutParticipantNotNext", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            await h.tamper.plantFreshTimeoutForNextWriter(0);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);

            const next = dispute.input.timeout.participant;
            const wrong = h.peers.find((p) => p.address !== next)!.address;
            dispute.input.timeout.participant = wrong;

            const run = await h.dispute.auditDispute(1, dispute);
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.TimeoutParticipantNotNext
            );
        });

        it("window creation timestamp >= previous block timestamp + timeoutWaitTime -> timeout checks pass, true", async function () {
            const h = TestSession.getHarness();
            const posted = await postTimelyNextWriterTimeout(h);
            // premise: the window was created after the writer's full wait
            expect(posted.windowTs).to.be.greaterThanOrEqual(posted.deadline);

            const run = await h.dispute.auditDispute(1, posted.dispute);
            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.disputeFraudProofCount).to.equal(0);
        });

        it("window creation timestamp < previous block timestamp + timeoutWaitTime -> false + TimeoutTooEarly", async function () {
            const h = TestSession.getHarness();
            // wide wait window -> the immediate post is deterministically early
            await h.scenario.preDisputeSetup({
                timeConfig: { chainFallbackTime: 12 }
            });
            const forkId = h.activeForkId!;
            for (const peer of h.peers) {
                await h.rpcStub.holdReductionRace(peer.index);
                // live audits store the same proof and try to kill on-chain
                await h.rpcStub.suppressDisputeKill(peer.index);
                await h.rpcStub.suppressTimeoutCheck(peer.index);
            }

            const head = await h
                .control(h.getPeer(0))
                .query.getLatestBlockInfo(forkId)
                .request();
            const headBlock = Codec.decode(head!.encodedBlock, Type.Block);
            const headTs = Number(headBlock.transaction.header.timestamp);
            const wait = timeoutWaitTime(
                resolveTestTimeConfig({ chainFallbackTime: 12 }),
                Number(headBlock.transaction.header.transactionCnt) + 1
            );

            await h.tamper.plantFreshTimeoutForNextWriter(0);
            const posted = await h.tamper.postTamperedDispute(0, () => {});
            const windowTs = Number(
                await h.channelManager.getDisputeWindowCreationTimestamp(
                    h.channelId,
                    forkId
                )
            );
            expect(windowTs).to.be.lessThan(headTs + wait);

            const run = await h.dispute.auditDispute(1, posted.dispute);
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.TimeoutTooEarly
            );
            expect(run.disputeFraudProofCount).to.equal(1);
        });

        it("the auditor's head is below the block before the timeout height, window created before that block's wait time -> false + TimeoutTooEarly, which the chain accepts and which slashes the disputer", async function () {
            const h = TestSession.getHarness();
            const posted = await postTimeoutAboveAuditorHead(h, {
                isWaitElapsed: false
            });
            expect(posted.windowTs).to.be.lessThan(posted.deadline);

            const run = await h.dispute.auditDispute(
                1,
                posted.dispute,
                posted.auditingData
            );

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.TimeoutTooEarly
            );
            expect((await posted.kill()).appliedProofTypes).to.deep.equal([
                DisputeFraudProofType.TimeoutTooEarly
            ]);
            await h.assert.dispute.slashedOnChainExactly([
                h.getPeer(0).address
            ]);
        });

        it("the auditor pruned the block before the timeout height (an older dispute), window created before that block's wait time -> false + TimeoutTooEarly, which the chain accepts and which slashes the disputer", async function () {
            const h = TestSession.getHarness();
            const posted = await postEarlyTimeoutOnPrunedBlock(h);

            const run = await h.dispute.auditDispute(
                posted.auditorIndex,
                posted.dispute,
                posted.auditingData
            );

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.TimeoutTooEarly
            );
            expect((await posted.kill()).appliedProofTypes).to.deep.equal([
                DisputeFraudProofType.TimeoutTooEarly
            ]);
            await h.assert.dispute.slashedOnChainExactly([
                posted.disputer.address
            ]);
        });

        it("the dispute ends at the author's copy of the block the auditor holds, the held block's calldata is posted and its wait not over -> no TimeoutTooEarly, which the chain refuses and slashes its sender for", async function () {
            const h = TestSession.getHarness();
            const posted = await postEarlyTimeoutOnCopyOfPostedBlock(h);

            const run = await h.dispute.auditDispute(
                posted.auditorIndex,
                posted.dispute
            );

            expect(run.outcome).to.equal("returned");
            expect(run.disputeFraudProofCount).to.equal(0);
            await h.tamper.submitForgedFraudProof(
                posted.auditorIndex,
                DisputeFraudProofType.TimeoutTooEarly,
                ({ genesisSnapshot }) => ({
                    genesisStateSnapshotData:
                        genesisSnapshot.toStruct().snapshotData,
                    previousBlockOnChainTimestamp: posted.heldOnChainTimestamp
                }),
                { dispute: posted.dispute }
            );
            // another peer's own dispute may slash the copy's double signer too
            await h.assert.dispute.slashedOnChain(
                h.getPeer(posted.auditorIndex).address
            );
        });

        it("timeout.participantSignatureOnPreviousBlock = malformed bytes, window created before the wait time -> no throw, false + TimeoutTooEarly, which the chain accepts", async function () {
            const h = TestSession.getHarness();
            const posted = await postEarlyTimeoutWithForfeitSignature(
                h,
                "0x1234"
            );

            const run = await h.dispute.auditDispute(1, posted.dispute);

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.TimeoutTooEarly
            );
            expect((await posted.kill()).appliedProofTypes).to.deep.equal([
                DisputeFraudProofType.TimeoutTooEarly
            ]);
        });

        it("the auditor's head is below the block before the timeout height, window created after that block's wait time -> timeout checks pass, true", async function () {
            const h = TestSession.getHarness();
            const posted = await postTimeoutAboveAuditorHead(h, {
                isWaitElapsed: true
            });
            expect(posted.windowTs).to.be.greaterThanOrEqual(posted.deadline);

            const run = await h.dispute.auditDispute(
                1,
                posted.dispute,
                posted.auditingData
            );

            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.disputeFraudProofCount).to.equal(0);
        });

        // Disposition: reachable only with owned chain time, kept skipped.
        // timeoutTimestamp is the window's creation block timestamp and
        // previousTimestamp comes from the stored previous block or snapshot
        // (its timestamp or current timestamp, per the forfeit signature), so equality
        // means mining the upload in one chosen second. Only
        // evm_setNextBlockTimestamp does that deterministically, and it needs
        // a node the test owns for the whole session: the harness session
        // runs on the shared slot node (test/AGENTS.md forbids node-wide time
        // RPCs there), and withIsolatedHardhatNode serves raw-provider tests
        // only, with no deployment, peers or discovery. Both sides of the
        // strict `<` stay pinned: "window creation timestamp < previous block
        // timestamp + timeoutWaitTime -> false + TimeoutTooEarly", "window
        // creation timestamp >= previous block timestamp + timeoutWaitTime ->
        // timeout checks pass, true", and the three-way forfeit test below,
        // which moves previousTimestamp across the same comparison.
        it.skip("window creation timestamp == previous block timestamp + timeoutWaitTime -> accepted", function () {});

        it("timeout.participantSignatureOnPreviousBlock: 0x / timed-out signer / other signer -> TimeoutTooEarly, none, TimeoutTooEarly", async function () {
            const h = TestSession.getHarness();
            // agreementTime 10 widens the authored->calldata gap so the window
            // deterministically lands between the two forfeit clocks
            await h.lifecycle.timeoutSetup(4, 0, {
                timeConfig: { agreementTime: 10, evidenceTime: 8 }
            });
            await h.transition.advanceState({ count: 2 });
            // height 2: peer 3 cannot confirm -> the author posts calldata
            await h
                .control(h.getPeer(3))
                .stub.stubRejectIngestedConfirmations()
                .request();
            await Promise.all(
                [0, 1, 2, 3].map((i) => h.rpcStub.suppressTimeoutCheck(i))
            );
            await h.network.blacklistAndDisconnectPeer(3);
            await h.transition.advanceState({
                count: 1,
                waitForPeers: [0, 1, 2],
                waitForFinalization: false
            });
            await h.event.waitForPeers("onBlockCalldataPosted", [0, 1, 2], 1, {
                mode: "atLeast"
            });
            await h
                .control(h.getPeer(3))
                .stub.restoreRejectIngestedConfirmations()
                .request();
            const forkId = h.activeForkId!;
            for (const i of [0, 1, 2, 3]) {
                await h.rpcStub.holdReductionRace(i);
            }

            const block2 = await h
                .control(h.getPeer(1))
                .query.getBlockByHeight(forkId, 2)
                .request();
            expect(block2!.onChainTimestamp).to.not.equal(null);
            const tAuth = block2!.timestamp;
            const tCal = block2!.onChainTimestamp!;
            const wait = timeoutWaitTime(
                resolveTestTimeConfig({ agreementTime: 10, evidenceTime: 8 }),
                3
            );

            // Capture the writer from block 2 before opening the window:
            // concurrent dispute audits temporarily install replay state in the VM.
            const nextWriter = await h
                .control(h.getPeer(1))
                .query.getNextToWrite()
                .request();

            // open the window inside (tAuth + wait, tCal + wait)
            await h.event.waitUntilTimestamp(tAuth + wait + 1);
            await h.control(h.getPeer(2)).dispute.setForceExit(true).request();
            await h.tamper.postTamperedDispute(2, () => {}, {
                markMalicious: false
            });
            const windowTs = Number(
                await h.channelManager.getDisputeWindowCreationTimestamp(
                    h.channelId,
                    forkId
                )
            );
            expect(windowTs).to.be.greaterThan(tAuth + wait);
            expect(windowTs).to.be.lessThan(tCal + wait);

            // disputer 0's proof heads at block 2; timeout blames height 3,
            // the writer after block 2 as the auditor holding it computes
            await h.tamper.plantFreshTimeoutForParticipant(0, nextWriter);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            expect(Number(dispute.input.timeout.blockHeight)).to.equal(3);
            // a calldata-committed head counts as final, so constructDispute
            // has no auditing data to post
            expect(dispute.postedAuditingData).to.equal(false);

            const prevBlock = Block.fromSignedBlock(
                Codec.decode(block2!.encodedSignedBlock, Type.SignedBlock)
            );
            const timedOut = h.peers.find(
                (p) => p.address === dispute.input.timeout.participant
            )!;
            const wrongSigner = h.peers.find(
                (p) => p.address !== dispute.input.timeout.participant
            )!;

            // no signature -> previous clock is the calldata timestamp -> early
            const noSig = await h.dispute.auditDispute(1, dispute);
            expect(noSig.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.TimeoutTooEarly
            );

            // the timed-out participant's own signature forfeits the extra time
            dispute.input.timeout.participantSignatureOnPreviousBlock =
                (await prevBlock.sign(timedOut.signer)) as string;
            const validSig = await h.dispute.auditDispute(1, dispute);
            expect(validSig.outcome).to.equal("returned");
            expect(validSig.storedProof?.disputeFraudProofType).to.not.equal(
                DisputeFraudProofType.TimeoutTooEarly
            );

            // a wrong signer's signature does not forfeit -> still early
            dispute.input.timeout.participantSignatureOnPreviousBlock =
                (await prevBlock.sign(wrongSigner.signer)) as string;
            const invalidSig = await h.dispute.auditDispute(1, dispute);
            expect(invalidSig.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.TimeoutTooEarly
            );
        });

        // Disposition: unreachable, kept skipped. Predecessor invariants: the
        // N/N threshold check reads the block at timeout.blockHeight, which the
        // earlier isLinked check pins to stateProof head + 1 ("dispute.input.
        // timeout.blockHeight += 1 -> false + TimeoutNotLinkedToLatestState").
        // didEveryoneSign needs every participant of that block, so a
        // participant disputer signed above its own snapshot height and the
        // earlier DisputeNotLatestState fires first ("stateProof truncated
        // below the disputer's latest signed block -> false +
        // DisputeNotLatestState carrying that block"). A disputer outside the
        // block's participant set cannot upload at all: uploadDispute rejects
        // it ("E2E: dispute validation / uploadRevert / channelId" and
        // "E2E: dispute validation / uploadRevert / disputer").
        it.skip("block at timeout.blockHeight signed by every participant -> false + TimeoutThreshold", function () {});

        it("timeout.blockHeight = a block whose calldata is on-chain, isForced true -> false + TimeoutCalldataPosted", async function () {
            const h = TestSession.getHarness();
            const { run, disputerAddress } =
                await auditTimeoutOfCalldataPostedBlock(h, { blocksBefore: 2 });
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.TimeoutCalldataPosted
            );
            expect(run.storedProof?.proofParticipant).to.equal(disputerAddress);
        });

        it("timeout.blockHeight = an honest first block whose calldata is on-chain -> false + TimeoutCalldataPosted", async function () {
            const h = TestSession.getHarness();
            const { run, postedBlock, disputerAddress } =
                await auditTimeoutOfCalldataPostedBlock(h, { blocksBefore: 0 });
            // premise: the posted block is the fork's first block
            expect(
                Number(postedBlock.transaction.header.transactionCnt)
            ).to.equal(0);
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.TimeoutCalldataPosted
            );
            expect(run.storedProof?.proofParticipant).to.equal(disputerAddress);
        });

        it("timeout.blockHeight = an honest block carrying an inbound top-up whose calldata is on-chain -> false + TimeoutCalldataPosted", async function () {
            const h = TestSession.getHarness();
            const { run, postedBlock, disputerAddress } =
                await auditTimeoutOfCalldataPostedBlock(h, {
                    blocksBefore: 2,
                    beforeCalldataBlock: async () => {
                        await h.join.forceInboundJoinWait({
                            participant: h.getPeer(0).address
                        });
                    }
                });
            // premise: the posted block consumes the inbound top-up
            expect(postedBlock.messageBlocks.length).to.be.greaterThan(0);
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.TimeoutCalldataPosted
            );
            expect(run.storedProof?.proofParticipant).to.equal(disputerAddress);
        });

        it("stale local previousBlockCalldata -> validateTimeoutCalldataPostedProof false, audit continues without TimeoutCalldataPosted", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.timeoutSetup(4, 0, {
                timeConfig: { evidenceTime: 8 }
            });
            await h.transition.advanceState({ count: 2 });
            const calldataAuthor = await h.query.getNextPeerToWrite();
            await h
                .control(h.getPeer(3))
                .stub.stubRejectIngestedConfirmations()
                .request();
            await Promise.all(
                [0, 1, 2, 3].map((i) => h.rpcStub.suppressTimeoutCheck(i))
            );
            await h.network.blacklistAndDisconnectPeer(3);
            await h.transition.advanceState({
                count: 1,
                waitForPeers: [0, 1, 2],
                waitForFinalization: false
            });
            await h.event.waitForPeers("onBlockCalldataPosted", [0, 1, 2], 1, {
                mode: "atLeast"
            });
            const forkId = h.activeForkId!;
            for (const i of [0, 1, 2, 3]) {
                await h.rpcStub.holdReductionRace(i);
            }

            const block1 = await h
                .control(h.getPeer(1))
                .query.getBlockByHeight(forkId, 1)
                .request();
            const wait = timeoutWaitTime(
                resolveTestTimeConfig({ evidenceTime: 8 }),
                2
            );
            await h.event.waitUntilTimestamp(block1!.timestamp + wait + 1);
            await h.control(h.getPeer(2)).dispute.setForceExit(true).request();
            await h.tamper.postTamperedDispute(2, () => {}, {
                markMalicious: false
            });

            await h.tamper.plantFreshTimeoutForParticipant(
                3,
                calldataAuthor.address
            );
            const { dispute } = await h.dispute.fetchConstructedDispute(3);
            await h
                .control(h.getPeer(3))
                .stub.restoreRejectIngestedConfirmations()
                .request();
            expect(Number(dispute.input.timeout.blockHeight)).to.equal(2);

            // stale previous-block calldata on the auditor: its proof claims
            // timestamp 1 while the chain commitment carries the real one ->
            // the preflight commitment compare rejects the proof
            await h.control(h.getPeer(1)).stub.stubCalldataPosting().request();
            await h
                .control(h.getPeer(1))
                .validation.stageBlockCalldata(block1!.encodedSignedBlock, 1)
                .request();
            // only the block author may post its calldata on-chain
            const block1Author = h.peers.find(
                (p) => p.address === block1!.author
            )!;
            await h.transition.postBlockCalldataOnChainWait(
                block1Author,
                block1!.encodedSignedBlock
            );

            const run = await h.dispute.auditDispute(1, dispute);
            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.storedProof).to.equal(undefined);
        });

        it("timeout dispute audited before the window reaches the local chain view -> throw", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            for (const peer of h.peers) {
                await h.rpcStub.suppressTimeoutCheck(peer.index);
            }
            // a planted, untampered timeout passes the linkage and next-writer
            // checks, so the audit reaches getDisputeWindowCreationTimestamp.
            // throwing is correct: the only caller applies the commit to the
            // local diamond first (EventHandler.onDisputeCommitted), so a zero
            // window means local dispute state is corrupt, not a peer race
            await h.tamper.plantFreshTimeoutForNextWriter(0);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);

            const run = await h.dispute.auditDispute(1, dispute);
            expect(run.outcome).to.equal("threw");
            expect(run.outcome === "threw" ? run.threwMessage : "").to.contain(
                "Timeout timestamp not found"
            );
        });
    });

    // forged latest state hash + the auditor's lost snapshot: the chain
    // walk has no evidence, so only the checks that need no state run
    describe("proof not judged", function () {
        it("stateProof truncated below the disputer's latest signed block, and the proof is not judged -> false + DisputeNotLatestState carrying that block", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 5);
            const forkId = h.activeForkId!;
            await h.tamper.stubConstructDispute(
                0,
                async (dispute, sm) => {
                    await sm.p2pManager.localRpc.dispute.truncateStateProofToHeight(
                        dispute,
                        2
                    );
                },
                { autoRestore: true }
            );
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            await makeProofUnjudgeable(h, 1, dispute);
            const disputer = h.getPeer(0).address;
            const seen = await h.execOnHost(
                h.getPeer(1),
                async (sm, args) => {
                    const result =
                        sm.agreementManager.getLatestSignedBlockByParticipant(
                            args.forkId,
                            args.disputer
                        );
                    return { height: result ? result.block.height : -1 };
                },
                { forkId, disputer }
            );
            expect(seen.height).to.be.greaterThan(2);

            const run = await h.dispute.auditDispute(1, dispute);

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.disputeFraudProofCount).to.equal(1);
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeNotLatestState
            );
            const evidence = Codec.decode(
                run.storedProof!.encodedProof,
                DisputeFraudProofType.DisputeNotLatestState
            );
            const newerBlock = Codec.decode(evidence.encodedBlock, Type.Block);
            expect(
                Number(newerBlock.transaction.header.transactionCnt)
            ).to.equal(seen.height);
        });

        it("dispute.input.timeout.blockHeight += 1, and the proof is not judged -> false + TimeoutNotLinkedToLatestState", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            for (const peer of h.peers)
                await h.rpcStub.suppressTimeoutCheck(peer.index);
            await h.tamper.plantFreshTimeoutForNextWriter(0);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            await makeProofUnjudgeable(h, 1, dispute);

            dispute.input.timeout.blockHeight =
                Number(dispute.input.timeout.blockHeight) + 1;

            const run = await h.dispute.auditDispute(1, dispute);

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.disputeFraudProofCount).to.equal(1);
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.TimeoutNotLinkedToLatestState
            );
        });

        it("dispute.input.timeout.blockHeight += 1 over a tail above the auditor's final point whose replay base state the auditor does not hold -> the tail is not judged: false + TimeoutNotLinkedToLatestState", async function () {
            const h = TestSession.getHarness();
            // the writer's block lacks one signature at the writer and at
            // the third peer: both keep their final point below it
            const { writer, silenced, height } =
                await stageMissingParticipantSignature(h);
            const auditor = h.peers.find(
                (peer) =>
                    peer.index !== writer.index && peer.index !== silenced.index
            )!;
            await h.tamper.plantFreshTimeoutForNextWriter(writer.index);
            const { dispute } = await h.dispute.fetchConstructedDispute(
                writer.index
            );
            // premise: the tail above the auditor's final point is replayed
            const tail =
                dispute.input.stateProof.milestones.at(-1)!.blockConfirmations;
            expect(Block.fromBlockConfirmation(tail.at(-1)!).height).to.equal(
                height
            );
            expect(await localFinalizedHeight(h, auditor.index)).to.equal(
                Block.fromBlockConfirmation(tail[0]).height
            );
            await makeReplayBaseUnheld(h, auditor.index, dispute);
            dispute.input.timeout.blockHeight =
                Number(dispute.input.timeout.blockHeight) + 1;

            const run = await h.dispute.auditDispute(auditor.index, dispute);

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.disputeFraudProofCount).to.equal(1);
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.TimeoutNotLinkedToLatestState
            );
        });

        it("control: a linked timeout above the auditor's final state, before its window reaches the chain, and the proof is not judged -> no timeout check that needs a state or the window runs: no throw, true, no proof", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            for (const peer of h.peers)
                await h.rpcStub.suppressTimeoutCheck(peer.index);
            await h.tamper.plantFreshTimeoutForNextWriter(0);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            await makeProofUnjudgeable(h, 1, dispute);
            expect(
                (await localFinalizedHeight(h, 1)) ?? -1,
                "the auditor's final state is below the timeout height"
            ).to.be.lessThan(Number(dispute.input.timeout.blockHeight));

            const run = await h.dispute.auditDispute(1, dispute);

            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.storedProof).to.equal(undefined);
            expect(run.disputeFraudProofCount).to.equal(0);
        });

        it("a departed participant's linked timeout at a height the auditor's final state reaches, and the proof is not judged -> false + TimeoutSupersededByFinalState, which the chain accepts", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetup({
                peerCount: 4,
                transitionCount: 2
            });
            const forkId = h.activeForkId!;
            for (const peer of h.peers)
                await h.rpcStub.suppressTimeoutCheck(peer.index);
            const alice = await h.query.getNextPeerToWrite();
            // her exit post never lands: she stays chain-eligible
            await h.rpcStub.holdSnapshotPostSend(alice.index);
            await h.dispute.suppressDisputeInitiation([alice.index]);
            const remaining = h.peers
                .map((peer) => peer.index)
                .filter((index) => index !== alice.index);
            await h.transition.participantLeaveStateTransition({
                leaverIndex: alice.index,
                waitForPeers: remaining
            });
            const leaveHeight = (await h
                .control(alice)
                .query.getLatestBlockHeight(forkId)
                .request())!;
            // her leave block is final in her view: her dispute omits its data
            await waitFor(
                async () =>
                    ((await localFinalizedHeight(h, alice.index)) ?? -1) >=
                    leaveHeight,
                h.event.protocolEventTimeoutMs()
            );
            await h.network.blacklistAndDisconnectPeer(alice.index);
            // the others finalize past her last block without her
            await h.transition.advanceState({
                count: 2,
                waitForPeers: remaining,
                waitForFinalization: true
            });
            const auditorIndex = remaining[0]!;
            expect(
                (await localFinalizedHeight(h, auditorIndex)) ?? -1
            ).to.be.at.least(leaveHeight + 1);
            await h.control(alice).dispute.setForceExit(true).request();
            const { dispute } = await h.dispute.fetchConstructedDispute(
                alice.index
            );
            dispute.input.timeout.participant = h.getPeer(
                remaining[1]!
            ).address;
            dispute.input.timeout.blockHeight = leaveHeight + 1;
            await makeProofUnjudgeable(h, auditorIndex, dispute);

            const run = await h.dispute.auditDispute(auditorIndex, dispute);

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.disputeFraudProofCount).to.equal(1);
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.TimeoutSupersededByFinalState
            );
            const proof = Codec.decode(
                run.storedProof!.encodedProof,
                DisputeFraudProofType.TimeoutSupersededByFinalState
            );
            expect(
                await h.channelManager.isTimeoutSupersededByFinalState.staticCall(
                    dispute,
                    proof
                )
            ).to.equal(true);
        });
    });

    describe("race", function () {
        it("a replay holds the state mutex with the predecessor state installed while the timeout audit peeks the next writer -> the audit settles under the hold and judges the disputed state, true, no TimeoutParticipantNotNext", async function () {
            const h = TestSession.getHarness();
            const { dispute } = await postTimelyNextWriterTimeout(h);
            const replay = await holdReplayOnPredecessorState(h, 1, dispute);
            try {
                const run = await h.dispute.auditDispute(1, dispute);

                expect(run.storedProof?.disputeFraudProofType).to.equal(
                    undefined
                );
                expect(run).to.include({ outcome: "returned", isValid: true });
                expect(run.disputeFraudProofCount).to.equal(0);
                expect(await replay.stillHeld()).to.equal(true);
                const held = await replay.state();
                // premise: the installed state names another next writer
                expect(held.nextToWrite).to.not.equal(
                    dispute.input.timeout.participant
                );
                // the peek never wrote the shared state machine
                expect(held.overwrittenWrites).to.equal(0);
            } finally {
                await replay.release();
            }
        });

        it("fork advances while the audit is parked at getOnChainSlashedParticipants -> false + DisputeNotLatestState", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const forkId = h.activeForkId!;
            await h.control(h.getPeer(0)).dispute.setForceExit(true).request();
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(0);
            const snapshotHeight = Number(
                auditingData.latestStateSnapshot.blockHeight
            );

            await h
                .control(h.getPeer(1))
                .stub.stubHoldOnChainSlashesQuery()
                .request();
            const auditPromise = h.dispute.auditDispute(1, dispute);
            await h
                .control(h.getPeer(1))
                .stub.waitForHeldOnChainSlashesQuery()
                .request({ timeoutMs: h.event.protocolEventTimeoutMs() });

            // real state moves while the audit is parked mid-flight
            await h.transition.advanceState({ count: 2 });
            const disputer = h.getPeer(0).address;
            const seen = await h.execOnHost(
                h.getPeer(1),
                async (sm, args) => {
                    const result =
                        sm.agreementManager.getLatestSignedBlockByParticipant(
                            args.forkId,
                            args.disputer
                        );
                    return { height: result ? result.block.height : -1 };
                },
                { forkId, disputer }
            );
            expect(seen.height).to.be.greaterThan(snapshotHeight);

            await h
                .control(h.getPeer(1))
                .stub.restoreOnChainSlashesQuery()
                .request();
            const run = await auditPromise;

            // the disputer signed above its own dispute snapshot while the
            // audit was parked, so the dispute is no longer the latest state
            // and the evidence (its own newer signed block) is genuine
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeNotLatestState
            );
            const evidence = Codec.decode(
                run.storedProof!.encodedProof,
                DisputeFraudProofType.DisputeNotLatestState
            );
            const newerBlock = Codec.decode(evidence.encodedBlock, Type.Block);
            expect(
                Number(newerBlock.transaction.header.transactionCnt)
            ).to.equal(seen.height);
        });
    });
});
