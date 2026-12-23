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
    postTimelyNextWriterTimeout,
    stageBlindPendingAuditor
} from "@test/fixtures/DisputeAuditStaging";
import {
    captureEarlierView,
    stubEarlierViewDispute
} from "@test/fixtures/EarlierViewStaging";
import {
    auditWithoutPostedData,
    installSuccessorBeforeItsReduction
} from "@test/fixtures/FailedAuditStaging";
import { stageUninstalledFinalReducedFork } from "@test/fixtures/ProofOwnerStaging";
import { expectSlashedSignerRefused } from "@test/fixtures/SlashedSignerRefusal";
import {
    MathTestSession as TestSession,
    resolveTestTimeConfig
} from "@test/harness";
import { DisputeTampering } from "@test/harness/actions/DisputeTamperingActions";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ZeroHash } from "ethers";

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
            expect(run.storedProof?.proofSlashes).to.deep.equal([
                h.getPeer(0).address
            ]);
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
            // genesis-linked run from block 0, so its last block is eligible;
            // the implicitly final genesis lets it omit auditing data
            await h.scenario.preDisputeSetupDisconnectedPeer();
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(3);
            expect(dispute.postedAuditingData).to.equal(false);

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
            // genesis-linked run from block 0, so its last block is eligible;
            // the implicitly final genesis lets it omit auditing data
            await h.scenario.preDisputeSetupDisconnectedPeer();
            const { dispute, auditingData } =
                await h.dispute.fetchConstructedDispute(3);
            expect(dispute.postedAuditingData).to.equal(false);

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
            await h.lifecycle.start(3, 2);
            const forkId = h.activeForkId!;

            // the disputer's view at block 2, captured before finality moves
            // past it (same recipe as the notLatestState e2e)
            const earlierView = await captureEarlierView(h, 0, 2);
            await h.transition.advanceState({ count: 3 });
            await stubEarlierViewDispute(h, 0, earlierView, {
                autoRestore: true
            });
            const { dispute } = await h.dispute.fetchConstructedDispute(0);

            // sanity: the auditor knows a newer block signed by the disputer
            const disputer = h.getPeer(0).address;
            const latestSigned = await h
                .control(h.getPeer(1))
                .query.getLatestSignedBlockByParticipant(forkId, disputer)
                .request();
            const seen = { height: latestSigned ? latestSigned.height : -1 };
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
            const latestSigned = await h
                .control(h.getPeer(1))
                .query.getLatestSignedBlockByParticipant(forkId, disputer)
                .request();
            const seen = { height: latestSigned ? latestSigned.height : -1 };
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
            expect(run.storedProof?.proofSlashes).to.deep.equal([
                h.getPeer(0).address
            ]);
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
            expect(run.storedProof?.proofSlashes).to.deep.equal([
                h.getPeer(0).address
            ]);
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

        it("a genesis proof (block zero alone) -> stored genesis snapshot + forkId == snapshotDataHash, true", async function () {
            const h = TestSession.getHarness();
            // no produced block: the proof is never empty, it holds block zero
            await h.lifecycle.start(3, 0);
            const forkId = h.activeForkId!;
            await h.control(h.getPeer(0)).dispute.setForceExit(true).request();
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            const [genesisRun] = dispute.input.stateProof.milestones;
            expect(dispute.input.stateProof.milestones.length).to.equal(1);
            expect(genesisRun.blockConfirmations.length).to.equal(1);
            expect(
                Block.fromBlockConfirmation(genesisRun.blockConfirmations[0])
                    .isGenesis
            ).to.equal(true);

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
            // builds on genesis from block 0; genesis is implicitly final, so
            // peer 2's missing signature does not make auditing data required
            expect(dispute.input.stateProof.milestones.length).to.equal(1);
            const firstBlock = Codec.decode(
                dispute.input.stateProof.milestones[0].blockConfirmations[0]
                    .signedBlock.encodedBlock,
                Type.Block
            );
            expect(
                Number(firstBlock.transaction.header.transactionCnt)
            ).to.equal(0);
            expect(dispute.postedAuditingData).to.equal(false);

            const run = await h.dispute.auditDispute(0, dispute, auditingData);
            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.disputeFraudProofCount).to.equal(0);
        });

        it("dispute.input.forkId and block zero's fork = random on a genesis proof -> no stored genesis, the audit throws", async function () {
            const h = TestSession.getHarness();
            // block zero alone -> genesis snapshot branch
            await h.lifecycle.start(3, 0);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            const [genesisRun] = dispute.input.stateProof.milestones;
            expect(dispute.input.stateProof.milestones.length).to.equal(1);
            expect(genesisRun.blockConfirmations.length).to.equal(1);
            expect(
                Block.fromBlockConfirmation(genesisRun.blockConfirmations[0])
                    .isGenesis
            ).to.equal(true);
            dispute.input.requireExistingDisputeWindow = false;
            // no reason stated -> the audited path ends in InvalidDisputeReason
            const audited = await h.dispute.auditDispute(1, dispute);
            expect(audited).to.include({ outcome: "returned", isValid: false });
            expect(audited.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.InvalidDisputeReason
            );

            // an unknown fork keeps passing the channel-scoped inbound check
            // but has no stored genesis: the proof evidence cannot be read,
            // and missing data is fatal instead of a skipped audit. Block
            // zero names the same fork, so the header check passes; it has
            // no signature to redo.
            const unknownForkId = randomHash();
            dispute.input.forkId = unknownForkId;
            const blockZero =
                dispute.input.stateProof.milestones[0].blockConfirmations[0];
            blockZero.signedBlock.encodedBlock = Codec.encode(
                blockStructWithTransactionHeader(
                    Codec.decode(
                        blockZero.signedBlock.encodedBlock,
                        Type.Block
                    ),
                    { forkId: unknownForkId }
                ),
                Type.Block
            );
            const unknownFork = await h.dispute.auditDispute(1, dispute);
            expect(unknownFork.outcome).to.equal("threw");
            expect(
                unknownFork.outcome === "threw" ? unknownFork.threwMessage : ""
            ).to.contain("Fork not found");
            expect(unknownFork.disputeFraudProofCount).to.equal(1); // from the audit above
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
            await expectSlashedSignerRefused(h);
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
            await h.lifecycle.start(3, 2);
            const earlierView = await captureEarlierView(h, 0, 2);
            await h.transition.advanceState({ count: 3 });
            await stubEarlierViewDispute(h, 0, earlierView, {
                autoRestore: true
            });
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
            // a window opened after the full wait: only the accused is wrong
            const { dispute } = await postTimelyNextWriterTimeout(h);

            const next = dispute.input.timeout.participant;
            const wrong = h.peers.find((p) => p.address !== next)!.address;
            dispute.input.timeout.participant = wrong;

            const run = await h.dispute.auditDispute(1, dispute);
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.TimeoutParticipantNotNext
            );
        });

        it("window creation timestamp > previous block timestamp + timeoutWaitTime -> timeout checks pass, true", async function () {
            const h = TestSession.getHarness();
            const posted = await postTimelyNextWriterTimeout(h);
            // premise: the window was created after the writer's full wait
            expect(posted.windowTs).to.be.greaterThan(posted.deadline);

            const run = await h.dispute.auditDispute(1, posted.dispute);
            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.disputeFraudProofCount).to.equal(0);
        });

        it("a timely timeout -> the window's creation time is read from the chain, not the local diamond, and the timeout checks pass, true", async function () {
            const h = TestSession.getHarness();
            const posted = await postTimelyNextWriterTimeout(h);
            const reads = await h.chainReads.observe(
                1,
                "getDisputeWindowCreationTimestamp"
            );

            const run = await h.dispute.auditDispute(1, posted.dispute);

            const { local, chain } = await reads.observation();
            await reads.restore();
            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.disputeFraudProofCount).to.equal(0);
            expect(local.reads).to.equal(0);
            expect(chain.reads).to.be.greaterThan(0);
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

        it("the chain holds a counted post of the previous block this node cannot recover -> false + TimeoutTooEarly from the block's signed timestamp", async function () {
            const h = TestSession.getHarness();
            const {
                observer: auditor,
                author: timedOut,
                parentAuthor,
                postParent
            } = await h.scenario.unpostedParentUnsignedByNextWriter({
                timeConfig: {
                    p2pTime: 2,
                    agreementTime: 8,
                    chainFallbackTime: 10,
                    evidenceTime: 20
                }
            });
            for (const { index } of h.peers) {
                await h.rpcStub.holdReductionRace(index);
                await h.rpcStub.suppressDisputeKill(index);
                await h.rpcStub.suppressTimeoutCheck(index);
            }
            const hiddenLogs = await h.rpcStub.hideChainLogs(auditor.index);
            await postParent();
            await h.tamper.plantFreshTimeoutForParticipant(
                parentAuthor.index,
                timedOut.address
            );
            const { dispute } = await h.tamper.postTamperedDispute(
                parentAuthor.index,
                () => {}
            );

            const run = await h.dispute.auditDispute(auditor.index, dispute);
            await hiddenLogs.restore();
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.TimeoutTooEarly
            );
            // the proof shows no post: the deadline ran from the signed timestamp
            expect(
                Number(
                    Codec.decode(
                        run.storedProof!.encodedProof,
                        DisputeFraudProofType.TimeoutTooEarly
                    ).previousBlockOnChainTimestamp
                )
            ).to.equal(0);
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
        // boundary stay pinned (the chain's own edge in TimeoutDeadline.t.sol): "window creation timestamp < previous block
        // timestamp + timeoutWaitTime -> false + TimeoutTooEarly", "window
        // creation timestamp > previous block timestamp + timeoutWaitTime ->
        // timeout checks pass, true", and the three-way forfeit test below,
        // which moves previousTimestamp across the same comparison.
        it.skip("window creation timestamp == previous block timestamp + timeoutWaitTime -> false + TimeoutTooEarly", function () {});

        it("timeout.participantSignatureOnPreviousBlock: 0x / timed-out signer / other signer -> TimeoutTooEarly, none, TimeoutTooEarly", async function () {
            const h = TestSession.getHarness();
            // agreementTime 10 widens the authored->calldata gap so the window
            // deterministically lands between the two forfeit clocks
            await h.lifecycle.timeoutSetup(4, 0, {
                timeConfig: { agreementTime: 10, evidenceTime: 8 }
            });
            await h.transition.advanceState({ count: 2 });
            // height 3: peer 3 cannot confirm -> the author posts calldata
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

            const block3 = await h
                .control(h.getPeer(1))
                .query.getBlockByHeight(forkId, 3)
                .request();
            expect(block3!.onChainTimestamp).to.not.equal(null);
            const tAuth = block3!.timestamp;
            const tCal = block3!.onChainTimestamp!;
            const wait = timeoutWaitTime(
                resolveTestTimeConfig({ agreementTime: 10, evidenceTime: 8 }),
                4
            );

            // Capture the writer from block 3 before opening the window:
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

            // disputer 0's proof heads at block 3; timeout blames height 4,
            // the writer after block 3 as the auditor holding it computes
            await h.tamper.plantFreshTimeoutForParticipant(0, nextWriter);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            expect(Number(dispute.input.timeout.blockHeight)).to.equal(4);
            // a calldata-committed head counts as final, so constructDispute
            // has no auditing data to post
            expect(dispute.postedAuditingData).to.equal(false);

            const prevBlock = Block.fromSignedBlock(
                Codec.decode(block3!.encodedSignedBlock, Type.SignedBlock)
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

            // the upload verifies the status of the named author: its post
            // counts when it was on chain then, a later one does not
            dispute.input.timeout.participantSignatureOnPreviousBlock = "0x";
            dispute.input.timeout.previousBlockProducer = prevBlock.author;
            dispute.input.timeout.previousBlockProducerPostedCalldata = true;
            const postedAtUpload = await h.dispute.auditDispute(1, dispute);
            expect(postedAtUpload.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.TimeoutTooEarly
            );
            dispute.input.timeout.previousBlockProducerPostedCalldata = false;
            const postedLater = await h.dispute.auditDispute(1, dispute);
            expect(postedLater.outcome).to.equal("returned");
            expect(postedLater.storedProof?.disputeFraudProofType).to.not.equal(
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
            expect(run.storedProof?.proofSlashes).to.deep.equal([
                disputerAddress
            ]);
        });

        it("timeout.blockHeight = an honest first block whose calldata is on-chain -> false + TimeoutCalldataPosted", async function () {
            const h = TestSession.getHarness();
            const { run, postedBlock, disputerAddress } =
                await auditTimeoutOfCalldataPostedBlock(h, { blocksBefore: 0 });
            // premise: the posted block is the fork's first produced block,
            // block one after the genesis block zero
            expect(
                Number(postedBlock.transaction.header.transactionCnt)
            ).to.equal(1);
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.TimeoutCalldataPosted
            );
            expect(run.storedProof?.proofSlashes).to.deep.equal([
                disputerAddress
            ]);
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
            expect(run.storedProof?.proofSlashes).to.deep.equal([
                disputerAddress
            ]);
        });

        it("timeout that verified no post of the preceding block -> a later post is not counted: a timely posting still refutes the timeout (TimeoutCalldataPosted, disputer slashed)", async function () {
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

            // block 2 heads the disputer's proof; block 3 went to calldata.
            // Read it from the disputer: the calldata-committed block 3 is
            // final on the others, which prune the block below it.
            const block2 = await h
                .control(h.getPeer(3))
                .query.getBlockByHeight(forkId, 2)
                .request();
            const wait = timeoutWaitTime(
                resolveTestTimeConfig({ evidenceTime: 8 }),
                3
            );
            await h.event.waitUntilTimestamp(block2!.timestamp + wait + 1);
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
            expect(Number(dispute.input.timeout.blockHeight)).to.equal(3);

            // only the block author may post its calldata on-chain
            const block2Author = h.peers.find(
                (p) => p.address === block2!.author
            )!;
            await h.transition.postBlockCalldataOnChainWait(
                block2Author,
                block2!.encodedSignedBlock
            );

            const run = await h.dispute.auditDispute(1, dispute);
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.TimeoutCalldataPosted
            );
            expect(run.storedProof?.proofSlashes).to.deep.equal([
                h.getPeer(3).address
            ]);
            // the proof shows no post: the deadline ran from the signed timestamp
            expect(
                Number(
                    Codec.decode(
                        run.storedProof!.encodedProof,
                        DisputeFraudProofType.TimeoutCalldataPosted
                    ).previousBlockOnChainTimestamp
                )
            ).to.equal(0);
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

    describe("race", function () {
        it("a replay holds the state mutex with the predecessor state installed while the timeout audit peeks the next writer -> the audit settles under the hold and judges the disputed state, true, no TimeoutParticipantNotNext", async function () {
            const h = TestSession.getHarness();
            const { dispute, predecessorState } =
                await postTimelyNextWriterTimeout(h);
            const replay = await holdReplayOnPredecessorState(
                h,
                1,
                dispute,
                predecessorState
            );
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
            const latestSigned = await h
                .control(h.getPeer(1))
                .query.getLatestSignedBlockByParticipant(forkId, disputer)
                .request();
            const seen = { height: latestSigned ? latestSigned.height : -1 };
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

    // a failed audit is ignored only when both hold: the chain holds the
    // fork's reduction final, and this node installed the successor
    describe("failed audit of a reduced fork", function () {
        const MISSING_DATA = "auditing data missing";

        it("the reduction is final on chain and the successor is not installed yet -> the failure throws; once the successor is installed -> the same failure is ignored, no counter", async function () {
            const h = TestSession.getHarness();
            const { forkId, release, installedWait } =
                await stageUninstalledFinalReducedFork(h);
            let run;
            try {
                run = await auditWithoutPostedData(h, 0, forkId);
            } finally {
                await release();
            }
            expect(run).to.include({
                outcome: "threw",
                disputeFraudProofCount: 0
            });
            expect(run.outcome === "threw" ? run.threwMessage : "").to.contain(
                MISSING_DATA
            );

            await installedWait();
            await waitFor(
                async () =>
                    (await h
                        .control(h.getPeer(0))
                        .query.getForkId()
                        .request()) !== forkId,
                h.event.protocolEventTimeoutMs()
            );
            expect(await auditWithoutPostedData(h, 0, forkId)).to.include({
                outcome: "obsolete",
                disputeFraudProofCount: 0
            });
        });

        it("the successor is installed and the reduction is not on chain yet -> the failure throws; once the reduction is final on chain -> the same failure is ignored, no counter", async function () {
            const h = TestSession.getHarness();
            const { forkId, commitReduction } =
                await installSuccessorBeforeItsReduction(h);
            const run = await auditWithoutPostedData(h, 0, forkId);
            expect(run).to.include({
                outcome: "threw",
                disputeFraudProofCount: 0
            });
            expect(run.outcome === "threw" ? run.threwMessage : "").to.contain(
                MISSING_DATA
            );

            await commitReduction();
            expect(await auditWithoutPostedData(h, 0, forkId)).to.include({
                outcome: "obsolete",
                disputeFraudProofCount: 0
            });
        });

        it("a dispute of a fork this node never held -> the failure throws, no counter", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const { dispute } = await h.dispute.fetchConstructedDispute(0);
            // the chain holds no window of it, as of a fork long settled
            dispute.input.forkId = randomHash();
            const reads = await h.chainReads.observe(
                1,
                "isDisputeInboundHashValid"
            );
            await h.chainReads.failNextChainRead(
                1,
                "isDisputeInboundHashValid",
                "revert"
            );

            const run = await h.dispute.auditDispute(1, dispute);

            expect(run).to.include({
                outcome: "threw",
                disputeFraudProofCount: 0
            });
            expect((await reads.observation()).chain.failures).to.have.length(
                1
            );
        });
    });
});
