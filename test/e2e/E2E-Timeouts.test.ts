import { PREDECESSOR_POSTED_RECHECK_REASON } from "@/stateManager/chainFallback/ParticipantTimeoutService";
import { timeoutWaitTime } from "@/types";
import type { Hash } from "@/types/types";
import { Codec, Type } from "@/utils";
import { holdReductions } from "@test/fixtures/DisputeWindowWorkflowStaging";
import {
    checkWithUnappliedPost,
    holdTimeoutCheck,
    learnPost
} from "@test/fixtures/EarlyTimeoutRetryStaging";
import { waitForCommittedDisputeOf } from "@test/fixtures/EvidenceComparisonStaging";
import { assertHeldWindowOutcome } from "@test/fixtures/HeldWindowReduction";
import {
    expectPostRefused,
    postRestampedBlock
} from "@test/fixtures/LatePostStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { id, ZeroAddress } from "ethers";

// short windows, so the staged parent post and the deadline fit one test
const MOVED_DEADLINE_TIME_CONFIG = {
    p2pTime: 2,
    agreementTime: 8,
    chainFallbackTime: 10,
    evidenceTime: 20
};
// M9: the window outlives the deadline the post moved
const WINDOW_OUTLIVES_DEADLINE_TIME_CONFIG = {
    ...MOVED_DEADLINE_TIME_CONFIG,
    evidenceTime: 60
};

/**
 * E2E Tests for Timeout Management
 *
 * Maps to: src/agreementManager/AgreementManager.ts
 *          src/utils/TimeoutManager.ts
 *          src/Clock.ts
 *
 * Tests timeout detection, forced timeouts, and network liveness during disconnections.
 */
