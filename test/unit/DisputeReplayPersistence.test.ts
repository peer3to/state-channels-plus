import Block from "@/models/Block";
import StateSnapshot from "@/models/StateSnapshot";
import { Status } from "@/types";
import { DisputeFraudProofType } from "@/types/sol-enums";
import type { Hash } from "@/types/types";
import { Codec, hash, Type } from "@/utils";
import { BLOCK_REPLAY_FAULT_MESSAGE } from "@test/fixtures/customRpc/harnessControl/services/stub/StubService";
import {
    activeView,
    blockConfirmationAt,
    holdsAuditedSnapshot,
    holdsAuditedState,
    holdsState,
    replaceStateProof,
    snapshotAt,
    stageAuditedHeadAboveView,
    stageBlindPendingBelowRealAnchor,
    stageForgedSupportBelowHonestTail,
    stageFrozenViewBehindDisputeTail,
    stageLaggingParticipantBehindTail,
    stagePendingAuditorBehindJoin,
    stageSideBlockBelowAuditorHead,
    stageSideReplayBelowHonestTail
} from "@test/fixtures/DisputeAuditStaging";
import {
    stageHeadKeptOnlyAsAuditResult,
    stageLaggingAuditorWindow
} from "@test/fixtures/MilestoneProofStartStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

