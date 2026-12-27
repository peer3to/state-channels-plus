import Block from "@/models/Block";
import { Status } from "@/types";
import { DisputeFraudProofType } from "@/types/sol-enums";
import type { Hash } from "@/types/types";
import { Codec, hash, Type } from "@/utils";
import { BLOCK_REPLAY_FAULT_MESSAGE } from "@test/fixtures/customRpc/harnessControl/services/stub/StubService";
import {
    activeView,
    holdsState,
    snapshotAt,
    stageFrozenViewBehindDisputeTail,
    stageLaggingParticipantBehindTail,
    stagePendingAuditorBehindJoin
} from "@test/fixtures/DisputeAuditStaging";
import {
    isDisputeProvenLosing,
    readFinalSnapshot
} from "@test/fixtures/ProgressOrderStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { expect } from "chai";

// A dispute replay keeps the accepted dispute's latest snapshot and state so
// reduction can read them. Auditing leaves the auditor's proof unchanged: the
// replayed blocks are not stored and its own view does not move.
describe("Unit: DisputeValidationService replay persistence", function () {
    describe("replayed tail", function () {
        it("U40: a participant auditor that missed the unfinalized tail replays it from its finalized state -> it holds the latest snapshot and state, not the replayed blocks, true", async function () {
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
            expect(stored, "auditing leaves the proof unchanged").to.be.null;
            expect(await holdsState(h, staged.frozenIndex, latest)).to.equal(
                true
            );
        });

        it("U40: a pending-participant auditor that missed the unfinalized tail replays it from its finalized state -> it holds the latest snapshot and state, not the replayed blocks, true", async function () {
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
                "auditing leaves the proof unchanged"
            ).to.be.null;
            expect(
                await pending
                    .getStateSnapshotStructByHash(latest.hash as Hash)
                    .request(),
                "the latest snapshot is stored"
            ).to.not.equal(null);
            expect(await holdsState(h, staged.pendingIndex, latest)).to.equal(
                true
            );
        });

        it("U64: the replay reaches a state newer than the auditor's view -> the latest state is kept for reduction, the view stays where it was, and the auditor neither stores nor signs any replayed block", async function () {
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
            // a block it does not store carries no signature of the auditor
            for (const block of replayed) {
                const stored = await h
                    .control(frozen)
                    .query.getBlockByHash(block.hash)
                    .request();
                expect(stored, `replayed block ${block.height} is not stored`)
                    .to.be.null;
                expect(block.author).to.not.equal(frozen.address);
            }
            const head = replayed.at(-1)!;
            expect(
                await holdsState(
                    h,
                    staged.frozenIndex,
                    await snapshotAt(h, staged.disputerIndex, head.height)
                ),
                "the latest state is kept for reduction"
            ).to.equal(true);
        });

        it("U119: after the persistence-only replay the auditor's own dispute still ends at its view and the replayed state stays available; a live peer's own dispute ends at its latest state", async function () {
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
                await holdsState(h, staged.frozenIndex, headSnapshot)
            ).to.equal(true);
            // the replay stored no block, so no signature of the cut-off peer
            const frozen = h.getPeer(staged.frozenIndex);
            const storedHead = await h
                .control(frozen)
                .query.getBlockByHash(head.hash)
                .request();
            expect(storedHead, "auditing leaves the proof unchanged").to.be
                .null;
            expect(head.author).to.not.equal(frozen.address);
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
            // It writes the second block below: it catches up by sync before
            // the first one, whose timestamp starts its turn. A synced block
            // carries no signature of its own; later ones it signs live.
            const disputer = h.getPeer(staged.disputerIndex);
            const tail = (await h
                .control(disputer)
                .query.getLatestBlockHeight(staged.forkId)
                .request())!;
            expect(
                await h
                    .control(frozen)
                    .spectate.sync(disputer.address, staged.forkId, tail)
                    .request({ timeoutMs: h.event.protocolEventTimeoutMs() }),
                "the reconnected peer catches up"
            ).to.equal(true);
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

        it("U63: the failing tail block also appears in an earlier milestone of the proof -> the walk rejects the repeated milestone start before any replay (DisputeInvalidStateProof), nothing of it is stored", async function () {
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

            // milestones start at strictly increasing heights: the repeated
            // run is an invalid state proof, judged before any replay
            expect(run).to.include({ outcome: "returned", isValid: false });
            expect(run.storedProof?.disputeFraudProofType).to.equal(
                DisputeFraudProofType.DisputeInvalidStateProof
            );
            expect(
                await h
                    .control(h.getPeer(staged.frozenIndex))
                    .query.getBlockByHash(forged.forgedBlock.hash)
                    .request(),
                "the failed block is not stored"
            ).to.be.null;
        });
    });

    // An internal failure while replaying is no verdict on the peer's data.
    describe("internal replay failure", function () {
        it("U91: dispute replay fails internally at the second tail block after the first replayed -> the audit throws, no counter; no replayed block is stored and no state is kept", async function () {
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
            // auditing leaves the proof unchanged, and only an accepted
            // dispute's latest state is kept: the failed audit keeps nothing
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
                    await snapshotAt(h, staged.disputerIndex, second.height)
                ),
                "no latest state is kept"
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
            // the replay runs on a detached proof: nothing of it is kept, also
            // not the first tail block, replayed before the fault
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
                "the first tail block of the failed replay is not kept"
            ).to.equal(false);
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

    describe("a dispute's final block against this peer's final point", function () {
        it("more consumed inbound decides before block height: a higher final block with less inbound cannot win, a lower one with more inbound still can", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            await h.assert.sync.peersInSyncWait({ waitForFinalization: true });
            const { height, inboundHeight } = (await readFinalSnapshot(h, 0))
                .channelHeight;
            expect(
                inboundHeight,
                "premise - consumed inbound"
            ).to.be.greaterThan(0);

            expect(
                await isDisputeProvenLosing(h, 0, {
                    height: height + 1,
                    inboundHeight: inboundHeight - 1
                })
            ).to.equal(true);
            expect(
                await isDisputeProvenLosing(h, 0, {
                    height: height - 1,
                    inboundHeight: inboundHeight + 1
                })
            ).to.equal(false);
            expect(
                await isDisputeProvenLosing(h, 0, {
                    height: height - 1,
                    inboundHeight
                })
            ).to.equal(true);
        });
    });

    describe("pending auditor", function () {
        it("U87: the replayed tail consumes the pending auditor's JOIN and seats it -> the latest state is kept, the auditor stays PENDING_PARTICIPANT with its view and force-join state unchanged, and stores and signs no replayed block", async function () {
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
            const stored = await h
                .control(pending)
                .query.getBlockByHash(head.hash)
                .request();
            // a block it does not store carries no signature of it
            expect(stored, "auditing leaves the proof unchanged").to.be.null;
            expect(
                await holdsState(
                    h,
                    staged.pendingIndex,
                    await snapshotAt(h, 0, head.height)
                ),
                "the dispute's latest state is available for reduction"
            ).to.equal(true);
        });

        it("U87: the dispute's blocks leave the pending auditor's JOIN unconsumed -> the audit keeps their latest state for the reduction, the auditor stays PENDING_PARTICIPANT with its view and force-join state unchanged", async function () {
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
            expect(await activeView(h, staged.pendingIndex)).to.deep.equal(
                before
            );
            expect(
                await holdsState(
                    h,
                    staged.pendingIndex,
                    await snapshotAt(h, 0, head.height)
                ),
                "the dispute's latest state is available for reduction"
            ).to.equal(true);
        });
    });
});
