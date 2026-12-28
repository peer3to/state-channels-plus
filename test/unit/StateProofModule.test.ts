import { Block, BlockCoordinates, StateSnapshot } from "@/models";
import {
    MergeOutcome,
    ProofScope,
    ReRootOutcome,
    StateProofModule
} from "@/stateProof/StateProofModule";
import { FraudProofType, toSolidityFraudProofType } from "@/types/sol-enums";
import { Address, ForkId } from "@/types/types";
import { Codec, Type } from "@/utils";
import { getParticipantsUnion } from "@/utils/participantUtils";
import * as factory from "@test/factory";
import {
    buildProofView,
    heightRange,
    postAnchor,
    stageConsumedTopUp,
    stageFinalBlocks,
    stageFinalityFromNextBlock,
    stageFinalThenUnfinalizedTail,
    stageJoinHopWithLaterFinalPoint,
    stageLeaveThenFinalBlocks,
    stageUnpostedSuccessorFork
} from "@test/fixtures/ProofOwnerStaging";
import { recordSignerRecoveries } from "@test/fixtures/RecoveryCacheFixture";
import {
    appendSigned,
    appendStandaloneBlock,
    confirmSigned,
    craftStandaloneRun,
    deleteForkSharingItsState,
    installOverlappingExitRuns,
    installStandaloneGenesis,
    installSyncedWithSignatureVariants,
    measureProofBytes,
    retainedSigners,
    MAX_MILESTONE_BLOCKS,
    type StandaloneProof,
    stageJoinInstalledThroughLongerRun,
    stageJoinReinstalledWithOtherSignatures,
    stageMergeAfterHopSignerLookup,
    stageFinalityMoveAtByteThreshold,
    stageProofBytes,
    stageMilestoneBound,
    stageRivalTips
} from "@test/fixtures/StandaloneProofStaging";
import {
    appendEntry,
    assertSuccessorSyncPastBoundInstallsGenesisThenForceExit,
    assertSyncPastBoundKeepsProgressThenForceExit,
    deleteForkOnHost,
    encodedChainSnapshot,
    forceExitIntoSelfRemovalDispute,
    freezeProof,
    ingestEquivocatedTail,
    keepPointAsAuditResult,
    mergeProofInto,
    mergeSignaturesInto,
    readAuditResults,
    readEncodedGenesis,
    type ForceExitRequest,
    readForceExitRequests,
    craftUnauthenticBlockAbove,
    readGenesisProof,
    readIsAtMilestoneBound,
    readProofState,
    readReductionState,
    readRetainedBlock,
    readRetainedPoint,
    readServedLastRunHeights,
    readStoredPresence,
    readTipEntry,
    recordForceExitRequests,
    readSyncedProofView,
    reinstallAtTipPoint,
    reinstallFromOwnProof,
    reRootOnHost,
    resumeProof,
    setMilestoneBound,
    signBlockHash,
    storeForeignDispute,
    stageLaggingParticipant,
    stageOfflineLatestAuthor,
    stageSpectatorReplayedTail,
    stageTwoObserversOfUnfinalizedTail,
    submitOwnViewDispute,
    tryGetProofOfFinalSnapshot,
    tryInstallAtGenesis,
    withConfirmationSignatures,
    withExtraParticipant,
    withLaterTimestamp,
    withRejectedRecoveryByte
} from "@test/fixtures/StateProofModuleStaging";
import { assertSpectatorSyncPastBoundAborts } from "@test/fixtures/SyncReplayBaseStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ethers } from "ethers";

const KEPT = { block: true, snapshot: true, state: true };
const PRUNED = { block: false, snapshot: false, state: false };