// A dispute replay stores no block, snapshot or state it replays: its latest
// point is that dispute's audit result, for reduction. The auditor's own view
// does not move.
describe("Unit: DisputeValidationService replay persistence", function () {
    describe("replayed tail", function () {
        it("U40: a participant auditor that missed the unfinalized tail replays it from its finalized state -> true; no replayed block or state is stored, the latest state is the audit result", async function () {
            const h = TestSession.getHarness();
            const staged = await stageFrozenViewBehindDisputeTail(h);
            const tail =
                staged.dispute.input.stateProof.milestones.at(
                    -1
                )!.blockConfirmations;
            const head = Block.fromBlockConfirmation(tail.at(-1)!);
            expect(head.height).to.be.greaterThan(staged.frozenHeight);
            const latest = await snapshotAt(
                h,
                staged.disputerIndex,
                head.height
            );
            expect(await holdsState(h, staged.frozenIndex, latest)).to.equal(
                false
            );

            const run = await h.dispute.auditDispute(
                staged.frozenIndex,
                staged.dispute,
                staged.auditingData
            );

            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.disputeFraudProofCount).to.equal(0);
            const stored = await h
                .control(h.getPeer(staged.frozenIndex))
                .query.getBlockByHash(head.hash)
                .request();
            expect(stored, "the replayed head is not stored").to.be.null;
            expect(await holdsState(h, staged.frozenIndex, latest)).to.equal(
                false
            );
            expect(
                await holdsAuditedState(h, staged.frozenIndex, latest)
            ).to.equal(true);
        });

        it("U40: a pending-participant auditor that missed the unfinalized tail replays it from its finalized state -> true; no replayed block, snapshot or state is stored, the latest snapshot and state are the audit result", async function () {
            const h = TestSession.getHarness();
            const staged = await stagePendingAuditorBehindJoin(h, {
                consumeJoin: true
            });
            const head = Block.fromBlockConfirmation(
                staged.dispute.input.stateProof.milestones
                    .at(-1)!
                    .blockConfirmations.at(-1)!
            );
            const latest = await snapshotAt(h, 0, head.height);
            const pending = h.control(h.getPeer(staged.pendingIndex)).query;
            expect(
                await pending
                    .getStateSnapshotStructByHash(latest.hash as Hash)
                    .request()
            ).to.equal(null);
            expect(await pending.getStatus().request()).to.equal(
                Status.PENDING_PARTICIPANT
            );
            expect(await pending.getBlockByHash(head.hash).request()).to.be
                .null;
            expect(await holdsState(h, staged.pendingIndex, latest)).to.equal(
                false
            );

            const run = await h.dispute.auditDispute(
                staged.pendingIndex,
                staged.dispute,
                staged.auditingData
            );

            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(run.disputeFraudProofCount).to.equal(0);
            expect(
                await pending.getBlockByHash(head.hash).request(),
                "the replayed head is not stored"
            ).to.be.null;
            expect(
                await pending
                    .getStateSnapshotStructByHash(latest.hash as Hash)
                    .request(),
                "the latest snapshot is not stored"
            ).to.equal(null);
            expect(await holdsState(h, staged.pendingIndex, latest)).to.equal(
                false
            );
            expect(
                await holdsAuditedSnapshot(
                    h,
                    staged.pendingIndex,
                    String(latest.hash)
                )
            ).to.equal(true);
            expect(
                await holdsAuditedState(h, staged.pendingIndex, latest)
            ).to.equal(true);
        });

        it("U64: the replay reaches a state newer than the auditor's view -> the view stays where it was and no replayed block is stored", async function () {
            const h = TestSession.getHarness();
            const staged = await stageFrozenViewBehindDisputeTail(h);
            const frozen = h.getPeer(staged.frozenIndex);
            const before = await activeView(h, staged.frozenIndex);
            expect(before.nextBlockHeight).to.equal(staged.frozenHeight + 1);

            const run = await h.dispute.auditDispute(
                staged.frozenIndex,
                staged.dispute,
                staged.auditingData
            );

            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(await activeView(h, staged.frozenIndex)).to.deep.equal(
                before
            );
            const replayed = staged.dispute.input.stateProof.milestones
                .at(-1)!
                .blockConfirmations.map((confirmation) =>
                    Block.fromBlockConfirmation(confirmation)
                )
                .filter((block) => block.height > staged.frozenHeight);
            expect(replayed).to.have.length.greaterThan(0);
            for (const block of replayed)
                expect(
                    await h
                        .control(frozen)
                        .query.getBlockByHash(block.hash)
                        .request(),
                    `replayed block ${block.height} is not stored`
                ).to.be.null;
        });

        it("U119: after the replay the auditor's own dispute still ends at its view and the replayed latest state is the audit result, no replayed block is stored; a live peer's own dispute ends at its latest state", async function () {
            const h = TestSession.getHarness();
            const staged = await stageFrozenViewBehindDisputeTail(h);
            const replayRun = await h.dispute.auditDispute(
                staged.frozenIndex,
                staged.dispute,
                staged.auditingData
            );
            expect(replayRun).to.include({
                outcome: "returned",
                isValid: true
            });
            const head = Block.fromBlockConfirmation(
                staged.dispute.input.stateProof.milestones
                    .at(-1)!
                    .blockConfirmations.at(-1)!
            );
            const headSnapshot = await snapshotAt(
                h,
                staged.disputerIndex,
                head.height
            );

            const own = await h.dispute.fetchConstructedDispute(
                staged.frozenIndex
            );

            expect(own.dispute.input.latestStateSnapshotHash).to.equal(
                (await snapshotAt(h, staged.disputerIndex, staged.frozenHeight))
                    .hash
            );
            const ownHead = Block.fromBlockConfirmation(
                own.dispute.input.stateProof.milestones
                    .at(-1)!
                    .blockConfirmations.at(-1)!
            );
            expect(ownHead.height).to.equal(staged.frozenHeight);
            expect(
                await holdsAuditedState(h, staged.frozenIndex, headSnapshot)
            ).to.equal(true);
            expect(
                await h
                    .control(h.getPeer(staged.frozenIndex))
                    .query.getBlockByHash(head.hash)
                    .request(),
                "the replayed head is not stored"
            ).to.be.null;
            // live progress: the disputer's own dispute ends at its latest state
            expect(staged.dispute.input.latestStateSnapshotHash).to.equal(
                headSnapshot.hash
            );
        });

        it("U119 control: the same cut-off peer, reconnected, progresses live instead of replaying -> its own dispute ends at its latest active state, and it signs the new block", async function () {
            const h = TestSession.getHarness();
            const staged = await stageFrozenViewBehindDisputeTail(h);
            const frozen = h.getPeer(staged.frozenIndex);
            await h.network.reconnectPeers([staged.frozenIndex]);
            // it catches up by sync, and a synced block carries no signature
            // of its own; the block after that it receives and signs live
            await h.transition.advanceState({
                count: 1,
                waitForFinalization: false
            });
            await h.transition.advanceState({
                count: 1,
                waitForFinalization: true
            });
            const latest = (await h
                .control(h.getPeer(staged.disputerIndex))
                .query.getLatestBlockHeight(staged.forkId)
                .request())!;
            expect(
                await h
                    .control(frozen)
                    .query.getNextBlockHeight(staged.forkId)
                    .request(),
                "the reconnected peer's view reaches the head"
            ).to.equal(latest + 1);

            const own = await h.dispute.fetchConstructedDispute(
                staged.frozenIndex
            );

            expect(own.dispute.input.latestStateSnapshotHash).to.equal(
                (await snapshotAt(h, staged.disputerIndex, latest)).hash
            );
            const head = await h
                .control(frozen)
                .query.getBlockByHeight(staged.forkId, latest)
                .request();
            expect(
                head!.author === frozen.address ||
                    head!.confirmationSignerAddresses.includes(frozen.address),
                "live progress signs"
            ).to.equal(true);
        });
    });

    describe("failed replay", function () {
        it("U62: a tail block fails its replay -> it is not stored as replayed, and auditing again replays and rejects it again", async function () {
            const h = TestSession.getHarness();
            const staged = await stageFrozenViewBehindDisputeTail(h);
            const forged = await h.tamper.buildForgedSnapshot(
                staged.disputerIndex,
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
                })
            );
            const { dispute, auditingData } = staged;
            const tail =
                dispute.input.stateProof.milestones.at(-1)!.blockConfirmations;
            tail[tail.length - 1] = forged.forgedBlock.blockConfirmationStruct;
            auditingData.latestStateSnapshot = forged.forgedSnapshot.toStruct();
            dispute.input.latestStateSnapshotHash = forged.forgedSnapshot.hash;
            dispute.input.disputeAuditingDataHash = hash(
                Codec.encode(auditingData, Type.DisputeAuditingData)
            );
            const frozen = h.getPeer(staged.frozenIndex);

            const first = await h.dispute.auditDispute(
                staged.frozenIndex,
                dispute,
                auditingData
            );

            expect(first).to.include({ outcome: "returned", isValid: false });
            expect(first.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidBlockInStateProofApplyFraudProof
            );
            const evidence = Codec.decode(
                first.storedProof!.encodedProof,
                DisputeFraudProofType.DisputeInvalidBlockInStateProofApplyFraudProof
            );
            expect(Number(evidence.blockIndex)).to.equal(tail.length - 1);
            expect(
                await h
                    .control(frozen)
                    .query.getBlockByHash(forged.forgedBlock.hash)
                    .request(),
                "the failed block is not stored"
            ).to.be.null;
            expect(
                await h
                    .control(frozen)
                    .query.getStateSnapshotStructByHash(
                        forged.forgedSnapshot.hash
                    )
                    .request(),
                "the failed block's snapshot is not stored"
            ).to.be.null;

            const second = await h.dispute.auditDispute(
                staged.frozenIndex,
                dispute,
                auditingData
            );
            expect(second).to.include({ outcome: "returned", isValid: false });
            expect(second.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidBlockInStateProofApplyFraudProof
            );
            expect(second.disputeFraudProofCount).to.equal(1);
        });

        it("U63: the failing tail block also appears in an earlier milestone of the proof -> its replay still runs and fails at its last-milestone position, nothing of it is stored", async function () {
            const h = TestSession.getHarness();
            const staged = await stageFrozenViewBehindDisputeTail(h);
            const forged = await h.tamper.buildForgedSnapshot(
                staged.disputerIndex,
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
                })
            );
            const { dispute, auditingData } = staged;
            const milestones = dispute.input.stateProof.milestones;
            const tail = milestones.at(-1)!.blockConfirmations;
            tail[tail.length - 1] = forged.forgedBlock.blockConfirmationStruct;
            // the same run repeated as an earlier milestone
            milestones.splice(milestones.length - 1, 0, {
                blockConfirmations: [...tail]
            });
            auditingData.milestoneSnapshots.splice(
                auditingData.milestoneSnapshots.length - 1,
                0,
                auditingData.milestoneSnapshots.at(-1)!
            );
            auditingData.latestStateSnapshot = forged.forgedSnapshot.toStruct();
            dispute.input.latestStateSnapshotHash = forged.forgedSnapshot.hash;
            dispute.input.disputeAuditingDataHash = hash(
                Codec.encode(auditingData, Type.DisputeAuditingData)
            );

            const run = await h.dispute.auditDispute(
                staged.frozenIndex,
                dispute,
                auditingData
            );

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidBlockInStateProofApplyFraudProof
            );
            const evidence = Codec.decode(
                run.storedProof!.encodedProof,
                DisputeFraudProofType.DisputeInvalidBlockInStateProofApplyFraudProof
            );
            expect(Number(evidence.blockIndex)).to.equal(tail.length - 1);
            expect(
                await h
                    .control(h.getPeer(staged.frozenIndex))
                    .query.getBlockByHash(forged.forgedBlock.hash)
                    .request(),
                "the failed block is not stored"
            ).to.be.null;
        });
    });

    // Support a proof walk checks but does not prove final is never stored as
    // executed history: a later replay never meets it there.
    describe("unexecuted support", function () {
        it("U135: a dispute carrying a forged block above its tail is audited, then the honest dispute whose tail replays the real block there → the honest dispute is valid with no counter, and neither the real nor the forged block is stored", async function () {
            const h = TestSession.getHarness();
            const staged = await stageForgedSupportBelowHonestTail(h);
            const auditor = h.control(h.getPeer(staged.frozenIndex)).query;

            await h.dispute.auditDispute(
                staged.frozenIndex,
                staged.forgedDispute
            );
            expect(
                await auditor
                    .getBlockByHeight(staged.forkId, staged.shadowed.height)
                    .request(),
                "the forged support is not executed history"
            ).to.be.null;

            const honest = await h.dispute.auditDispute(
                staged.frozenIndex,
                staged.dispute,
                staged.auditingData
            );

            expect(honest).to.include({ outcome: "returned", isValid: true });
            expect(honest.storedProof).to.equal(undefined);
            expect(
                await auditor
                    .getBlockByHeight(staged.forkId, staged.shadowed.height)
                    .request(),
                "no replayed block is stored"
            ).to.be.null;
        });

        it("U135: the honest dispute is audited first, then the dispute carrying a forged block at its tail height → no block is stored at that height, a second audit of the honest dispute stays valid with no counter", async function () {
            const h = TestSession.getHarness();
            const staged = await stageForgedSupportBelowHonestTail(h);
            const auditor = h.control(h.getPeer(staged.frozenIndex)).query;
            const first = await h.dispute.auditDispute(
                staged.frozenIndex,
                staged.dispute,
                staged.auditingData
            );
            expect(first).to.include({ outcome: "returned", isValid: true });

            await h.dispute.auditDispute(
                staged.frozenIndex,
                staged.forgedDispute
            );

            expect(
                await auditor
                    .getBlockByHeight(staged.forkId, staged.shadowed.height)
                    .request(),
                "no replayed block is stored"
            ).to.be.null;
            const again = await h.dispute.auditDispute(
                staged.frozenIndex,
                staged.dispute,
                staged.auditingData
            );
            expect(again).to.include({ outcome: "returned", isValid: true });
            expect(again.storedProof).to.equal(undefined);
        });

        it("U143: a dispute carrying a block forged by the honest tail block's own author is audited, then the honest dispute → the honest dispute is valid with no dispute counter and no replayed block is stored", async function () {
            const h = TestSession.getHarness();
            const staged = await stageForgedSupportBelowHonestTail(h, {
                forger: "shadowedAuthor"
            });
            const auditor = h.control(h.getPeer(staged.frozenIndex)).query;
            expect(staged.forged.author).to.equal(staged.shadowed.author);

            await h.dispute.auditDispute(
                staged.frozenIndex,
                staged.forgedDispute
            );
            const honest = await h.dispute.auditDispute(
                staged.frozenIndex,
                staged.dispute,
                staged.auditingData
            );

            expect(honest).to.include({ outcome: "returned", isValid: true });
            expect(honest.storedProof).to.equal(undefined);
            expect(
                await auditor
                    .getBlockByHeight(staged.forkId, staged.shadowed.height)
                    .request(),
                "no replayed block is stored"
            ).to.be.null;
        });
    });

    // A replayed dispute tail is not stored: a later replay does not meet it
    // at its height.
    describe("replayed tail of another dispute", function () {
        it("a side dispute replays a re-signed copy of the honest tail block at a free height, then the honest dispute replays the real block there → the side replay leaves no block there, the honest dispute is valid with no dispute counter and no proof against the real block's author, and the honest latest state is the audit result", async function () {
            const h = TestSession.getHarness();
            const staged = await stageSideReplayBelowHonestTail(h);
            const auditor = h.control(h.getPeer(staged.frozenIndex)).query;
            const side = await h.dispute.auditDispute(
                staged.frozenIndex,
                staged.sideDispute
            );
            expect(side).to.include({ outcome: "returned", isValid: true });
            expect(
                await auditor
                    .getBlockByHeight(staged.forkId, staged.shadowed.height)
                    .request(),
                "the side replay leaves no block at the free height"
            ).to.equal(null);

            const honest = await h.dispute.auditDispute(
                staged.frozenIndex,
                staged.dispute,
                staged.auditingData
            );

            expect(honest).to.include({ outcome: "returned", isValid: true });
            expect(honest.disputeFraudProofCount).to.equal(0);
            expect(
                await auditor
                    .getFraudProofType(staged.shadowed.author)
                    .request()
            ).to.equal(null);
            const latest = await snapshotAt(
                h,
                staged.disputerIndex,
                staged.shadowed.height
            );
            expect(
                await holdsState(h, staged.frozenIndex, latest),
                "no replayed state is stored"
            ).to.equal(false);
            expect(
                await holdsAuditedState(h, staged.frozenIndex, latest),
                "the honest dispute's latest state is its audit result"
            ).to.equal(true);
        });

        it("control: another author's block as the auditor's executed block, at the height the honest dispute's tail replays → that block is agreed history: the linked conflict stores a dispute counter, false", async function () {
            const h = TestSession.getHarness();
            const staged = await stageSideBlockBelowAuditorHead(h);

            const run = await h.dispute.auditDispute(
                staged.auditorIndex,
                staged.dispute,
                staged.auditingData
            );

            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidBlockInStateProofApplyFraudProof
            );
        });
    });

    // What an audit verifies but does not execute is kept only as its
    // dispute's audit result: the latest snapshot and state, for reduction.
    describe("audit result readers", function () {
        it("a threshold-final head an audit verified above the auditor's final point, its state posted → the audit result holds the snapshot and the state, and the merge of the proof installs the head's state", async function () {
            const h = TestSession.getHarness();
            const staged = await stageAuditedHeadAboveView(h);

            expect(staged.run).to.include({
                outcome: "returned",
                isValid: true
            });
            expect(staged.run.disputeFraudProofCount).to.equal(0);
            expect(
                await holdsState(h, staged.auditorIndex, staged.headSnapshot)
            ).to.equal(true);
            expect(
                await holdsAuditedSnapshot(
                    h,
                    staged.auditorIndex,
                    String(staged.headSnapshot.hash)
                )
            ).to.equal(true);
            expect(
                await holdsAuditedState(
                    h,
                    staged.auditorIndex,
                    staged.headSnapshot
                )
            ).to.equal(true);
        });

        it("a head an audit kept only as its audit result → that dispute's latest snapshot and state for a final dispute are the head's", async function () {
            const h = TestSession.getHarness();
            const staged = await stageLaggingAuditorWindow(h, {
                postedAuditingData: true
            });
            const run = await h.dispute.auditDispute(
                staged.laggingIndex,
                staged.dispute,
                staged.auditingData
            );
            expect(run, "premise").to.include({
                outcome: "returned",
                isValid: true
            });
            expect(
                await holdsState(h, staged.laggingIndex, staged.headSnapshot),
                "premise: the head's state is held only as the audit result"
            ).to.equal(false);

            const latest = await h.execOnHost(
                h.getPeer(staged.laggingIndex),
                (sm, args, modules) => {
                    const snapshot =
                        sm.agreementManager.getLatestSnapshotFromStateProof(
                            args.stateProof,
                            args.forkId
                        );
                    return {
                        encodedSnapshot: modules.Codec.encode(
                            snapshot.toStruct(),
                            modules.Type.StateSnapshot
                        ) as string,
                        hasState:
                            sm.storage.getStateIncludingAudited(
                                snapshot.stateMachineStateHash
                            ) !== undefined
                    };
                },
                {
                    forkId: staged.forkId,
                    stateProof: staged.dispute.input.stateProof
                }
            );

            expect(
                StateSnapshot.from(
                    Codec.decode(latest.encodedSnapshot, Type.StateSnapshot)
                ).hash
            ).to.equal(staged.headSnapshot.hash);
            expect(latest.hasState).to.equal(true);
        });

        it("the window reduces to a head the auditor kept only as its audit result → its reduce data is found", async function () {
            const h = TestSession.getHarness();
            const { forkId, auditorIndex, head } =
                await stageHeadKeptOnlyAsAuditResult(h);
            // premise - the auditor holds no snapshot of the head
            expect(
                await h
                    .control(h.getPeer(auditorIndex))
                    .query.getStateSnapshotStructByHash(
                        head.stateSnapshotHash as Hash
                    )
                    .request()
            ).to.equal(null);

            const reduce = await h.query.reduceData(forkId, auditorIndex);

            expect(reduce.reducedHeight).to.equal(
                Number(
                    Codec.decode(head.encodedBlock, Type.Block).transaction
                        .header.transactionCnt
                )
            );
            expect(reduce.threw).to.equal("");
            expect(reduce.blockCount).to.not.equal(null);
        });
    });

    // A lagging participant replays the window's tail only in its audits:
    // the reduce reads the head's state from an audit result.
    describe("lagging auditor in an open window", function () {
        it("a lagging participant audits the window's dispute with omitted auditing data → true; no replayed block, snapshot or state is stored, the head's snapshot and state are the audit result, and the window's reduce data is found", async function () {
            const h = TestSession.getHarness();
            const staged = await stageLaggingAuditorWindow(h, {
                postedAuditingData: false
            });
            const auditor = h.control(h.getPeer(staged.laggingIndex));

            const run = await h.dispute.auditDispute(
                staged.laggingIndex,
                staged.dispute
            );

            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(
                await auditor.query.getBlockByHash(staged.head.hash).request()
            ).to.equal(null);
            expect(
                await auditor.query
                    .getStateSnapshotStructByHash(staged.headSnapshot.hash)
                    .request()
            ).to.equal(null);
            expect(
                await holdsState(h, staged.laggingIndex, staged.headSnapshot)
            ).to.equal(false);
            expect(
                await holdsAuditedState(
                    h,
                    staged.laggingIndex,
                    staged.headSnapshot
                )
            ).to.equal(true);
            const reduce = await h.query.reduceData(
                staged.forkId,
                staged.laggingIndex
            );
            expect(reduce.threw).to.equal("");
            expect(reduce.reducedHeight).to.equal(
                staged.headSnapshot.blockHeight
            );
            expect(reduce.blockCount).to.not.equal(null);
        });

        it("a lagging participant audits the window's dispute with posted auditing data → true; no replayed block, snapshot or state is stored, the head's snapshot and state are the audit result, and the window's reduce data is found", async function () {
            const h = TestSession.getHarness();
            const staged = await stageLaggingAuditorWindow(h, {
                postedAuditingData: true
            });
            const auditor = h.control(h.getPeer(staged.laggingIndex));
            expect(staged.auditingData).to.not.equal(undefined);

            const run = await h.dispute.auditDispute(
                staged.laggingIndex,
                staged.dispute,
                staged.auditingData
            );

            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(
                await auditor.query.getBlockByHash(staged.head.hash).request()
            ).to.equal(null);
            expect(
                await auditor.query
                    .getStateSnapshotStructByHash(staged.headSnapshot.hash)
                    .request()
            ).to.equal(null);
            expect(
                await holdsState(h, staged.laggingIndex, staged.headSnapshot)
            ).to.equal(false);
            expect(
                await holdsAuditedState(
                    h,
                    staged.laggingIndex,
                    staged.headSnapshot
                )
            ).to.equal(true);
            const reduce = await h.query.reduceData(
                staged.forkId,
                staged.laggingIndex
            );
            expect(reduce.threw).to.equal("");
            expect(reduce.reducedHeight).to.equal(
                staged.headSnapshot.blockHeight
            );
            expect(reduce.blockCount).to.not.equal(null);
        });

        it("two audits in one window: the lagging participant audits the window's dispute, then a second dispute of the same head → both true with no counter; nothing replayed is stored, the head's state is an audit result, and the window's reduce data is found", async function () {
            const h = TestSession.getHarness();
            const staged = await stageLaggingAuditorWindow(h, {
                postedAuditingData: false
            });
            const auditor = h.control(h.getPeer(staged.laggingIndex));

            const first = await h.dispute.auditDispute(
                staged.laggingIndex,
                staged.dispute
            );
            const second = await h.dispute.auditDispute(
                staged.laggingIndex,
                staged.second.dispute,
                staged.second.dispute.postedAuditingData
                    ? staged.second.auditingData
                    : undefined
            );

            expect(first).to.include({ outcome: "returned", isValid: true });
            expect(second).to.include({ outcome: "returned", isValid: true });
            expect(second.disputeFraudProofCount).to.equal(0);
            expect(
                await auditor.query.getBlockByHash(staged.head.hash).request()
            ).to.equal(null);
            expect(
                await holdsState(h, staged.laggingIndex, staged.headSnapshot)
            ).to.equal(false);
            expect(
                await holdsAuditedState(
                    h,
                    staged.laggingIndex,
                    staged.headSnapshot
                )
            ).to.equal(true);
            const reduce = await h.query.reduceData(
                staged.forkId,
                staged.laggingIndex
            );
            expect(reduce.threw).to.equal("");
            expect(reduce.reducedHeight).to.equal(
                staged.headSnapshot.blockHeight
            );
            expect(reduce.blockCount).to.not.equal(null);
        });
    });

    // An internal failure while replaying is no verdict on the peer's data.
    describe("internal replay failure", function () {
        it("U91: dispute replay fails internally at the second tail block after the first replayed -> the audit throws, no counter; neither the failed block nor the first replayed one is stored", async function () {
            const h = TestSession.getHarness();
            const staged = await stageFrozenViewBehindDisputeTail(h);
            const frozen = h.getPeer(staged.frozenIndex);
            const tail = staged.dispute.input.stateProof.milestones
                .at(-1)!
                .blockConfirmations.map((confirmation) =>
                    Block.fromBlockConfirmation(confirmation)
                )
                .filter((block) => block.height > staged.frozenHeight);
            expect(tail).to.have.length(2);
            const [first, second] = tail as [Block, Block];
            await h
                .control(frozen)
                .stub.stubFailBlockReplayAt(staged.forkId, second.height)
                .request();

            const run = await h.dispute.auditDispute(
                staged.frozenIndex,
                staged.dispute,
                staged.auditingData
            );

            expect(run.outcome).to.equal("threw");
            expect(run.outcome === "threw" ? run.threwMessage : "").to.contain(
                BLOCK_REPLAY_FAULT_MESSAGE
            );
            expect(run.storedProof).to.equal(undefined);
            expect(run.disputeFraudProofCount).to.equal(0);
            expect(
                await h.control(frozen).stub.didBlockReplayFaultFire().request()
            ).to.equal(true);
            expect(
                await h
                    .control(frozen)
                    .query.getBlockByHash(second.hash)
                    .request(),
                "the failed block is not stored as replayed"
            ).to.be.null;
            // a replay stores nothing: the earlier success is not kept either
            expect(
                await h
                    .control(frozen)
                    .query.getBlockByHash(first.hash)
                    .request(),
                "the first replayed block is not stored"
            ).to.be.null;
            expect(
                await holdsState(
                    h,
                    staged.frozenIndex,
                    await snapshotAt(h, staged.disputerIndex, first.height)
                )
            ).to.equal(false);
        });

        it("U91: sync replay fails internally at the second tail block after the first replayed -> the sync throws, the responder is not blacklisted, the failed block is not stored", async function () {
            const h = TestSession.getHarness();
            const staged = await stageLaggingParticipantBehindTail(h);
            const lagging = h.getPeer(staged.laggingIndex);
            const responder = h.getPeer(staged.live[0]!);
            const failedHeight = staged.laggingHeight + 2;
            const failed = (await h
                .control(responder)
                .query.getBlockByHeight(staged.forkId, failedHeight)
                .request())!;
            await h
                .control(lagging)
                .stub.stubFailBlockReplayAt(staged.forkId, failedHeight)
                .request();

            let threw = "";
            try {
                await h.execOnHost(
                    lagging,
                    async (sm, args) =>
                        await sm.p2pManager.localRpc.spectateService.requestSync(
                            args.responder,
                            sm.channelId,
                            args.forkId
                        ),
                    { responder: responder.address, forkId: staged.forkId }
                );
            } catch (error) {
                threw = error instanceof Error ? error.message : String(error);
            }

            expect(threw).to.contain(BLOCK_REPLAY_FAULT_MESSAGE);
            // premise: the first tail block replayed before the fault
            expect(
                await holdsState(
                    h,
                    staged.laggingIndex,
                    await snapshotAt(
                        h,
                        responder.index,
                        staged.laggingHeight + 1
                    )
                ),
                "the first tail block replayed before the fault"
            ).to.equal(true);
            expect(
                await h
                    .control(lagging)
                    .stub.didBlockReplayFaultFire()
                    .request()
            ).to.equal(true);
            expect(
                await h
                    .control(lagging)
                    .query.isBlacklisted(responder.address)
                    .request()
            ).to.equal(false);
            expect(
                await h
                    .control(lagging)
                    .query.getBlockByHash(failed.hash as Hash)
                    .request(),
                "the failed block is not stored"
            ).to.be.null;
        });
    });

    describe("pending auditor", function () {
        it("U87: the replayed tail consumes the pending auditor's JOIN and seats it -> the replay stores no block, its latest state is the audit result, the auditor stays PENDING_PARTICIPANT with its view and force-join state unchanged", async function () {
            const h = TestSession.getHarness();
            const staged = await stagePendingAuditorBehindJoin(h, {
                consumeJoin: true
            });
            const pending = h.getPeer(staged.pendingIndex);
            const before = await activeView(h, staged.pendingIndex);
            expect(before.status).to.equal(Status.PENDING_PARTICIPANT);
            const head = Block.fromBlockConfirmation(
                staged.dispute.input.stateProof.milestones
                    .at(-1)!
                    .blockConfirmations.at(-1)!
            );
            // premise: the replayed head seats the joiner
            expect(
                (
                    await snapshotAt(h, 0, head.height)
                ).snapshotData.participants.map(String)
            ).to.include(pending.address);

            const run = await h.dispute.auditDispute(
                staged.pendingIndex,
                staged.dispute,
                staged.auditingData
            );

            expect(run).to.include({ outcome: "returned", isValid: true });
            expect(await activeView(h, staged.pendingIndex)).to.deep.equal(
                before
            );
            expect(
                await h
                    .control(pending)
                    .query.getBlockByHash(head.hash)
                    .request(),
                "the replayed head is not stored"
            ).to.be.null;
            expect(
                await holdsAuditedState(
                    h,
                    staged.pendingIndex,
                    await snapshotAt(h, 0, head.height)
                ),
                "the dispute's latest state is kept as its audit result for reduction"
            ).to.equal(true);
        });

        it("U87: the dispute's blocks leave the pending auditor's JOIN unconsumed -> the latest state is the audit result, the auditor stays PENDING_PARTICIPANT with its force-join state unchanged and its view moved to the proof's final point", async function () {
            const h = TestSession.getHarness();
            const staged = await stagePendingAuditorBehindJoin(h, {
                consumeJoin: false
            });
            const pending = h.getPeer(staged.pendingIndex);
            const before = await activeView(h, staged.pendingIndex);
            expect(before.status).to.equal(Status.PENDING_PARTICIPANT);
            const head = Block.fromBlockConfirmation(
                staged.dispute.input.stateProof.milestones
                    .at(-1)!
                    .blockConfirmations.at(-1)!
            );
            expect(
                (
                    await snapshotAt(h, 0, head.height)
                ).snapshotData.participants.map(String)
            ).to.not.include(pending.address);

            const run = await h.dispute.auditDispute(
                staged.pendingIndex,
                staged.dispute,
                staged.auditingData
            );

            expect(run).to.include({ outcome: "returned", isValid: true });
            // the accepted proof's merge installs its final point (the first
            // block of the last milestone): only the next height moves
            const finalPoint = Block.fromBlockConfirmation(
                staged.dispute.input.stateProof.milestones.at(-1)!
                    .blockConfirmations[0]
            );
            expect(finalPoint.height).to.be.at.least(before.nextBlockHeight);
            expect(await activeView(h, staged.pendingIndex)).to.deep.equal({
                ...before,
                nextBlockHeight: finalPoint.height + 1
            });
            expect(
                await holdsAuditedState(
                    h,
                    staged.pendingIndex,
                    await snapshotAt(h, 0, head.height)
                ),
                "the dispute's latest state is kept as its audit result for reduction"
            ).to.equal(true);
        });

        it("a dispute whose last milestone is only the chain anchor block, its auditing data omitted, audited by a pending auditor that lacks the anchor state -> nothing is replayed; the audit result holds the anchor snapshot and no state", async function () {
            const h = TestSession.getHarness();
            const staged = await stageBlindPendingBelowRealAnchor(h);
            replaceStateProof(staged.dispute, [
                {
                    blockConfirmations: [
                        await blockConfirmationAt(
                            h,
                            0,
                            staged.anchor.blockHeight
                        )
                    ]
                }
            ]);
            expect(staged.dispute.input.latestStateSnapshotHash).to.equal(
                staged.anchor.hash
            );

            const run = await h.dispute.auditDispute(
                staged.charlieIndex,
                staged.dispute
            );

            expect(run).to.include({ outcome: "returned" });
            expect(
                await holdsAuditedSnapshot(
                    h,
                    staged.charlieIndex,
                    String(staged.anchor.hash)
                ),
                "the anchor is the dispute's latest point"
            ).to.equal(true);
            expect(
                await holdsAuditedState(h, staged.charlieIndex, staged.anchor),
                "the auditor never had the anchor state"
            ).to.equal(false);
        });
    });
});
