import Block from "@/models/Block";
import StateSnapshot from "@/models/StateSnapshot";
import type { SyncRequest } from "@/rpc/network/services/spectate/syncMessages";
import { SyncVerdict } from "@/rpc/network/services/spectate/syncVerdict";
import { Status } from "@/types";
import { Codec, hash, Type } from "@/utils";
import { connectJoinerBehindServedHead } from "@test/fixtures/ChainHeadStaging";
import {
    applyConflictingSyncProof,
    applyConflictingSyncProofOnSpectator,
    assertOnlySlashed,
    DOUBLE_SIGN_PROOF
} from "@test/fixtures/ConflictingSyncProofStaging";
import {
    appendForgedInboundSuccessor,
    applyDisputeWindowInboundSyncPayload,
    forgeWindowConfirmationSignatures,
    forgeWindowReductionInputs,
    recoverWindowDisputesAfterSyncPastFork,
    redirectDisputesToChannelWithoutWindow,
    redirectDisputesToForkWithoutWindow
} from "@test/fixtures/DisputeWindowInboundSyncStaging";
import {
    applyForgedGenesisPastChainGenesis,
    applyGenesisCaseWindowSyncPayload,
    applyGenesisOnlySyncPayload,
    applySyncPayloadOverFirstBlockSnapshot,
    forgeWindowGenesisTimestamp
} from "@test/fixtures/GenesisTimestampSyncStaging";
import {
    applyAnchoredSyncPayload,
    forgedOutboundBlock,
    stageAnchoredSyncPayload
} from "@test/fixtures/HistoricSyncStaging";
import { applySyncFromChainAheadResponder } from "@test/fixtures/LaggingChainViewSyncStaging";
import { askSyncingParticipantOpenEndedAndPinned } from "@test/fixtures/MilestoneSyncStaging";
import {
    probeOldForkBlockSentAfterForkChange,
    syncLeftForkAfterWindowCleared,
    syncLeftForkFromStillSyncingResponder
} from "@test/fixtures/OldForkSyncStaging";
import {
    answerSyncOnAllKilledWindow,
    applyDisputedSyncPayload,
    applyServedSyncPayload,
    applySyncPayload,
    applySyncPayloadServedBeforeAdoption,
    assertBatchedSyncFinality,
    assertComputedSuccessorSync,
    assertConcurrentPinnedRequests,
    assertDelayedAnswerForDeletedForkNotReinstalled,
    assertFailedSyncInstallPersistsNothing,
    assertPinnedHeight,
    assertQueuedSuccessorBlockSurvivesSyncInstall,
    assertServedWindowTurnedFinalDuringComputation,
    assertSourceForkBlockArrivingDuringSuccessorInstallDroppedSilently,
    fetchServedSyncPayload,
    openSelfRemovalDispute,
    proveQueuedSuccessorBlockBySources,
    reduceWindowOnChain,
    stageWindowWithKilledDispute,
    syncAcrossServedWindowClearedDuringComputation
} from "@test/fixtures/PinnedSyncStaging";
import {
    syncPinnedToLeftFork,
    syncStaleResponderAtStaleAndTipHeight
} from "@test/fixtures/SharedSyncAttemptStaging";
import {
    applyReshapedSyncPayload,
    assertOverLimitResponderAnswersStillSyncing,
    assertOverLimitResponderFailsPinnedTarget,
    assertResponderAboveAnswerLimitAnswersStillSyncing,
    assertResponderAboveWindowLimitAdoptsFork,
    assertSpectatorAboveWindowLimitPostsNothing,
    withDisputeWindows,
    withExcessMilestoneSnapshot,
    withProofBytes,
    withStartSnapshotBytes,
    withLastMilestoneBlocks,
    withAnswerBytes
} from "@test/fixtures/SyncAdmissionStaging";
import { applyOnFreshRequester } from "@test/fixtures/SyncProofStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ethers } from "ethers";

