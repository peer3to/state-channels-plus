import { StateSnapshot } from "@/models";
import { Status } from "@/types";
import {
    drainNativeBalance,
    type DrainedBalance
} from "@test/fixtures/BotConnectionFixesStaging";
import { stagePendingWithUnlandedJoin } from "@test/fixtures/ChainAheadStaging";
import { observeLeftFork } from "@test/fixtures/LeftForkCleanupObservation";
import { chainSnapshot } from "@test/fixtures/MilestoneSyncStaging";
import {
    holdFinalSnapshotPostPreparation,
    postFinalSnapshotFrom,
    postSnapshotFrom,
    postStrippedFinalSnapshotFrom,
    stageUninstalledFinalReducedFork,
    stripFinalProofSignatures
} from "@test/fixtures/ProofOwnerStaging";
import { recordLogs } from "@test/fixtures/RefusedSubmissionStaging";
import {
    countSnapshotPosts,
    finalPointHash,
    recordFinalSnapshotPosts
} from "@test/fixtures/SnapshotPostRecording";
import { MathTestSession as TestSession } from "@test/harness";
import { resolveTestTimeConfig } from "@test/harness/core/testTimeConfig";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ethers } from "ethers";

const GROWTH_POST_REFUSED = "The node refused the snapshot post at submission";
const EXIT_POST_REFUSED =
    "The node refused the exit snapshot post at submission";