describe("Unit: StateProofModule", function () {
    describe("freeze", function () {
        it("a freeze first counts the signatures merged before it; while frozen a late signature is discarded but its on-chain timestamp is kept, and after resume only a new merge moves finality", async function () {
            const h = TestSession.getHarness();
            const { forkId, observerIndex, offlineIndex, finalHeight } =
                await stageFinalThenUnfinalizedTail(h, { postAnchor: false });
            const offline = h.getPeer(offlineIndex).address;
            const first = await readRetainedPoint(
                h,
                observerIndex,
                forkId,
                finalHeight + 1
            );
            const second = await readRetainedPoint(
                h,
                observerIndex,
                forkId,
                finalHeight + 2
            );
            await mergeSignaturesInto(h, observerIndex, first.blockHash, [
                await signBlockHash(h, offlineIndex, first.blockHash)
            ]);

            await freezeProof(h, observerIndex, forkId);
            const frozen = await readProofState(h, observerIndex, forkId);

            expect(frozen.isFrozen).to.equal(true);
            expect(
                frozen.final!.height,
                "the signature merged before the freeze counts"
            ).to.equal(finalHeight + 1);
            expect(frozen.tip!.height).to.equal(finalHeight + 2);

            const lateSignature = await signBlockHash(
                h,
                offlineIndex,
                second.blockHash
            );
            const onChainTimestamp = (await h
                .getPeer(0)
                .signer.provider!.getBlock("latest"))!.timestamp;
            await mergeSignaturesInto(
                h,
                observerIndex,
                second.blockHash,
                [lateSignature],
                onChainTimestamp
            );

            expect(
                await readProofState(h, observerIndex, forkId),
                "a merge while frozen changes nothing"
            ).to.deep.equal(frozen);
            const whileFrozen = await readRetainedBlock(
                h,
                observerIndex,
                second.blockHash
            );
            expect(whileFrozen.signers).to.not.include(offline);
            expect(
                whileFrozen.onChainTimestamp,
                "the on-chain timestamp is a chain fact, kept while frozen"
            ).to.equal(onChainTimestamp);

            await resumeProof(h, observerIndex, forkId);
            const resumed = await readProofState(h, observerIndex, forkId);

            expect(resumed.isFrozen).to.equal(false);
            expect(
                resumed.final!.height,
                "the discarded signature is not replayed on resume"
            ).to.equal(finalHeight + 1);
            expect(
                (await readRetainedBlock(h, observerIndex, second.blockHash))
                    .signers
            ).to.not.include(offline);

            await mergeSignaturesInto(h, observerIndex, second.blockHash, [
                lateSignature
            ]);

            expect(
                (await readProofState(h, observerIndex, forkId)).final!.height,
                "a merge after resume moves finality"
            ).to.equal(finalHeight + 2);
        });

        it("an append to a frozen proof throws and writes nothing; after resume the same block extends the tip", async function () {
            const h = TestSession.getHarness();
            const { forkId, laggingIndex, sourceIndex, finalHeight } =
                await stageLaggingParticipant(h);
            const next = await readTipEntry(h, sourceIndex);
            await freezeProof(h, laggingIndex, forkId);
            const before = await readProofState(h, laggingIndex, forkId);
            expect(before.tip!.height).to.equal(finalHeight);
            expect(before.final!.height).to.equal(finalHeight);

            expect(await appendEntry(h, laggingIndex, next)).to.match(
                /appended to a frozen proof/
            );
            expect(await readProofState(h, laggingIndex, forkId)).to.deep.equal(
                before
            );

            await resumeProof(h, laggingIndex, forkId);
            expect(await appendEntry(h, laggingIndex, next)).to.equal(null);
            const after = await readProofState(h, laggingIndex, forkId);

            expect(after.isFrozen).to.equal(false);
            expect(after.tip!.height).to.equal(finalHeight + 1);
            expect(
                after.final!.height,
                "the appended block lacks the lagging peer's signature"
            ).to.equal(finalHeight);
        });

        it("only this node's own dispute freezes the proof: another peer's stored dispute does not, the freeze for its own dispute does, and its release before a signature opens the proof again", async function () {
            const h = TestSession.getHarness();
            const { forkId } = await stageFinalBlocks(h, {
                postAnchor: false,
                finalBlocks: 0
            });
            const isFrozen = async () =>
                (await readProofState(h, 0, forkId)).isFrozen;

            await storeForeignDispute(h, 0, forkId);
            expect(await isFrozen(), "another peer's dispute").to.equal(false);
            await freezeProof(h, 0, forkId);
            expect(await isFrozen(), "our own upload").to.equal(true);
            await resumeProof(h, 0, forkId);
            expect(await isFrozen(), "our upload failed").to.equal(false);
        });

        it("a frozen proof takes a newer chain anchor as its start and stays frozen", async function () {
            const h = TestSession.getHarness();
            const { forkId, latestHeight } = await stageFinalBlocks(h, {
                postAnchor: false,
                finalBlocks: 1
            });
            await freezeProof(h, 1, forkId);
            const before = await readProofState(h, 1, forkId);

            const anchor = await postAnchor(h);
            const after = await readProofState(h, 1, forkId);

            expect(anchor.height).to.equal(latestHeight);
            expect(before.record!.startSnapshotHash).to.not.equal(anchor.hash);
            expect(after.record!.startSnapshotHash).to.equal(anchor.hash);
            expect(after.isFrozen).to.equal(true);
            expect(after.final!.height).to.equal(latestHeight);
            expect(after.tip).to.deep.equal(before.tip);
        });

        it("installing a frozen fork's proof again throws and keeps the frozen proof", async function () {
            const h = TestSession.getHarness();
            const { forkId } = await stageFinalBlocks(h, {
                postAnchor: false,
                finalBlocks: 0
            });
            await freezeProof(h, 0, forkId);
            const before = await readProofState(h, 0, forkId);

            expect(await tryInstallAtGenesis(h, 0)).to.match(
                /is frozen: it is not reinstalled/
            );
            expect(await readProofState(h, 0, forkId)).to.deep.equal(before);
        });

        it("reinstalling an unfrozen proof of the same fork keeps its audit results", async function () {
            const h = TestSession.getHarness();
            const { forkId, observerIndex, finalHeight, latestHeight } =
                await stageFinalThenUnfinalizedTail(h, { postAnchor: false });
            const final = await readRetainedPoint(
                h,
                observerIndex,
                forkId,
                finalHeight
            );
            const audited = await readRetainedPoint(
                h,
                observerIndex,
                forkId,
                finalHeight + 1
            );
            const tip = await readRetainedPoint(
                h,
                observerIndex,
                forkId,
                latestHeight
            );
            await keepPointAsAuditResult(
                h,
                observerIndex,
                forkId,
                audited.snapshotHash
            );

            await reinstallAtTipPoint(h, observerIndex);
            const after = await readProofState(h, observerIndex, forkId);

            expect(
                after.record!.startSnapshotHash,
                "the replacing proof starts at the served point"
            ).to.equal(tip.snapshotHash);
            expect(
                await readReductionState(
                    h,
                    observerIndex,
                    forkId,
                    audited.snapshotHash
                )
            ).to.equal(audited.state);
            expect(
                await readAuditResults(h, observerIndex, forkId)
            ).to.deep.equal([
                { snapshotHash: audited.snapshotHash, isReadable: true }
            ]);
            // control: a point that is no audit result goes with the replaced proof
            expect(
                await readReductionState(
                    h,
                    observerIndex,
                    forkId,
                    final.snapshotHash
                )
            ).to.equal(null);
        });

        it("a new fork's install keeps the old fork's frozen proof and its audit results next to the new active proof", async function () {
            const h = TestSession.getHarness();
            const { sourceForkId, successorForkId, release } =
                await stageUnpostedSuccessorFork(h);
            try {
                const source = await readProofState(h, 0, sourceForkId);
                const successor = await readProofState(h, 0, successorForkId);

                expect(source.hasProof, "the old fork's proof stays").to.equal(
                    true
                );
                expect(source.isFrozen).to.equal(true);
                expect(
                    await readReductionState(
                        h,
                        0,
                        sourceForkId,
                        source.final!.snapshotHash
                    ),
                    "the old final state stays readable"
                ).to.not.equal(null);
                for (const result of await readAuditResults(h, 0, sourceForkId))
                    expect(result.isReadable, result.snapshotHash).to.equal(
                        true
                    );
                expect(successor.hasProof).to.equal(true);
                expect(successor.isFrozen).to.equal(false);
                expect(
                    successor.tipProof,
                    "the new active proof is provable"
                ).to.not.equal(null);
            } finally {
                await release();
            }
        });

        it("deleting a fork removes its proof, the blocks, snapshots and full states it kept, and its audit results", async function () {
            const h = TestSession.getHarness();
            const { forkId, observerIndex, finalHeight, latestHeight } =
                await stageFinalThenUnfinalizedTail(h, { postAnchor: false });
            const points = [];
            for (const height of [finalHeight, finalHeight + 1, latestHeight])
                points.push(
                    await readRetainedPoint(h, observerIndex, forkId, height)
                );
            await keepPointAsAuditResult(
                h,
                observerIndex,
                forkId,
                points[1].snapshotHash
            );
            expect(
                await readStoredPresence(h, observerIndex, points)
            ).to.deep.equal([KEPT, KEPT, KEPT]);

            // the fork is idle here: no transition or timeout runs on it
            await deleteForkOnHost(h, observerIndex, forkId);
            const after = await readProofState(h, observerIndex, forkId);

            expect(after.hasProof).to.equal(false);
            expect(after.record).to.equal(null);
            expect(after.final).to.equal(null);
            expect(after.tip).to.equal(null);
            expect(
                await readStoredPresence(h, observerIndex, points)
            ).to.deep.equal([PRUNED, PRUNED, PRUNED]);
            expect(
                await readAuditResults(h, observerIndex, forkId)
            ).to.deep.equal([]);
            expect(
                await readReductionState(
                    h,
                    observerIndex,
                    forkId,
                    points[1].snapshotHash
                )
            ).to.equal(null);
        });
    });

    describe("re-root", function () {
        it("an anchor below the start or equal to it is ignored and another snapshot at the start's height conflicts; none of them writes", async function () {
            const h = TestSession.getHarness();
            const { forkId } = await stageFinalBlocks(h, {
                postAnchor: true,
                finalBlocks: 0
            });
            const lower = await encodedChainSnapshot(h);
            await h.transition.advanceState({
                count: 2,
                waitForFinalization: true
            });
            await h.assert.sync.peersInSyncWait();
            const anchor = await postAnchor(h);
            const start = await encodedChainSnapshot(h);
            const before = await readProofState(h, 1, forkId);
            expect(before.record!.startSnapshotHash).to.equal(anchor.hash);

            expect(await reRootOnHost(h, 1, lower)).to.equal(
                ReRootOutcome.Ignored
            );
            expect(await reRootOnHost(h, 1, start)).to.equal(
                ReRootOutcome.Ignored
            );
            expect(
                await reRootOnHost(h, 1, withLaterTimestamp(start))
            ).to.equal(ReRootOutcome.Conflict);
            expect(await readProofState(h, 1, forkId)).to.deep.equal(before);
        });

        it("an anchor above the tip is ahead and writes nothing", async function () {
            const h = TestSession.getHarness();
            const { forkId, laggingIndex, sourceIndex } =
                await stageLaggingParticipant(h);
            const ahead = await readTipEntry(h, sourceIndex);
            const before = await readProofState(h, laggingIndex, forkId);

            expect(
                await reRootOnHost(h, laggingIndex, ahead.encodedSnapshot)
            ).to.equal(ReRootOutcome.Ahead);
            expect(await readProofState(h, laggingIndex, forkId)).to.deep.equal(
                before
            );
        });

        it("an anchor that differs from the retained block at its height conflicts and writes nothing", async function () {
            const h = TestSession.getHarness();
            const { forkId, observerIndex, finalHeight } =
                await stageFinalThenUnfinalizedTail(h, { postAnchor: false });
            const retained = await readRetainedPoint(
                h,
                observerIndex,
                forkId,
                finalHeight + 1
            );
            const before = await readProofState(h, observerIndex, forkId);

            expect(
                await reRootOnHost(
                    h,
                    observerIndex,
                    withLaterTimestamp(retained.encodedSnapshot)
                )
            ).to.equal(ReRootOutcome.Conflict);
            expect(
                await readProofState(h, observerIndex, forkId)
            ).to.deep.equal(before);
        });

        it("an anchor on a retained tail block becomes the start: what is at or below it is pruned and the tail above stays", async function () {
            const h = TestSession.getHarness();
            const { forkId, observerIndex, finalHeight, latestHeight } =
                await stageFinalThenUnfinalizedTail(h, { postAnchor: false });
            const final = await readRetainedPoint(
                h,
                observerIndex,
                forkId,
                finalHeight
            );
            const anchor = await readRetainedPoint(
                h,
                observerIndex,
                forkId,
                finalHeight + 1
            );
            const tip = await readRetainedPoint(
                h,
                observerIndex,
                forkId,
                latestHeight
            );

            expect(
                await reRootOnHost(h, observerIndex, anchor.encodedSnapshot)
            ).to.equal(ReRootOutcome.Adopted);
            const after = await readProofState(h, observerIndex, forkId);

            expect(after.record).to.deep.equal({
                startSnapshotHash: anchor.snapshotHash,
                milestones: [[anchor.blockHash, tip.blockHash]]
            });
            expect(after.final!.height).to.equal(finalHeight + 1);
            expect(after.tip!.height).to.equal(latestHeight);
            expect(after.tipProof).to.not.equal(null);
            expect(
                await readStoredPresence(h, observerIndex, [final, anchor, tip])
            ).to.deep.equal([PRUNED, KEPT, KEPT]);
        });

        it("an anchor whose block was pruned locally becomes the start, the milestone above it stays and the chain still verifies the proof", async function () {
            const h = TestSession.getHarness();
            const observerIndex = 1;
            const {
                forkId,
                anchor: chainAnchor,
                latestHeight
            } = await stageFinalBlocks(h, {
                postAnchor: true,
                finalBlocks: 1
            });
            const pruned = await readRetainedPoint(
                h,
                observerIndex,
                forkId,
                latestHeight
            );
            await h.transition.advanceState({
                count: 2,
                waitForFinalization: true
            });
            await h.assert.sync.peersInSyncWait();
            const before = await readProofState(h, observerIndex, forkId);
            expect(before.final!.height).to.equal(latestHeight + 2);
            expect(
                await readStoredPresence(h, observerIndex, [pruned]),
                "the anchor's block, snapshot and state are pruned here"
            ).to.deep.equal([PRUNED]);

            expect(
                await reRootOnHost(h, observerIndex, pruned.encodedSnapshot)
            ).to.equal(ReRootOutcome.Adopted);
            const after = await readProofState(h, observerIndex, forkId);

            expect(after.record!.startSnapshotHash).to.equal(
                pruned.snapshotHash
            );
            expect(after.record!.milestones).to.deep.equal(
                before.record!.milestones
            );
            expect(after.final).to.deep.equal(before.final);
            expect(after.tip).to.deep.equal(before.tip);
            const view = await buildProofView(h, observerIndex);
            expect(view.chainWalk.valid).to.equal(true);
            expect(view.chainWalk.start!.hash).to.equal(chainAnchor!.hash);
            expect(view.chainWalk.finalized.height).to.equal(latestHeight + 2);
        });

        it("an anchor from which the milestone above no longer collects its required signers conflicts and writes nothing", async function () {
            const h = TestSession.getHarness();
            const observerIndex = 1;
            const { forkId, latestHeight } = await stageFinalBlocks(h, {
                postAnchor: true,
                finalBlocks: 1
            });
            const pruned = await readRetainedPoint(
                h,
                observerIndex,
                forkId,
                latestHeight
            );
            await h.transition.advanceState({
                count: 2,
                waitForFinalization: true
            });
            await h.assert.sync.peersInSyncWait();
            const before = await readProofState(h, observerIndex, forkId);

            // a signer the milestone's run never carries is required from it
            expect(
                await reRootOnHost(
                    h,
                    observerIndex,
                    withExtraParticipant(
                        pruned.encodedSnapshot,
                        factory.randomAddress()
                    )
                )
            ).to.equal(ReRootOutcome.Conflict);
            expect(
                await readProofState(h, observerIndex, forkId)
            ).to.deep.equal(before);
        });
    });

    describe("growth triggers", function () {
        it("whole proof bytes one below the threshold (measured size + 1) with a final point above the start → no snapshot post and no force exit", async function () {
            const shape = { tailBlocks: 2, tailDataBytes: 64, isFinal: true };
            const size = await measureProofBytes(shape);
            const outcome = await stageProofBytes({
                ...shape,
                snapshotPostProofBytes: size + 1
            });
            expect(outcome.finalHeight, "premise - finality moved").to.equal(1);
            expect(outcome.growth.proofBytes).to.equal(size);
            expect(outcome.postRequests).to.equal(0);
            expect(outcome.forceExitRequests).to.equal(0);
        });

        it("whole proof bytes at the threshold (measured size) with a final point above the start, reached by a tail block → one snapshot post, no force exit", async function () {
            const shape = { tailBlocks: 2, tailDataBytes: 64, isFinal: true };
            const size = await measureProofBytes(shape);
            const outcome = await stageProofBytes({
                ...shape,
                snapshotPostProofBytes: size
            });
            expect(outcome.finalHeight, "premise - finality moved").to.equal(1);
            expect(outcome.growth.proofBytes).to.equal(size);
            expect(outcome.postRequests).to.equal(1);
            expect(outcome.forceExitRequests).to.equal(0);
        });

        it("at the byte threshold with a final point above the start, every further change requests a snapshot post (the posting service drops repeats): further tail blocks request one each; once finality moved onto the tip and pruned the proof below the threshold nothing is requested until the proof is back at it", async function () {
            const shape = { tailBlocks: 2, tailDataBytes: 64, isFinal: true };
            const size = await measureProofBytes(shape);
            const furtherBlocks = 2;
            const outcome = await stageFinalityMoveAtByteThreshold({
                ...shape,
                snapshotPostProofBytes: size,
                furtherBlocks
            });
            const movedFinal = 1 + shape.tailBlocks + furtherBlocks;
            const afterFurther = 1 + furtherBlocks;
            expect(
                outcome.atThreshold,
                "premise - one post at the threshold"
            ).to.deep.equal({
                postRequests: 1,
                finalHeight: 1,
                isAtThreshold: true
            });
            expect(
                outcome.afterFurtherBlocks,
                "one request per further block with the same final point"
            ).to.deep.equal({
                postRequests: afterFurther,
                finalHeight: 1,
                isAtThreshold: true
            });
            expect(
                outcome.afterFinalityMove,
                "premise - the move prunes the proof below the threshold: no request"
            ).to.deep.equal({
                postRequests: afterFurther,
                finalHeight: movedFinal,
                isAtThreshold: false
            });
            expect(outcome.blocksToThreshold).to.be.greaterThan(0);
            expect(outcome.atThresholdAgain).to.deep.equal({
                postRequests: afterFurther + 1,
                finalHeight: movedFinal,
                isAtThreshold: true
            });
            expect(outcome.forceExitRequests).to.equal(0);
        });

        it("the whole proof's bytes include the unfinalized tail: with the same final point a longer or larger tail measures more, and the tracked tail block count follows the tail", async function () {
            const short = await stageProofBytes({
                snapshotPostProofBytes: Number.MAX_SAFE_INTEGER,
                tailBlocks: 1,
                tailDataBytes: 0,
                isFinal: true
            });
            const long = await stageProofBytes({
                snapshotPostProofBytes: Number.MAX_SAFE_INTEGER,
                tailBlocks: 3,
                tailDataBytes: 512,
                isFinal: true
            });
            expect(short.finalHeight).to.equal(1);
            expect(long.finalHeight).to.equal(1);
            expect(short.growth.tailBlocks).to.equal(1);
            expect(long.growth.tailBlocks).to.equal(3);
            expect(long.growth.proofBytes).to.be.greaterThan(
                short.growth.proofBytes
            );
        });

        it("whole proof bytes one below the threshold (measured size + 1) with no final point above the start → no snapshot post and no force exit", async function () {
            const shape = { tailBlocks: 2, tailDataBytes: 64, isFinal: false };
            const size = await measureProofBytes(shape);
            const outcome = await stageProofBytes({
                ...shape,
                snapshotPostProofBytes: size + 1
            });
            expect(outcome.finalHeight, "premise - nothing final").to.equal(0);
            expect(outcome.growth.proofBytes).to.equal(size);
            expect(outcome.postRequests).to.equal(0);
            expect(outcome.forceExitRequests).to.equal(0);
        });

        it("whole proof bytes exactly at the threshold (measured size) with no final point above the start (an unconfirmed tail), reached by a tail block → force exit (the early dispute) requested, no snapshot post; a further tail block requests it again (the leave service ignores a repeat)", async function () {
            const shape = { tailBlocks: 2, tailDataBytes: 64, isFinal: false };
            const size = await measureProofBytes(shape);
            const outcome = await stageProofBytes({
                ...shape,
                snapshotPostProofBytes: size,
                isFurtherBlockAppended: true
            });
            expect(outcome.finalHeight, "premise - nothing final").to.equal(0);
            expect(outcome.growth.proofBytes).to.equal(size);
            expect(outcome.postRequests).to.equal(0);
            expect(outcome.forceExitRequests).to.equal(1);
            expect(outcome.afterFurtherBlock).to.deep.equal({
                postRequests: 0,
                forceExitRequests: 2
            });
        });

        it("a last milestone one block below the chain's block bound (block zero and 30 tail blocks) → not at the bound, no force exit", async function () {
            const outcome = await stageMilestoneBound({
                tailBlocks: MAX_MILESTONE_BLOCKS - 2
            });
            expect(outcome.growth.tailBlocks).to.equal(
                MAX_MILESTONE_BLOCKS - 2
            );
            expect(outcome.isAtMilestoneBound).to.equal(false);
            expect(outcome.forceExitRequests).to.equal(0);
        });

        it("a last milestone at the chain's block bound (block zero and 31 tail blocks, 32 in total) → at the bound, force exit requested once, and a 33rd block is never appended: append fails and the tail stays", async function () {
            const outcome = await stageMilestoneBound({
                tailBlocks: MAX_MILESTONE_BLOCKS - 1,
                appendNext: true
            });
            expect(outcome.isAtMilestoneBound).to.equal(true);
            expect(outcome.nextAppend)
                .to.have.property("error")
                .that.includes("above the chain's block bound");
            expect(outcome.growth.tailBlocks).to.equal(
                MAX_MILESTONE_BLOCKS - 1
            );
            expect(outcome.forceExitRequests).to.equal(1);
        });

        it("the last milestone reaching the block bound requests force exit from that block; a peer at the bound neither authors nor takes a further block, without a verdict on its author", async function () {
            const h = TestSession.getHarness();
            const bound = 3;
            const { forkId, onlineIndices, finalHeight } =
                await stageOfflineLatestAuthor(h, {
                    peerCount: 5,
                    beforeOffline: async (online) => {
                        await recordForceExitRequests(h, online);
                        await setMilestoneBound(h, online, bound);
                    }
                });
            const requests = async () => {
                const all: ForceExitRequest[][] = [];
                for (const index of onlineIndices)
                    all.push(await readForceExitRequests(h, index));
                return all;
            };
            const tips = async (indices: number[]) => {
                const heights: (number | null)[] = [];
                for (const index of indices)
                    heights.push(
                        await h
                            .control(h.getPeer(index))
                            .query.getLatestBlockHeight(forkId)
                            .request()
                    );
                return heights;
            };
            const advance = (waitForPeers: number[]) =>
                h.transition.advanceState({
                    count: 1,
                    waitForPeers,
                    waitForFinalization: false
                });
            // the final block and the tail above it
            const atBound = finalHeight + bound - 1;

            await advance(onlineIndices);
            expect(await requests(), "below the bound").to.deep.equal(
                onlineIndices.map(() => [])
            );
            await advance(onlineIndices);
            expect(
                await requests(),
                "the block that reached the bound"
            ).to.deep.equal(
                onlineIndices.map(() => [{ forkId, tipHeight: atBound }])
            );

            // the next writer is at the bound: it authors nothing
            const writer = (await h.query.getNextPeerToWrite()).index;
            await advance([writer]);
            expect(await tips(onlineIndices), "not authored").to.deep.equal(
                onlineIndices.map(() => atBound)
            );

            // with the chain's bound back, the writer authors; the peers at
            // the lowered bound do not take its block and keep its author
            await setMilestoneBound(h, [writer], MAX_MILESTONE_BLOCKS);
            for (const index of onlineIndices)
                if (index !== writer)
                    await h
                        .control(h.getPeer(index))
                        .stub.recordIngestOutcomes()
                        .request();
            await advance([writer]);
            const authored = (await h
                .control(h.getPeer(writer))
                .query.getLatestBlockBundle(forkId)
                .request())!;
            expect(authored.height).to.equal(atBound + 1);
            const others = onlineIndices.filter((index) => index !== writer);
            // refused at the bound before inspection: no processed event,
            // the intake returns true (keep the connection)
            for (const index of others)
                await waitFor(
                    async () =>
                        (
                            await h
                                .control(h.getPeer(index))
                                .stub.getIngestOutcomeRecords()
                                .request()
                        ).some(
                            (record) =>
                                record.blockHash === authored.hash &&
                                record.outcome === "true"
                        ),
                    h.event.protocolEventTimeoutMs()
                );
            expect(await tips(others), "not taken").to.deep.equal(
                others.map(() => atBound)
            );
            for (const index of others)
                expect(
                    await h
                        .control(h.getPeer(index))
                        .query.isBlacklisted(h.getPeer(writer).address)
                        .request(),
                    `peer ${index} keeps the author`
                ).to.equal(false);
            expect(await requests(), "at that tip only").to.deep.equal(
                onlineIndices.map(() => [{ forkId, tipHeight: atBound }])
            );
        });

        it("a participant's last milestone reaching its (lowered) block bound with nothing final above the start → its real force exit starts its self-removal dispute at once: one upload by that participant, self-removal set, landed on chain", async function () {
            const h = TestSession.getHarness();
            const outcome = await forceExitIntoSelfRemovalDispute(h, "bound");
            expect(
                outcome.trigger.isAtMilestoneBound,
                "premise - the bound triggered"
            ).to.equal(true);
            expect(outcome.uploads).to.deep.equal([
                {
                    disputer: outcome.exiter,
                    forkId: h.activeForkId!,
                    selfRemoval: true,
                    isLanded: true
                }
            ]);
            expect(outcome).to.deep.include({
                isLeaveRequested: true,
                isForceExit: true,
                didIDispute: true
            });
            expect(outcome.onChainCommitments).to.be.greaterThan(0);
        });

        it("a participant's whole proof reaching its (lowered) byte threshold with nothing final above the start → its real force exit (the early dispute) starts its self-removal dispute at once: one upload by that participant, self-removal set, landed on chain", async function () {
            const h = TestSession.getHarness();
            const outcome = await forceExitIntoSelfRemovalDispute(h, "bytes");
            expect(
                outcome.trigger.isAtMilestoneBound,
                "premise - not the bound"
            ).to.equal(false);
            expect(
                outcome.trigger.proofBytes,
                "premise - the threshold was lowered from the tracked bytes"
            ).to.be.greaterThan(0);
            expect(outcome.uploads).to.deep.equal([
                {
                    disputer: outcome.exiter,
                    forkId: h.activeForkId!,
                    selfRemoval: true,
                    isLanded: true
                }
            ]);
            expect(outcome).to.deep.include({
                isLeaveRequested: true,
                isForceExit: true,
                didIDispute: true
            });
            expect(outcome.onChainCommitments).to.be.greaterThan(0);
        });

        it("a pending participant's sync whose tail passes the block bound → the progress up to the bound is taken, the rest is not, the sync abstains with no verdict on the responder, and force exit is requested at the taken tip", async function () {
            await assertSyncPastBoundKeepsProgressThenForceExit(
                TestSession.getHarness()
            );
        });

        it("a synced spectator's sync whose tail passes the block bound → no verdict on the responder; after the merge took the progress up to the bound, the spectator aborts", async function () {
            await assertSpectatorSyncPastBoundAborts(TestSession.getHarness());
        });

        it("a lagging participant's sync onto a reduced successor whose tail passes the block bound at block zero → the successor is installed at its genesis without its tail, no verdict on the responder, and force exit is requested on the successor alone", async function () {
            await assertSuccessorSyncPastBoundInstallsGenesisThenForceExit(
                TestSession.getHarness()
            );
        });

        it("at the block bound, a block for the next height whose author signature does not authenticate is refused before inspection: not taken, no verdict and the sender stays connected; a late signature on a held block still merges; a peer below the bound judges the same block and disconnects its sender", async function () {
            const h = TestSession.getHarness();
            const bound = 3;
            const { forkId, onlineIndices, offlineIndex } =
                await stageOfflineLatestAuthor(h, {
                    peerCount: 5,
                    beforeOffline: async (online) => {
                        // record-only: the bound's force exit would freeze the fork
                        await recordForceExitRequests(h, online);
                        await setMilestoneBound(h, online, bound);
                    }
                });
            for (let step = 0; step < 2; step++)
                await h.transition.advanceState({
                    count: 1,
                    waitForPeers: onlineIndices,
                    waitForFinalization: false
                });
            const [receiver, sender, judge] = onlineIndices;
            const senderAddress = h.getPeer(sender).address;
            const control = h.control(h.getPeer(receiver));
            const tip = (await control.query
                .getLatestBlockBundle(forkId)
                .request())!;
            expect(
                await readIsAtMilestoneBound(h, receiver, forkId),
                "premise - the receiver is at the bound"
            ).to.equal(true);
            const unauthentic = await craftUnauthenticBlockAbove(
                tip,
                senderAddress
            );
            const unauthenticHash = Block.fromBlockConfirmation(
                Codec.decode(unauthentic, Type.BlockConfirmation)
            ).hash;
            const outcomesAt = async (index: number) =>
                (
                    await h
                        .control(h.getPeer(index))
                        .stub.getIngestOutcomeRecords()
                        .request()
                ).filter((record) => record.blockHash === unauthenticHash);
            await control.stub.recordIngestOutcomes().request();

            await h
                .control(h.getPeer(sender))
                .byzantine.sendBlockConfirmation(
                    unauthentic,
                    h.getPeer(receiver).address
                )
                .request();
            await waitFor(
                async () => (await outcomesAt(receiver)).length === 1,
                h.event.protocolEventTimeoutMs()
            );
            expect(await outcomesAt(receiver)).to.deep.equal([
                {
                    senderAddress,
                    blockHash: unauthenticHash,
                    outcome: "true"
                }
            ]);
            expect(
                await control.query.getLatestBlockHeight(forkId).request()
            ).to.equal(tip.height);
            expect(
                await control.query.isBlacklisted(senderAddress).request()
            ).to.equal(false);
            expect(
                await control.query.isConnectedTo(senderAddress).request()
            ).to.equal(true);

            // a late signature on the held tip still merges
            const lateSignature = await signBlockHash(
                h,
                offlineIndex,
                tip.hash
            );
            await h
                .control(h.getPeer(sender))
                .byzantine.sendBlockConfirmation(
                    withConfirmationSignatures(tip.encodedBlockConfirmation, [
                        lateSignature
                    ]),
                    h.getPeer(receiver).address
                )
                .request();
            await waitFor(
                async () =>
                    (
                        await readRetainedBlock(h, receiver, tip.hash)
                    ).signers.includes(h.getPeer(offlineIndex).address),
                h.event.protocolEventTimeoutMs()
            );

            // control: with the chain's bound the same block is judged
            await setMilestoneBound(h, [judge], MAX_MILESTONE_BLOCKS);
            const judgeControl = h.control(h.getPeer(judge));
            await judgeControl.stub.recordIngestOutcomes().request();
            await h
                .control(h.getPeer(sender))
                .byzantine.sendBlockConfirmation(
                    unauthentic,
                    h.getPeer(judge).address
                )
                .request();
            await waitFor(
                async () => (await outcomesAt(judge)).length === 1,
                h.event.protocolEventTimeoutMs()
            );
            expect(await outcomesAt(judge)).to.deep.equal([
                {
                    senderAddress,
                    blockHash: unauthenticHash,
                    outcome: "true"
                }
            ]);
            await waitFor(
                async () =>
                    !(await judgeControl.query
                        .isConnectedTo(senderAddress)
                        .request()),
                h.event.protocolEventTimeoutMs()
            );
            await control.stub.restoreIngestOutcomeRecording().request();
            await judgeControl.stub.restoreIngestOutcomeRecording().request();
        });
    });

    describe("growth triggers: pipeline bound refusal", function () {
        it("at the block bound, the pipeline itself refuses a block for the next height without any signer recovery on it (no verdict, the connection kept, the tip unchanged); a peer below the bound recovers its signers to judge it", async function () {
            const h = TestSession.getHarness();
            const bound = 3;
            const { forkId, onlineIndices } = await stageOfflineLatestAuthor(
                h,
                {
                    peerCount: 5,
                    beforeOffline: async (online) => {
                        // record-only: the bound's force exit would freeze the fork
                        await recordForceExitRequests(h, online);
                        await setMilestoneBound(h, online, bound);
                    }
                }
            );
            for (let step = 0; step < 2; step++)
                await h.transition.advanceState({
                    count: 1,
                    waitForPeers: onlineIndices,
                    waitForFinalization: false
                });
            const [receiver, sender, judge] = onlineIndices;
            const control = h.control(h.getPeer(receiver));
            const tip = (await control.query
                .getLatestBlockBundle(forkId)
                .request())!;
            expect(
                await readIsAtMilestoneBound(h, receiver, forkId),
                "premise - the receiver is at the bound"
            ).to.equal(true);
            const block = await craftUnauthenticBlockAbove(
                tip,
                h.getPeer(sender).address
            );

            expect(
                await control.stub
                    .runPipelineCountingSignerRecoveries(block)
                    .request()
            ).to.deep.equal({
                keepConnection: true,
                recoveries: 0,
                tipHeight: tip.height
            });

            // control: with the chain's bound the pipeline recovers the
            // block's signers to judge it
            await setMilestoneBound(h, [judge], MAX_MILESTONE_BLOCKS);
            const judged = await h
                .control(h.getPeer(judge))
                .stub.runPipelineCountingSignerRecoveries(block)
                .request();
            expect(judged.keepConnection).to.equal(false);
            expect(judged.recoveries).to.be.greaterThan(0);
        });
    });

    describe("finality, merges and pruning", function () {
        it("late signatures on the tail move finality to the tip: one milestone remains and the blocks, snapshots and states below it are pruned", async function () {
            const h = TestSession.getHarness();
            const {
                forkId,
                observerIndex,
                offlineIndex,
                finalHeight,
                latestHeight
            } = await stageFinalThenUnfinalizedTail(h, { postAnchor: false });
            const points = [];
            for (const height of [finalHeight, finalHeight + 1, latestHeight])
                points.push(
                    await readRetainedPoint(h, observerIndex, forkId, height)
                );
            const before = await readProofState(h, observerIndex, forkId);
            expect(
                before.record!.milestones,
                "the final block followed by the unfinalized tail"
            ).to.deep.equal([points.map((point) => point.blockHash)]);
            expect(
                await readStoredPresence(h, observerIndex, points),
                "the final state and every tail state are kept"
            ).to.deep.equal([KEPT, KEPT, KEPT]);

            for (const point of points.slice(1))
                await mergeSignaturesInto(h, observerIndex, point.blockHash, [
                    await signBlockHash(h, offlineIndex, point.blockHash)
                ]);
            const after = await readProofState(h, observerIndex, forkId);

            expect(after.final!.height).to.equal(latestHeight);
            expect(after.record!.milestones).to.deep.equal([
                [points[2].blockHash]
            ]);
            expect(
                await readStoredPresence(h, observerIndex, points)
            ).to.deep.equal([PRUNED, PRUNED, KEPT]);
        });

        it("deleting an old fork keeps the full state its successor's genesis shares, and the successor takes its next block", async function () {
            expect(await deleteForkSharingItsState()).to.deep.equal({
                isOldForkHeld: false,
                isSharedStateKept: true,
                isPredecessorStateKept: true,
                successorTip: 1
            });
        });

        it("pruning keeps a full state an audit result still holds and deletes the one no owner holds", async function () {
            const h = TestSession.getHarness();
            const {
                forkId,
                observerIndex,
                offlineIndex,
                finalHeight,
                latestHeight
            } = await stageFinalThenUnfinalizedTail(h, { postAnchor: false });
            const points = [];
            for (const height of [finalHeight, finalHeight + 1, latestHeight])
                points.push(
                    await readRetainedPoint(h, observerIndex, forkId, height)
                );
            await keepPointAsAuditResult(
                h,
                observerIndex,
                forkId,
                points[1].snapshotHash
            );

            for (const point of points.slice(1))
                await mergeSignaturesInto(h, observerIndex, point.blockHash, [
                    await signBlockHash(h, offlineIndex, point.blockHash)
                ]);

            expect(
                (await readProofState(h, observerIndex, forkId)).final!.height
            ).to.equal(latestHeight);
            expect(
                await readStoredPresence(h, observerIndex, points)
            ).to.deep.equal([
                PRUNED,
                { block: false, snapshot: true, state: true },
                KEPT
            ]);
            expect(
                await readReductionState(
                    h,
                    observerIndex,
                    forkId,
                    points[1].snapshotHash
                )
            ).to.equal(points[1].state);
        });

        it("signatures merged block by block and the same signatures merged as a received proof in the other order give the same proof; a repeated merge changes nothing", async function () {
            const h = TestSession.getHarness();
            const {
                forkId,
                onlineIndices,
                offlineIndex,
                finalHeight,
                latestHeight
            } = await stageTwoObserversOfUnfinalizedTail(h);
            const [direct, received] = onlineIndices;
            const first = await readRetainedPoint(
                h,
                direct,
                forkId,
                finalHeight + 1
            );
            const second = await readRetainedPoint(
                h,
                direct,
                forkId,
                latestHeight
            );
            const firstSignature = await signBlockHash(
                h,
                offlineIndex,
                first.blockHash
            );
            const secondSignature = await signBlockHash(
                h,
                offlineIndex,
                second.blockHash
            );

            await mergeSignaturesInto(h, direct, first.blockHash, [
                firstSignature
            ]);
            await mergeSignaturesInto(h, direct, second.blockHash, [
                secondSignature
            ]);
            const merged = await readProofState(h, direct, forkId);
            await mergeSignaturesInto(h, direct, second.blockHash, [
                secondSignature
            ]);
            expect(
                await readProofState(h, direct, forkId),
                "a repeated merge"
            ).to.deep.equal(merged);

            await mergeProofInto(h, received, [
                { blockHash: second.blockHash, signatures: [secondSignature] },
                { blockHash: first.blockHash, signatures: [firstSignature] }
            ]);
            const fromProof = await readProofState(h, received, forkId);

            expect(merged.final!.height).to.equal(latestHeight);
            expect(fromProof.record).to.deep.equal(merged.record);
            expect(fromProof.final).to.deep.equal(merged.final);
            expect(fromProof.tip).to.deep.equal(merged.tip);
            expect(
                (await readRetainedBlock(h, received, second.blockHash)).signers
            ).to.deep.equal(
                (await readRetainedBlock(h, direct, second.blockHash)).signers
            );
        });

        it("a received proof whose first block needs the hop signer lookup (a departing signer outside its participants) and whose later block gets the signature that finalizes it → the proof and finality reflect every merged signature, the same as the other order; a repeated merge changes nothing", async function () {
            const lookupFirst = await stageMergeAfterHopSignerLookup(true);
            const lookupLast = await stageMergeAfterHopSignerLookup(false);

            expect(
                lookupFirst.isDepartingSignerInSecondUnion,
                "premise - the departing signer is outside block 2's participants"
            ).to.equal(false);
            expect(
                lookupFirst.before.finalHeight,
                "premise - block 2 is final, block 3 the tail"
            ).to.equal(2);
            expect(lookupFirst.secondSigners).to.deep.equal(
                lookupFirst.expectedSecondSigners
            );
            expect(lookupFirst.thirdSigners).to.deep.equal(
                lookupFirst.expectedThirdSigners
            );
            expect(lookupFirst.after.finalHeight).to.equal(3);
            expect(lookupFirst.after.runHeights).to.deep.equal(
                lookupLast.after.runHeights
            );
            expect(lookupLast.after.finalHeight).to.equal(3);
            expect(lookupFirst.afterRepeat).to.deep.equal(lookupFirst.after);
        });

        it("a merged signature by a non-participant or one the contracts reject is not stored, and the proof is unchanged", async function () {
            const h = TestSession.getHarness();
            const { forkId, observerIndex, offlineIndex, latestHeight } =
                await stageFinalThenUnfinalizedTail(h, { postAnchor: false });
            const tip = await readRetainedPoint(
                h,
                observerIndex,
                forkId,
                latestHeight
            );
            const before = await readProofState(h, observerIndex, forkId);
            const blockBefore = await readRetainedBlock(
                h,
                observerIndex,
                tip.blockHash
            );
            const outsider = await ethers.Wallet.createRandom().signMessage(
                ethers.getBytes(tip.blockHash)
            );
            const offlineSignature = await signBlockHash(
                h,
                offlineIndex,
                tip.blockHash
            );

            await mergeSignaturesInto(h, observerIndex, tip.blockHash, [
                outsider,
                withRejectedRecoveryByte(offlineSignature)
            ]);

            expect(
                await readRetainedBlock(h, observerIndex, tip.blockHash)
            ).to.deep.equal(blockBefore);
            expect(
                await readProofState(h, observerIndex, forkId)
            ).to.deep.equal(before);

            // control: the participant's accepted signature is stored
            await mergeSignaturesInto(h, observerIndex, tip.blockHash, [
                offlineSignature
            ]);
            expect(
                (await readRetainedBlock(h, observerIndex, tip.blockHash))
                    .signers
            ).to.include(h.getPeer(offlineIndex).address);
        });

        it("a synced install and a later received proof whose block carries several valid signatures of one participant and an outsider's signature → the retained block keeps the participant's first signature alone and no outsider's; the merge leaves the proof unchanged", async function () {
            const outcome = await installSyncedWithSignatureVariants();
            expect(outcome.afterInstall.confirmationSignatures).to.deep.equal([
                outcome.bSignature
            ]);
            expect(outcome.afterInstall.signers).to.deep.equal(
                outcome.expectedSigners
            );
            expect(
                outcome.afterInstall.encodedProof,
                "premise - block 1 is final and provable"
            ).to.not.equal(null);
            expect(outcome.afterMerge).to.deep.equal(outcome.afterInstall);
        });

        it("a consumed top-up adds no required signer: the fixed set's proof keeps one milestone at the tip and the chain verifies it", async function () {
            const h = TestSession.getHarness();
            const { latestHeight } = await stageConsumedTopUp(h);

            const view = await buildProofView(h, 0);

            expect(view.milestoneHeights).to.deep.equal([[latestHeight]]);
            expect(view.finalized.height).to.equal(latestHeight);
            expect(view.chainWalk.valid).to.equal(true);
            expect(view.chainWalk.finalized.height).to.equal(latestHeight);
        });
    });

    describe("merge of a detached proof", function () {
        let a: ethers.HDNodeWallet;
        let b: ethers.HDNodeWallet;
        let proof: StandaloneProof;
        let forkId: ForkId;

        beforeEach(() => {
            [a, b] = [
                ethers.Wallet.createRandom(),
                ethers.Wallet.createRandom()
            ];
            proof = installStandaloneGenesis([
                a.address as Address,
                b.address as Address
            ]);
            forkId = proof.genesis.forkID;
        });

        const heights = (stateProof: StateProofModule) => ({
            tip: stateProof.getTip(forkId)?.block.height,
            final: stateProof.getFinalPoint(forkId)?.block.height
        });

        it("a copy of a held fork takes blocks and signatures of its own: the source keeps its tip, final point and signers and reports nothing; a fork not held has no copy", async function () {
            const { stateProof } = proof;
            const [first, second] = await craftStandaloneRun(proof, a, 2);
            appendSigned(stateProof, [first]);

            const copy = stateProof.copy(forkId);
            expect(heights(copy)).to.deep.equal(heights(stateProof));
            appendSigned(copy, [second]);
            await confirmSigned(copy, first, b);

            expect(heights(copy)).to.deep.equal({ tip: 2, final: 1 });
            expect(heights(stateProof)).to.deep.equal({ tip: 1, final: 0 });
            expect(retainedSigners(proof, first.hash)).to.deep.equal([
                a.address
            ]);
            expect(stateProof.getBlock(second.hash)).to.equal(undefined);
            expect(proof.finalityReports).to.deep.equal([]);
            expect(() => stateProof.detached().copy(forkId)).to.throw();
        });

        it("a detached tip above the held one → Install, nothing changes yet; the install takes the detached tip and final point and reports the finality advance once", async function () {
            const { stateProof } = proof;
            const run = await craftStandaloneRun(proof, a, 3);
            appendSigned(stateProof, run.slice(0, 1));
            const detached = stateProof.copy(forkId);
            appendSigned(detached, run.slice(1));
            await confirmSigned(detached, run[1], b);

            expect(stateProof.merge(detached, forkId)).to.deep.equal({
                outcome: MergeOutcome.Install
            });
            expect(heights(stateProof)).to.deep.equal({ tip: 1, final: 0 });
            expect(proof.finalityReports).to.deep.equal([]);

            const install = detached.toInstall(forkId);
            expect(stateProof.isInstallable(install)).to.equal(true);
            stateProof.installFork(install);
            expect(heights(stateProof)).to.deep.equal({ tip: 3, final: 2 });
            expect(proof.finalityReports).to.deep.equal([forkId]);
        });

        it("a detached proof that starts at final block 2 and holds no block 1, another unfinalized block 1 held here → Install with no conflict: the install drops the held block 1", async function () {
            const { stateProof } = proof;
            const [held] = await craftStandaloneRun(proof, b, 1);
            const [omitted, final] = await craftStandaloneRun(proof, a, 2);
            appendSigned(stateProof, [held]);
            expect(omitted.hash).to.not.equal(held.hash);
            const detached = stateProof.detached();
            detached.installFork({
                genesis: proof.genesis,
                finalState: final.state,
                synced: {
                    point: final.snapshot,
                    block: Block.fromBlockConfirmation(final.confirmation)
                }
            });

            expect(stateProof.merge(detached, forkId)).to.deep.equal({
                outcome: MergeOutcome.Install
            });
            stateProof.installFork(detached.toInstall(forkId));
            expect(heights(stateProof)).to.deep.equal({ tip: 2, final: 2 });
            expect(stateProof.getBlock(held.hash)).to.equal(undefined);
        });

        it("a detached proof of a fork the module does not hold → Install, and it is installable", async function () {
            const detached = proof.stateProof.copy(forkId);
            const empty = proof.stateProof.detached();
            expect(empty.merge(detached, forkId)).to.deep.equal({
                outcome: MergeOutcome.Install
            });
            expect(empty.isInstallable(detached.toInstall(forkId))).to.equal(
                true
            );
            expect(empty.hasProof(forkId)).to.equal(false);
        });

        it("a detached tip at a lower block height but a higher inbound height → Install: inbound progress decides first, and the install takes it", async function () {
            const { forkId, held, incoming } = await stageRivalTips(
                { height: 3, inboundHeight: 0 },
                { height: 2, inboundHeight: 1 }
            );
            expect(held.merge(incoming, forkId)).to.deep.equal({
                outcome: MergeOutcome.Install
            });
            const install = incoming.toInstall(forkId);
            expect(held.isInstallable(install)).to.equal(true);
            held.installFork(install);
            expect(held.getTip(forkId)!.block.height).to.equal(2);
        });

        it("a detached tip at a higher block height but a lower inbound height → not installable: the held tip stays", async function () {
            const { forkId, held, incoming } = await stageRivalTips(
                { height: 2, inboundHeight: 1 },
                { height: 3, inboundHeight: 0 }
            );
            expect(held.merge(incoming, forkId)).to.deep.equal({
                outcome: MergeOutcome.Merged
            });
            expect(held.isInstallable(incoming.toInstall(forkId))).to.equal(
                false
            );
            expect(held.getTip(forkId)!.block.height).to.equal(2);
        });

        it("a detached proof with the same tip and one more signature → Merged: the held block takes the signature and the finality advance is reported once; the same merge again changes and reports nothing", async function () {
            const { stateProof } = proof;
            const run = await craftStandaloneRun(proof, a, 2);
            appendSigned(stateProof, run);
            const detached = stateProof.copy(forkId);
            await confirmSigned(detached, run[1], b);

            for (const _ of ["merge", "repeat"]) {
                expect(stateProof.merge(detached, forkId)).to.deep.equal({
                    outcome: MergeOutcome.Merged
                });
                expect(heights(stateProof)).to.deep.equal({
                    tip: 2,
                    final: 2
                });
                expect(proof.finalityReports).to.deep.equal([forkId]);
            }
            expect(retainedSigners(proof, run[1].hash)).to.deep.equal(
                [a.address, b.address].sort()
            );
        });

        it("a detached proof with the same tip and one more signature whose signer it already recovered → Merged, and neither that merge nor its repeat recovers a signer again", async function () {
            const { stateProof } = proof;
            const run = await craftStandaloneRun(proof, a, 2);
            appendSigned(stateProof, run);
            const detached = stateProof.copy(forkId);
            const observed = recordSignerRecoveries();
            try {
                await confirmSigned(detached, run[1], b);
                // premise: the detached proof recovered the new signature's signer
                expect(observed.recoveries).to.include(
                    ethers.hashMessage(ethers.getBytes(run[1].hash))
                );
                const recoveredBefore = observed.recoveries.length;
                for (const _ of ["merge", "repeat"])
                    expect(stateProof.merge(detached, forkId)).to.deep.equal({
                        outcome: MergeOutcome.Merged
                    });
                expect(observed.recoveries).to.have.length(recoveredBefore);
            } finally {
                observed.restore();
            }
            expect(retainedSigners(proof, run[1].hash)).to.deep.equal(
                [a.address, b.address].sort()
            );
        });

        it("a detached proof below the held tip → Merged: the held tail stays and the lower block takes the detached signature", async function () {
            const { stateProof } = proof;
            const run = await craftStandaloneRun(proof, a, 3);
            appendSigned(stateProof, run.slice(0, 1));
            const detached = stateProof.copy(forkId);
            await confirmSigned(detached, run[0], b);
            appendSigned(stateProof, run.slice(1));

            expect(stateProof.merge(detached, forkId)).to.deep.equal({
                outcome: MergeOutcome.Merged
            });
            expect(heights(stateProof)).to.deep.equal({ tip: 3, final: 1 });
        });

        it("a longer detached proof with another block at a held height → Conflict: nothing is taken, its run from that height and a copy of the held proof are returned, later changes of the held proof do not reach that copy", async function () {
            const { stateProof } = proof;
            const held = await craftStandaloneRun(proof, a, 2);
            const other = await craftStandaloneRun(proof, a, 3);
            const detached = stateProof.copy(forkId);
            appendSigned(detached, other);
            appendSigned(stateProof, held.slice(0, 1));

            const result = stateProof.merge(detached, forkId);
            if (result.outcome !== MergeOutcome.Conflict)
                throw new Error(`merged as ${result.outcome}`);
            expect(
                result.conflictingRuns.map((run) =>
                    run.map((block) => block.hash)
                )
            ).to.deep.equal([other.map(({ hash }) => hash)]);
            expect(heights(stateProof)).to.deep.equal({ tip: 1, final: 0 });
            expect(stateProof.getBlock(forkId, 1)!.hash).to.equal(held[0].hash);
            expect(proof.finalityReports).to.deep.equal([]);

            appendSigned(stateProof, held.slice(1));
            expect(heights(result.retained)).to.deep.equal({
                tip: 1,
                final: 0
            });
        });

        it("a further detached proof of a frozen fork → Frozen: nothing is taken", async function () {
            const { stateProof } = proof;
            const run = await craftStandaloneRun(proof, a, 2);
            appendSigned(stateProof, run.slice(0, 1));
            const detached = stateProof.copy(forkId);
            await confirmSigned(detached, run[0], b);
            appendSigned(detached, run.slice(1));
            proof.storage.disputes.storeDisputedFork(forkId, true);

            expect(stateProof.merge(detached, forkId)).to.deep.equal({
                outcome: MergeOutcome.Frozen
            });
            expect(heights(stateProof)).to.deep.equal({ tip: 1, final: 0 });
            expect(retainedSigners(proof, run[0].hash)).to.deep.equal([
                a.address
            ]);
        });

        it("a detached proof judged installable, then the held proof reaches its tip → no longer installable", async function () {
            const { stateProof } = proof;
            const run = await craftStandaloneRun(proof, a, 2);
            appendSigned(stateProof, run.slice(0, 1));
            const detached = stateProof.copy(forkId);
            appendSigned(detached, run.slice(1));
            const install = detached.toInstall(forkId);
            expect(stateProof.isInstallable(install)).to.equal(true);

            appendSigned(stateProof, run.slice(1));
            expect(stateProof.isInstallable(install)).to.equal(false);
            expect(stateProof.merge(detached, forkId)).to.deep.equal({
                outcome: MergeOutcome.Merged
            });
        });

        it("a chain anchor the held proof adopted after the detached copy started survives the install: the proof still starts at it and holds nothing below it", async function () {
            const { stateProof, storage } = proof;
            const run = await craftStandaloneRun(proof, a, 3);
            appendSigned(stateProof, run.slice(0, 2));
            const detached = stateProof.copy(forkId);
            appendSigned(detached, run.slice(2));
            const anchor = run[1].snapshot;
            expect(stateProof.reRoot(anchor)).to.equal(ReRootOutcome.Adopted);

            expect(stateProof.merge(detached, forkId)).to.deep.equal({
                outcome: MergeOutcome.Install
            });
            stateProof.installFork(detached.toInstall(forkId));
            expect(heights(stateProof)).to.deep.equal({ tip: 3, final: 2 });
            expect(
                storage.stateProof.getProof(forkId)!.startSnapshotHash
            ).to.equal(anchor.hash);
            expect(stateProof.getBlock(run[0].hash)).to.equal(undefined);
        });

        it("a signature the held proof took after the detached copy started survives the install: the held final point is kept and no finality advance is reported again", async function () {
            const { stateProof } = proof;
            const run = await craftStandaloneRun(proof, a, 3);
            appendSigned(stateProof, run.slice(0, 2));
            const detached = stateProof.copy(forkId);
            appendSigned(detached, run.slice(2));
            await confirmSigned(stateProof, run[1], b);
            expect(heights(stateProof)).to.deep.equal({ tip: 2, final: 2 });
            expect(heights(detached), "premise").to.deep.equal({
                tip: 3,
                final: 0
            });
            expect(proof.finalityReports).to.deep.equal([forkId]);

            expect(stateProof.merge(detached, forkId)).to.deep.equal({
                outcome: MergeOutcome.Install
            });
            stateProof.installFork(detached.toInstall(forkId));
            expect(heights(stateProof)).to.deep.equal({ tip: 3, final: 2 });
            expect(proof.finalityReports).to.deep.equal([forkId]);
        });
    });

    describe("finality reports", function () {
        let a: ethers.HDNodeWallet;
        let b: ethers.HDNodeWallet;
        let proof: StandaloneProof;

        beforeEach(() => {
            [a, b] = [
                ethers.Wallet.createRandom(),
                ethers.Wallet.createRandom()
            ];
            proof = installStandaloneGenesis([
                a.address as Address,
                b.address as Address
            ]);
        });

        it("a genesis install and blocks without the second signature report nothing; one signature that finalizes three blocks reports once; the same signature again reports nothing", async function () {
            const { stateProof } = proof;
            const run = await craftStandaloneRun(proof, a, 3);
            appendSigned(stateProof, run);
            expect(proof.finalityReports).to.deep.equal([]);

            await confirmSigned(stateProof, run[2], b);
            expect(
                stateProof.getFinalPoint(proof.genesis.forkID)!.block.height
            ).to.equal(3);
            expect(proof.finalityReports).to.have.lengthOf(1);

            await confirmSigned(stateProof, run[2], b);
            expect(proof.finalityReports).to.have.lengthOf(1);
        });

        it("each appended block that both participants signed reports its own advance", async function () {
            await appendStandaloneBlock(proof, { author: a, confirmers: [b] });
            expect(proof.finalityReports).to.have.lengthOf(1);
            await appendStandaloneBlock(proof, { author: b, confirmers: [a] });
            expect(proof.finalityReports).to.have.lengthOf(2);
        });

        it("an adopted chain anchor above the final point reports once; an adopted anchor at the final point, and the same anchor again, report nothing", async function () {
            const { stateProof } = proof;
            const run = await craftStandaloneRun(proof, a, 3);
            appendSigned(stateProof, run);
            expect(stateProof.reRoot(run[0].snapshot)).to.equal(
                ReRootOutcome.Adopted
            );
            expect(proof.finalityReports).to.have.lengthOf(1);

            await confirmSigned(stateProof, run[1], b);
            expect(proof.finalityReports).to.have.lengthOf(2);
            expect(stateProof.reRoot(run[1].snapshot)).to.equal(
                ReRootOutcome.Adopted
            );
            expect(stateProof.reRoot(run[1].snapshot)).to.equal(
                ReRootOutcome.Ignored
            );
            expect(proof.finalityReports).to.have.lengthOf(2);
        });
    });

    describe("signing-set transitions", function () {
        // Same-set hops skipping blocks: "late signatures on the tail move finality
        // to the tip" and "a consumed top-up adds no required signer" above
        it("a join block and the blocks after it lack one participant's signature, then a later block gets it → finality stays below the join until then; the join stays its own milestone with its run through the later block (no hop from the start over it), the later block follows, and the chain verifies the proof", async function () {
            const h = TestSession.getHarness();
            const {
                forkId,
                joinHeight: j,
                observerIndex,
                lateIndex,
                latestHeight: t
            } = await stageJoinHopWithLaterFinalPoint(h, {
                postAnchor: false,
                withholdLateBlock: true
            });
            const joiner = h.getPeer(2).address;
            const everyone = [0, 1, 2].map((index) => h.getPeer(index).address);
            expect(t, "blocks follow the join").to.be.greaterThan(j);
            const before = await readProofState(h, observerIndex, forkId);
            expect(
                before.final!.height,
                "no block from the join on is final"
            ).to.be.lessThan(j);
            expect(before.tip!.height).to.equal(t);

            const later = await readRetainedPoint(h, observerIndex, forkId, t);
            await mergeSignaturesInto(h, observerIndex, later.blockHash, [
                await signBlockHash(h, lateIndex, later.blockHash)
            ]);
            expect(
                (await readRetainedBlock(h, observerIndex, later.blockHash))
                    .signers,
                "every participant signed the later block"
            ).to.have.members(everyone);
            const view = await buildProofView(h, observerIndex);

            // the later block alone collects every signer the hop from the
            // start needs, yet the join stays its own milestone
            expect(view.startParticipants).to.not.include(joiner);
            expect(view.milestoneHeights).to.deep.equal([
                heightRange(j, t),
                [t]
            ]);
            expect(view.milestoneParticipants[0]).to.include(joiner);
            expect(view.finalized.height).to.equal(t);
            expect(view.chainWalk.valid).to.equal(true);
            expect(view.chainWalk.finalized.height).to.equal(t);
        });

        it("a join block lacking signatures, then they arrive on the join block itself → the join becomes its own milestone, the later fully signed block follows, and the chain verifies the proof", async function () {
            const h = TestSession.getHarness();
            const {
                forkId,
                joinHeight: j,
                observerIndex,
                lateIndex,
                latestHeight: t
            } = await stageJoinHopWithLaterFinalPoint(h, {
                postAnchor: false,
                withholdLateBlock: true
            });
            const missing = [0, 1, 2].filter(
                (index) => index !== observerIndex
            );
            const join = await readRetainedPoint(h, observerIndex, forkId, j);
            const later = await readRetainedPoint(h, observerIndex, forkId, t);

            await mergeSignaturesInto(h, observerIndex, later.blockHash, [
                await signBlockHash(h, lateIndex, later.blockHash)
            ]);
            const joinSignatures = [];
            for (const index of missing)
                joinSignatures.push(
                    await signBlockHash(h, index, join.blockHash)
                );
            await mergeSignaturesInto(
                h,
                observerIndex,
                join.blockHash,
                joinSignatures
            );
            const view = await buildProofView(h, observerIndex);

            expect(view.milestoneHeights).to.deep.equal([[j], [t]]);
            expect(view.finalized.height).to.equal(t);
            expect(view.chainWalk.valid).to.equal(true);
            expect(view.chainWalk.finalized.height).to.equal(t);
        });

        it("a node holding a JOIN milestone signed directly on its block installs a newer proof that proves the same JOIN through a longer run → the shorter local run is kept: the JOIN block keeps its signatures and the longer run's supporting block is not retained", async function () {
            const { before, after, seatedSigners } =
                await stageJoinInstalledThroughLongerRun();

            expect(
                before.runHeights,
                "premise - the local JOIN milestone is block 1 alone"
            ).to.deep.equal([[1]]);
            expect(before.firstSigners).to.deep.equal(seatedSigners);
            expect(after.finalHeight).to.equal(3);
            expect(after.runHeights).to.deep.equal([[1], [3]]);
            expect(after.firstSigners).to.deep.equal(seatedSigners);
            expect(after.isSecondRetained).to.equal(false);
        });

        it("a node holding a JOIN milestone installs a newer proof whose copy of the JOIN block carries other valid signatures of its author and of a held signer → the first admitted signatures stay: the held author signature and each held confirmation, none of the newer copy's", async function () {
            const { before, after } =
                await stageJoinReinstalledWithOtherSignatures();

            expect(
                after.finalHeight,
                "premise - a higher final point"
            ).to.equal(3);
            expect(
                after.runHeights,
                "premise - the JOIN milestone is retained"
            ).to.deep.equal([[1], [3]]);
            expect(after.originalSignature).to.equal(before.originalSignature);
            expect(after.confirmationSignatures).to.deep.equal(
                before.confirmationSignatures
            );
        });

        it("a participant leaves and the remaining participants sign the later blocks → the exit block stays its own milestone, the latest block follows, and the chain verifies the proof", async function () {
            const h = TestSession.getHarness();
            const {
                leaveHeight: k,
                leaverIndex,
                latestHeight
            } = await stageLeaveThenFinalBlocks(h);
            const leaver = h.getPeer(leaverIndex).address;

            const view = await buildProofView(h, 0);

            expect(view.start.hash).to.equal(view.genesisHash);
            expect(view.startParticipants).to.include(leaver);
            expect(view.milestoneHeights).to.deep.equal([[k], [latestHeight]]);
            expect(view.milestoneParticipants[0]).to.not.include(leaver);
            expect(view.milestoneSigners[0][0]).to.include(leaver);
            expect(view.milestoneParticipants[1]).to.not.include(leaver);
            expect(view.finalized.height).to.equal(latestHeight);
            expect(view.chainWalk.valid).to.equal(true);
            expect(view.chainWalk.finalized.height).to.equal(latestHeight);
        });
    });

    describe("reads", function () {
        it("every peer derives the same block-zero proof for a successor fork, whether it installed the fork or not", async function () {
            const h = TestSession.getHarness();
            const { successorForkId, release } =
                await stageUnpostedSuccessorFork(h);
            try {
                const genesis = await readEncodedGenesis(h, 0, successorForkId);
                const proofs = [];
                for (const peer of h.peers)
                    proofs.push(await readGenesisProof(h, peer.index, genesis));

                expect(
                    proofs.map((read) => read.isHeld),
                    "only peer 0 installed the successor"
                ).to.deep.equal(h.peers.map((peer) => peer.index === 0));
                const installed = proofs[0].proof!;
                expect(installed.blockHeight).to.equal(0);
                expect(installed.milestones).to.have.lengthOf(1);
                expect(
                    installed.milestones[0],
                    "block zero alone"
                ).to.have.lengthOf(1);
                expect(
                    installed.milestones[0][0].signature,
                    "block zero carries no signature"
                ).to.equal("0x");
                expect(installed.milestones[0][0].signatures).to.deep.equal([]);
                for (const read of proofs.slice(1))
                    expect(read.proof).to.deep.equal(installed);
            } finally {
                await release();
            }
        });

        it("a synced install whose final point's signers sit in the tail block above it → the install holds the final point alone, neither proof is provable yet; appending the executed tail block makes both provable, the chain verifies them and the proof ends at the tip", async function () {
            const h = TestSession.getHarness();
            const { observerIndex, height } =
                await stageFinalityFromNextBlock(h);

            const { walk, formerTip } = await reinstallFromOwnProof(
                h,
                observerIndex
            );

            expect(walk).to.deep.equal({
                isValid: true,
                finalHeight: height,
                replayBlockIndex: 1
            });
            expect(
                await readSyncedProofView(h, observerIndex),
                "the tail block and its signatures are not installed"
            ).to.deep.equal({
                isProvable: false,
                isFinalProvable: false,
                tipProofHeight: null,
                tipLastRunHeights: null,
                isTipChainVerified: false,
                isFinalChainVerified: false,
                finalHeight: height,
                tipHeight: height,
                nextHeight: height + 1,
                isNextHeightHeld: false
            });
            expect(await appendEntry(h, observerIndex, formerTip)).to.equal(
                null
            );
            expect(await readSyncedProofView(h, observerIndex)).to.deep.equal({
                isProvable: true,
                isFinalProvable: true,
                tipProofHeight: height + 1,
                tipLastRunHeights: [height, height + 1],
                isTipChainVerified: true,
                isFinalChainVerified: true,
                finalHeight: height,
                tipHeight: height + 1,
                nextHeight: height + 2,
                isNextHeightHeld: false
            });
        });

        it("a participant's synced install whose tail block is not executed, then the final block's missing signature merged → the proof through the tip is its executed view, a last milestone of the final block alone that the chain verifies; its dispute submits that view and lands on chain", async function () {
            const h = TestSession.getHarness();
            const { forkId, observerIndex, height } =
                await stageFinalityFromNextBlock(h);
            await reinstallFromOwnProof(h, observerIndex);
            const final = await readRetainedPoint(
                h,
                observerIndex,
                forkId,
                height
            );

            // peer 0's signature, the one block `height` misses
            await mergeSignaturesInto(h, observerIndex, final.blockHash, [
                await signBlockHash(h, 0, final.blockHash)
            ]);

            expect(await readSyncedProofView(h, observerIndex)).to.deep.equal({
                isProvable: true,
                isFinalProvable: true,
                tipProofHeight: height,
                tipLastRunHeights: [height],
                isTipChainVerified: true,
                isFinalChainVerified: true,
                finalHeight: height,
                tipHeight: height,
                nextHeight: height + 1,
                isNextHeightHeld: false
            });
            expect(await submitOwnViewDispute(h, observerIndex)).to.deep.equal({
                isLanded: true,
                isTipProof: true,
                lastRunHeights: [height]
            });
        });

        it("a synced install whose tail block is not executed → a sync request is answered as a responder still syncing, never with the unexecuted tail block; once the executed view proves the final point the served tail is the final block alone", async function () {
            const h = TestSession.getHarness();
            const { forkId, observerIndex, height } =
                await stageFinalityFromNextBlock(h);
            await reinstallFromOwnProof(h, observerIndex);

            expect(
                await readServedLastRunHeights(h, observerIndex),
                "still syncing"
            ).to.equal(null);

            const final = await readRetainedPoint(
                h,
                observerIndex,
                forkId,
                height
            );
            await mergeSignaturesInto(h, observerIndex, final.blockHash, [
                await signBlockHash(h, 0, final.blockHash)
            ]);
            expect(
                await readServedLastRunHeights(h, observerIndex)
            ).to.deep.equal([height]);
        });

        it("a spectator's synced install with its tail block replayed, then that block's author equivocates at its height through the pipeline → the double sign is detected against the replayed block and the spectator takes its fraud response: it stops following the channel", async function () {
            const h = TestSession.getHarness();
            const { spectatorIndex, height, tail } =
                await stageSpectatorReplayedTail(h);
            const view = await readSyncedProofView(h, spectatorIndex);
            expect(view.isProvable, "premise - provable").to.equal(true);
            expect(view.finalHeight).to.equal(height);
            expect(view.tipHeight).to.equal(height + 1);

            const ingest = await ingestEquivocatedTail(h, spectatorIndex, tail);

            expect(ingest.firedHooks).to.deep.equal(["doubleSignDetected"]);
            expect(ingest.isAborted, "the spectator's fraud response").to.equal(
                true
            );
            await h.event.waitForPeers("onAbort", [spectatorIndex], 1);
        });

        it("a participant's synced install with its tail block replayed, then that block's author equivocates at its height through the pipeline → the double sign is detected against the replayed block and a double-sign fraud proof stored; the other block is not appended and the proof stays unchanged", async function () {
            const h = TestSession.getHarness();
            const { forkId, observerIndex, height } =
                await stageFinalityFromNextBlock(h);
            const { formerTip: tail } = await reinstallFromOwnProof(
                h,
                observerIndex
            );
            expect(await appendEntry(h, observerIndex, tail)).to.equal(null);
            const before = await readProofState(h, observerIndex, forkId);
            expect(before.final!.height, "premise - final").to.equal(height);
            expect(before.tip!.height, "premise - tip").to.equal(height + 1);

            const ingest = await ingestEquivocatedTail(h, observerIndex, tail);

            expect(ingest).to.deep.equal({
                firedHooks: ["doubleSignDetected"],
                fraudProofType: String(
                    toSolidityFraudProofType(FraudProofType.BlockDoubleSign)
                ),
                isAborted: false,
                isAppended: false
            });
            expect(
                await readProofState(h, observerIndex, forkId)
            ).to.deep.equal(before);
        });

        it("a synced install of overlapping runs whose exit hop needs the departing signer's signature on the first occurrence of a block the final milestone repeats without it → the retained block holds both occurrences' signatures, not the outsider's also on the first, and the final point is provable", async function () {
            const { proof, secondHash, signers, outsider } =
                await installOverlappingExitRuns();
            const forkId = proof.genesis.forkID;

            const retained = retainedSigners(proof, secondHash);
            expect(retained).to.deep.equal(signers);
            expect(retained).to.not.include(outsider);
            const final = proof.stateProof.getProof(forkId, ProofScope.Final);
            expect(final?.blockHeight).to.equal(2);
            expect(
                final!.stateProof.milestones,
                "the exit hop stays its own milestone"
            ).to.have.lengthOf(2);
            expect(proof.stateProof.getProof(forkId)?.blockHeight).to.equal(2);
        });

        it("with no milestone above the start there is no final-only proof, and a non-genesis snapshot is refused", async function () {
            const h = TestSession.getHarness();
            const { forkId, anchor, latestHeight } = await stageFinalBlocks(h, {
                postAnchor: true,
                finalBlocks: 0
            });

            const state = await readProofState(h, 1, forkId);

            expect(state.record!.startSnapshotHash).to.equal(anchor!.hash);
            expect(state.final!.height).to.equal(latestHeight);
            expect(state.finalProof).to.equal(null);
            expect(
                state.tipProof!.milestones,
                "the start's block alone"
            ).to.deep.equal([[state.tipProof!.milestones[0][0]]]);
            expect(await tryGetProofOfFinalSnapshot(h, 1)).to.match(
                /getGenesisProof takes a fork genesis/
            );
        });

        it("the participant union of block one, from the snapshots the module holds, equals direct computation with the same snapshots", async function () {
            const [a, b] = [
                ethers.Wallet.createRandom(),
                ethers.Wallet.createRandom()
            ];
            const proof = installStandaloneGenesis([a.address as Address]);
            const { snapshot } = await appendStandaloneBlock(proof, {
                author: a,
                participants: [a.address as Address, b.address as Address]
            });
            const direct = getParticipantsUnion(proof.genesis, snapshot);
            const coordinates = { forkId: proof.genesis.forkID, height: 1 };
            expect(
                proof.stateProof.getParticipantsUnion(coordinates)
            ).to.deep.equal(direct);
            expect(
                proof.stateProof.getParticipantsUnion(
                    coordinates,
                    snapshot.hash
                )
            ).to.deep.equal(direct);
            expect(direct).to.deep.equal([a.address, b.address]);
        });

        it("returns no previous block when the predecessor is absent", async function () {
            const proof = installStandaloneGenesis([
                ethers.Wallet.createRandom().address as Address
            ]);
            const forkId = proof.genesis.forkID;
            // height > 1 -> the block at height - 1 is not held
            expect(
                proof.stateProof.getPrevious({ forkId, height: 3 }).block
            ).to.equal(undefined);
            // height 0 -> block zero has no predecessor
            expect(
                proof.stateProof.getPrevious({ forkId, height: 0 }).block
            ).to.equal(undefined);
        });

        it("returns block zero as the previous block of block one", async function () {
            const proof = installStandaloneGenesis([
                ethers.Wallet.createRandom().address as Address
            ]);
            const forkId = proof.genesis.forkID;
            const { previous, blockZero } = {
                previous: proof.stateProof.getPrevious({
                    forkId,
                    height: 1
                }).block,
                blockZero: proof.stateProof.getBlock(forkId, 0)!
            };
            expect(previous?.hash).to.equal(blockZero.hash);
        });

        describe("getPrevious: the snapshot the block below commits to", function () {
            let genesisSnapshot: StateSnapshot;
            let blockSnapshot: StateSnapshot;
            let forkId: ForkId;
            let stateProof: StateProofModule;

            beforeEach(async () => {
                const author = ethers.Wallet.createRandom();
                // block one misses the second participant: not final, so
                // block zero stays below it
                const proof = installStandaloneGenesis([
                    author.address as Address,
                    ethers.Wallet.createRandom().address as Address
                ]);
                ({ snapshot: blockSnapshot } = await appendStandaloneBlock(
                    proof,
                    { author }
                ));
                genesisSnapshot = proof.genesis;
                forkId = genesisSnapshot.forkID;
                stateProof = proof.stateProof;
            });

            // the snapshot at `coordinates`, read as the predecessor's of the next height
            const getStateSnapshot = ({ forkId, height }: BlockCoordinates) =>
                stateProof.getPrevious({ forkId, height: height + 1 }).snapshot;

            it("should return genesis state snapshot at height 0 (block zero)", async () => {
                const coordinates: BlockCoordinates = {
                    forkId: forkId,
                    height: 0
                };

                const result = getStateSnapshot(coordinates);

                expect(result).to.not.be.undefined;
                expect(result?.toStruct()).to.deep.equal(
                    genesisSnapshot.toStruct()
                );
            });

            it("should return no state snapshot when height is any negative number", async () => {
                const coordinates: BlockCoordinates = {
                    forkId: forkId,
                    // Random height between -200 and -100
                    height: Math.floor(Math.random() * 100) - 200
                };

                expect(getStateSnapshot(coordinates)).to.be.undefined;
            });

            it("should return state snapshot from block when height >= 0", async () => {
                const coordinates: BlockCoordinates = {
                    forkId: forkId,
                    height: 1
                };

                const result = getStateSnapshot(coordinates);

                expect(result).to.not.be.undefined;
                expect(result?.toStruct()).to.deep.equal(
                    blockSnapshot.toStruct()
                );
            });

            it("genesis snapshot doesn't exist", async () => {
                const nonExistentForkId =
                    "0x9999999999999999999999999999999999999999999999999999999999999999";

                expect(
                    getStateSnapshot({
                        forkId: nonExistentForkId,
                        height: 0
                    })
                ).to.be.undefined;
            });

            it("block confirmation doesn't exist", async () => {
                expect(
                    getStateSnapshot({
                        forkId: forkId,
                        height: 999 // Non-existent height
                    })
                ).to.be.undefined;
            });

            it("correct block height, wrong forkId", async () => {
                const wrongForkId =
                    "0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef";
                expect(
                    getStateSnapshot({
                        forkId: wrongForkId,
                        height: 1
                    })
                ).to.be.undefined;
            });

            it("modifying retrieved snapshot doesn't affect stored snapshot", async () => {
                const coordinates: BlockCoordinates = {
                    forkId: forkId,
                    height: 1
                };

                const snapshot1 = getStateSnapshot(coordinates);
                const orignalHash = snapshot1!.hash;
                expect(snapshot1).to.deep.equal(blockSnapshot);

                // Modify the retrieved snapshot's snapshotData
                snapshot1!.snapshotData.latestInboundMessageBlockHash = "0x11";
                snapshot1!.snapshotData.latestOutboundMessageBlockHash = "0x22";

                // Get snapshot second time
                const snapshot2 = getStateSnapshot(coordinates);
                expect(snapshot2).to.not.be.undefined;

                // Assert that the stored snapshot was not affected by the modification
                expect(snapshot2!.hash).to.equal(orignalHash);
                expect(snapshot2!.toStruct()).to.deep.equal(
                    blockSnapshot.toStruct()
                );
                expect(snapshot2!.toStruct()).to.not.equal(
                    snapshot1!.toStruct()
                );
            });
        });
    });
});