describe("Unit: SpectateService", function () {
    it("two identical sync requests at once → each gets its own answer and both succeed", async () => {
        await assertConcurrentPinnedRequests(TestSession.getHarness(), "same");
    });
    it("a sync request at once with one for a lower height → each gets its own answer and both succeed", async () => {
        await assertConcurrentPinnedRequests(TestSession.getHarness(), "lower");
    });
    it("two sync requests at once that the responder refuses → both fail without a verdict on its proof, and their one connection is struck once", async () => {
        await assertConcurrentPinnedRequests(
            TestSession.getHarness(),
            "failure"
        );
    });
    it("two sync requests at once whose connection is lost before the answers → both fail without a verdict on a proof, and the one lost connection is struck once", async () => {
        await assertConcurrentPinnedRequests(TestSession.getHarness(), "lost");
    });

    it("sync batches finality reads for two supplied windows before rejection", async function () {
        await assertBatchedSyncFinality(TestSession.getHarness());
    });
    it("old-fork sync requested while the responder's successor installation is held → the answer computes the successor from the disputed fork's window without waiting: synced without either blacklist", async function () {
        await assertComputedSuccessorSync(TestSession.getHarness(), "held");
    });
    it("successor sync succeeds before its genesis is installed without either blacklist", async function () {
        await assertComputedSuccessorSync(TestSession.getHarness(), "computed");
    });
    it("a successor sync whose install read fails after the VM write → throws, the VM is restored, nothing of the payload is stored, the fork, its proof and the status stay and the successor is not held", async function () {
        await assertFailedSyncInstallPersistsNothing(TestSession.getHarness());
    });
    it("a successor block's queue timeout running while the sync install is held → no successor history is visible before the install; then the block is stored on the installed successor, no sender blacklisted", async function () {
        await assertQueuedSuccessorBlockSurvivesSyncInstall(
            TestSession.getHarness()
        );
    });
    it("a source-fork block reaching the intake of an observer still on the source fork while its successor install is held, the install then committing the successor → the block arrived before the fork change: dropped with no verdict, the sender neither blacklisted nor struck, the block not queued", async function () {
        await assertSourceForkBlockArrivingDuringSuccessorInstallDroppedSilently(
            TestSession.getHarness()
        );
    });
    it("a successor block's queue timeout on an observer still on the source fork (the block's fork unknown to it at arrival) → each sender is asked once for that exact fork at the block's height and proves it: both syncs succeed; no blacklist or strike, the observer moves to the successor and stores the block", async function () {
        const proven = await proveQueuedSuccessorBlockBySources(
            TestSession.getHarness()
        );
        expect(proven).to.deep.equal({
            observerForkId: proven.successor,
            successor: proven.successor,
            blacklisted: [],
            strikes: 0,
            requests: proven.sources.map((peer) => ({
                peer,
                forkId: proven.successor,
                height: 1,
                result: {
                    verdict: SyncVerdict.Verified,
                    provenForkId: proven.successor
                }
            })),
            sources: proven.sources
        });
    });
    it("a served window turning final on chain between the answer's finality read and its window computation, its inputs deleted at the cleanup boundary → the answer follows the final result: synced onto the successor without either blacklist", async function () {
        await assertServedWindowTurnedFinalDuringComputation(
            TestSession.getHarness()
        );
    });
    it("a served window cleared on chain by a same-fork snapshot post on its successor between the answer's disputed read and its commitment read → the answer starts again from the chain's fresh snapshot and serves without a revert: synced onto the successor, no strike and neither blacklist", async function () {
        const observed = await syncAcrossServedWindowClearedDuringComputation(
            TestSession.getHarness()
        );
        expect(
            {
                isWindowOnChainAtHold: observed.isWindowOnChainAtHold,
                isWindowOnChainAfterPost: observed.isWindowOnChainAfterPost,
                isForkDisputedAfterPost: observed.isForkDisputedAfterPost
            },
            "premise - the window was on chain at the hold and cleared before the release"
        ).to.deep.equal({
            isWindowOnChainAtHold: true,
            isWindowOnChainAfterPost: false,
            isForkDisputedAfterPost: false
        });
        expect({
            verdict: observed.result.verdict,
            observerForkId: observed.observerForkId,
            observerStrikesOnSource: observed.observerStrikesOnSource,
            isSourceBlacklisted: observed.isSourceBlacklisted,
            isObserverBlacklisted: observed.isObserverBlacklisted
        }).to.deep.equal({
            verdict: SyncVerdict.Verified,
            observerForkId: observed.successor,
            observerStrikesOnSource: 0,
            isSourceBlacklisted: false,
            isObserverBlacklisted: false
        });
    });
    it("a served window the chain retains with every commitment killed → the answer reads the window once and fails as it cannot prove the tip: no restart", async function () {
        const observed = await answerSyncOnAllKilledWindow(
            TestSession.getHarness()
        );
        expect(
            {
                isWindowRetained: observed.isWindowRetained,
                isEveryCommitmentKilled: observed.isEveryCommitmentKilled,
                isForkDisputed: observed.isForkDisputed
            },
            "premise - the killed window stays on chain and the fork disputed"
        ).to.deep.equal({
            isWindowRetained: true,
            isEveryCommitmentKilled: true,
            isForkDisputed: true
        });
        expect({
            threw: observed.threw,
            windowReads: observed.windowReads
        }).to.deep.equal({
            threw: `generateSyncPayload - reduce data unavailable for disputed fork ${observed.forkId}`,
            windowReads: 1
        });
    });
    it("a verified answer for the active fork held before its merge while that fork is disputed, reduced final on chain and deleted at its cleanup boundary → not installed again: the sync abstains, the requester stays on the successor and holds nothing of the deleted fork, neither side blacklisted", async function () {
        await assertDelayedAnswerForDeletedForkNotReinstalled(
            TestSession.getHarness()
        );
    });
    it("pinned sync serves the exact current height", async function () {
        await assertPinnedHeight(TestSession.getHarness(), 0);
    });
    it("pinned sync serves a newer proof than the requested height", async function () {
        await assertPinnedHeight(TestSession.getHarness(), -1);
    });
    it("pinned sync refuses a height above the available proof", async function () {
        await assertPinnedHeight(TestSession.getHarness(), 1);
    });
    it("pinned sync rejects a valid proof below the requested minimum", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 0);
        await h.transition.advanceState({
            count: 2,
            waitForPeers: [0, 1, 2],
            waitForFinalization: true
        });
        const result = await h.execOnHost(
            h.getPeer(2),
            async (sm, { source }) => {
                const request = { channelId: sm.channelId, forkId: sm.forkId };
                const response = await sm.p2pManager.remoteRpc.spectateService
                    .onSpectateRequest(request)
                    .request(source);
                if (!("encodedSyncPayload" in response)) {
                    throw new Error("responder still syncing");
                }
                return sm.p2pManager.localRpc.spectate
                    .spectateAnsweredWith(String(response.encodedSyncPayload))
                    .requestSync(
                        source,
                        sm.channelId,
                        sm.forkId,
                        sm.stateProof.getNextBlockHeight(sm.forkId) + 1
                    );
            },
            { source: h.getPeer(0).address }
        );
        expect(result).to.deep.equal({
            verdict: SyncVerdict.Rejected,
            reason: "proved height is below request"
        });
    });

    it("plain pinned sync accepts a proved successor of the requested fork", async function () {
        const pinned = await syncPinnedToLeftFork(
            TestSession.getHarness(),
            "zero"
        );
        expect(
            pinned.isSuccessor,
            "premise - the source left the fork"
        ).to.equal(true);
        expect(pinned.result).to.deep.equal({
            verdict: SyncVerdict.Verified,
            provenForkId: pinned.successor
        });
        expect(pinned.observerForkId).to.equal(pinned.successor);
        expect(pinned.isSourceBlacklisted).to.equal(false);
    });
    it("a sync pinned to a disputed fork at a height above its responder's successor tip (the successor restarted the numbering) → the responder serves the proven successor and the requester accepts it: synced onto the successor, the source not blacklisted", async function () {
        const pinned = await syncPinnedToLeftFork(
            TestSession.getHarness(),
            "aboveSuccessorTip"
        );
        expect(
            pinned.isSuccessor,
            "premise - the source left the fork"
        ).to.equal(true);
        expect(
            pinned.pinnedHeight,
            "premise - the height is above the successor's tip"
        ).to.be.greaterThan(pinned.successorTipHeight);
        expect(pinned.result).to.deep.equal({
            verdict: SyncVerdict.Verified,
            provenForkId: pinned.successor
        });
        expect(pinned.observerForkId).to.equal(pinned.successor);
        expect(pinned.isSourceBlacklisted).to.equal(false);
    });
    it("a spectator receives an unknown-fork block sent after its current fork was in place: the sender serves a valid latest-fork proof, not the block's fork, so it is blacklisted and the spectator aborts", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 0);
        const spectator = h.getPeer((await h.join.addSpectatorWait()).index);
        const probed = await probeOldForkBlockSentAfterForkChange(
            h,
            {
                requester: spectator,
                sender: h.getPeer(1),
                author: h.getPeer(0)
            },
            { waitForAbort: true }
        );
        expect(probed).to.deep.equal({
            // the proof itself is valid: the sender is judged by its block
            rejections: [],
            provenSources: 0,
            isSenderBlacklisted: true,
            senderStrikes: 0,
            authorStrikes: 0,
            isRequesterBlacklistedBySender: false,
            isRequesterAborted: true
        });
    });
    describe("a sync pinned to a left fork the chain no longer links", function () {
        it("a left fork whose window the successor's snapshot post cleared → the responder serves the verified successor and the requester accepts it: synced, neither side blacklists or strikes the other", async function () {
            const { isLeftWindowCleared, sync, successor } =
                await syncLeftForkAfterWindowCleared(TestSession.getHarness());
            expect(
                isLeftWindowCleared,
                "premise - the left fork's window is cleared"
            ).to.equal(true);
            expect(sync.result).to.deep.equal({
                verdict: SyncVerdict.Verified,
                provenForkId: successor
            });
            expect(sync.rejections).to.deep.equal([]);
            expect(sync.isResponderBlacklisted).to.equal(false);
            expect(sync.strikes).to.equal(0);
            expect(sync.isRequesterBlacklisted).to.equal(false);
            expect(sync.requesterForkId).to.equal(successor);
        });
        it("right after the fork's start, a responder that cannot prove a block on the latest fork (still syncing) → rejected and blacklisted at once, no grace; it does not blacklist the requester", async function () {
            const sync = await syncLeftForkFromStillSyncingResponder(
                TestSession.getHarness()
            );
            expect(sync.result.verdict).to.equal(SyncVerdict.Rejected);
            expect(sync.rejections).to.deep.equal([
                "still syncing against the requested height"
            ]);
            expect(sync.isResponderBlacklisted).to.equal(true);
            expect(sync.isRequesterBlacklisted).to.equal(false);
        });
    });
    it("a still-syncing responder asked at once open-ended and for the requester's tip height → each request is judged by itself: the open-ended one has no consequence, the pinned one is rejected and blacklists the responder once with no strike; the participant requester does not abort", async function () {
        const h = TestSession.getHarness();
        const { tipHeight, ...asked } =
            await askSyncingParticipantOpenEndedAndPinned(h);
        expect(asked).to.deep.equal({
            results: [
                { verdict: SyncVerdict.ResponderSyncing },
                {
                    verdict: SyncVerdict.Rejected,
                    reason: "still syncing against the requested height"
                }
            ],
            requestedHeights: [null, tipHeight],
            blacklistCount: 1,
            strikes: 0,
            isConnected: false,
            isBlacklisted: true,
            requesterStatus: Status.PARTICIPATING,
            isRequesterAborted: false
        });
    });
    it("a valid proof below the chain's anchor asked for at once at its own height and at the requester's higher tip → no verdict for the first request; the second is rejected and blacklists the responder once with no strike", async function () {
        const asked = await syncStaleResponderAtStaleAndTipHeight(
            TestSession.getHarness()
        );
        expect(
            asked.tipHeight,
            "premise - the tip is above the served proof"
        ).to.be.greaterThan(asked.staleHeight);
        expect(asked.requestedHeights).to.deep.equal([
            asked.staleHeight,
            asked.tipHeight
        ]);
        expect(asked.results).to.deep.equal([
            { verdict: SyncVerdict.Abstained },
            {
                verdict: SyncVerdict.Rejected,
                reason: "proved height is below request"
            }
        ]);
        expect(asked.blacklistCount).to.equal(1);
        expect(asked.isBlacklisted).to.equal(true);
        expect(asked.strikes).to.equal(0);
    });
    describe("sync request policy", function () {
        const channelId = ethers.id("spectate-policy-channel");
        const initial: SyncRequest = { channelId };
        const recovery: SyncRequest = {
            channelId,
            forkId: ethers.id("spectate-policy-fork"),
            blockHeight: 7
        };

        it("one sync request supports initial load and exact recovery", function () {
            expect(initial).to.deep.equal({ channelId });
            expect(recovery).to.include({ blockHeight: 7 });
            expect(recovery.forkId).to.equal(ethers.id("spectate-policy-fork"));
            expect(initial).not.to.have.any.keys("timeoutMs", "sentAt");
        });

        it("a synced spectator that gets an undecodable payload from a participant → the participant blacklisted, the spectator aborts", async function () {
            const h = TestSession.getHarness();
            const prepared = await h.scenario.syncSpectatorAndPrepareJoin(0);
            const responder = h.getPeer(0);
            // an abort's disposal is held: the spectator is still read after it
            const releaseDisposal = await h.rpcStub.holdRuntimeDisposal(
                prepared.joiner.index
            );
            const restore = await h.rpcStub.stubSpectateJunkPayload([
                responder.index
            ]);
            try {
                await h
                    .control(prepared.joiner)
                    .spectate.startSync(
                        responder.address,
                        prepared.expectedForkId,
                        0
                    )
                    .request();
                await waitFor(
                    () =>
                        h
                            .control(prepared.joiner)
                            .query.isBlacklisted(responder.address)
                            .request(),
                    h.event.protocolEventTimeoutMs()
                );
                await h.event.waitForPeers(
                    "onAbort",
                    [prepared.joiner.index],
                    1
                );
            } finally {
                await restore();
                await releaseDisposal();
            }
        });

        it("a participant whose responder answers with an empty payload and no still-syncing note → rejected, answer without a payload, responder blacklisted, the requester's view unchanged", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetup();
            const forkId = h.activeForkId!;
            const requester = h.getPeer(2);
            const responder = h.getPeer(0);
            const responderStub = h.control(responder).stub;
            await responderStub.stubSpectatePayload("").request();
            try {
                const observed = await h
                    .control(requester)
                    .stub.observeSync(responder.address, forkId, null)
                    .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
                expect(observed.result).to.deep.equal({
                    verdict: SyncVerdict.Rejected,
                    reason: "answer without a payload"
                });
                expect(observed.rejections).to.deep.equal([
                    "answer without a payload"
                ]);
                expect(observed.blacklisted).to.equal(true);
                expect(observed.after).to.deep.equal(observed.before);
            } finally {
                await responderStub.restoreSpectateStaleProof().request();
            }
        });
    });

    describe("applySyncResponse", function () {
        it("a dispute opens on the pinned fork after the proof was served → a participant takes nothing, responder neither rejected nor blacklisted", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetup();
            const forkId = h.activeForkId!;
            const responder = h.getPeer(0);
            const requester = h.getPeer(2);

            const latestHeight = await h
                .control(responder)
                .query.getLatestBlockHeight(forkId)
                .request();
            expect(latestHeight).to.not.equal(null);
            const payload = await h
                .control(responder)
                .spectate.generateSyncPayload(
                    h.channelId,
                    forkId,
                    latestHeight!
                )
                .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
            expect(payload).to.not.equal(null);
            const decodedPayload = Codec.decode(
                payload!.encodedSyncPayload,
                Type.SyncPayload
            );
            // the proof advances the fork, and the fork was undisputed when
            // the proof was served
            expect(decodedPayload.milestoneSnapshots.length).to.be.greaterThan(
                0
            );
            expect(decodedPayload.disputeWindows).to.deep.equal([]);

            await h.tamper.postTamperedDispute(1, (dispute) => {
                dispute.input.stateProof.milestones = [];
            });
            const killPeriod = await h.query.killPeriod(
                forkId,
                requester.index
            );
            expect(killPeriod.windowExists).to.equal(true);
            expect(killPeriod.isExpired).to.equal(false);

            const stub = h.control(requester).stub;
            await stub.recordSyncRejections().request();
            try {
                const accepted = await h
                    .control(requester)
                    .spectate.applySyncResponse(
                        responder.address,
                        forkId,
                        latestHeight!,
                        payload!.encodedSyncPayload
                    )
                    .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
                expect(accepted).to.equal(false);
                expect(
                    await stub.restoreRecordedSyncRejections().request()
                ).to.deep.equal([]);
                expect(
                    await h
                        .control(requester)
                        .query.isBlacklisted(responder.address)
                        .request()
                ).to.equal(false);
            } finally {
                await stub.restoreRecordedSyncRejections().request();
            }

            await h.dispute.resolveDisputeWait({ forkId });
        });

        it("the same-fork target snapshot lands before validation → accepts the proof", async function () {
            const h = TestSession.getHarness();
            // Create the requester before genesis starts the block-zero deadline.
            // It must precede every block without spending that deadline on worker startup.
            await h.setup(5);
            const participantIndices = [0, 1, 2, 3];
            const forkId =
                await h.lifecycle.openChannelForParticipants(
                    participantIndices
                );
            const requester = h.getPeer(4);
            await h.network.blacklistAndDisconnectPeer(requester.index);
            for (const peerIndex of participantIndices) {
                await h
                    .control(h.getPeer(peerIndex))
                    .stub.stubPostStateSnapshot()
                    .request();
            }

            await h.transition.advanceState({
                count: 2,
                waitForPeers: participantIndices,
                waitForFinalization: true
            });
            const leaverIndex =
                await h.transition.participantLeaveStateTransition({
                    waitForPeers: participantIndices,
                    waitForFinalization: true
                });
            const responder = h.getPeer(
                participantIndices.find((index) => index !== leaverIndex)!
            );
            const latestHeight = await h
                .control(responder)
                .query.getLatestBlockHeight(forkId)
                .request();
            expect(latestHeight).to.not.equal(null);

            const payload = await h
                .control(responder)
                .spectate.generateSyncPayload(
                    h.channelId,
                    forkId,
                    latestHeight!
                )
                .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
            expect(payload).to.not.equal(null);
            const decodedPayload = Codec.decode(
                payload!.encodedSyncPayload,
                Type.SyncPayload
            );
            expect(
                decodedPayload.outboundMessageBlocksOfTheLatestFork.length
            ).to.be.greaterThan(0);

            await h
                .control(responder)
                .stub.restorePostStateSnapshot()
                .request();
            // the requester's sync meets the snapshot before its event does: a
            // spectator whose event finds it ahead of its state aborts
            await h.rpcStub.holdContractLogs(requester.index);
            const postedSnapshot = await h.transition.postSnapshot({
                peerIndex: responder.index,
                forkId: String(forkId)
            });
            expect(postedSnapshot).to.not.equal(undefined);
            expect(postedSnapshot!.blockHeight).to.equal(latestHeight);
            const payloadAfterSnapshot = await h
                .control(responder)
                .spectate.generateSyncPayload(
                    h.channelId,
                    forkId,
                    latestHeight!
                )
                .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
            expect(payloadAfterSnapshot).to.not.equal(null);
            expect(
                Codec.decode(
                    payloadAfterSnapshot!.encodedSyncPayload,
                    Type.SyncPayload
                ).outboundMessageBlocksUpToLatestGenesis
            ).to.deep.equal([]);

            await h
                .control(requester)
                .spectate.applySyncResponse(
                    responder.address,
                    forkId,
                    latestHeight!,
                    payload!.encodedSyncPayload
                )
                .request({ timeoutMs: h.event.hostExecTimeoutMs() });
            expect(
                await h.control(requester).query.getStatus().request()
            ).to.equal(Status.SYNCED);
        });

        it("a last-milestone block whose bytes do not decode → milestones invalid, the sync does not throw", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetup();
            const forkId = h.activeForkId!;
            const responder = h.getPeer(0);
            const requester = h.getPeer(2);

            const latestHeight = await h
                .control(responder)
                .query.getLatestBlockHeight(forkId)
                .request();
            expect(latestHeight).to.not.equal(null);
            const served = await h
                .control(responder)
                .spectate.generateSyncPayload(
                    h.channelId,
                    forkId,
                    latestHeight!
                )
                .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
            expect(served).to.not.equal(null);
            // the walk checks the latest block of every tier's start, so its
            // junk bytes make the proof invalid
            const payload = Codec.decode(
                served!.encodedSyncPayload,
                Type.SyncPayload
            );
            const lastRun =
                payload.stateProof.milestones.at(-1)!.blockConfirmations;
            lastRun.at(-1)!.signedBlock.encodedBlock = ethers.id(
                "bytes that do not decode as a block"
            );

            const stub = h.control(requester).stub;
            await stub.recordSyncRejections().request();
            try {
                const accepted = await h
                    .control(requester)
                    .spectate.applySyncResponse(
                        responder.address,
                        forkId,
                        latestHeight!,
                        Codec.encode(payload, Type.SyncPayload) as string
                    )
                    .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
                expect(accepted).to.equal(false);
                expect(
                    await stub.restoreRecordedSyncRejections().request()
                ).to.deep.equal(["milestones invalid"]);
            } finally {
                await stub.restoreRecordedSyncRejections().request();
            }
        });
    });

    describe("sync admission", function () {
        // the chain's milestone block bound (getMaxMilestoneBlocks)
        const MAX_MILESTONE_BLOCKS = 32;
        // the 16,000-byte snapshot posting threshold plus 50 percent, on the
        // whole encoded proof
        const SYNC_PROOF_BYTES = 24_000;
        // one ABI word: the next encoded size (ABI encoding pads to words)
        const WORD = 32;

        it("a served last milestone of 33 blocks → rejected before the on-chain snapshot read and any state-proof walk (chain tier or trusted start), responder blacklisted", async function () {
            const outcome = await applyReshapedSyncPayload(
                TestSession.getHarness(),
                withLastMilestoneBlocks(MAX_MILESTONE_BLOCKS + 1)
            );
            expect(outcome.accepted).to.equal(false);
            expect(outcome.rejections).to.deep.equal([
                `milestone ${outcome.lastMilestoneIndex} has ${MAX_MILESTONE_BLOCKS + 1} blocks, above the bound of ${MAX_MILESTONE_BLOCKS}`
            ]);
            expect(outcome.snapshotReads, "no on-chain snapshot read").to.equal(
                0
            );
            expect(outcome.walkReads, "no state-proof walk").to.equal(0);
            expect(outcome.isResponderBlacklisted).to.equal(true);
        });

        it("a served last milestone of exactly 32 blocks → not refused by the block bound; the whole-proof byte admission judges it next (32 served blocks exceed 24,000 bytes)", async function () {
            const outcome = await applyReshapedSyncPayload(
                TestSession.getHarness(),
                withLastMilestoneBlocks(MAX_MILESTONE_BLOCKS)
            );
            expect(outcome.rejections).to.have.length(1);
            expect(outcome.rejections[0]).to.match(
                new RegExp(
                    `^the proof is \\d+ bytes, above ${SYNC_PROOF_BYTES}$`
                )
            );
        });

        it("a served whole proof of exactly 24,000 encoded bytes → admitted: the sync goes on to its chain reads", async function () {
            const outcome = await applyReshapedSyncPayload(
                TestSession.getHarness(),
                withProofBytes(SYNC_PROOF_BYTES)
            );
            expect(outcome.rejections.join()).to.not.include("the proof is");
            expect(outcome.snapshotReads).to.be.above(0);
        });

        // the default MAX_SYNC_DISPUTE_WINDOWS
        const MAX_DISPUTE_WINDOWS = 6;

        it("a served answer with 6 dispute windows → not refused for their count: the sync goes on to its chain reads", async function () {
            const outcome = await applyReshapedSyncPayload(
                TestSession.getHarness(),
                withDisputeWindows(MAX_DISPUTE_WINDOWS)
            );
            expect(outcome.rejections.join()).to.not.include(
                `above ${MAX_DISPUTE_WINDOWS}`
            );
            expect(outcome.snapshotReads).to.be.above(0);
        });

        it("a served answer with 7 dispute windows → rejected before the on-chain snapshot read and any state-proof walk, responder blacklisted", async function () {
            const outcome = await applyReshapedSyncPayload(
                TestSession.getHarness(),
                withDisputeWindows(MAX_DISPUTE_WINDOWS + 1)
            );
            expect(outcome.accepted).to.equal(false);
            expect(outcome.rejections).to.deep.equal([
                `${MAX_DISPUTE_WINDOWS + 1} dispute windows, above ${MAX_DISPUTE_WINDOWS}`
            ]);
            expect(outcome.snapshotReads).to.equal(0);
            expect(outcome.walkReads).to.equal(0);
            expect(outcome.isResponderBlacklisted).to.equal(true);
        });

        it("a participant with more dispute windows above the chain's snapshot than the configured limit → answers still syncing and posts the latest fork's snapshot; then it serves its proof with no window", async function () {
            await assertResponderAboveWindowLimitAdoptsFork(
                TestSession.getHarness()
            );
        });

        it("a synced spectator with more dispute windows above the chain's snapshot than its limit → answers still syncing and posts nothing: the chain's snapshot stays and the spectator stays SYNCED", async function () {
            await assertSpectatorAboveWindowLimitPostsNothing(
                TestSession.getHarness()
            );
        });

        it("a served answer with one milestone snapshot more than milestones → rejected before the on-chain snapshot read and any state-proof walk, responder blacklisted", async function () {
            const outcome = await applyReshapedSyncPayload(
                TestSession.getHarness(),
                withExcessMilestoneSnapshot
            );
            const milestones = outcome.lastMilestoneIndex + 1;
            expect(outcome.accepted).to.equal(false);
            expect(outcome.rejections).to.deep.equal([
                `${milestones + 1} milestone snapshots for ${milestones} milestones`
            ]);
            expect(outcome.snapshotReads).to.equal(0);
            expect(outcome.walkReads).to.equal(0);
            expect(outcome.isResponderBlacklisted).to.equal(true);
        });

        // the default MAX_SYNC_ANSWER_BYTES
        const MAX_ANSWER_BYTES = 524_288;
        // an answer of the default maximum blocks the thread while it is
        // decoded: the case at the limit uses a smaller one
        const CONFIGURED_ANSWER_BYTES = 65_536;

        it("a served whole answer of exactly the configured maximum of 65,536 encoded bytes → not refused for its size: the sync goes on to its chain reads", async function () {
            const outcome = await applyReshapedSyncPayload(
                TestSession.getHarness(),
                withAnswerBytes(CONFIGURED_ANSWER_BYTES),
                { MAX_SYNC_ANSWER_BYTES: CONFIGURED_ANSWER_BYTES }
            );
            expect(outcome.rejections.join()).to.not.include("the answer is");
            expect(outcome.snapshotReads).to.be.above(0);
        });

        it("a served whole answer one word above 524,288 encoded bytes → rejected before the on-chain snapshot read and any state-proof walk, responder blacklisted", async function () {
            const outcome = await applyReshapedSyncPayload(
                TestSession.getHarness(),
                withAnswerBytes(MAX_ANSWER_BYTES + WORD)
            );
            expect(outcome.accepted).to.equal(false);
            expect(outcome.rejections).to.deep.equal([
                `the answer is ${MAX_ANSWER_BYTES + WORD} bytes, above ${MAX_ANSWER_BYTES}`
            ]);
            expect(outcome.snapshotReads).to.equal(0);
            expect(outcome.walkReads).to.equal(0);
            expect(outcome.isResponderBlacklisted).to.equal(true);
        });

        it("a responder whose own encoded answer is one byte above the limit → answers still syncing; at exactly the limit it serves the answer", async function () {
            await assertResponderAboveAnswerLimitAnswersStillSyncing(
                TestSession.getHarness()
            );
        });

        // the chain's cap on an encoded dispute, which the default follows
        const MAX_BLOCK_BYTES = 50_016;

        it("a served start snapshot of exactly 50,016 encoded bytes → not refused for its size", async function () {
            const outcome = await applyReshapedSyncPayload(
                TestSession.getHarness(),
                withStartSnapshotBytes(MAX_BLOCK_BYTES)
            );
            expect(outcome.rejections.join()).to.not.include(
                "the start snapshot is"
            );
        });

        it("a served start snapshot one word above 50,016 encoded bytes → rejected before the on-chain snapshot read and any state-proof walk, responder blacklisted", async function () {
            const outcome = await applyReshapedSyncPayload(
                TestSession.getHarness(),
                withStartSnapshotBytes(MAX_BLOCK_BYTES + WORD)
            );
            expect(outcome.accepted).to.equal(false);
            expect(outcome.rejections).to.deep.equal([
                `the start snapshot is ${MAX_BLOCK_BYTES + WORD} bytes, above ${MAX_BLOCK_BYTES}`
            ]);
            expect(outcome.snapshotReads, "no on-chain snapshot read").to.equal(
                0
            );
            expect(outcome.walkReads, "no state-proof walk").to.equal(0);
            expect(outcome.isResponderBlacklisted).to.equal(true);
        });

        it("a served block above 50,016 encoded bytes in a proof that a raised proof limit admits → rejected before the on-chain snapshot read and any state-proof walk, responder blacklisted", async function () {
            // the sync admits 1.5 times the threshold: 60,000 bytes
            const outcome = await applyReshapedSyncPayload(
                TestSession.getHarness(),
                withProofBytes(60_000),
                { SNAPSHOT_POST_PROOF_BYTES: 40_000 }
            );
            expect(outcome.accepted).to.equal(false);
            expect(outcome.rejections).to.have.length(1);
            expect(outcome.rejections[0]).to.match(
                new RegExp(
                    `^a block of the proof is \\d+ bytes, above ${MAX_BLOCK_BYTES}$`
                )
            );
            expect(outcome.snapshotReads, "no on-chain snapshot read").to.equal(
                0
            );
            expect(outcome.walkReads, "no state-proof walk").to.equal(0);
            expect(outcome.isResponderBlacklisted).to.equal(true);
        });

        it("a responder whose own proof is above the sync admission limits → answers still syncing with no proof; the requester gives it no verdict and keeps its view, and syncs from another responder; back within the limits the responder serves again", async function () {
            await assertOverLimitResponderAnswersStillSyncing(
                TestSession.getHarness()
            );
        });

        it("a responder whose own proof is above the sync admission limits, asked for a pinned height → its still-syncing answer fails that height: the responder is rejected and blacklisted with no strike, the participant requester keeps its view and does not abort", async function () {
            await assertOverLimitResponderFailsPinnedTarget(
                TestSession.getHarness()
            );
        });
        it("a served whole proof one word above 24,000 encoded bytes → rejected before the on-chain snapshot read and any state-proof walk (chain tier or trusted start), responder blacklisted", async function () {
            const outcome = await applyReshapedSyncPayload(
                TestSession.getHarness(),
                withProofBytes(SYNC_PROOF_BYTES + WORD)
            );
            expect(outcome.accepted).to.equal(false);
            expect(outcome.rejections).to.deep.equal([
                `the proof is ${SYNC_PROOF_BYTES + WORD} bytes, above ${SYNC_PROOF_BYTES}`
            ]);
            expect(outcome.snapshotReads, "no on-chain snapshot read").to.equal(
                0
            );
            expect(outcome.walkReads, "no state-proof walk").to.equal(0);
            expect(outcome.isResponderBlacklisted).to.equal(true);
        });
    });

    describe("two different blocks at one height within a proof", function () {
        const REJECTIONS = ["the proof holds different blocks at one height"];

        it("a milestone holds both, authored by one participant → rejected before anything is stored, the responder blacklisted; the author alone is slashed, by its double-sign proof, and the requester goes on", async function () {
            const h = TestSession.getHarness();
            const r = await applyConflictingSyncProof(
                h,
                "sameMilestone",
                "sharedAuthor"
            );
            expect(r.verdict).to.equal(SyncVerdict.Rejected);
            expect(r.rejections).to.deep.equal(REJECTIONS);
            expect(r.isResponderBlacklisted).to.equal(true);
            expect(r.isHeadKept).to.equal(true);
            expect(r.isConflictStored).to.equal(false);
            expect(r.fraudProofTypes).to.deep.equal([
                null,
                DOUBLE_SIGN_PROOF,
                null
            ]);
            await assertOnlySlashed(h, r.doubleSigner.address);
            expect(r.requester.eventSpies.onAbort?.called ?? false).to.equal(
                false
            );
        });

        it("two milestones hold one each, confirmed by one participant and authored by others → rejected before anything is stored, the responder blacklisted; the confirmer alone is slashed, by its double-sign proof", async function () {
            const h = TestSession.getHarness();
            const r = await applyConflictingSyncProof(
                h,
                "otherMilestone",
                "sharedConfirmer"
            );
            expect(r.verdict).to.equal(SyncVerdict.Rejected);
            expect(r.rejections).to.deep.equal(REJECTIONS);
            expect(r.isResponderBlacklisted).to.equal(true);
            expect(r.isHeadKept).to.equal(true);
            expect(r.isConflictStored).to.equal(false);
            expect(r.fraudProofTypes).to.deep.equal([
                null,
                DOUBLE_SIGN_PROOF,
                null
            ]);
            await assertOnlySlashed(h, r.doubleSigner.address);
        });

        it("no signer signed both → rejected and the responder blacklisted, nobody is slashed or disputed; then the requester syncs from an honest participant", async function () {
            const h = TestSession.getHarness();
            const r = await applyConflictingSyncProof(
                h,
                "sameMilestone",
                "outsider"
            );
            expect(r.verdict).to.equal(SyncVerdict.Rejected);
            expect(r.rejections).to.deep.equal(REJECTIONS);
            expect(r.isResponderBlacklisted).to.equal(true);
            expect(r.isHeadKept).to.equal(true);
            expect(r.isConflictStored).to.equal(false);
            expect(r.fraudProofTypes).to.deep.equal([null, null, null]);
            const honest = r.doubleSigner;
            const { accepted } = await applyServedSyncPayload(
                h,
                r.requester,
                honest,
                r.forkId,
                await fetchServedSyncPayload(h, r.requester, honest, r.forkId)
            );
            expect(accepted).to.equal(true);
            await h.assert.dispute.slashedOnChainExactly([]);
            h.assert.dispute.noDisputes();
        });

        it("a milestone wholly below the chain's anchor holds both, signed by one key outside the channel → rejected and the responder blacklisted, that key is no double signer of the channel: no proof, no slash, no dispute", async function () {
            const h = TestSession.getHarness();
            const r = await applyConflictingSyncProof(
                h,
                "skippedPrefix",
                "outsider"
            );
            expect(r.verdict).to.equal(SyncVerdict.Rejected);
            expect(r.rejections).to.deep.equal(REJECTIONS);
            expect(r.isResponderBlacklisted).to.equal(true);
            expect(r.isHeadKept).to.equal(true);
            expect(r.fraudProofTypes).to.deep.equal([null, null, null]);
            await h.assert.dispute.slashedOnChainExactly([]);
            h.assert.dispute.noDisputes();
        });

        it("a skipped milestone holds two blocks one participant signed at the heights 2^53 and 2^53 + 1 → different heights are no conflict: the sync is verified, the responder is not blacklisted, no proof, no slash, no dispute", async function () {
            const h = TestSession.getHarness();
            const r = await applyConflictingSyncProof(
                h,
                "skippedUnsafeHeights",
                "sharedAuthor"
            );
            expect(r.fraudProofTypes).to.deep.equal([null, null, null]);
            expect(r.rejections).to.deep.equal([]);
            expect(r.verdict).to.equal(SyncVerdict.Verified);
            expect(r.isResponderBlacklisted).to.equal(false);
            expect(r.isHeadKept).to.equal(true);
            await h.assert.dispute.slashedOnChainExactly([]);
            h.assert.dispute.noDisputes();
        });

        it("a spectator is served both by a peer outside the channel, signed by participants → the spectator aborts on the double signing, the responder is blacklisted, nothing of the proof is stored, no fraud proof, no slash, no dispute", async function () {
            const h = TestSession.getHarness();
            const r = await applyConflictingSyncProofOnSpectator(h);
            expect(r.verdicts).to.deep.equal([SyncVerdict.Rejected]);
            expect(r.rejections).to.deep.equal(REJECTIONS);
            expect(r.blacklisted).to.equal(true);
            expect(r.head).to.equal(-1);
            expect(r.blocks).to.deep.equal([null, null, null]);
            expect(r.fraudProofTypes).to.deep.equal([null, null, null]);
            await h.assert.dispute.slashedOnChainExactly([]);
            h.assert.dispute.noDisputes();
        });

        it("a spectator is served both by a peer outside the channel, the second one signed by a key outside the channel alone → the responder is blacklisted and nothing is stored; the spectator does not abort", async function () {
            const h = TestSession.getHarness();
            const r = await applyConflictingSyncProofOnSpectator(h, {
                isMemberDoubleSigner: false
            });
            expect(r.verdicts).to.deep.equal([SyncVerdict.Rejected]);
            expect(r.rejections).to.deep.equal(REJECTIONS);
            expect(r.blacklisted).to.equal(true);
            expect(r.head).to.equal(-1);
            expect(r.isAborted).to.equal(false);
            expect(r.fraudProofTypes).to.deep.equal([null, null, null]);
            await h.assert.dispute.slashedOnChainExactly([]);
            h.assert.dispute.noDisputes();
        });
    });

    describe("historic verification", function () {
        it("on-chain snapshot ahead of the payload genesis on the same fork → milestones and the latest-fork outbound run verified from it, accepted", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const forkId = h.activeForkId!;
            const responder = h.getPeer(0);
            const requester = h.getPeer(2);
            const posted = await h.transition.postSnapshotWait({
                peerIndex: responder.index,
                forkId: String(forkId)
            });
            expect(posted).to.not.equal(undefined);
            await h.transition.advanceState({
                count: 2,
                waitForFinalization: true
            });
            const latestHeight = await h
                .control(responder)
                .query.getLatestBlockHeight(forkId)
                .request();
            expect(latestHeight).to.not.equal(null);
            // the chain sits strictly between the fork genesis and the proven target
            const onChainSnapshot = StateSnapshot.from(
                await h.channelManager.getStateSnapshot(h.channelId)
            );
            expect(onChainSnapshot.forkID).to.equal(forkId);
            expect(onChainSnapshot.blockHeight).to.be.greaterThan(0);
            expect(onChainSnapshot.blockHeight).to.be.lessThan(latestHeight!);

            const payload = await h
                .control(responder)
                .spectate.generateSyncPayload(
                    h.channelId,
                    forkId,
                    latestHeight!
                )
                .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
            expect(payload).to.not.equal(null);

            const stub = h.control(requester).stub;
            await stub.recordSyncRejections().request();
            try {
                const accepted = await h
                    .control(requester)
                    .spectate.applySyncResponse(
                        responder.address,
                        forkId,
                        latestHeight!,
                        payload!.encodedSyncPayload
                    )
                    .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
                expect(accepted).to.equal(true);
                expect(
                    await stub.restoreRecordedSyncRejections().request()
                ).to.deep.equal([]);
            } finally {
                await stub.restoreRecordedSyncRejections().request();
            }
        });
    });

    describe("chain reads", function () {
        it("a responder reads the on-chain snapshot from the chain, not its local diamond → the payload is accepted", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3);
            const forkId = h.activeForkId!;
            const responder = h.getPeer(0);
            const requester = h.getPeer(2);
            expect(
                await h.transition.postSnapshotWait({
                    peerIndex: responder.index,
                    forkId: String(forkId)
                })
            ).to.not.equal(undefined);
            await h.transition.advanceState({
                count: 2,
                waitForFinalization: true
            });
            const latestHeight = await h
                .control(responder)
                .query.getLatestBlockHeight(forkId)
                .request();
            expect(latestHeight).to.not.equal(null);
            const reads = await h.chainReads.observe(
                responder.index,
                "getStateSnapshotAndForkDispute"
            );
            const payload = await h
                .control(responder)
                .spectate.generateSyncPayload(
                    h.channelId,
                    forkId,
                    latestHeight!
                )
                .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
            const { local, chain } = await reads.observation();
            await reads.restore();
            expect(payload).to.not.equal(null);
            expect(local.reads).to.equal(0);
            expect(chain.reads).to.be.greaterThan(0);

            const accepted = await h
                .control(requester)
                .spectate.applySyncResponse(
                    responder.address,
                    forkId,
                    latestHeight!,
                    payload!.encodedSyncPayload
                )
                .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
            expect(accepted).to.equal(true);
        });
    });

    describe("chain view behind the server's", function () {
        it("requester's provider behind the responder's after a snapshot post → the sync waits until its chain head reaches the payload's chain block, then verifies from the moved anchor and accepts; responder kept", async function () {
            const r = await applySyncFromChainAheadResponder(
                TestSession.getHarness(),
                { release: "duringWait" }
            );
            expect(r.rejections).to.deep.equal([]);
            expect(r.accepted).to.equal(true);
            expect(r.responderBlacklisted).to.equal(false);
            expect(r.connected).to.equal(true);
            expect(r.requesterSnapshotHash).to.equal(r.chainSnapshotHash);
        });

        it("requester's provider stays behind the payload's chain block for one agreement window → not synced, no verdict on the responder: no rejection, no strike, still connected, not blacklisted", async function () {
            const r = await applySyncFromChainAheadResponder(
                TestSession.getHarness(),
                { release: "never" }
            );
            expect(r.accepted).to.equal(false);
            expect(r.rejections).to.deep.equal([]);
            expect(r.responderBlacklisted).to.equal(false);
            expect(r.responderStrikes).to.equal(0);
            expect(r.connected).to.equal(true);
            expect(r.requesterSnapshotHash).to.equal(r.anchorHash);
            // the wait ran out its agreement window, no earlier exit
            expect(r.elapsedMs).to.be.at.least(r.agreementTimeMs - 250);
            expect(r.elapsedMs).to.be.lessThan(
                r.agreementTimeMs +
                    TestSession.getHarness().event.protocolEventTimeoutMs()
            );
        });

        it("responder's own provider lags the logs another node streamed into its storage → the payload names the streamed block, the lagging requester waits for it and accepts; responder kept", async function () {
            const r = await applySyncFromChainAheadResponder(
                TestSession.getHarness(),
                { release: "duringWait", responderHeadLags: true }
            );
            // the payload names the streamed block, beyond the responder's head
            expect(r.payloadChainBlock).to.equal(r.streamedBlock);
            expect(r.payloadChainBlock).to.be.greaterThan(
                r.responderPinnedBlock!
            );
            expect(r.rejections).to.deep.equal([]);
            expect(r.accepted).to.equal(true);
            expect(r.responderBlacklisted).to.equal(false);
            expect(r.connected).to.equal(true);
            expect(r.requesterSnapshotHash).to.equal(r.chainSnapshotHash);
        });

        it("requester's sync service stops while it waits for its chain head → not synced at once with no verdict, before the agreement window ends", async function () {
            const r = await applySyncFromChainAheadResponder(
                TestSession.getHarness(),
                { release: "dispose" }
            );
            expect(r.accepted).to.equal(false);
            expect(r.rejections).to.deep.equal([]);
            expect(r.responderBlacklisted).to.equal(false);
            expect(r.waitEndedMs).to.be.lessThan(r.agreementTimeMs / 2);
        });
    });

    describe("an initial sync's chain view behind the server's", function () {
        it("the joiner's next chain block reaches the block the answer names → the proof is verified and the joiner syncs from that answer: one request, no abort", async function () {
            const h = TestSession.getHarness();
            const staged = await connectJoinerBehindServedHead(h, true);
            try {
                expect(staged.settledBefore, "the sync waited").to.equal(0);
                await h.event.waitUntilPeerStatus(
                    staged.joiner.index,
                    Status.SYNCED
                );
                await waitFor(async () => (await staged.syncs()).length > 0);
                expect(
                    (await staged.syncs()).map(({ result }) => result.verdict)
                ).to.deep.equal([SyncVerdict.Verified]);
                expect((await staged.requestCounts()).sort()).to.deep.equal([
                    0, 0, 1
                ]);
                expect(staged.aborts()).to.equal(0);
            } finally {
                await staged.release();
            }
        });

        it("the joiner's next chain block is still below the block the answer names → nothing is taken and the joiner aborts at once: no further block is waited for and no other participant is asked", async function () {
            const h = TestSession.getHarness();
            const staged = await connectJoinerBehindServedHead(h, false);
            try {
                expect(staged.settledBefore, "the sync waited").to.equal(0);
                await h.event.waitForPeers("onAbort", [staged.joiner.index], 1);
                await waitFor(async () => (await staged.syncs()).length > 0);
                const [sync] = await staged.syncs();
                expect(
                    sync.settledAt - sync.startedAt,
                    "the wait ended with the block, not at its time limit"
                ).to.be.lessThan(staged.waitLimitMs);
                expect((await staged.requestCounts()).sort()).to.deep.equal([
                    0, 0, 1
                ]);
                expect(
                    h.event.getEventCallCount(staged.joiner.index, "onSetState")
                ).to.equal(0);
                expect(staged.aborts()).to.equal(1);
            } finally {
                await staged.release();
            }
            await TestSession.settleDetached({
                expectedErrorIncludes: `connectToChannel failed for ${h.channelId}`
            });
        });
    });

    describe("historic verification persistence", function () {
        it("a milestone prepended wholly below the on-chain anchor carrying a snapshot above it → sync accepted, neither its block nor the snapshot is stored", async function () {
            const h = TestSession.getHarness();
            const { forkId, onChainSnapshot, payload } =
                await stageAnchoredSyncPayload(h);
            const anchor = onChainSnapshot.blockHeight;
            const milestones = payload.stateProof.milestones;
            const first = milestones[0].blockConfirmations[0];
            const firstHeight = Block.fromBlockConfirmation(first).height;
            // the honest proof starts above the anchor; the prepended milestone
            // ends below it, so the walk skips it without any check
            expect(firstHeight).to.be.greaterThan(anchor);
            const below = Codec.decode(
                first.signedBlock.encodedBlock,
                Type.Block
            );
            below.transaction.header.transactionCnt = BigInt(anchor - 1);
            below.transaction.header.timestamp =
                BigInt(below.transaction.header.timestamp) + 2n;
            const planted = {
                signedBlock: {
                    encodedBlock: Codec.encode(below, Type.Block) as string,
                    signature: first.signedBlock.signature
                },
                signatures: first.signatures
            };
            milestones.unshift({ blockConfirmations: [planted] });
            const plantedSnapshot = {
                ...payload.milestoneSnapshots[0],
                timestamp: BigInt(payload.milestoneSnapshots[0].timestamp) + 1n
            };
            payload.milestoneSnapshots.unshift(plantedSnapshot);
            const encodedSyncPayload = Codec.encode(
                payload,
                Type.SyncPayload
            ) as string;
            const servers = h.peers.slice();
            for (const peer of servers)
                await h
                    .control(peer)
                    .stub.stubSpectatePayload(encodedSyncPayload)
                    .request();
            try {
                const spectator = await h.join.addSpectatorWait();
                const stored = await h.execOnHost(
                    h.getPeer(spectator.index),
                    (sm, a) => ({
                        belowAnchor: Array.from(
                            { length: a.anchor },
                            (_, height) => height
                        ).filter(
                            (height) =>
                                !!sm.stateProof.getBlock(a.forkId, height)
                        ),
                        firstVerifiedBlockHash:
                            sm.stateProof.getBlock(a.forkId, a.firstHeight)
                                ?.hash ?? null,
                        plantedStored: !!sm.stateProof.getBlock(a.plantedHash),
                        plantedSnapshotStored: !!sm.stateProof.getSnapshot(
                            a.plantedSnapshotHash
                        )
                    }),
                    {
                        forkId,
                        anchor,
                        firstHeight,
                        plantedHash: Block.fromBlockConfirmation(planted).hash,
                        plantedSnapshotHash:
                            StateSnapshot.from(plantedSnapshot).hash
                    }
                );
                expect(stored).to.deep.equal({
                    belowAnchor: [],
                    firstVerifiedBlockHash:
                        Block.fromBlockConfirmation(first).hash,
                    plantedStored: false,
                    plantedSnapshotStored: false
                });
            } finally {
                for (const peer of servers)
                    await h
                        .control(peer)
                        .stub.restoreSpectateStaleProof()
                        .request();
            }
        });
    });

    describe("historic verification rejections", function () {
        it("milestone snapshot at the requester's own finalized point altered → accepted from that point, the altered snapshot is not stored", async function () {
            const h = TestSession.getHarness();
            let alteredHash = "";
            const { accepted, rejections } = await applyAnchoredSyncPayload(
                h,
                (payload) => {
                    const last = payload.milestoneSnapshots.at(-1)!;
                    last.timestamp = BigInt(last.timestamp) + 1n;
                    alteredHash = String(StateSnapshot.from(last).hash);
                }
            );
            // the requester already holds the last milestone's final point:
            // its walk starts there and never reads the supplied snapshot
            expect(accepted).to.equal(true);
            expect(rejections).to.deep.equal([]);
            expect(
                await h.execOnHost(
                    h.getPeer(2),
                    (sm, a) => !!sm.stateProof.getSnapshot(a.alteredHash),
                    { alteredHash }
                ),
                "altered snapshot stored"
            ).to.equal(false);
        });

        it("every milestone below the on-chain anchor with a forged newer snapshot → rejected, milestones invalid", async function () {
            const h = TestSession.getHarness();
            let forgedHash = "";
            const { accepted, rejections } = await applyAnchoredSyncPayload(
                h,
                (payload, onChainSnapshot) => {
                    const first =
                        payload.stateProof.milestones[0].blockConfirmations[0];
                    const block = Codec.decode(
                        first.signedBlock.encodedBlock,
                        Type.Block
                    );
                    block.transaction.header.transactionCnt = BigInt(
                        onChainSnapshot.blockHeight - 1
                    );
                    // no participant signed this snapshot; only the skipped milestone stands behind it
                    const forged = payload.milestoneSnapshots.at(-1)!;
                    forged.timestamp = BigInt(forged.timestamp) + 1n;
                    payload.milestoneSnapshots = [forged];
                    forgedHash = String(StateSnapshot.from(forged).hash);
                    const encodedBelow = Codec.encode(
                        block,
                        Type.Block
                    ) as string;
                    // an unsigned block at the proved height, linked to the first; the anchor height is skipped
                    const top = Codec.decode(encodedBelow, Type.Block);
                    top.transaction.header.transactionCnt = BigInt(
                        forged.blockHeight
                    );
                    top.previousBlockHash = ethers.keccak256(encodedBelow);
                    top.stateSnapshotHash = StateSnapshot.from(forged).hash;
                    payload.stateProof.milestones = [
                        {
                            blockConfirmations: [
                                encodedBelow,
                                Codec.encode(top, Type.Block) as string
                            ].map((encodedBlock) => ({
                                signedBlock: {
                                    encodedBlock,
                                    signature: first.signedBlock.signature
                                },
                                signatures: []
                            }))
                        }
                    ];
                }
            );
            // the forged snapshot was never installed as the requester's state
            expect(
                await h.execOnHost(
                    h.getPeer(2),
                    (sm, a) => !!sm.stateProof.getSnapshot(a.forgedHash),
                    { forgedHash }
                ),
                "forged snapshot installed"
            ).to.equal(false);
            expect(accepted).to.equal(false);
            expect(rejections).to.deep.equal(["milestones invalid"]);
        });

        it("outbound block above the on-chain anchor forged → rejected, latest-fork outbound blocks invalid", async function () {
            const h = TestSession.getHarness();
            const { forkId, payload } = await stageAnchoredSyncPayload(h);
            payload.outboundMessageBlocksOfTheLatestFork.push(
                forgedOutboundBlock(payload)
            );
            // a requester whose own final point is not the proof's needs the run
            const { outcomes, rejections, blacklisted } =
                await applyOnFreshRequester(h, String(forkId), [payload]);
            expect(outcomes).to.deep.equal([
                { accepted: false, threw: "", head: -1 }
            ]);
            expect(rejections).to.deep.equal([
                "latest-fork outbound blocks invalid"
            ]);
            expect(blacklisted).to.equal(true);
        });
    });

    describe("dispute window not yet reduced", function () {
        it("served window still in its kill period → not accepted, no verdict, responder not blacklisted", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetup();
            const forkId = h.activeForkId!;
            await openSelfRemovalDispute(h);
            const {
                payload,
                accepted,
                result,
                rejections,
                responderBlacklisted
            } = await applySyncPayload(h, {});
            // premise: the payload carries the open window
            expect(
                payload.disputeWindows.map((window) => window.forkId)
            ).to.deep.equal([forkId]);
            expect((await h.query.killPeriod(forkId, 2)).isExpired).to.equal(
                false
            );
            expect(accepted).to.equal(false);
            expect(result).to.deep.equal({ verdict: SyncVerdict.Abstained });
            expect(rejections).to.deep.equal([]);
            expect(responderBlacklisted).to.equal(false);
        });

        it("served window the chain does not hold → rejected, dispute window not on chain", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetup();
            const forkId = h.activeForkId!;
            const { accepted, result, rejections, responderBlacklisted } =
                await applySyncPayload(h, {
                    // a window for the undisputed on-chain fork
                    mutate: (payload) => {
                        payload.disputeWindows.push({
                            forkId,
                            reducedForkId: ethers.hexlify(
                                ethers.randomBytes(32)
                            ),
                            reduction: [
                                {
                                    disputeConfirmations: [],
                                    latestStateSnapshot:
                                        payload.latestForkGenesisSnapshot,
                                    latestEncodedStateMachineState:
                                        payload.latestFinalizedEncodedState,
                                    inboundMessageBlocksAppliedInReduce: []
                                }
                            ]
                        });
                    }
                });
            // premise: the chain holds no window for the served fork
            expect((await h.query.killPeriod(forkId, 2)).windowExists).to.equal(
                false
            );
            expect(accepted).to.equal(false);
            expect(result.verdict).to.equal(SyncVerdict.Rejected);
            expect(rejections).to.deep.equal(["dispute window not on chain"]);
            expect(responderBlacklisted).to.equal(true);
        });

        it("dispute opens on the latest fork after the payload was served → not accepted, no verdict, responder not blacklisted", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetup();
            const forkId = h.activeForkId!;
            const {
                payload,
                accepted,
                result,
                rejections,
                responderBlacklisted
            } = await applySyncPayload(h, {
                afterServe: () => openSelfRemovalDispute(h)
            });
            // premise: the latest fork was undisputed when the payload was
            // served, and its window is in its kill period when applied
            expect(payload.disputeWindows).to.deep.equal([]);
            const killPeriod = await h.query.killPeriod(forkId, 2);
            expect(killPeriod.windowExists).to.equal(true);
            expect(killPeriod.isExpired).to.equal(false);
            expect(accepted).to.equal(false);
            expect(result).to.deep.equal({ verdict: SyncVerdict.Abstained });
            expect(rejections).to.deep.equal([]);
            expect(responderBlacklisted).to.equal(false);
        });

        it("window past its kill period served with a dispute the chain killed next to the surviving ones → not rejected: only the survivors are reduced, the requester syncs and the responder is not blacklisted", async function () {
            const h = TestSession.getHarness();
            const { forkId, killed } = await stageWindowWithKilledDispute(h);
            const {
                payload,
                accepted,
                result,
                rejections,
                responderBlacklisted
            } = await applySyncPayload(h, {
                mutate: ({ disputeWindows: [window] }) => {
                    // premise: an honest responder serves survivors alone
                    expect(
                        window.reduction[0].disputeConfirmations.map(
                            (confirmation) =>
                                hash(confirmation.signedDispute.encodedDispute)
                        )
                    ).to.not.include(killed.commitment);
                    window.reduction[0].disputeConfirmations.unshift(
                        killed.confirmation
                    );
                }
            });
            expect(
                payload.disputeWindows.map((window) => window.forkId)
            ).to.deep.equal([forkId]);
            expect(rejections).to.deep.equal([]);
            expect(result).to.deep.equal({
                verdict: SyncVerdict.Verified,
                provenForkId: payload.disputeWindows[0].reducedForkId
            });
            expect(accepted).to.equal(true);
            expect(responderBlacklisted).to.equal(false);
            expect(
                await h.control(h.getPeer(2)).query.getForkId().request()
            ).to.equal(payload.disputeWindows[0].reducedForkId);
        });

        it("payload older than the latest fork's reduction, its reduced window missing → not accepted, no verdict, responder not blacklisted", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetup();
            const forkId = h.activeForkId!;
            // the chain reduces the window but no peer adopts the successor
            for (const peer of h.peers) {
                await h.rpcStub.holdReductionRace(peer.index);
            }
            const { accepted, result, rejections, responderBlacklisted } =
                await applySyncPayload(h, {
                    afterServe: async () => {
                        await openSelfRemovalDispute(h);
                        await waitFor(
                            async () =>
                                (await h.query.killPeriod(forkId, 2)).isExpired,
                            h.event.protocolEventTimeoutMs()
                        );
                        await reduceWindowOnChain(h, 0, forkId);
                    }
                });
            expect(accepted).to.equal(false);
            expect(result).to.deep.equal({ verdict: SyncVerdict.Abstained });
            expect(rejections).to.deep.equal([]);
            expect(responderBlacklisted).to.equal(false);
        });

        it("dispute opens on the latest fork after the payload was served, its kill period over but the chain has not reduced it → not accepted, no verdict, responder not blacklisted", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetup();
            const forkId = h.activeForkId!;
            // the window stays unreduced on chain after its kill period
            for (const peer of h.peers) {
                await h.rpcStub.holdReductionRace(peer.index);
            }
            const { accepted, result, rejections, responderBlacklisted } =
                await applySyncPayload(h, {
                    afterServe: async () => {
                        await openSelfRemovalDispute(h);
                        await waitFor(
                            async () =>
                                (await h.query.killPeriod(forkId, 2)).isExpired,
                            h.event.protocolEventTimeoutMs()
                        );
                    }
                });
            // premise: still unreduced on chain after the apply
            expect(await h.query.reducedForkOnChain(forkId)).to.equal(
                ethers.ZeroHash
            );
            expect(accepted).to.equal(false);
            expect(result).to.deep.equal({ verdict: SyncVerdict.Abstained });
            expect(rejections).to.deep.equal([]);
            expect(responderBlacklisted).to.equal(false);
        });
    });

    describe("dispute window not yet reduced: chain judgement", function () {
        // the chain reduces the window after the sync read it as unreduced:
        // only the reduction call sees the reduced window
        it("the chain reduces the served window after the sync read the window, the payload claiming another successor → the reduction call reverts on the reduced window: the responder is suspected (one strike), not rejected or blacklisted", async function () {
            const r = await applyDisputeWindowInboundSyncPayload(
                TestSession.getHarness(),
                {
                    reduction: "chainAfterViewRead",
                    mutate: (payload) => {
                        payload.disputeWindows[0].reducedForkId =
                            ethers.hexlify(ethers.randomBytes(32));
                    }
                }
            );
            expect(r.accepted).to.equal(false);
            expect(r.result).to.deep.equal({
                verdict: SyncVerdict.Suspected,
                reason: "served reduction reverts"
            });
            expect(r.rejections).to.deep.equal([]);
            expect(r.responderBlacklisted).to.equal(false);
        });

        it("the chain reduces the served window after the sync read the window, then the requester's node fails the reduction call internally → the sync throws, no verdict, responder not blacklisted", async function () {
            const r = await applyDisputeWindowInboundSyncPayload(
                TestSession.getHarness(),
                {
                    reduction: "chainAfterViewRead",
                    mutate: () => undefined,
                    nodeFailureOnReduction: "internalError"
                }
            );
            // premise: the node's internal error reached the reduction call
            expect(r.reductionCallsFailed).to.be.greaterThan(0);
            expect(r.syncError).to.be.a("string");
            expect(r.accepted).to.equal(undefined);
            expect(r.rejections).to.deep.equal([]);
            expect(r.responderBlacklisted).to.equal(false);
        });

        it("the chain reduces the served window after the sync read the window, then the requester's node runs the reduction call out of gas → the sync throws, no verdict, responder not blacklisted", async function () {
            const r = await applyDisputeWindowInboundSyncPayload(
                TestSession.getHarness(),
                {
                    reduction: "chainAfterViewRead",
                    mutate: () => undefined,
                    nodeFailureOnReduction: "outOfGas"
                }
            );
            // premise: the out of gas answer reached the reduction call
            expect(r.reductionCallsFailed).to.be.greaterThan(0);
            expect(r.syncError).to.be.a("string");
            expect(r.accepted).to.equal(undefined);
            expect(r.rejections).to.deep.equal([]);
            expect(r.responderBlacklisted).to.equal(false);
        });
    });

    describe("dispute window linkage", function () {
        it("first dispute window not on the on-chain fork → rejected, dispute window not linked", async function () {
            const { accepted, rejections } = await applyDisputedSyncPayload(
                TestSession.getHarness(),
                (payload) => {
                    // a real fork of this channel, but not the one the chain sits on
                    payload.disputeWindows[0].forkId =
                        payload.disputeWindows[0].reducedForkId;
                }
            );
            expect(accepted).to.equal(false);
            expect(rejections).to.deep.equal(["dispute window not linked"]);
        });

        it("second dispute window not continuing from the first reduced fork → rejected, dispute window not linked", async function () {
            const { accepted, rejections } = await applyDisputedSyncPayload(
                TestSession.getHarness(),
                (payload) => {
                    // the repeat restarts at the source fork instead of its successor
                    payload.disputeWindows.push(payload.disputeWindows[0]);
                }
            );
            expect(accepted).to.equal(false);
            expect(rejections).to.deep.equal(["dispute window not linked"]);
        });

        it("payload served before the chain adopted its window's reduced fork → prefix skipped, accepted, responder not blacklisted", async function () {
            const { accepted, rejections, responderBlacklisted } =
                await applySyncPayloadServedBeforeAdoption(
                    TestSession.getHarness(),
                    () => {}
                );
            expect(rejections).to.deep.equal([]);
            expect(accepted).to.equal(true);
            expect(responderBlacklisted).to.equal(false);
        });

        it("adopted prefix window claiming a reduced fork the chain did not record → rejected, dispute window not linked", async function () {
            const { accepted, rejections } =
                await applySyncPayloadServedBeforeAdoption(
                    TestSession.getHarness(),
                    (payload) => {
                        payload.disputeWindows[0].reducedForkId = ethers.id(
                            "not the recorded reduced fork"
                        );
                    }
                );
            expect(accepted).to.equal(false);
            expect(rejections).to.deep.equal(["dispute window not linked"]);
        });

        it("single dispute window starting at the on-chain fork → accepted", async function () {
            const { accepted, rejections } = await applyDisputedSyncPayload(
                TestSession.getHarness(),
                () => {}
            );
            expect(rejections).to.deep.equal([]);
            expect(accepted).to.equal(true);
        });

        it("chain-final unadopted window with a fabricated inbound successor → accepted, no window inbound block stored, inbound head unchanged", async function () {
            const r = await applyDisputeWindowInboundSyncPayload(
                TestSession.getHarness(),
                {
                    reduction: "chainBeforeSync",
                    mutate: appendForgedInboundSuccessor
                }
            );
            expect(r.rejections).to.deep.equal([]);
            expect(r.accepted).to.equal(true);
            expect(r.appliedInboundHashes.length).to.equal(
                r.servedInboundHashes.length + 1
            );
            expect(r.storedInboundHashes).to.deep.equal([]);
            expect(r.inboundHeadAfter).to.equal(r.inboundHeadBefore);
        });

        it("window reduced locally during sync → accepted, its inbound blocks stored", async function () {
            const r = await applyDisputeWindowInboundSyncPayload(
                TestSession.getHarness(),
                { reduction: "local", mutate: () => {} }
            );
            expect(r.rejections).to.deep.equal([]);
            expect(r.accepted).to.equal(true);
            expect(r.storedInboundHashes).to.deep.equal(r.servedInboundHashes);
            expect(r.inboundHeadAfter).to.equal(r.servedInboundHashes.at(-1));
        });

        // the same forged payload once the chain reduced the window is the
        // "reduction lands on chain ... fabricated inbound successor" cases
        it("window the chain has not reduced, its kill period over, served with a fabricated inbound successor → the reduction call reverts: the responder is suspected, not rejected; no window inbound block stored, inbound head unchanged", async function () {
            const r = await applyDisputeWindowInboundSyncPayload(
                TestSession.getHarness(),
                { reduction: "local", mutate: appendForgedInboundSuccessor }
            );
            expect(r.accepted).to.equal(false);
            expect(r.result).to.deep.equal({
                verdict: SyncVerdict.Suspected,
                reason: "served reduction reverts"
            });
            expect(r.rejections).to.deep.equal([]);
            expect(r.responderBlacklisted).to.equal(false);
            expect(r.appliedInboundHashes.length).to.equal(
                r.servedInboundHashes.length + 1
            );
            expect(r.storedInboundHashes).to.deep.equal([]);
            expect(r.inboundHeadAfter).to.equal(r.inboundHeadBefore);
        });

        it("unreduced window whose disputes name a fork without a window, claiming a fabricated self-consistent reduced fork → rejected as disputes the chain does not commit, responder blacklisted, nothing persisted", async function () {
            const r = await applyDisputeWindowInboundSyncPayload(
                TestSession.getHarness(),
                {
                    reduction: "local",
                    mutate: redirectDisputesToForkWithoutWindow
                }
            );
            expect(r.accepted).to.equal(false);
            expect(r.rejections).to.deep.equal([
                "served dispute not committed on chain"
            ]);
            expect(r.responderBlacklisted).to.equal(true);
            expect(r.requesterForkId).to.equal(r.sourceForkId);
            expect(r.storedInboundHashes).to.deep.equal([]);
            expect(r.inboundHeadAfter).to.equal(r.inboundHeadBefore);
        });

        it("unreduced window whose disputes name the window's fork under another channel, claiming a fabricated self-consistent reduced fork → rejected as disputes the chain does not commit, responder blacklisted, nothing persisted", async function () {
            const r = await applyDisputeWindowInboundSyncPayload(
                TestSession.getHarness(),
                {
                    reduction: "local",
                    mutate: redirectDisputesToChannelWithoutWindow
                }
            );
            expect(r.accepted).to.equal(false);
            expect(r.rejections).to.deep.equal([
                "served dispute not committed on chain"
            ]);
            expect(r.responderBlacklisted).to.equal(true);
            expect(r.requesterForkId).to.equal(r.sourceForkId);
            expect(r.storedInboundHashes).to.deep.equal([]);
            expect(r.inboundHeadAfter).to.equal(r.inboundHeadBefore);
        });

        it("reduction lands on chain after the sync read the window, with a fabricated inbound successor → accepted, no window inbound block stored, inbound head unchanged", async function () {
            const r = await applyDisputeWindowInboundSyncPayload(
                TestSession.getHarness(),
                {
                    reduction: "chainAfterViewRead",
                    mutate: appendForgedInboundSuccessor
                }
            );
            expect(r.rejections).to.deep.equal([]);
            expect(r.accepted).to.equal(true);
            expect(r.appliedInboundHashes.length).to.equal(
                r.servedInboundHashes.length + 1
            );
            expect(r.storedInboundHashes).to.deep.equal([]);
            expect(r.inboundHeadAfter).to.equal(r.inboundHeadBefore);
        });

        it("window reduced locally during sync, with forged confirmation signatures → accepted, no forged signature stored", async function () {
            const r = await applyDisputeWindowInboundSyncPayload(
                TestSession.getHarness(),
                {
                    reduction: "local",
                    mutate: forgeWindowConfirmationSignatures
                }
            );
            expect(r.rejections).to.deep.equal([]);
            expect(r.accepted).to.equal(true);
            // only a window this sync reduced stores its inbound blocks
            expect(r.storedInboundHashes).to.deep.equal(r.servedInboundHashes);
            expect(r.unservedSignatures.length).to.be.greaterThan(0);
            expect(r.storedUnservedSignatures).to.deep.equal([]);
        });

        it("chain-final unadopted window with forged confirmation signatures, an uncommitted dispute and a forged window snapshot → rejected for the uncommitted dispute, none of them stored", async function () {
            const r = await applyDisputeWindowInboundSyncPayload(
                TestSession.getHarness(),
                {
                    reduction: "chainBeforeSync",
                    mutate: forgeWindowReductionInputs
                }
            );
            expect(r.rejections).to.deep.equal([
                "served dispute not committed on chain"
            ]);
            expect(r.accepted).to.equal(false);
            expect(r.unservedSignatures.length).to.be.greaterThan(0);
            expect(r.storedUnservedSignatures).to.deep.equal([]);
            expect(r.storedUnservedDisputeHashes).to.deep.equal([]);
            expect(r.appliedWindowSnapshotHash).to.not.equal(
                r.servedWindowSnapshotHash
            );
            expect(r.appliedWindowSnapshotStored).to.equal(false);
        });

        it("reduction lands on chain after the sync read the window, with forged confirmation signatures, an uncommitted dispute and a forged window snapshot → rejected for the uncommitted dispute, none of them stored", async function () {
            const r = await applyDisputeWindowInboundSyncPayload(
                TestSession.getHarness(),
                {
                    reduction: "chainAfterViewRead",
                    mutate: forgeWindowReductionInputs
                }
            );
            expect(r.rejections).to.deep.equal([
                "served dispute not committed on chain"
            ]);
            expect(r.accepted).to.equal(false);
            expect(r.unservedSignatures.length).to.be.greaterThan(0);
            expect(r.storedUnservedSignatures).to.deep.equal([]);
            expect(r.storedUnservedDisputeHashes).to.deep.equal([]);
            expect(r.appliedWindowSnapshotHash).to.not.equal(
                r.servedWindowSnapshotHash
            );
            expect(r.appliedWindowSnapshotStored).to.equal(false);
        });

        it("chain-final unadopted window synced by a requester that handled none of its dispute logs → the sync stores no confirmation and deletes the left fork: a later read of the window keeps none of its disputes and audits nothing", async function () {
            const r = await recoverWindowDisputesAfterSyncPastFork(
                TestSession.getHarness()
            );
            expect(r.rejections).to.deep.equal([]);
            expect(r.accepted).to.equal(true);
            expect(r.disputeLogsHandledDuringSync).to.equal(0);
            expect(r.requesterForkId).to.equal(r.reducedForkId);
            expect(r.storedServedDisputeHashesAfterSync).to.deep.equal([]);
            expect(r.servedDisputeHashes.length).to.be.greaterThan(0);
            expect(r.recoveredCommitments).to.equal(null);
            expect(r.heldDisputeHashes).to.deep.equal([]);
            expect(r.auditReads).to.equal(0);
        });

        it("unreduced window served with its reduce input twice → rejected, more than one reduce input in a window, responder blacklisted, the requester stays on the source fork without the successor genesis", async function () {
            const h = TestSession.getHarness();
            let sourceForkId = "";
            const { payload, accepted, rejections, responderBlacklisted } =
                await applyDisputedSyncPayload(h, (served, forkId) => {
                    sourceForkId = String(forkId);
                    const [window] = served.disputeWindows;
                    window.reduction.push(window.reduction[0]);
                });
            expect(accepted).to.equal(false);
            expect(rejections).to.deep.equal([
                "more than one reduce input in a window"
            ]);
            expect(responderBlacklisted).to.equal(true);
            const requester = h.control(h.getPeer(2));
            expect(await requester.query.getForkId().request()).to.equal(
                sourceForkId
            );
            expect(
                await requester.dispute
                    .getGenesisSnapshotStruct(
                        String(payload.disputeWindows[0].reducedForkId)
                    )
                    .request()
            ).to.equal(null);
        });

        it("unreduced window whose reduce input lists its dispute twice → rejected, a dispute listed twice in a window, responder blacklisted, the requester stays on the source fork", async function () {
            const h = TestSession.getHarness();
            let sourceForkId = "";
            const { accepted, rejections, responderBlacklisted } =
                await applyDisputedSyncPayload(h, (served, forkId) => {
                    sourceForkId = String(forkId);
                    const { disputeConfirmations } =
                        served.disputeWindows[0].reduction[0];
                    disputeConfirmations.push(disputeConfirmations[0]);
                });
            expect(accepted).to.equal(false);
            expect(rejections).to.deep.equal([
                "a dispute listed twice in a window"
            ]);
            expect(responderBlacklisted).to.equal(true);
            expect(
                await h.control(h.getPeer(2)).query.getForkId().request()
            ).to.equal(sourceForkId);
        });

        it("unreduced window served without a reduce input → rejected, unresolved window without its reduce input, responder blacklisted, the requester stays on the source fork without the successor genesis", async function () {
            const h = TestSession.getHarness();
            let sourceForkId = "";
            const { payload, accepted, rejections, responderBlacklisted } =
                await applyDisputedSyncPayload(h, (served, forkId) => {
                    sourceForkId = String(forkId);
                    served.disputeWindows[0].reduction = [];
                });
            expect(accepted).to.equal(false);
            expect(rejections).to.deep.equal([
                "unresolved window without its reduce input"
            ]);
            expect(responderBlacklisted).to.equal(true);
            const requester = h.control(h.getPeer(2));
            expect(await requester.query.getForkId().request()).to.equal(
                sourceForkId
            );
            expect(
                await requester.dispute
                    .getGenesisSnapshotStruct(
                        String(payload.disputeWindows[0].reducedForkId)
                    )
                    .request()
            ).to.equal(null);
        });

        it("unreduced window served with a reduce input that carries no dispute → rejected, reduce input without disputes, responder blacklisted, the requester stays on the source fork without the successor genesis", async function () {
            const h = TestSession.getHarness();
            let sourceForkId = "";
            const { payload, accepted, rejections, responderBlacklisted } =
                await applyDisputedSyncPayload(h, (served, forkId) => {
                    sourceForkId = String(forkId);
                    served.disputeWindows[0].reduction[0].disputeConfirmations =
                        [];
                });
            expect(accepted).to.equal(false);
            expect(rejections).to.deep.equal(["reduce input without disputes"]);
            expect(responderBlacklisted).to.equal(true);
            const requester = h.control(h.getPeer(2));
            expect(await requester.query.getForkId().request()).to.equal(
                sourceForkId
            );
            expect(
                await requester.dispute
                    .getGenesisSnapshotStruct(
                        String(payload.disputeWindows[0].reducedForkId)
                    )
                    .request()
            ).to.equal(null);
        });

        it("chain-final unadopted window served with another reduced fork than the chain recorded → rejected, reduced fork mismatch, responder blacklisted, nothing persisted", async function () {
            const r = await applyDisputeWindowInboundSyncPayload(
                TestSession.getHarness(),
                {
                    reduction: "chainBeforeSync",
                    mutate: (payload) => {
                        payload.disputeWindows[0].reducedForkId =
                            ethers.hexlify(ethers.randomBytes(32));
                    }
                }
            );
            expect(r.accepted).to.equal(false);
            expect(r.rejections).to.deep.equal(["reduced fork mismatch"]);
            expect(r.responderBlacklisted).to.equal(true);
            expect(r.requesterForkId).to.equal(r.sourceForkId);
            expect(r.storedInboundHashes).to.deep.equal([]);
            expect(r.inboundHeadAfter).to.equal(r.inboundHeadBefore);
        });

        it("window past its kill period served with only the dispute the chain killed → nothing is left to reduce: the responder is suspected (one strike), not rejected or blacklisted, the requester stays on the fork", async function () {
            const h = TestSession.getHarness();
            const { forkId, killed } = await stageWindowWithKilledDispute(h);
            const {
                payload,
                accepted,
                result,
                rejections,
                responderBlacklisted
            } = await applySyncPayload(h, {
                mutate: ({ disputeWindows: [window] }) => {
                    window.reduction[0].disputeConfirmations = [
                        killed.confirmation
                    ];
                }
            });
            expect(
                payload.disputeWindows.map((window) => window.forkId)
            ).to.deep.equal([forkId]);
            expect(accepted).to.equal(false);
            expect(result).to.deep.equal({
                verdict: SyncVerdict.Suspected,
                reason: "served reduction reverts"
            });
            expect(rejections).to.deep.equal([]);
            expect(responderBlacklisted).to.equal(false);
            const requester = h.control(h.getPeer(2));
            expect(
                await requester.query.getStrikes(h.getPeer(0).address).request()
            ).to.equal(1);
            expect(await requester.query.getForkId().request()).to.equal(
                forkId
            );
        });

        it("payload for the successor of a disputed fork served without the window that leads to it → the windows end at the on-chain fork: rejected, genesis snapshot invalid, responder blacklisted, the successor genesis not stored", async function () {
            const h = TestSession.getHarness();
            let sourceForkId = "";
            const { payload, accepted, rejections, responderBlacklisted } =
                await applyDisputedSyncPayload(h, (served, forkId) => {
                    sourceForkId = String(forkId);
                    served.disputeWindows = [];
                });
            const servedGenesis = StateSnapshot.from(
                payload.latestForkGenesisSnapshot
            );
            // premise: the served genesis is the genuine successor genesis,
            // so only the missing window is wrong
            expect(servedGenesis.forkID).to.not.equal(sourceForkId);
            expect(servedGenesis.snapshotDataHash).to.equal(
                servedGenesis.forkID
            );
            expect(servedGenesis.blockHeight).to.equal(0);
            expect(accepted).to.equal(false);
            expect(rejections).to.deep.equal(["genesis snapshot invalid"]);
            expect(responderBlacklisted).to.equal(true);
            const requester = h.control(h.getPeer(2));
            expect(await requester.query.getForkId().request()).to.equal(
                sourceForkId
            );
            expect(
                await requester.dispute
                    .getGenesisSnapshotStruct(String(servedGenesis.forkID))
                    .request()
            ).to.equal(null);
        });
    });

    describe("genesis and pre-genesis outbound run", function () {
        it("genesis of the on-chain fork served with altered snapshot data under the same fork id → rejected, genesis snapshot invalid, responder blacklisted, the held genesis is kept", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetup();
            const forkId = h.activeForkId!;
            const requester = h.control(h.getPeer(2));
            const heldGenesis = await requester.dispute
                .getGenesisSnapshotStruct(forkId)
                .request();
            const { payload, accepted, rejections, responderBlacklisted } =
                await applySyncPayload(h, {
                    mutate: (served) => {
                        const genesis = served.latestForkGenesisSnapshot;
                        served.latestForkGenesisSnapshot = {
                            ...genesis,
                            snapshotData: {
                                ...genesis.snapshotData,
                                stateMachineStateHash: ethers.id(
                                    "not the genesis state"
                                )
                            }
                        };
                    }
                });
            const servedGenesis = StateSnapshot.from(
                payload.latestForkGenesisSnapshot
            );
            // premise: no window is served and the fork id is the on-chain
            // fork, so the windows end at it; only its data hash is wrong
            expect(payload.disputeWindows).to.deep.equal([]);
            expect(servedGenesis.forkID).to.equal(forkId);
            expect(servedGenesis.snapshotDataHash).to.not.equal(forkId);
            expect(accepted).to.equal(false);
            expect(rejections).to.deep.equal(["genesis snapshot invalid"]);
            expect(responderBlacklisted).to.equal(true);
            expect(heldGenesis).to.not.equal(null);
            expect(
                await requester.dispute
                    .getGenesisSnapshotStruct(forkId)
                    .request()
            ).to.deep.equal(heldGenesis);
        });

        it("same-fork payload with an outbound block before its genesis → rejected, pre-genesis outbound blocks invalid, responder blacklisted, the block not stored", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetup();
            let forgedHash = "";
            const { payload, accepted, rejections, responderBlacklisted } =
                await applySyncPayload(h, {
                    mutate: (served) => {
                        const forged = forgedOutboundBlock(served);
                        forgedHash = hash(
                            Codec.encode(forged, Type.MessageBlock)
                        );
                        served.outboundMessageBlocksUpToLatestGenesis.push(
                            forged
                        );
                    }
                });
            // premise: the payload is of the on-chain fork, so no outbound
            // block can lie before its genesis
            expect(payload.latestForkGenesisSnapshot.forkId).to.equal(
                h.activeForkId
            );
            expect(
                payload.outboundMessageBlocksUpToLatestGenesis
            ).to.have.length(1);
            expect(accepted).to.equal(false);
            expect(rejections).to.deep.equal([
                "pre-genesis outbound blocks invalid"
            ]);
            expect(responderBlacklisted).to.equal(true);
            expect(
                await h.execOnHost(
                    h.getPeer(2),
                    (sm, a) =>
                        !!sm.storage.outboundMessages.getMessageBlock(
                            a.forgedHash
                        ),
                    { forgedHash }
                )
            ).to.equal(false);
        });

        it("successor payload whose outbound run up to its genesis ends with a block that does not link → rejected, pre-genesis outbound blocks invalid, responder blacklisted, the requester stays on the source fork without the block", async function () {
            const h = TestSession.getHarness();
            let sourceForkId = "";
            let forgedHash = "";
            const { accepted, rejections, responderBlacklisted } =
                await applyDisputedSyncPayload(h, (served, forkId) => {
                    sourceForkId = String(forkId);
                    const forged = forgedOutboundBlock(served);
                    forgedHash = hash(Codec.encode(forged, Type.MessageBlock));
                    served.outboundMessageBlocksUpToLatestGenesis.push(forged);
                });
            expect(accepted).to.equal(false);
            expect(rejections).to.deep.equal([
                "pre-genesis outbound blocks invalid"
            ]);
            expect(responderBlacklisted).to.equal(true);
            expect(
                await h.control(h.getPeer(2)).query.getForkId().request()
            ).to.equal(sourceForkId);
            expect(
                await h.execOnHost(
                    h.getPeer(2),
                    (sm, a) =>
                        !!sm.storage.outboundMessages.getMessageBlock(
                            a.forgedHash
                        ),
                    { forgedHash }
                )
            ).to.equal(false);
        });
    });

    describe("genesis timestamp binding", function () {
        it("genesis-only payload (block zero alone) with only the timestamp changed → rejected, genesis timestamp mismatch, responder blacklisted, altered genesis not stored", async function () {
            const result = await applyGenesisOnlySyncPayload(
                TestSession.getHarness(),
                (payload) => {
                    const genesis = payload.latestForkGenesisSnapshot;
                    genesis.timestamp = BigInt(genesis.timestamp) + 1n;
                }
            );
            expect(result.servedGenesisHash).to.not.equal(
                result.onChainGenesisHash
            );
            expect(result.accepted).to.equal(false);
            expect(result.rejections).to.deep.equal([
                "genesis timestamp mismatch"
            ]);
            expect(result.responderBlacklisted).to.equal(true);
            expect(result.storedGenesisHash).to.equal(
                result.onChainGenesisHash
            );
        });

        it("genesis-only payload (block zero alone) matching the on-chain genesis → accepted, responder not blacklisted", async function () {
            const result = await applyGenesisOnlySyncPayload(
                TestSession.getHarness(),
                () => {}
            );
            expect(result.rejections).to.deep.equal([]);
            expect(result.accepted).to.equal(true);
            expect(result.responderBlacklisted).to.equal(false);
            expect(result.storedGenesisHash).to.equal(
                result.onChainGenesisHash
            );
        });

        it("the first produced block's snapshot on chain (block one, not a genesis), unaltered payload → accepted, no rejection, responder not blacklisted", async function () {
            const result = await applySyncPayloadOverFirstBlockSnapshot(
                TestSession.getHarness()
            );
            expect(result.rejections).to.deep.equal([]);
            expect(result.accepted).to.equal(true);
            expect(result.responderBlacklisted).to.equal(false);
        });

        it("reduced-fork genesis with only the timestamp changed → rejected, genesis timestamp mismatch, altered genesis not stored", async function () {
            const h = TestSession.getHarness();
            let reducedForkId = "";
            let alteredHash = "";
            const { accepted, rejections } = await applyDisputedSyncPayload(
                h,
                (payload) => {
                    const genesis = payload.latestForkGenesisSnapshot;
                    genesis.timestamp = BigInt(genesis.timestamp) + 1n;
                    reducedForkId = String(genesis.forkId);
                    alteredHash = String(StateSnapshot.from(genesis).hash);
                }
            );
            expect(accepted).to.equal(false);
            expect(rejections).to.deep.equal(["genesis timestamp mismatch"]);
            const stored = await h
                .control(h.getPeer(2))
                .dispute.getGenesisSnapshotStruct(reducedForkId)
                .request();
            expect(
                stored && StateSnapshot.decode(stored.encodedSnapshot).hash
            ).to.not.equal(alteredHash);
        });
        it("chain past genesis on the same fork, lagging requester, genesis with only the timestamp changed → accepted, the held genesis is kept", async function () {
            const result = await applyForgedGenesisPastChainGenesis(
                TestSession.getHarness()
            );
            // residual: no chain value binds this timestamp, so it is not checked
            expect(result.rejections).to.deep.equal([]);
            expect(result.accepted).to.equal(true);
            expect(result.storedGenesisHash).to.equal(result.heldGenesisHash);
        });

        it("successor genesis applied while the chain has not yet expired its origin window → not synced, no verdict, responder not blacklisted, not stored", async function () {
            const h = TestSession.getHarness();
            // a long evidence time keeps the chain window open while the requester applies;
            // an inline VM reads the clock per call -> the offset below reaches the requester's clock;
            // a worker-hosted SDK keeps the offset to the requester's process
            const { sourceForkId } =
                await h.scenario.stageReducibleDisputedFork({
                    configOverrides: {
                        RUN_SDK_IN_THREAD: true,
                        VM_DEDICATED_THREAD: false
                    },
                    timeConfig: { evidenceTime: 30 },
                    skipEvidenceWait: true
                });
            const requester = h.getPeer(2);
            const responder = h.getPeer(0);
            const payload = await fetchServedSyncPayload(
                h,
                requester,
                responder,
                sourceForkId
            );
            const reducedForkId = payload.latestForkGenesisSnapshot.forkId;
            expect(reducedForkId).to.not.equal(sourceForkId);
            // the requester's clock is ahead of the chain; only the chain's kill period counts
            const stub = h.control(requester).stub;
            await stub.holdClockOffset(60).request();
            const result = await applyServedSyncPayload(
                h,
                requester,
                responder,
                sourceForkId,
                payload
            ).finally(() => stub.releaseClockOffset().request());
            expect(result.accepted).to.equal(false);
            expect(result.result).to.deep.equal({
                verdict: SyncVerdict.Abstained
            });
            expect(result.rejections).to.deep.equal([]);
            expect(
                await h
                    .control(requester)
                    .query.isBlacklisted(responder.address)
                    .request()
            ).to.equal(false);
            expect(
                await h
                    .control(requester)
                    .dispute.getGenesisSnapshotStruct(String(reducedForkId))
                    .request()
            ).to.equal(null);
        });

        it("genesis-case window snapshot with only the timestamp changed → rejected, window genesis timestamp mismatch, responder blacklisted, the held genesis is kept", async function () {
            const result = await applyGenesisCaseWindowSyncPayload(
                TestSession.getHarness(),
                { mutate: forgeWindowGenesisTimestamp }
            );
            expect(result.accepted).to.equal(false);
            expect(result.rejections).to.deep.equal([
                "window genesis timestamp mismatch"
            ]);
            expect(result.responderBlacklisted).to.equal(true);
            expect(result.storedGenesisHash).to.equal(
                result.genuineGenesisHash
            );
        });

        it("genesis-case window snapshot unaltered → accepted, responder not blacklisted, the genesis stays the genuine one", async function () {
            const result = await applyGenesisCaseWindowSyncPayload(
                TestSession.getHarness()
            );
            expect(result.rejections).to.deep.equal([]);
            expect(result.accepted).to.equal(true);
            expect(result.responderBlacklisted).to.equal(false);
            expect(result.storedGenesisHash).to.equal(
                result.genuineGenesisHash
            );
        });

        it("genesis-case window applied while the chain has not yet expired its kill period → not synced, no verdict, responder not blacklisted, the held genesis is kept", async function () {
            // the requester's clock is ahead of the chain; only the chain's kill period counts
            const result = await applyGenesisCaseWindowSyncPayload(
                TestSession.getHarness(),
                { mutate: forgeWindowGenesisTimestamp, clockAhead: true }
            );
            expect(result.accepted).to.equal(false);
            expect(result.result).to.deep.equal({
                verdict: SyncVerdict.Abstained
            });
            expect(result.rejections).to.deep.equal([]);
            expect(result.responderBlacklisted).to.equal(false);
            expect(result.storedGenesisHash).to.equal(
                result.genuineGenesisHash
            );
        });

        it("served window in its kill period the requester has not applied → not accepted, no verdict, responder not blacklisted", async function () {
            const h = TestSession.getHarness();
            await h.scenario.preDisputeSetup();
            const forkId = h.activeForkId!;
            // peer 2 never handles DisputeCommitted -> only the sync's own
            // chain fetch can give it the window
            const restoreEvents = await h.rpcStub.holdDisputeCommittedEvents(
                2,
                { passFirst: false }
            );
            try {
                await openSelfRemovalDispute(h, [0]);
                const {
                    payload,
                    accepted,
                    result,
                    rejections,
                    responderBlacklisted
                } = await applySyncPayload(h, {
                    afterServe: async () => {
                        // premise: the chain holds the window's commitments and the
                        // requester has stored none of their disputes
                        const commitments =
                            await h.channelManager.getWindowCommitments(
                                h.channelId,
                                forkId
                            );
                        expect(commitments.length).to.be.greaterThan(0);
                        for (const commitment of commitments)
                            expect(
                                await h
                                    .control(h.getPeer(2))
                                    .query.hasDisputeConfirmation(commitment)
                                    .request()
                            ).to.equal(false);
                    }
                });
                // premise: the payload carries the open window
                expect(
                    payload.disputeWindows.map((window) => window.forkId)
                ).to.deep.equal([forkId]);
                expect(
                    (await h.query.killPeriod(forkId, 2)).isExpired
                ).to.equal(false);
                expect(accepted).to.equal(false);
                expect(result).to.deep.equal({
                    verdict: SyncVerdict.Abstained
                });
                expect(rejections).to.deep.equal([]);
                expect(responderBlacklisted).to.equal(false);
            } finally {
                await restoreEvents(false);
            }
        });
    });

    describe("generateSyncPayload", function () {
        // a dispute commitment can land on-chain before our
        // onDisputeCommitted handler stores the struct locally.
        // generateSyncPayload used to hit the throwing local lookup
        // directly and abort the sync; it now loads the window through the
        // same EventSyncService.loadSynchronizedWindow owner
        // reduction uses, which recovers first.
        it("committed dispute missing locally → recovers before generating the payload", async function () {
            const h = TestSession.getHarness();
            const observerIndex = 0;

            // the observer's own dispute against the fault is created
            // locally (flips isForkDisputed regardless of event delivery),
            // but only the FIRST externally-arriving dispute event is let
            // through - a later honest disputer's commitment stays
            // genuinely missing from local storage
            const { forkId, race, restoreEvents } =
                await h.scenario.disputeWithSuppressedCommitEvents({
                    observerIndex,
                    maliciousPeerIndex: 2,
                    passFirst: true
                });

            const staged = await h.execOnHost(
                h.getPeer(observerIndex),
                async (sm, args) => {
                    const isDisputed =
                        await sm.stateChannelManagerContract.isForkDisputed(
                            sm.channelId,
                            args.forkId
                        );
                    // the on-chain window is what generateSyncPayload walks, so
                    // this is the list its recovery has to close
                    const commitments =
                        await sm.stateChannelManagerContract.getWindowCommitments(
                            sm.channelId,
                            args.forkId
                        );
                    const missingBefore = commitments.filter(
                        (c) => !sm.storage.disputes.getDispute(c)
                    );
                    return {
                        isDisputed,
                        commitmentCount: commitments.length,
                        missingBeforeCount: missingBefore.length
                    };
                },
                { forkId }
            );

            // sanity: the fork is genuinely disputed and a commitment of the
            // window the call walks is genuinely missing from local storage
            expect(
                staged.isDisputed,
                "observer must see the fork as disputed"
            ).to.equal(true);
            expect(
                staged.commitmentCount,
                "window must hold commitments"
            ).to.be.greaterThan(0);
            expect(
                staged.missingBeforeCount,
                "at least one commitment must be missing locally"
            ).to.be.greaterThan(0);

            // RO1 turns a throw (missing dispute confirmation) into a
            // recovered read - a null/undefined return is a separate,
            // legitimate outcome (the requested fork isn't the tip derived
            // from the observer's own in-progress reduction), so the throw
            // is what this test pins, not the exact return value
            let threw = "";
            try {
                await h
                    .control(h.getPeer(observerIndex))
                    .spectate.generateSyncPayload(h.channelId!, forkId, 0)
                    .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
            } catch (e) {
                threw = e instanceof Error ? e.message : String(e);
            }

            expect(
                threw,
                "generateSyncPayload must recover, not throw"
            ).to.equal("");

            const recovered = await h.execOnHost(
                h.getPeer(observerIndex),
                async (sm, args) => {
                    const commitments =
                        await sm.stateChannelManagerContract.getWindowCommitments(
                            sm.channelId,
                            args.forkId
                        );
                    const confirmations =
                        sm.agreementManager.getForkDisputeConfirmations(
                            commitments
                        );
                    return {
                        commitmentCount: commitments.length,
                        missingAfterCount: commitments.filter(
                            (c) => !sm.storage.disputes.getDispute(c)
                        ).length,
                        confirmationCount: confirmations.length
                    };
                },
                { forkId }
            );

            // the recovery really happened: every commitment of the window the
            // call walked is in storage afterwards. dispute events are still
            // held and the observer's own reduction is still frozen, so
            // the dispute recovery inside generateSyncPayload is the only
            // thing that could have stored them. without this the call could
            // return early before ever reaching the recovery and still pass.
            expect(
                recovered.commitmentCount,
                "the window must not shrink across the call"
            ).to.equal(staged.commitmentCount);
            expect(
                recovered.missingAfterCount,
                "generateSyncPayload must recover every missing dispute before reading confirmations"
            ).to.equal(0);

            expect(
                recovered.confirmationCount,
                "every on-chain commitment must resolve to a stored confirmation"
            ).to.equal(recovered.commitmentCount);

            await race.release({
                replayEvents: false,
                runHeldTasks: false,
                keepTasksHeld: true
            });
            await restoreEvents(false);
        });

        it("a disputed window's reduction for the payload is read from the chain, never the local diamond", async function () {
            const h = TestSession.getHarness();
            const observerIndex = 0;
            const { forkId, race, restoreEvents } =
                await h.scenario.disputeWithSuppressedCommitEvents({
                    observerIndex,
                    maliciousPeerIndex: 2,
                    passFirst: true
                });
            const reads = await h.chainReads.observe(observerIndex, "reduce");
            try {
                await h
                    .control(h.getPeer(observerIndex))
                    .spectate.generateSyncPayload(h.channelId!, forkId, 0)
                    .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
                const { local, chain } = await reads.observation();
                expect(local.reads).to.equal(0);
                expect(chain.reads).to.be.greaterThan(0);
            } finally {
                await reads.restore();
                await race.release({
                    replayEvents: false,
                    runHeldTasks: false,
                    keepTasksHeld: true
                });
                await restoreEvents(false);
            }
        });

        it("all dispute events suppressed → recovers and proves the successor fork", async function () {
            // payload generation walks chain state and recovers events; on a
            // loaded farm that outlasts the default control RPC budget, so the
            // call carries the protocol timeout
            const h = TestSession.getHarness();
            const observerIndex = 0;

            // nothing gets through - the observer never learns of any dispute
            const { forkId, race, restoreEvents } =
                await h.scenario.disputeWithSuppressedCommitEvents({
                    observerIndex,
                    maliciousPeerIndex: 2
                });

            const staged = await h.execOnHost(
                h.getPeer(observerIndex),
                async (sm, args) => {
                    const commitments =
                        await sm.stateChannelManagerContract.getWindowCommitments(
                            sm.channelId,
                            args.forkId
                        );
                    return {
                        commitmentCount: commitments.length,
                        storedCount: commitments.filter((c) =>
                            sm.storage.disputes.getDispute(c)
                        ).length
                    };
                },
                { forkId }
            );
            // premise: the chain holds commitments of the window and the
            // responder's storage holds none of them
            expect(
                staged.commitmentCount,
                "the window must hold commitments"
            ).to.be.greaterThan(0);
            expect(
                staged.storedCount,
                "the responder must hold no commitment of the window"
            ).to.equal(0);

            const syncResult = await h
                .control(h.getPeer(observerIndex))
                .spectate.generateSyncPayload(h.channelId!, forkId, 0)
                .request({ timeoutMs: h.event.protocolEventTimeoutMs() });

            // the disputed flag and the window come from the chain: the
            // payload proves the successor fork
            expect(syncResult).to.not.be.null;
            expect(
                Codec.decode(syncResult!.encodedSyncPayload, Type.SyncPayload)
                    .latestForkGenesisSnapshot.forkId
            ).to.not.equal(forkId);

            await race.release({
                replayEvents: false,
                runHeldTasks: false,
                keepTasksHeld: true
            });
            await restoreEvents(false);
        });

        // a spectator cut off before the participants' last block follows the
        // dispute from chain events only: its window is readable, but it never
        // received the reduced head, so it has no reduce data to prove with
        it("reduce data unavailable for a disputed window → the request fails, no fraud proof stored", async function () {
            const h = TestSession.getHarness();
            const { forkId, spectatorIndex } =
                await h.scenario.stageSpectatedDisputeAboveSpectatorHead();
            const spectator = h.getPeer(spectatorIndex);

            // premise - the window is readable and reduces above the spectator
            const reducedHeight = await h.query.reducedHeadHeight(
                forkId,
                spectatorIndex
            );
            const spectatorHeight = await h
                .control(spectator)
                .query.getLatestBlockHeight(forkId)
                .request();
            expect(reducedHeight).to.not.equal(null);
            expect(reducedHeight).to.be.greaterThan(Number(spectatorHeight));

            let threw = "";
            try {
                await h
                    .control(spectator)
                    .spectate.generateSyncPayload(h.channelId!, forkId, 0)
                    .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
            } catch (e) {
                threw = e instanceof Error ? e.message : String(e);
            }

            // our lag is no verdict on the requester -> the request fails
            expect(threw).to.contain(
                "reduce data unavailable for disputed fork"
            );
            expect(
                await h
                    .control(spectator)
                    .query.getDisputeFraudProofTypes()
                    .request()
            ).to.deep.equal([]);
        });

        // the sibling gap that IS stageable: the window's own disputes are
        // on-chain but unreadable locally. the responder must not serve a
        // proof it could not build, and its own lag is no verdict on the
        // requester -> the request fails, nobody is blacklisted
        it("dispute window unavailable → the request fails, the requester is not blacklisted", async function () {
            const h = TestSession.getHarness();
            const observerIndex = 0;
            const { forkId, race, restoreEvents } =
                await h.scenario.disputeWithSuppressedCommitEvents({
                    observerIndex,
                    maliciousPeerIndex: 2,
                    passFirst: true
                });
            const responder = h.getPeer(observerIndex);
            const requester = h.getPeer(1);

            // blinded recovery: the missing dispute can never be recovered
            const blinded = await h.rpcStub.hideChainLogs(observerIndex);
            let refusal = "";
            let accepted: boolean;
            try {
                // the responder's own refusal names the unreadable window
                await h
                    .control(responder)
                    .spectate.generateSyncPayload(h.channelId!, forkId, 0)
                    .request({ timeoutMs: h.event.protocolEventTimeoutMs() })
                    .catch((e: unknown) => {
                        refusal = e instanceof Error ? e.message : String(e);
                    });
                accepted = await h
                    .control(requester)
                    .spectate.sync(responder.address, forkId, 0)
                    .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
            } finally {
                await blinded.restore();
            }

            expect(refusal).to.contain("dispute window unavailable for fork");
            expect(accepted, "a window we cannot read must not be served").to.be
                .false;
            expect(
                await h
                    .control(responder)
                    .query.isBlacklisted(requester.address)
                    .request(),
                "the responder's own lag must not blacklist the requester"
            ).to.equal(false);
            // the failed request is one counted close on the requester's side
            await h.assert.rpc.peerStruckWithoutBlacklist({
                observer: requester,
                target: responder
            });
            expect(
                await h
                    .control(responder)
                    .query.getDisputeFraudProofTypes()
                    .request()
            ).to.deep.equal([]);

            await race.release({
                replayEvents: false,
                runHeldTasks: false,
                keepTasksHeld: true
            });
            await restoreEvents(false);
        });
    });
});