describe("SnapshotUpdateService", function () {
    it("returns an admissible no-op when the on-chain fork is not disputed", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(4, 0);

        const result = await h.execOnHost(
            h.getPeer(0),
            async (sm) => {
                const prepared = await sm.snapshotUpdateService[
                    "prepareUpdateStateSnapshotFork"
                ](
                    await sm.agreementManager.readChainSnapshotAndOwnForkDispute()
                );
                return {
                    canPost: prepared.canPost,
                    callDataCount: prepared.callData.length
                };
            },
            {}
        );

        expect(result.canPost).to.equal(true);
        expect(result.callDataCount).to.equal(0);
    });

    it("submits a prepared snapshot", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(4, 0);
        await h.transition.advanceState();
        const snapshotBefore = await h.query.getOnChainSnapshotHash();

        expect(await postSnapshotFrom(h, 0)).to.equal("posted");
        expect(await h.query.getOnChainSnapshotHash()).to.not.equal(
            snapshotBefore
        );
    });

    it("a mined post resolves with the snapshot the chain now holds", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(4, 0);
        await h.transition.advanceState();
        const snapshotBefore = await h.query.getOnChainSnapshotHash();

        const encodedSnapshot = await h.execOnHost(h.getPeer(0), async (sm) => {
            const posted = await sm.snapshotUpdateService.postStateSnapshotWait(
                sm.forkId
            );
            return posted?.encode() ?? null;
        });

        expect(encodedSnapshot, "a mined post returns its snapshot").to.not.be
            .null;
        const posted = StateSnapshot.decode(encodedSnapshot!);
        const onChain = await h.channelManager.getStateSnapshot(h.channelId);
        expect(posted.hash).to.not.equal(snapshotBefore);
        expect(posted.hash).to.equal(await h.query.getOnChainSnapshotHash());
        expect(posted.snapshotData.participants).to.deep.equal([
            ...onChain.snapshotData.participants
        ]);
        expect(posted.snapshotData.participants).to.have.members(
            h.peers.map((peer) => peer.address)
        );
    });

    it("rejects with the disputed-fork refusal when a dispute commits between preparation and send", async function () {
        const h = TestSession.getHarness();
        await h.scenario.preDisputeSetup();
        const send = await h.rpcStub.holdSnapshotPostSend(0);
        let refusal: string | null = null;
        try {
            const posted = postSnapshotFrom(h, 0);
            await send.waitUntilHeld();
            await h.tamper.postTamperedDispute(1, (dispute) => {
                dispute.input.stateProof.milestones = [];
            });
            refusal = await send.release();
            expect(await posted).to.equal(
                "RaceConditionSnapshotUpdateDisputedFork"
            );
        } finally {
            await send.release();
        }
        expect(refusal).to.equal("RaceConditionSnapshotUpdateDisputedFork");
    });

    it("the proof growth's final snapshot post that loses the race to a dispute committed between preparation and send ends quietly", async function () {
        const h = TestSession.getHarness();
        await h.scenario.preDisputeSetup();
        const send = await h.rpcStub.holdSnapshotPostSend(0);
        let refusal: string | null = null;
        try {
            const posted = postFinalSnapshotFrom(h, 0);
            await send.waitUntilHeld();
            await h.tamper.postTamperedDispute(1, (dispute) => {
                dispute.input.stateProof.milestones = [];
            });
            refusal = await send.release();
            expect(await posted).to.equal("resolved");
        } finally {
            await send.release();
        }
        expect(refusal).to.equal("RaceConditionSnapshotUpdateDisputedFork");
    });

    it("another peer posts the same final snapshot while the proof growth's post is on its way → the refused post ends quietly and the peer goes on from that snapshot", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(4, 0);
        await h.transition.advanceState({ waitForFinalization: true });
        const send = await h.rpcStub.holdSnapshotPostSend(0);
        let refusal: string | null = null;
        try {
            const posted = postFinalSnapshotFrom(h, 0);
            await send.waitUntilHeld();
            expect(await postSnapshotFrom(h, 1)).to.equal("posted");
            refusal = await send.release();
            expect(await posted).to.equal("resolved");
        } finally {
            await send.release();
        }
        expect(refusal, "the chain refused the second post").to.not.equal(null);
        await TestSession.settleDetached();
        expect(await countSnapshotPosts(h)).to.equal(1);
        await h.transition.advanceState({ waitForFinalization: true });
    });

    it("a pending participant's proof growth requests a snapshot post → it posts its final snapshot, and the chain holds it", async function () {
        const h = TestSession.getHarness();
        const joiner = await stagePendingWithUnlandedJoin(h);
        const { query } = h.control(joiner);
        expect(await query.getStatus().request()).to.equal(
            Status.PENDING_PARTICIPANT
        );
        expect(await countSnapshotPosts(h)).to.equal(0);
        const finalHash = await finalPointHash(h, joiner.index);
        const posts = await recordFinalSnapshotPosts(h, joiner.index);
        try {
            await posts.request();
            await posts.endedWait(1);
        } finally {
            await posts.restore();
        }

        const [post, ...others] = await h.channelManager.queryFilter(
            h.channelManager.filters.StateSnapshotUpdated(h.channelId)
        );
        expect(others).to.deep.equal([]);
        expect((await post.getTransaction()).from).to.equal(joiner.address);
        expect((await chainSnapshot(h)).hash).to.equal(finalHash);
        expect(await query.getStatus().request()).to.equal(
            Status.PENDING_PARTICIPANT
        );
    });

    it("the service's snapshot post whose final proof lacks its signatures → the chain refuses it as an invalid state proof: the post rejects with that refusal and the chain keeps its snapshot", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(4, 0);
        await h.transition.advanceState();
        const snapshotBefore = await h.query.getOnChainSnapshotHash();

        expect(await postStrippedFinalSnapshotFrom(h, 0)).to.equal(
            "ErrorInvalidStateProof"
        );
        expect(await h.query.getOnChainSnapshotHash()).to.equal(snapshotBefore);
    });

    it("the proof growth's snapshot post whose final proof lacks its signatures → the chain refuses it as an invalid state proof: the post ends quietly with no fatal error, the chain keeps its snapshot, and the peer goes on producing blocks and posts its next snapshot", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(4, 0);
        await h.transition.advanceState({ waitForFinalization: true });
        const snapshotBefore = await h.query.getOnChainSnapshotHash();
        const posts = await recordFinalSnapshotPosts(h, 0);
        const restoreProof = await stripFinalProofSignatures(h, 0);
        const send = await h.rpcStub.holdSnapshotPostSend(0);
        let refusal: string | null = null;
        try {
            await posts.request();
            await send.waitUntilHeld();
            refusal = await send.release();
            await posts.endedWait(1);
        } finally {
            await send.release();
            await restoreProof();
        }
        expect(refusal).to.equal("ErrorInvalidStateProof");
        expect(await posts.records()).to.deep.equal([
            { outcome: "resolved", refusal: null, message: null }
        ]);
        await posts.restore();
        await TestSession.settleDetached();
        expect(await h.query.getOnChainSnapshotHash()).to.equal(snapshotBefore);
        expect(await countSnapshotPosts(h)).to.equal(0);

        await h.transition.advanceState({ waitForFinalization: true });
        expect(await postSnapshotFrom(h, 0)).to.equal("posted");
        expect(await h.query.getOnChainSnapshotHash()).to.not.equal(
            snapshotBefore
        );
    });

    it("the proof growth's snapshot post the node refuses at submission, the peer unable to pay its fee → logged, not fatal: the post ends quietly and nothing is posted; once the peer can pay, the next growth request posts the snapshot", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(4, 0);
        await h.transition.advanceState();
        const peer = h.getPeer(0);
        const resolved = { outcome: "resolved", refusal: null, message: null };
        const logs = await recordLogs(h, peer, []);
        const posts = await recordFinalSnapshotPosts(h, 0);
        let drained: DrainedBalance | undefined;
        try {
            drained = await drainNativeBalance(h, peer);
            await posts.request();
            await posts.endedWait(1);
            expect(await posts.records()).to.deep.equal([resolved]);
            expect(await logs.count(GROWTH_POST_REFUSED)).to.equal(1);
            expect(await countSnapshotPosts(h)).to.equal(0);
            expect(TestSession.getFirstDetachedError()).to.equal(undefined);

            await drained.refund();
            await posts.request();
            await posts.endedWait(2);
            expect(await posts.records()).to.deep.equal([resolved, resolved]);
            expect(await countSnapshotPosts(h)).to.equal(1);
            // no detached error: settleDetached throws on one
            await TestSession.settleDetached();
        } finally {
            await drained?.refund();
            await posts.restore();
            await logs.restore();
        }
    });

    it("the proof growth's request that joins an exit snapshot post the node refuses at submission, the peer unable to pay its fee → both callers log the refusal and end quietly: nothing is posted and nothing is fatal", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(4, 0);
        await h.transition.advanceState();
        const peer = h.getPeer(0);
        const resolved = { outcome: "resolved", refusal: null, message: null };
        const growthLogs = await recordLogs(h, peer, []);
        const exitLogs = await recordLogs(h, peer, ["leaveChannelService"]);
        const posts = await recordFinalSnapshotPosts(h, 0);
        const send = await h.rpcStub.holdSnapshotPostSend(0);
        let drained: DrainedBalance | undefined;
        try {
            drained = await drainNativeBalance(h, peer);
            // the exit post goes first; the growth request joins it at once
            await h.execOnHost(peer, (sm) => {
                sm.leaveChannelService["postSnapshot"]();
                return true;
            });
            expect(await send.waitUntilHeld()).to.equal(1);
            await posts.request();
            expect(
                (await posts.records()).map(({ outcome }) => outcome)
            ).to.deep.equal(["pending"]);
            await send.release();
            await posts.endedWait(1);
            expect(await posts.records()).to.deep.equal([resolved]);
            await waitFor(
                async () => (await exitLogs.count(EXIT_POST_REFUSED)) === 1,
                h.event.protocolEventTimeoutMs()
            );
            expect(await growthLogs.count(GROWTH_POST_REFUSED)).to.equal(1);
            expect(await countSnapshotPosts(h)).to.equal(0);
            // no detached error: settleDetached throws on one
            await TestSession.settleDetached();
        } finally {
            await send.release();
            await drained?.refund();
            await posts.restore();
            await exitLogs.restore();
            await growthLogs.restore();
        }
    });

    it("repeated proof growth requests while its final snapshot post is on its way share that post; a request after it completed posts again", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(4, 0);
        await h.transition.advanceState();
        const resolved = { outcome: "resolved", refusal: null, message: null };
        const posts = await recordFinalSnapshotPosts(h, 0);
        const send = await h.rpcStub.holdSnapshotPostSend(0);
        try {
            await posts.request();
            await send.waitUntilHeld();
            await posts.request();
            await posts.request();
            expect(
                (await posts.records()).map((record) => record.outcome),
                "every request waits for the held post"
            ).to.deep.equal(["pending", "pending", "pending"]);
            expect(await send.release(), "the held send is mined").to.equal(
                null
            );
            await posts.endedWait(3);
            expect(await posts.records()).to.deep.equal([
                resolved,
                resolved,
                resolved
            ]);
            expect(await countSnapshotPosts(h), "one post landed").to.equal(1);
            const firstPosted = await h.query.getOnChainSnapshotHash();

            // a newer final point, then a request after the post completed
            await h.transition.advanceState();
            await posts.request();
            await posts.endedWait(4);
            expect(await countSnapshotPosts(h)).to.equal(2);
            expect(await h.query.getOnChainSnapshotHash()).to.not.equal(
                firstPosted
            );
        } finally {
            await send.release();
            await posts.restore();
        }
    });

    it("a newer final point's request while the older final point's post is on its way shares that post; once it ended, a request posts the newer final point; further requests for the posted final point post nothing", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(4, 0);
        await h.transition.advanceState();
        const firstFinal = await finalPointHash(h, 0);
        const posts = await recordFinalSnapshotPosts(h, 0);
        const send = await h.rpcStub.holdSnapshotPostSend(0);
        try {
            await posts.request();
            await send.waitUntilHeld();
            await h.transition.advanceState();
            const secondFinal = await finalPointHash(h, 0);
            expect(
                secondFinal,
                "premise - a newer final point while the first post is held"
            ).to.not.equal(firstFinal);
            await posts.request();
            expect(await send.release(), "the held send is mined").to.equal(
                null
            );
            await posts.endedWait(2);
            expect(
                await h.query.getOnChainSnapshotHash(),
                "both requests ended with the older final point's post"
            ).to.equal(firstFinal);
            expect(await countSnapshotPosts(h)).to.equal(1);

            await posts.request();
            await posts.endedWait(3);
            expect(
                await h.query.getOnChainSnapshotHash(),
                "the newer final point is posted"
            ).to.equal(secondFinal);
            expect(await countSnapshotPosts(h)).to.equal(2);

            await posts.request();
            await posts.endedWait(4);
            await posts.request();
            await posts.endedWait(5);
            expect(
                (await posts.records()).every(
                    (record) => record.outcome === "resolved"
                )
            ).to.equal(true);
            expect(
                await countSnapshotPosts(h),
                "the already posted final point is not posted again"
            ).to.equal(2);
        } finally {
            await send.release();
            await posts.restore();
        }
    });

    it("a final snapshot post that submitted nothing (its fork is disputed with no reduced result) drops no later request for the same final point", async function () {
        const h = TestSession.getHarness();
        await h.scenario.preDisputeSetup({
            peerCount: 4,
            timeConfig: { evidenceTime: 8 }
        });
        const targetPeer = h.getPeer(0);
        await h.control(targetPeer).stub.stubHoldReductionTasks().request();
        await h.byzantine.submitInvalidStateTransitionBlock(1);
        await h.assert.dispute.initiatedAndCommitedWait({ expectedCount: 1 });
        const posts = await recordFinalSnapshotPosts(h, 0);
        // failures 0: every multicall the peer sends is recorded, none fails
        const sends = await h.rpcStub.failFirstAdoptionPost(0, 0);
        try {
            const final = await finalPointHash(h, 0);
            expect(final, "premise - the fork has a final point").to.not.be
                .undefined;

            await posts.request();
            await posts.endedWait(1);
            expect(
                await sends.recorded(),
                "premise - the first post submitted nothing"
            ).to.deep.equal([]);
            expect(
                await finalPointHash(h, 0),
                "premise - the final point did not move"
            ).to.equal(final);

            await posts.request();
            await posts.endedWait(2);
            expect(
                await posts.records(),
                "the request for the same final point ran a new post"
            ).to.deep.equal([
                { outcome: "resolved", refusal: null, message: null },
                { outcome: "resolved", refusal: null, message: null }
            ]);
            expect(await sends.recorded()).to.deep.equal([]);
        } finally {
            await sends.restore();
            await posts.restore();
            await h
                .control(targetPeer)
                .stub.restoreReductionTasks(false)
                .request();
        }
    });

    it("a final snapshot post requested at one final point submits the newer final point it finds when it prepares; a later request posts nothing", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(4, 0);
        await h.transition.advanceState();
        const posts = await recordFinalSnapshotPosts(h, 0);
        const preparation = await holdFinalSnapshotPostPreparation(h, 0);
        try {
            const firstFinal = await finalPointHash(h, 0);
            await posts.request();
            await preparation.waitUntilHeld();
            await h.transition.advanceState();
            const secondFinal = await finalPointHash(h, 0);
            expect(
                secondFinal,
                "premise - a newer final point before the post prepares"
            ).to.not.equal(firstFinal);

            await preparation.release();
            await posts.endedWait(1);
            expect(
                await h.query.getOnChainSnapshotHash(),
                "the post submitted the newer final point"
            ).to.equal(secondFinal);

            await posts.request();
            await posts.endedWait(2);
            expect(await countSnapshotPosts(h)).to.equal(1);
        } finally {
            await preparation.release();
            await posts.restore();
        }
    });

    it("a final snapshot post whose fork a reduction replaced and cleaned up during its preparation ends quietly: the post resolves, no fatal rejection", async function () {
        const h = TestSession.getHarness();
        const { forkId, reducedForkId, release, installedWait } =
            await stageUninstalledFinalReducedFork(h);
        const posts = await recordFinalSnapshotPosts(h, 0);
        const preparation = await holdFinalSnapshotPostPreparation(h, 0);
        try {
            await posts.request();
            await preparation.waitUntilHeld();
            expect(
                await h.control(h.getPeer(0)).query.getForkId().request(),
                "premise - the post passed its active-fork check on the left fork"
            ).to.equal(forkId);

            await release();
            await installedWait();
            await waitFor(
                async () => (await observeLeftFork(h, 0, forkId)).isDeleted,
                h.event.protocolEventTimeoutMs()
            );
            expect(
                await h.control(h.getPeer(0)).query.getForkId().request(),
                "premise - the reduced fork is active"
            ).to.equal(reducedForkId);
            expect(
                (await observeLeftFork(h, 0, forkId)).holdsFork,
                "premise - the left fork's proof is deleted"
            ).to.be.false;

            await preparation.release();
            await posts.endedWait(1);
            expect(await posts.records()).to.deep.equal([
                { outcome: "resolved", refusal: null, message: null }
            ]);
        } finally {
            await preparation.release();
            await release();
            await posts.restore();
        }
    });

    it("an unrelated preparation failure of a final snapshot post whose fork a reduction replaced and cleaned up stays fatal: the post rejects with it", async function () {
        const h = TestSession.getHarness();
        const failure = "unrelated final snapshot post preparation failure";
        const { forkId, reducedForkId, release, installedWait } =
            await stageUninstalledFinalReducedFork(h);
        const posts = await recordFinalSnapshotPosts(h, 0);
        const preparation = await holdFinalSnapshotPostPreparation(
            h,
            0,
            failure
        );
        try {
            await posts.request();
            await preparation.waitUntilHeld();
            expect(
                await h.control(h.getPeer(0)).query.getForkId().request(),
                "premise - the post passed its active-fork check on the left fork"
            ).to.equal(forkId);

            await release();
            await installedWait();
            await waitFor(
                async () => (await observeLeftFork(h, 0, forkId)).isDeleted,
                h.event.protocolEventTimeoutMs()
            );
            expect(
                await h.control(h.getPeer(0)).query.getForkId().request(),
                "premise - the reduced fork is active"
            ).to.equal(reducedForkId);

            await preparation.release();
            await posts.endedWait(1);
            expect(await posts.records()).to.deep.equal([
                { outcome: "rejected", refusal: null, message: failure }
            ]);
            await TestSession.settleDetached({
                expectedErrorIncludes: failure
            });
        } finally {
            await preparation.release();
            await release();
            await posts.restore();
        }
    });

    it("blocks fork calldata while the current dispute has no final reduced result", async function () {
        const h = TestSession.getHarness();
        await h.scenario.preDisputeSetup({
            peerCount: 4,
            timeConfig: { evidenceTime: 8 }
        });
        const targetPeer = h.getPeer(0);
        await h.control(targetPeer).stub.stubHoldReductionTasks().request();
        await h.byzantine.submitInvalidStateTransitionBlock(1);
        await h.assert.dispute.initiatedAndCommitedWait({ expectedCount: 1 });

        try {
            const result = await h.execOnHost(
                targetPeer,
                async (sm) => {
                    const prepared = await sm.snapshotUpdateService[
                        "prepareUpdateStateSnapshotFork"
                    ](
                        await sm.agreementManager.readChainSnapshotAndOwnForkDispute()
                    );
                    const posted =
                        await sm.snapshotUpdateService.postStateSnapshotWait(
                            sm.forkId
                        );
                    return {
                        canPost: prepared.canPost,
                        callDataCount: prepared.callData.length,
                        posted: posted !== undefined
                    };
                },
                {}
            );

            expect(result.canPost).to.equal(false);
            expect(result.callDataCount).to.equal(0);
            expect(result.posted).to.equal(false);
        } finally {
            await h
                .control(targetPeer)
                .stub.restoreReductionTasks(false)
                .request();
        }
    });

    it("a walk to a final reduced fork this peer has not installed yet waits: no fork calldata, the post resolves undefined; after the install the post adopts that fork", async function () {
        const h = TestSession.getHarness();
        const { forkId, reducedForkId, release, installedWait } =
            await stageUninstalledFinalReducedFork(h);
        try {
            const result = await h.execOnHost(
                h.getPeer(0),
                async (sm, { reducedForkId }) => {
                    const prepared = await sm.snapshotUpdateService[
                        "prepareUpdateStateSnapshotFork"
                    ](
                        await sm.agreementManager.readChainSnapshotAndOwnForkDispute()
                    );
                    const posted =
                        await sm.snapshotUpdateService.postStateSnapshotWait(
                            sm.forkId
                        );
                    const isInstalled =
                        sm.stateProof.getGenesis(reducedForkId) !== undefined;
                    return {
                        isInstalled,
                        canPost: prepared.canPost,
                        callDataCount: prepared.callData.length,
                        posted: posted !== undefined
                    };
                },
                { reducedForkId }
            );

            expect(result.isInstalled, "premise: the fork is not installed").to
                .be.false;
            expect(result.canPost).to.equal(false);
            expect(result.callDataCount).to.equal(0);
            expect(result.posted).to.equal(false);
        } finally {
            await release();
        }

        // the held reduction installs; the next post adopts the reduced fork
        await installedWait();
        expect(
            (await chainSnapshot(h)).forkID,
            "premise: no other post moved the chain off the disputed fork"
        ).to.equal(forkId);
        const recovered = await h.execOnHost(
            h.getPeer(0),
            async (sm) => {
                const prepared = await sm.snapshotUpdateService[
                    "prepareUpdateStateSnapshotFork"
                ](
                    await sm.agreementManager.readChainSnapshotAndOwnForkDispute()
                );
                const posted =
                    await sm.snapshotUpdateService.postStateSnapshotWait(
                        sm.forkId
                    );
                return {
                    canPost: prepared.canPost,
                    callDataCount: prepared.callData.length,
                    posted: posted !== undefined
                };
            },
            {}
        );
        expect(recovered).to.deep.equal({
            canPost: true,
            callDataCount: 1,
            posted: true
        });
        expect((await chainSnapshot(h)).forkID).to.equal(reducedForkId);
    });

    it("once the channel is closed on chain, the same-fork preparation returns nothing to post without reading its state proof or reading local outbound blocks, and the post resolves undefined", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(2, 0);
        // both members exit: the snapshot that lands the last exit has no
        // participant, and the chain closes the channel
        await h.transition.participantLeaveStateTransition();
        await h.transition.participantLeaveStateTransition();
        await waitFor(
            async () => !(await h.channelManager.isChannelOpen(h.channelId))[0],
            h.event.protocolEventTimeoutMs()
        );
        expect(
            (await chainSnapshot(h)).forkID,
            "premise: the close deleted the chain snapshot"
        ).to.equal(ethers.ZeroHash);

        const result = await h.execOnHost(
            h.getPeer(0),
            async (sm) => {
                // the exit's own post still settling would be shared below
                await Promise.allSettled(
                    sm.snapshotUpdateService["inFlightPosts"].values()
                );
                // record-only: each call still runs the real method
                const outbound = sm.storage.outboundMessages;
                const agreement = sm.agreementManager;
                const readRange = outbound.getMessageBlocksInRange;
                const getFinalProof = agreement.getFinalProof;
                const reads = { rangeReads: 0, proofReads: 0 };
                outbound.getMessageBlocksInRange = (...args) => {
                    reads.rangeReads += 1;
                    return readRange.apply(outbound, args);
                };
                agreement.getFinalProof = (...args) => {
                    reads.proofReads += 1;
                    return getFinalProof.apply(agreement, args);
                };
                try {
                    const prepared = await sm.snapshotUpdateService[
                        "prepareUpdateSnapshotSameFork"
                    ](sm.forkId, await agreement.readChainSnapshot());
                    const posted =
                        await sm.snapshotUpdateService.postStateSnapshotWait(
                            sm.forkId
                        );
                    return {
                        localBlockCount: sm.stateProof.getNextBlockHeight(
                            sm.forkId
                        ),
                        canPost: prepared.canPost,
                        callDataCount: prepared.callData.length,
                        posted: posted !== undefined,
                        ...reads
                    };
                } finally {
                    // the own properties shadow the prototype methods
                    Reflect.deleteProperty(outbound, "getMessageBlocksInRange");
                    Reflect.deleteProperty(agreement, "getFinalProof");
                }
            },
            {}
        );

        expect(
            result.localBlockCount,
            "premise: the member holds blocks of the closed fork"
        ).to.be.greaterThan(0);
        expect(result).to.deep.include({
            canPost: false,
            callDataCount: 0,
            posted: false,
            rangeReads: 0,
            proofReads: 0
        });
    });

    it("a same-fork post whose snapshot has not consumed the on-chain inbound head reverts with the pending-inbound refusal", async function () {
        const h = TestSession.getHarness();
        const { joiner, confirmation, expectedSnapshotHash, expectedForkId } =
            await h.scenario.syncSpectatorAndPrepareJoin();

        for (const peerIndex of [0, 1, 2]) {
            await h.byzantine.stubPendingInboundInclusion(peerIndex);
        }
        await joiner.p2pInstance.p2pSigner.joinChannel(
            confirmation,
            expectedSnapshotHash,
            expectedForkId
        );
        await h.transition.advanceState({
            count: 2,
            waitForPeers: [0, 1, 2]
        });

        const snapshotBefore = await h.query.getOnChainSnapshotHash();

        expect(await postSnapshotFrom(h, 0)).to.equal(
            "RaceConditionPendingInboundNotConsumed"
        );
        expect(await h.query.getOnChainSnapshotHash()).to.equal(snapshotBefore);
    });

    it("walks two finalized dispute windows and prepares one terminal fork update", async function () {
        const h = TestSession.getHarness();
        await h.scenario.preDisputeSetup({
            peerCount: 4,
            timeConfig: { evidenceTime: 3 }
        });
        for (const peer of h.peers) {
            await h.control(peer).stub.stubPostStateSnapshot().request();
        }

        const first = await h.dispute.submitFinalDispute({
            maliciousPeerIndex: 1
        });
        await h.dispute.resolveFinalDispute(first);
        await h.transition.advanceState({
            waitForPeers: h.getActiveHonestPeers().map((peer) => peer.index)
        });
        const second = await h.dispute.submitFinalDispute({
            maliciousPeerIndex: 2,
            finalAuthorPeerIndex: 0
        });
        await h.dispute.resolveFinalDispute(second);

        // Both windows were finalized at dispute upload, so the chain already
        // records each reduced fork. Every peer's scheduled ordinary attempt
        // still fires at the kill period's end; it converges on the recorded
        // result and writes nothing, so the chain snapshot stays at the
        // original fork and the walk below has two windows to traverse.
        const killPeriod = await h.query.killPeriod(second.forkId, 0);
        await h.event.waitUntilTimestamp(
            killPeriod.killPeriodEnd +
                resolveTestTimeConfig(h.options.timeConfig).chainFallbackTime +
                1
        );
        expect(
            (await h.channelManager.getStateSnapshot(h.channelId)).forkId
        ).to.equal(first.forkId);

        const result = await h.execOnHost(
            h.getPeer(0),
            async (sm) => {
                const prepared = await sm.snapshotUpdateService[
                    "prepareUpdateStateSnapshotFork"
                ](
                    await sm.agreementManager.readChainSnapshotAndOwnForkDispute()
                );
                const parsed =
                    sm.stateChannelManagerContract.interface.parseTransaction({
                        data: prepared.callData[0]
                    });
                return {
                    canPost: prepared.canPost,
                    callDataCount: prepared.callData.length,
                    functionName: parsed?.name ?? null,
                    targetForkId: String(parsed?.args[1].forkId ?? "")
                };
            },
            {}
        );

        expect(result.canPost).to.equal(true);
        expect(result.callDataCount).to.equal(1);
        expect(result.functionName).to.equal("updateStateSnapshotFork");
        expect(result.targetForkId).to.equal(second.finalResolution.forkId);
    });
});