describe("E2E: Timeouts", function () {
    describe("Basic Timeout Scenarios", function () {
        it("should handle timeout when next peer to write does not author a block", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.timeoutSetup(3, 2);

            await h.assert.dispute.initiatedWait({
                peersIndices: [0, 1]
            });
            await h.assert.dispute.didNotInitiate({ peers: [2] });
            h.assert.calldata.noCalldataPosted();
        });

        it("should demonstrate timeout creates disputes", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.timeoutSetup(3, 2);
            await h.assert.dispute.initiatedWait({
                peersIndices: [0, 1]
            });
        });
    });

    describe("Network Disconnection Timeouts", function () {
        it("should handle timeout when non-author peer disconnects (calldata posting)", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 3, {
                timeConfig: {
                    p2pTime: 1,
                    agreementTime: 2,
                    chainFallbackTime: 4,
                    evidenceTime: 3
                }
            });
            await h.network.blacklistAndDisconnectPeer(2);
            // TODO - under load Peer 1 can hit StateChannelManagerProxy's RaceConditionBlockCalldataTimestampTooLate revert; fix the timing bug (not #391 - that tracker sets the E2E-Timeouts cluster aside as an anomaly)
            await h.transition.advanceState({ count: 2, waitForPeers: [0, 1] }); // Peers 0 and 1 write (peer 2 disconnected)
            await h.assert.calldata.calldataPosted();
            await h.assert.sync.peersInSyncWait({ peerIndices: [0, 1] });
        });

        it("should handle timeout when author peer disconnects", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.timeoutSetup(3, 4);
            h.event.resetEventSpies();
            await h.network.blacklistAndDisconnectPeer(1);
            await h.assert.dispute.initiatedWait({
                peersIndices: [0, 2]
            });
        });
    });

    describe("Forced Timeout (Junk Calldata)", function () {
        it("should create forced timeout when peer posts junk calldata that is rejected", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.timeoutSetup(3, 2);
            const currentBlockHeight = await h
                .control(h.peers[0])
                .query.getLatestBlockHeight(h.activeForkId!)
                .request();
            if (currentBlockHeight === null) {
                throw new Error("No current block found");
            }

            await h.byzantine.postJunkCalldataOnChain(2, {
                height: currentBlockHeight + 1
            });
            await h.event.waitUntilEventOccurs("onBlockCalldataPosted");
            await h.assert.dispute.initiatedWait({
                peersIndices: [0, 1]
            });
            await h.assert.dispute.committedWait();
            await h.assert.storage.storedTimeout({
                timedoutParticipantIndex: 2
            });
        });

        it("junk calldata lands while the timeout dispute is in flight → the pipeline rejects it and the forced timeout commits", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.timeoutSetup(3, 2);
            const forkId = h.activeForkId!;
            const writer = h.getPeer(2);
            const disputers = [h.getPeer(0), h.getPeer(1)];
            // hold both plain timeouts at the upload, then really send them
            const uploads = await Promise.all(
                disputers.map((peer) =>
                    h.rpcStub.recordDisputeSubmissions(peer.index, {
                        hold: true,
                        forward: true
                    })
                )
            );
            try {
                for (const upload of uploads) await upload.waitUntilHeld();
                h.event.resetEventSpies();
                // blocks one and two are stored: the writer owes height 3
                await h.byzantine.postJunkCalldataOnChain(writer.index, {
                    height: 3
                });
                // each disputer's handler finished, its ingest meeting the marker
                await h.event.waitUntilEventOccurs(
                    "onBlockCalldataPosted",
                    undefined,
                    [0, 1]
                );
                for (const upload of uploads) await upload.release();

                await h.assert.dispute.committedWait({ peersIndices: [0, 1] });
                for (const [i, peer] of disputers.entries()) {
                    await waitFor(
                        async () =>
                            (
                                await h
                                    .control(peer)
                                    .query.getTimeout(forkId)
                                    .request()
                            )?.isForced === true,
                        h.event.hostExecTimeoutMs()
                    );
                    const timeouts = (await uploads[i].submissions()).map(
                        (submission) =>
                            Codec.decode(
                                submission.encodedDispute,
                                Type.Dispute
                            ).input.timeout
                    );
                    expect(timeouts[0].isForced).to.equal(false);
                    expect(timeouts[timeouts.length - 1].isForced).to.equal(
                        true
                    );
                }
                const slashed = await h
                    .control(h.getPeer(0))
                    .query.getOnChainSlashedParticipants()
                    .request();
                expect(slashed).to.not.include(h.getPeer(0).address);
                expect(slashed).to.not.include(h.getPeer(1).address);
            } finally {
                for (const upload of uploads) await upload.restore();
            }
        });

        it("authentic junk failing its state transition is posted while the timeout dispute is in flight → the frozen disputers force the timeout and prove no fault", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.timeoutSetup(3, 2);
            const writer = h.getPeer(2);
            const disputers = [h.getPeer(0), h.getPeer(1)];
            // its own node would prove the fault of its block
            await h.dispute.suppressDisputeInitiation([writer.index]);
            const uploads = await Promise.all(
                disputers.map((peer) =>
                    h.rpcStub.recordDisputeSubmissions(peer.index, {
                        hold: true,
                        forward: true
                    })
                )
            );
            try {
                for (const upload of uploads) await upload.waitUntilHeld();
                h.event.resetEventSpies();
                // blocks one and two are stored: the writer owes height 3
                await h.byzantine.postJunkCalldataOnChain(writer.index, {
                    height: 3,
                    authentic: true
                });
                // each disputer's handler finished, its ingest meeting the marker
                await h.event.waitUntilEventOccurs(
                    "onBlockCalldataPosted",
                    undefined,
                    [0, 1]
                );
                for (const upload of uploads) await upload.release();

                const submissions = async () =>
                    (
                        await Promise.all(
                            uploads.map((upload) => upload.submissions())
                        )
                    ).flat();
                for (const { index, address } of disputers)
                    await waitForCommittedDisputeOf(h, index, address);
                expect(
                    (await submissions()).flatMap(
                        ({ fraudProofParticipants }) => fraudProofParticipants
                    )
                ).to.deep.equal([]);
                // each refused plain timeout is rebuilt as a forced one
                const timeouts = (await submissions())
                    .map(
                        ({ encodedDispute }) =>
                            Codec.decode(encodedDispute, Type.Dispute).input
                                .timeout
                    )
                    .filter(({ participant }) => participant !== ZeroAddress);
                for (const { participant } of timeouts)
                    expect(participant).to.equal(writer.address);
                expect(
                    timeouts.map(({ isForced }) => isForced)
                ).to.have.members([false, true, false, true]);
            } finally {
                for (const upload of uploads) await upload.restore();
            }
        });

        it("authentic calldata not linked to the head, posted at the writer's own turn → the forced timeout commits and no honest peer is slashed", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.timeoutSetup(3, 2);
            const forkId = h.activeForkId!;
            const writer = h.getPeer(2);
            // blocks one and two are stored: the writer owes height 3
            await h.byzantine.postJunkCalldataOnChain(writer.index, {
                height: 3,
                authentic: true,
                previousBlockHash: id("not the head") as Hash
            });

            await h.assert.dispute.committedWait({ peersIndices: [0, 1] });
            for (const peer of [h.getPeer(0), h.getPeer(1)])
                await waitFor(
                    async () =>
                        (
                            await h
                                .control(peer)
                                .query.getTimeout(forkId)
                                .request()
                        )?.isForced === true,
                    h.event.hostExecTimeoutMs()
                );
            expect(
                await h.control(h.getPeer(0)).query.getTimeout(forkId).request()
            ).to.deep.equal({ isForced: true, participant: writer.address });
            const slashed = await h
                .control(h.getPeer(0))
                .query.getOnChainSlashedParticipants()
                .request();
            expect(slashed).to.not.include(h.getPeer(0).address);
            expect(slashed).to.not.include(h.getPeer(1).address);
        });

        it("bad-signature junk posted for the writer's next turn, then silence at that turn → the forced timeout commits", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.timeoutSetup(3, 2);
            const forkId = h.activeForkId!;
            const writerAddress = await h
                .control(h.getPeer(0))
                .query.getNextToWrite()
                .request();
            const writer = h.peers.find((p) => p.address === writerAddress)!;
            const honest = h.peers.filter((p) => p.index !== writer.index);
            // the writer owes height 3; three participants -> its next turn
            // is three heights on
            await h.byzantine.postJunkCalldataOnChain(writer.index, {
                height: 6
            });
            await h.transition.advanceState({
                count: 3,
                waitForPeers: h.peers.map((p) => p.index)
            });
            expect(
                await h.control(honest[0]).query.getNextToWrite().request()
            ).to.equal(writer.address);

            await h.assert.dispute.committedWait({
                peersIndices: honest.map((p) => p.index)
            });
            for (const peer of honest)
                await waitFor(
                    async () =>
                        (
                            await h
                                .control(peer)
                                .query.getTimeout(forkId)
                                .request()
                        )?.isForced === true,
                    h.event.hostExecTimeoutMs()
                );
            const slashed = await h
                .control(honest[0])
                .query.getOnChainSlashedParticipants()
                .request();
            for (const peer of honest)
                expect(slashed).to.not.include(peer.address);
        });

        it("should handle timeout when previous peer posted junk calldata and next peer doesn't author block", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.timeoutSetup(3, 3);

            const currentBlockHeight = await h
                .control(h.peers[0])
                .query.getLatestBlockHeight(h.activeForkId!)
                .request();
            if (currentBlockHeight === null) {
                throw new Error("No current block found");
            }

            await h.byzantine.postJunkCalldataOnChain(2, {
                height: currentBlockHeight
            });
            await h.event.waitUntilEventOccurs("onBlockCalldataPosted");
            h.event.resetEventSpies();
            await h.assert.dispute.initiatedAndCommitedWait({
                peersIndices: [1, 2]
            });
            await h.assert.storage.storedTimeout({
                timedoutParticipantIndex: 0,
                peerToCheck: 1
            }); // peer 0 should be timed out for not authoring block
            await h.assert.storage.storedTimeout({
                timedoutParticipantIndex: 0,
                peerToCheck: 2
            }); // peer 0 should be timed out for not authoring block
        });
    });

    describe("Previous-Producer Mismatch Recheck", function () {
        it("M6 the predecessor posts another block at its height while the timeout uploads → the chain refuses the upload, and the rebuilt timeout commits", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.timeoutSetup(3);
            // peer 0 authors height 1 (block zero is the genesis block);
            // nobody writes height 2, so observer 2
            // times out writer 1 with peer 0 as the previous producer
            await h.transition.advanceState();
            const predecessor = h.getPeer(0);
            const writer = h.getPeer(1);
            const observer = h.getPeer(2);
            const forkId = h.activeForkId!;
            await h.dispute.suppressDisputeInitiation([predecessor.index]);
            const tasks = await h.rpcStub.recordScheduledTasks(observer.index);
            // Park the observer's first upload (built while height 1 was
            // unposted), post height 1 for real, then let the upload reach
            // the real contract: the refusal and the retry are both on chain.
            const uploads = await h.rpcStub.recordDisputeSubmissions(
                observer.index,
                { hold: true, forward: true }
            );
            try {
                await uploads.waitUntilHeld(h.event.hostExecTimeoutMs());
                const parent = await h
                    .control(predecessor)
                    .query.getBlockByHeight(forkId, 1)
                    .request();
                await expectPostRefused(
                    h,
                    predecessor,
                    parent!.encodedSignedBlock
                );
                await postRestampedBlock(
                    h,
                    predecessor,
                    parent!.encodedSignedBlock
                );
                await uploads.release();
                await h.assert.dispute.committedWait({
                    peersIndices: [observer.index],
                    expectedCount: 1,
                    mode: "atLeast"
                });

                // the commit event can land before the observer's own wait()
                await waitFor(
                    async () =>
                        (await uploads.submissions()).at(-1)?.waited === true,
                    h.event.hostExecTimeoutMs()
                );
                const submissions = await uploads.submissions();
                const refused = submissions[0];
                const committed = submissions[submissions.length - 1];
                expect(submissions.length).to.be.greaterThan(1);
                expect(refused.revert?.name).to.equal(
                    "RaceConditionDisputeTimeoutPreviousBlockProducerPostedCalldataMismatch"
                );
                expect(committed.revert).to.equal(null);
                expect(committed.waited).to.equal(true);
                const refusedTimeout = Codec.decode(
                    refused.encodedDispute,
                    Type.Dispute
                ).input.timeout;
                const committedTimeout = Codec.decode(
                    committed.encodedDispute,
                    Type.Dispute
                ).input.timeout;
                // the retry rebuilt the evidence from the new posting state
                expect(
                    refusedTimeout.previousBlockProducerPostedCalldata
                ).to.equal(false);
                expect(
                    committedTimeout.previousBlockProducerPostedCalldata
                ).to.equal(true);
                expect(committedTimeout.previousBlockProducer).to.equal(
                    predecessor.address
                );
                expect(committedTimeout.participant).to.equal(writer.address);
                expect(Number(committedTimeout.blockHeight)).to.equal(2);
            } finally {
                await uploads.release();
                await uploads.restore();
                await tasks.restore();
            }
        });
    });

    describe("Previous-Producer Post After The Deadline", function () {
        it("M7 the predecessor posts its block after the next writer's deadline → the chain refuses the post, and the timeout goes out unchanged", async function () {
            const h = TestSession.getHarness();
            // the writer never signed the parent: only a post in time would
            // extend its deadline
            const { observer, author, parentAuthor, previous, forkId } =
                await h.scenario.unpostedParentUnsignedByNextWriter({
                    timeConfig: MOVED_DEADLINE_TIME_CONFIG
                });
            await holdReductions(h);
            await h.dispute.suppressDisputeInitiation([
                parentAuthor.index,
                author.index
            ]);
            const uploads = await h.rpcStub.recordDisputeSubmissions(
                observer.index,
                { hold: true, forward: true }
            );
            await uploads.waitUntilHeld();
            await expectPostRefused(
                h,
                parentAuthor,
                previous.encodedSignedBlock
            );
            await uploads.release();
            const { input } = await waitForCommittedDisputeOf(
                h,
                observer.index,
                observer.address
            );
            expect(await uploads.submissions()).to.have.length(1);
            expect(input.timeout.participant).to.equal(author.address);
            expect(input.timeout.previousBlockProducerPostedCalldata).to.equal(
                false
            );
            await uploads.restore();
            await assertHeldWindowOutcome(h, forkId, {
                timedOut: author.address,
                seated: [parentAuthor, observer]
            });
        });
    });

    describe("Previous-Producer Post Learned Late", function () {
        it("M8 the observer learns the predecessor's post while it builds the timeout → the check runs again with the moved deadline, and only that timeout goes out", async function () {
            const h = TestSession.getHarness();
            // the writer never signed the parent, so the post extends its turn
            const {
                observer,
                author,
                parentAuthor,
                previous,
                forkId,
                postParent
            } = await h.scenario.unpostedParentUnsignedByNextWriter({
                timeConfig: MOVED_DEADLINE_TIME_CONFIG
            });
            await h.dispute.suppressDisputeInitiation([
                parentAuthor.index,
                author.index
            ]);
            const tasks = await h.rpcStub.recordScheduledTasks(observer.index);
            const uploads = await h.rpcStub.recordDisputeSubmissions(
                observer.index,
                { forward: true }
            );
            // the observer's node lags behind the post until the check is under way
            const lag = await h.rpcStub.lagChainView(observer.index, {
                holdLogs: false
            });
            const check = await holdTimeoutCheck(
                h,
                observer,
                previous.height + 1
            );
            const onChainTimestamp = await postParent();
            await check.waitUntilHeld();
            await lag.release();
            await learnPost(
                h,
                observer,
                previous.encodedSignedBlock,
                onChainTimestamp
            );
            await check.release();

            const { input } = await waitForCommittedDisputeOf(
                h,
                observer.index,
                observer.address
            );
            expect(await uploads.submissions()).to.have.length(1);
            expect(input.forkId).to.equal(forkId);
            expect(input.timeout.participant).to.equal(author.address);
            expect(input.timeout.previousBlockProducerPostedCalldata).to.equal(
                true
            );
            expect(Number(input.timeout.minTimeStamp)).to.equal(
                onChainTimestamp +
                    timeoutWaitTime(
                        MOVED_DEADLINE_TIME_CONFIG,
                        previous.height + 1
                    ) +
                    1
            );
            expect(
                (await tasks.tasks()).filter(({ taskName }) =>
                    taskName.startsWith(PREDECESSOR_POSTED_RECHECK_REASON)
                )
            ).to.have.length(1);
            await uploads.restore();
            await tasks.restore();
        });

        it("M9 a window opened before the deadline the predecessor's post moved → the observer stores no timeout, checks no more and uploads nothing", async function () {
            const h = TestSession.getHarness();
            const { observer, author, parentAuthor, previous, forkId } =
                await h.scenario.unpostedParentUnsignedByNextWriter({
                    timeConfig: WINDOW_OUTLIVES_DEADLINE_TIME_CONFIG
                });
            const height = previous.height + 1;
            await holdReductions(h);
            for (const { index } of h.peers)
                await h.rpcStub.suppressTimeoutCheck(index);
            await h.dispute.suppressDisputeInitiation([
                author.index,
                observer.index
            ]);
            await h.transition.postBlockCalldataOnChainWait(
                parentAuthor,
                previous.encodedSignedBlock
            );
            const wait = timeoutWaitTime(
                WINDOW_OUTLIVES_DEADLINE_TIME_CONFIG,
                height
            );
            // the last second the chain takes the post
            const lastPost =
                previous.timestamp +
                WINDOW_OUTLIVES_DEADLINE_TIME_CONFIG.agreementTime +
                WINDOW_OUTLIVES_DEADLINE_TIME_CONFIG.chainFallbackTime;
            await h.event.waitUntilTimestamp(previous.timestamp + wait + 1);
            await h
                .control(parentAuthor)
                .dispute.startSelfRemovalDispute(forkId)
                .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
            const windowTimestamp = Number(
                await h.channelManager.getDisputeWindowCreationTimestamp(
                    h.channelId,
                    forkId
                )
            );
            expect(windowTimestamp, "premise: between the deadlines")
                .to.be.greaterThan(previous.timestamp + wait)
                .and.lessThan(lastPost + wait);
            await h.control(observer).stub.restoreDisputeInitiation().request();
            const uploads = await h.rpcStub.recordDisputeSubmissions(
                observer.index
            );
            const tasks = await h.rpcStub.recordScheduledTasks(observer.index);

            const outcome = await checkWithUnappliedPost(h, observer, {
                forkId,
                height,
                writer: author.address,
                postTimestamp: lastPost
            });

            expect(outcome).to.deep.equal({ isPostApplied: false });
            expect(
                await h.control(observer).query.getTimeout(forkId).request()
            ).to.equal(null);
            expect(
                (await tasks.tasks()).filter(({ taskName }) =>
                    taskName.includes(`block ${height} - participant`)
                )
            ).to.deep.equal([]);
            expect(await uploads.submissions()).to.deep.equal([]);
            await uploads.restore();
            await tasks.restore();
        });
    });

    describe("Network Liveness", function () {
        it("should maintain liveness when peer disconnects mid-transaction", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            await h.network.blacklistAndDisconnectPeer(2);
            await h.transition.advanceState({ count: 1, waitForPeers: [0, 1] });
            await h.assert.sync.peersInSyncWait({ peerIndices: [0, 1] });
            h.assert.dispute.noDisputes();
        });
    });
});
