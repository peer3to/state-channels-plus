import {
    MISMATCH_TIMEOUT_RECHECK_REASON,
    PREDECESSOR_POSTED_RECHECK_REASON
} from "@/stateManager/chainFallback/ParticipantTimeoutService";
import { timeoutWaitTime } from "@/types";
import type { Hash } from "@/types/types";
import { Codec, sleep, Type } from "@/utils";
import {
    type DrainedBalance,
    drainNativeBalance
} from "@test/fixtures/BotConnectionFixesStaging";
import {
    holdReductions,
    postedAuditingDataOf
} from "@test/fixtures/DisputeWindowWorkflowStaging";
import { waitForCommittedDisputeOf } from "@test/fixtures/EvidenceComparisonStaging";
import { assertHeldWindowOutcome } from "@test/fixtures/HeldWindowReduction";
import {
    recordLogs,
    stageSilentWriter
} from "@test/fixtures/RefusedSubmissionStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { protocolEventTimeoutMs } from "@test/harness/core/testTimeConfig";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { id, ZeroAddress } from "ethers";

// short windows, so the staged parent post and the moved deadline fit one test
const MOVED_DEADLINE_TIME_CONFIG = {
    p2pTime: 2,
    agreementTime: 8,
    chainFallbackTime: 10,
    evidenceTime: 20
};
// M9: the dispute window must outlive the post-moved deadline, or the fork is
// reduced before the claim is ever built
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

    describe("Uploads The Node Refuses", function () {
        // FIND-CALLDATA-1-SZ02TK: a member's node refuses its timeout dispute
        it("a silent writer's timeout dispute whose upload every remaining member's node refuses at submission, none able to pay its fee → the members stay alive with no host error and dispute again; once they can pay, their disputes land, the reduction installs the successor fork and the members play on", async function () {
            const h = TestSession.getHarness();
            const staged = await stageSilentWriter(h);
            const { sourceForkId, silent, members, hostErrors } = staged;
            const REFUSED =
                "dispute: the node refused the transaction at submission";
            const logs = await Promise.all(
                members.map((member) =>
                    recordLogs(h, member, ["disputeManager"])
                )
            );
            const drained: DrainedBalance[] = [];
            try {
                // the members drain before the writer's turn times out
                for (const member of members)
                    drained.push(await drainNativeBalance(h, member, silent));
                for (const log of logs)
                    await waitFor(
                        async () => (await log.count(REFUSED)) >= 2,
                        h.event.protocolEventTimeoutMs({
                            withFirstBlockGrace: true
                        })
                    );
                expect(
                    await h.channelManager.getWindowCommitments(
                        h.channelId,
                        sourceForkId
                    )
                ).to.deep.equal([]);
                expect(hostErrors).to.deep.equal([]);

                for (const balance of drained) await balance.refund();
                await h.assert.dispute.initiatedWait({
                    peersIndices: members.map((member) => member.index)
                });
                await waitFor(
                    async () =>
                        (await h.channelManager.getStateSnapshot(h.channelId))
                            .forkId !== sourceForkId,
                    h.event.protocolEventTimeoutMs({
                        withFirstBlockGrace: true
                    })
                );
                // the members play on without the silent writer
                await h.transition.advanceState({
                    waitForPeers: members.map((member) => member.index)
                });
                expect(hostErrors).to.deep.equal([]);
                // no detached error: settleDetached throws on one
                await TestSession.settleDetached();
            } finally {
                for (const balance of drained) await balance.refund();
                staged.stopRecordingHostErrors();
                for (const log of logs) await log.restore();
            }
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

        it("authentic junk failing its state transition lands while the timeout dispute is in flight → the fraud-proof dispute slashes the writer with no timeout", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.timeoutSetup(3, 2);
            const forkId = h.activeForkId!;
            const writer = h.getPeer(2);
            const disputers = [h.getPeer(0), h.getPeer(1)];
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

                await h.assert.dispute.committedWait({
                    peersIndices: [0, 1],
                    expectedCount: 1
                });
                const slashedOnChain = async () =>
                    await h
                        .control(h.getPeer(0))
                        .query.getOnChainSlashedParticipants()
                        .request();
                await waitFor(
                    async () =>
                        (await slashedOnChain()).includes(writer.address),
                    h.event.protocolEventTimeoutMs()
                );
                const slashed = await slashedOnChain();
                expect(slashed).to.not.include(h.getPeer(0).address);
                expect(slashed).to.not.include(h.getPeer(1).address);
                const submissions = (
                    await Promise.all(
                        uploads.map((upload) => upload.submissions())
                    )
                ).flat();
                // only the refused plain uploads named the writer
                expect(
                    submissions
                        .map(
                            (submission) =>
                                Codec.decode(
                                    submission.encodedDispute,
                                    Type.Dispute
                                ).input.timeout.participant
                        )
                        .filter((participant) => participant !== ZeroAddress)
                ).to.deep.equal([writer.address, writer.address]);
                expect(
                    submissions.some((submission) =>
                        submission.fraudProofParticipants.includes(
                            writer.address
                        )
                    )
                ).to.equal(true);
                for (const peer of disputers)
                    expect(
                        await h.control(peer).query.getTimeout(forkId).request()
                    ).to.equal(null);
            } finally {
                for (const upload of uploads) await upload.restore();
            }
        });

        it("valid calldata lands while the timeout dispute is in flight → the refused disputer stores the block, never forcing or getting slashed", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.timeoutSetup(3, 2);
            const disputer = h.getPeer(0);
            const auditor = h.getPeer(2);
            // the writer authors in its window but nobody else sees the block yet
            const { leader, authored, startHeight, forkId } =
                await h.transition.authorNextBlockOffWireWait({
                    observerIndex: disputer.index
                });
            // an early plain timeout parks at its upload, then really sends
            const upload = await h.rpcStub.recordDisputeSubmissions(
                disputer.index,
                { hold: true, forward: true }
            );
            const refused = h
                .control(disputer)
                .stub.startTimeoutConstruction(leader.address, startHeight)
                .request({ timeoutMs: h.event.hostExecTimeoutMs() });
            await upload.waitUntilHeld();
            h.event.resetEventSpies();
            // the valid block is posted in time, while our upload is in flight
            await h.transition.postBlockCalldataOnChainWait(
                leader,
                authored.encodedSignedBlock
            );
            // the handler finished: its ingest met the marker and dropped the block
            await h.event.waitUntilEventOccurs(
                "onBlockCalldataPosted",
                undefined,
                [disputer.index]
            );
            expect(
                await h
                    .control(disputer)
                    .query.getBlockByHeight(forkId, startHeight)
                    .request()
            ).to.equal(null);
            await upload.release();
            await refused;

            const slashed = async () =>
                await h
                    .control(auditor)
                    .query.getOnChainSlashedParticipants()
                    .request();
            // no restores: a slashed disputer's runtime is gone, and teardown
            // discards the session anyway
            await waitFor(async () => {
                if ((await slashed()).includes(disputer.address)) return true;
                try {
                    return (
                        (await h
                            .control(disputer)
                            .query.getBlockByHeight(forkId, startHeight)
                            .request()) !== null
                    );
                } catch {
                    return false;
                }
            }, h.event.hostExecTimeoutMs() * 2);
            expect(await slashed()).to.not.include(disputer.address);
            expect(
                await h.control(disputer).query.getTimeout(forkId).request()
            ).to.equal(null);
            const timeouts = (await upload.submissions()).map(
                (submission) =>
                    Codec.decode(submission.encodedDispute, Type.Dispute).input
                        .timeout
            );
            expect(timeouts.map((t) => t.isForced)).to.deep.equal([false]);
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
        it("M6 a real predecessor post refuses the first upload and the recheck commits rebuilt evidence", async function () {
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
                await h.transition.postBlockCalldataOnChainWait(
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
                expect(
                    (await tasks.tasks()).some((task) =>
                        task.taskName.startsWith(
                            MISMATCH_TIMEOUT_RECHECK_REASON
                        )
                    )
                ).to.equal(true);
            } finally {
                await uploads.release();
                await uploads.restore();
                await tasks.restore();
            }
        });
    });

    describe("Previous-Producer Mismatch Moves The Deadline", function () {
        it("M7 a real post of a parent the writer never signed refuses the upload, and the recheck waits for the moved deadline", async function () {
            const h = TestSession.getHarness();
            // the writer never signed the parent, so the parent's on-chain
            // post really extends the writer's deadline
            const { observer, author, parentAuthor, previous, postParent } =
                await h.scenario.unpostedParentUnsignedByNextWriter({
                    timeConfig: MOVED_DEADLINE_TIME_CONFIG
                });
            const height = previous.height + 1;
            await h.dispute.suppressDisputeInitiation([
                parentAuthor.index,
                author.index
            ]);
            const tasks = await h.rpcStub.recordScheduledTasks(observer.index);
            const uploads = await h.rpcStub.recordDisputeSubmissions(
                observer.index,
                { hold: true, forward: true }
            );
            try {
                // the observer built its claim against the unposted parent
                await uploads.waitUntilHeld(h.event.hostExecTimeoutMs());
                const parentPostTimestamp = await postParent();
                await uploads.release();
                await h.assert.dispute.committedWait({
                    peersIndices: [observer.index],
                    expectedCount: 1,
                    mode: "atLeast"
                });
                await waitFor(
                    async () =>
                        (await uploads.submissions()).at(-1)?.waited === true,
                    h.event.hostExecTimeoutMs()
                );

                const submissions = await uploads.submissions();
                expect(submissions[0].revert?.name).to.equal(
                    "RaceConditionDisputeTimeoutPreviousBlockProducerPostedCalldataMismatch"
                );
                const committedTimeout = Codec.decode(
                    submissions[submissions.length - 1].encodedDispute,
                    Type.Dispute
                ).input.timeout;
                expect(
                    committedTimeout.previousBlockProducerPostedCalldata
                ).to.equal(true);
                expect(committedTimeout.participant).to.equal(author.address);
                expect(Number(committedTimeout.blockHeight)).to.equal(height);
                // rebuilt against the parent's post, not its own timestamp
                expect(Number(committedTimeout.minTimeStamp)).to.be.at.least(
                    parentPostTimestamp +
                        timeoutWaitTime(MOVED_DEADLINE_TIME_CONFIG, height) +
                        1
                );
                // the recheck waited for the moved deadline instead of
                // resubmitting at once
                expect(
                    (await tasks.tasks()).some((task) =>
                        task.taskName.startsWith("timeoutParticipantDelayed")
                    )
                ).to.equal(true);
            } finally {
                await uploads.release();
                await uploads.restore();
                await tasks.restore();
            }
        });
    });

    describe("Previous-Producer Post During Timeout Construction", function () {
        it("M8 a parent post landing during timeout construction re-runs the check instead of submitting the stale deadline", async function () {
            const h = TestSession.getHarness();
            const { observer, author, parentAuthor, previous, postParent } =
                await h.scenario.unpostedParentUnsignedByNextWriter({
                    timeConfig: MOVED_DEADLINE_TIME_CONFIG
                });
            const height = previous.height + 1;
            await h.dispute.suppressDisputeInitiation([
                parentAuthor.index,
                author.index
            ]);
            // park the observer's check right after it computed its deadline
            // from the still-unposted parent
            await h.control(observer).stub.holdTimeoutBuild("slot").request();
            const tasks = await h.rpcStub.recordScheduledTasks(observer.index);
            const uploads = await h.rpcStub.recordDisputeSubmissions(
                observer.index,
                { forward: true }
            );
            try {
                await waitFor(
                    async () =>
                        (
                            await h
                                .control(observer)
                                .stub.getTimeoutBuildObservation()
                                .request()
                        ).entered === 1,
                    protocolEventTimeoutMs(MOVED_DEADLINE_TIME_CONFIG)
                );
                const parentPostTimestamp = await postParent();
                await h.control(observer).stub.releaseTimeoutBuild().request();
                await h.assert.dispute.committedWait({
                    peersIndices: [observer.index],
                    expectedCount: 1,
                    mode: "atLeast"
                });
                await waitFor(
                    async () =>
                        (await uploads.submissions()).at(-1)?.waited === true,
                    h.event.hostExecTimeoutMs()
                );

                // the very first claim already follows the post: no claim
                // pairing the post with the old deadline was ever submitted
                const [first] = await uploads.submissions();
                expect(first.revert).to.equal(null);
                const timeout = Codec.decode(first.encodedDispute, Type.Dispute)
                    .input.timeout;
                expect(timeout.previousBlockProducerPostedCalldata).to.equal(
                    true
                );
                expect(Number(timeout.minTimeStamp)).to.be.at.least(
                    parentPostTimestamp +
                        timeoutWaitTime(MOVED_DEADLINE_TIME_CONFIG, height) +
                        1
                );
                expect(
                    (await tasks.tasks()).some((task) =>
                        task.taskName.startsWith(
                            PREDECESSOR_POSTED_RECHECK_REASON
                        )
                    )
                ).to.equal(true);
            } finally {
                await h.control(observer).stub.releaseTimeoutBuild().request();
                await h
                    .control(observer)
                    .stub.restoreTimeoutBuildRecording()
                    .request();
                await uploads.restore();
                await tasks.restore();
            }
        });
    });

    describe("Previous-Producer Post After The Timeout Landed", function () {
        it("Alice posts the predecessor after David's timeout of Bob landed → the audit keeps the timeout: Bob is removed, and David is neither killed nor slashed", async function () {
            const h = TestSession.getHarness();
            // Bob never signed Alice's block: her post in time would extend his
            const {
                observer: david,
                author: bob,
                parentAuthor: alice,
                previous,
                postParent,
                forkId
            } = await h.scenario.unpostedParentUnsignedByNextWriter({
                timeConfig: MOVED_DEADLINE_TIME_CONFIG
            });
            await holdReductions(h);
            await h.dispute.suppressDisputeInitiation([alice.index, bob.index]);
            const dispute = await waitForCommittedDisputeOf(
                h,
                alice.index,
                david.address
            );
            const { timeout } = dispute.input;
            expect(timeout.participant).to.equal(bob.address);
            expect(timeout.previousBlockProducer).to.equal(alice.address);
            expect(timeout.previousBlockProducerPostedCalldata).to.equal(false);

            const postTimestamp = await postParent();
            const windowTimestamp = Number(
                await h.channelManager.getDisputeWindowCreationTimestamp(
                    h.channelId,
                    forkId
                )
            );
            expect(
                windowTimestamp,
                "premise: a deadline from the post is after the timeout"
            ).to.be.lessThan(
                postTimestamp +
                    timeoutWaitTime(
                        MOVED_DEADLINE_TIME_CONFIG,
                        previous.height + 1
                    )
            );
            // an auditor that reaches the dispute only now
            const audit = await h.dispute.auditDispute(
                alice.index,
                dispute,
                await postedAuditingDataOf(h, dispute)
            );
            expect(audit).to.include({ outcome: "returned", isValid: true });
            expect(audit.disputeFraudProofCount).to.equal(0);
            await assertHeldWindowOutcome(h, forkId, {
                timedOut: bob.address,
                seated: [alice, david]
            });
        });
    });

    describe("Dispute Window Opened Before A Moved Deadline", function () {
        it("M9 a window opened before the post-moved deadline keeps the observer from storing a claim the chain refuses", async function () {
            const h = TestSession.getHarness();
            const { observer, author, parentAuthor, postParent, forkId } =
                await h.scenario.unpostedParentUnsignedByNextWriter({
                    timeConfig: WINDOW_OUTLIVES_DEADLINE_TIME_CONFIG
                });
            // the parent author must stay free to open the window below
            await h.dispute.suppressDisputeInitiation([author.index]);
            // park the observer's check at the parent-based deadline
            await h.control(observer).stub.holdTimeoutBuild("slot").request();
            const tasks = await h.rpcStub.recordScheduledTasks(observer.index);
            // the window's event never reaches the observer, so the observer
            // stores no window: only the chain knows it opened
            const restoreDisputeEvents =
                await h.rpcStub.holdDisputeCommittedEvents(observer.index, {
                    passFirst: false
                });
            const uploads = await h.rpcStub.recordDisputeSubmissions(
                observer.index,
                { forward: true }
            );
            try {
                await waitFor(
                    async () =>
                        (
                            await h
                                .control(observer)
                                .stub.getTimeoutBuildObservation()
                                .request()
                        ).entered === 1,
                    h.event.hostExecTimeoutMs()
                );
                // a window opens after that deadline...
                await h
                    .control(parentAuthor)
                    .dispute.startSelfRemovalDispute(forkId)
                    .request({ timeoutMs: h.event.protocolEventTimeoutMs() });
                await waitFor(
                    async () =>
                        await h.execOnHost(
                            observer,
                            async (sm, args) =>
                                Number(
                                    await sm.stateChannelManagerContract.getDisputeWindowCreationTimestamp(
                                        sm.channelId,
                                        args.forkId
                                    )
                                ) !== 0,
                            { forkId }
                        ),
                    h.event.hostExecTimeoutMs()
                );
                // ...and only then does the predecessor post, moving the
                // writer's deadline past the window
                await postParent();
                const scheduledBefore = (await tasks.tasks()).length;
                await h.control(observer).stub.releaseTimeoutBuild().request();

                // the check waits out the post-based deadline...
                const awaitPost = async () =>
                    (await tasks.tasks())
                        .slice(scheduledBefore)
                        .find(
                            (task) =>
                                [
                                    PREDECESSOR_POSTED_RECHECK_REASON,
                                    "timeoutParticipantDelayed"
                                ].some((reason) =>
                                    task.taskName.startsWith(reason)
                                ) && task.delayMs > 1000
                        );
                await waitFor(
                    async () => (await awaitPost()) !== undefined,
                    h.event.hostExecTimeoutMs()
                );
                await sleep((await awaitPost())!.delayMs + 5000);

                // ...then finds the window predates it: nothing stored, and
                // no claim against the writer ever reaches the chain
                expect(
                    await h.control(observer).query.getTimeout(forkId).request()
                ).to.equal(null);
                for (const submission of await uploads.submissions()) {
                    expect(
                        Codec.decode(submission.encodedDispute, Type.Dispute)
                            .input.timeout.participant
                    ).to.not.equal(author.address);
                }
            } finally {
                await restoreDisputeEvents(false);
                await h.control(observer).stub.releaseTimeoutBuild().request();
                await h
                    .control(observer)
                    .stub.restoreTimeoutBuildRecording()
                    .request();
                await uploads.restore();
                await tasks.restore();
            }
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
