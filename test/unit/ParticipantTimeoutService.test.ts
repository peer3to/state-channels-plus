import { DELAYED_UPLOAD_REASON } from "@/disputeManager/DisputeManager";
import { Status } from "@/types";
import { Codec, Type } from "@/utils";
import { disputeOnHostObserved } from "@test/fixtures/AtomicDisputeSubmissionStaging";
import {
    assertEarlyTimeoutRetry,
    assertDelayedUploadAfterForkSwitch,
    assertTimeoutRetryAfterForkSwitch,
    assertHeldEarlyTimeoutRetry,
    assertMismatchRetry,
    assertSignedPredecessorPostGrantsNoTime,
    assertSkippedHeightNotTimedOut,
    assertUnsignedPredecessorPostDelaysCheck,
    buildTimeoutAfterDeadline,
    checkTimeoutAfterDeadline,
    assertFailingTimeoutCheckRead,
    assertForcedCheckFollowsMovedDeadline,
    skipHeightOnObserver,
    stageWindowBeforeTimeoutDeadline
} from "@test/fixtures/EarlyTimeoutRetryStaging";
import { postRestampedBlock } from "@test/fixtures/LatePostStaging";
import { assertTimeoutCheckWaitsForSyncInstall } from "@test/fixtures/PinnedSyncStaging";
import { MathTestSession as TestSession } from "@test/harness";
import { protocolEventTimeoutMs } from "@test/harness/core/testTimeConfig";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ZeroAddress } from "ethers";

// the guard cases call tryTimeoutParticipant directly with the dispute
// submission recorder installed, so a guard that failed to hold would show up
// as a recorded submission. the real timeout at the top is the positive
// control: the same code path does submit when the deadline really passed.

// short windows, so the staged parent post lands inside one test
const RECHECK_TIME_CONFIG = {
    p2pTime: 2,
    agreementTime: 8,
    chainFallbackTime: 10,
    evidenceTime: 20
};

describe("Unit: ParticipantTimeoutService", function () {
    it("a block arriving during timeout construction prevents the late timeout store", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 1);
        const peer = h.getPeer(2);
        // block zero is the genesis block: the start's block is 1, the
        // construction is for the next height
        const height = 2;
        const writer = await h.control(peer).query.getNextToWrite().request();
        await h.control(peer).stub.holdTimeoutBuild().request();
        const construct = h
            .control(peer)
            .stub.startTimeoutConstruction(writer, height)
            .request();
        try {
            await waitFor(
                async () =>
                    (
                        await h
                            .control(peer)
                            .stub.getTimeoutBuildObservation()
                            .request()
                    ).entered === 1
            );
            await h.transition.advanceState();
            expect(
                await h
                    .control(peer)
                    .query.getBlockByHeight(h.activeForkId!, height)
                    .request()
            ).to.not.equal(null);
            await h.control(peer).stub.releaseTimeoutBuild().request();
            await construct;
            expect(
                (
                    await h
                        .control(peer)
                        .stub.getTimeoutBuildObservation()
                        .request()
                ).stored
            ).to.equal(0);
        } finally {
            await h.control(peer).stub.restoreTimeoutBuildRecording().request();
        }
    });

    it("timeout construction stores one timeout when no block arrives during the hold", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 1);
        const peer = h.getPeer(2);
        const writer = h.getPeer(1);
        await h.control(peer).stub.holdTimeoutBuild().request();
        const construct = h
            .control(peer)
            .stub.startTimeoutConstruction(writer.address)
            .request();
        try {
            await waitFor(
                async () =>
                    (
                        await h
                            .control(peer)
                            .stub.getTimeoutBuildObservation()
                            .request()
                    ).entered === 1
            );
            await h.control(peer).stub.releaseTimeoutBuild().request();
            const storedTimeouts = async () =>
                (
                    await h
                        .control(peer)
                        .stub.getTimeoutBuildObservation()
                        .request()
                ).stored;
            await waitFor(async () => (await storedTimeouts()) === 1);
            // The construction goes on to post the dispute, whose confirmation
            // can outlast the request's budget; only the store is asserted, so
            // the request may time out, and no second store may follow it.
            await construct.catch(() => undefined);
            expect(await storedTimeouts()).to.equal(1);
        } finally {
            await h.control(peer).stub.restoreTimeoutBuildRecording().request();
        }
    });

    it("a later state installed during timeout construction prevents the late timeout store", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 2);
        const peer = h.getPeer(0);
        const forkId = h.activeForkId!;
        for (const index of [1, 2]) await h.rpcStub.suppressTimeoutCheck(index);
        const tasks = await h.rpcStub.recordScheduledTasks(peer.index, {
            suppressPrefix: "participantTimeout("
        });
        const writer = await h.control(peer).query.getNextToWrite().request();
        await h.control(peer).stub.holdTimeoutBuild().request();
        const construct = h
            .control(peer)
            .stub.startTimeoutConstruction(writer, 3)
            .request();
        try {
            await waitFor(
                async () =>
                    (
                        await h
                            .control(peer)
                            .stub.getTimeoutBuildObservation()
                            .request()
                    ).entered === 1
            );
            // blocks one and two are stored: the writer owes height 3
            await skipHeightOnObserver(h, peer.index, forkId, 3);
            await h.control(peer).stub.releaseTimeoutBuild().request();
            await construct;
            expect(
                (
                    await h
                        .control(peer)
                        .stub.getTimeoutBuildObservation()
                        .request()
                ).stored
            ).to.equal(0);
            expect(
                await h.control(peer).query.getTimeout(forkId).request()
            ).to.equal(null);
        } finally {
            await h.control(peer).stub.restoreTimeoutBuildRecording().request();
            await tasks.restore();
        }
    });

    it("a non-timeout dispute refused as too early contradicts our input → fatal: one upload and no timeout retry", async function () {
        const h = TestSession.getHarness();
        await h.lifecycle.start(3, 0);
        const peer = h.getPeer(0);
        await h.control(peer).dispute.setForceExit(true).request();
        const tasks = await h.rpcStub.recordScheduledTasks(peer.index);
        const recorder = await h.rpcStub.recordDisputeSubmissions(peer.index, {
            failWith: {
                customError: "RaceConditionDisputeTimeoutNotMinTimestamp",
                customErrorArgs: ["2", "1"],
                at: "send",
                times: 1
            }
        });
        try {
            const { error } = await disputeOnHostObserved(
                h,
                peer,
                h.activeForkId!
            );
            expect(error).to.include(
                "RaceConditionDisputeTimeoutNotMinTimestamp"
            );
            const submissions = await recorder.submissions();
            expect(submissions).to.have.length(1);
            expect(
                Codec.decode(submissions[0].encodedDispute, Type.Dispute).input
                    .timeout.participant
            ).to.equal(ZeroAddress);
            expect(
                (await tasks.tasks()).filter((task) =>
                    task.taskName.startsWith(DELAYED_UPLOAD_REASON)
                )
            ).to.have.length(0);
            await TestSession.settleDetached({
                expectedErrorIncludes:
                    "RaceConditionDisputeTimeoutNotMinTimestamp"
            });
        } finally {
            await recorder.restore();
            await tasks.restore();
        }
    });

    describe("early chain timestamp refusal", function () {
        it("send refused once → the frozen dispute goes out again and commits the timeout", async function () {
            await assertEarlyTimeoutRetry(TestSession.getHarness(), "send", 1);
        });

        it("receipt refused once → the frozen dispute goes out again and commits the timeout", async function () {
            await assertEarlyTimeoutRetry(TestSession.getHarness(), "wait", 1);
        });

        it("two early refusals → waits each time and commits", async function () {
            await assertEarlyTimeoutRetry(TestSession.getHarness(), "send", 2);
        });
    });

    describe("early refusal delay", function () {
        it("chain three seconds early → schedules the reported remaining interval", async function () {
            await assertEarlyTimeoutRetry(
                TestSession.getHarness(),
                "send",
                1,
                3
            );
        });
        it("zero reported difference → retains a one-second minimum delay", async function () {
            await assertEarlyTimeoutRetry(
                TestSession.getHarness(),
                "send",
                1,
                0
            );
        });
    });

    describe("obsolete early timeout retry", function () {
        it("verified sync replaces the fork → queued retry and later schedules do nothing", async function () {
            await assertTimeoutRetryAfterForkSwitch(TestSession.getHarness());
        });
        it("the writer block arrives before the retry → it stays out of the frozen proof and the same timeout goes out again", async function () {
            await assertHeldEarlyTimeoutRetry(
                TestSession.getHarness(),
                "block"
            );
        });
        it("a verified fork replacement during a delayed upload → the released upload and later timeout checks of the old fork do nothing", async function () {
            await assertDelayedUploadAfterForkSwitch(TestSession.getHarness());
        });
        it("runtime disposed before retry → no second submission", async function () {
            await assertHeldEarlyTimeoutRetry(
                TestSession.getHarness(),
                "disposed"
            );
        });
    });

    describe("a check that comes due while the fork is frozen", function () {
        /** The observer froze the fork, and the check of the silent writer comes due. */
        async function stageFrozenCheck(hasSigned: boolean) {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const forkId = h.activeForkId!;
            const { index } = await h.query.getNextPeerToWrite();
            const writer = h.getPeer(index);
            const [observer, other] = h.peers.filter((peer) => peer !== writer);
            await h.dispute.suppressDisputeInitiation([
                writer.index,
                other.index
            ]);
            const recorder = await h.rpcStub.recordDisputeSubmissions(
                observer.index
            );
            await h.execOnHost(
                observer,
                (sm, args) => {
                    const { disputes } = sm.storage;
                    if (args.hasSigned) disputes.storeSignedDispute(sm.forkId);
                    else disputes.storeDisputedFork(sm.forkId, true);
                },
                { hasSigned }
            );
            const rechecks = await h.rpcStub.holdScheduledTasks(
                observer.index,
                "timeoutParticipantAfterFreeze"
            );
            await checkTimeoutAfterDeadline(h, observer.index, {
                forkId,
                height: await h.execOnHost(observer, (sm) =>
                    sm.stateProof.getNextBlockHeight(sm.forkId)
                ),
                writer: writer.address,
                isForced: false
            });
            return { h, observer, writer, recorder, rechecks };
        }

        it("without a signed dispute, and the freeze ends → the check runs then and the writer is timed out", async function () {
            const { h, observer, writer, recorder, rechecks } =
                await stageFrozenCheck(false);
            expect(await rechecks.heldCount()).to.equal(0);
            expect(await recorder.submissions()).to.deep.equal([]);
            await h.execOnHost(observer, (sm) =>
                sm.disputeManager["releaseFreeze"](sm.forkId)
            );

            await rechecks.release(true);

            await waitFor(
                async () => (await recorder.submissions()).length > 0,
                h.event.protocolEventTimeoutMs()
            );
            const [{ encodedDispute }] = await recorder.submissions();
            expect(
                Codec.decode(encodedDispute, Type.Dispute).input.timeout
                    .participant
            ).to.equal(writer.address);
            await recorder.restore();
        });

        it("and one of an accepted height comes due after it → the live check is kept: the writer is timed out", async function () {
            const { h, observer, writer, recorder, rechecks } =
                await stageFrozenCheck(false);
            await h.execOnHost(
                observer,
                (sm, args) =>
                    sm.participantTimeoutService["tryTimeoutParticipant"](
                        sm.forkId,
                        sm.stateProof.getNextBlockHeight(sm.forkId) - 1,
                        args.writer
                    ),
                { writer: writer.address }
            );
            await h.execOnHost(observer, (sm) =>
                sm.disputeManager["releaseFreeze"](sm.forkId)
            );

            await rechecks.release(true);

            await waitFor(
                async () => (await recorder.submissions()).length > 0,
                h.event.protocolEventTimeoutMs()
            );
            await recorder.restore();
        });

        it("by a signed dispute → no further check", async function () {
            const { h, observer, recorder, rechecks } =
                await stageFrozenCheck(true);
            await h.execOnHost(observer, (sm) =>
                sm.disputeManager["releaseFreeze"](sm.forkId)
            );

            expect(await rechecks.heldCount()).to.equal(0);
            expect(await recorder.submissions()).to.deep.equal([]);
            await recorder.restore();
        });
    });

    describe("posted block → forced only on rejection", function () {
        it("a plain check meets a valid posted block still in confirmation → no dispute, then the block is stored", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            // the held observer writes the next height: the others must not
            // time it out while its confirmation is held
            for (const index of [1, 2])
                await h.rpcStub.suppressTimeoutCheck(index);
            const hold = await h.rpcStub.holdBlockWork(
                observer.index,
                "confirmation"
            );
            const recorder = await h.rpcStub.recordDisputeSubmissions(
                observer.index
            );
            try {
                const { leader, startHeight, forkId } =
                    await h.transition.postNextBlockOnlyOnChainWait({
                        observerIndex: observer.index
                    });
                await hold.waitUntilEntered();
                await checkTimeoutAfterDeadline(h, observer.index, {
                    forkId,
                    height: startHeight,
                    writer: leader.address,
                    isForced: false
                });
                expect(await recorder.submissions()).to.deep.equal([]);
                expect(
                    await h.control(observer).query.getTimeout(forkId).request()
                ).to.equal(null);

                await hold.release();
                await waitFor(
                    async () =>
                        (await h
                            .control(observer)
                            .query.getBlockByHeight(forkId, startHeight)
                            .request()) !== null,
                    h.event.protocolEventTimeoutMs()
                );
                expect(await recorder.submissions()).to.deep.equal([]);
            } finally {
                await hold.release();
                await recorder.restore();
            }
        });

        it("the pipeline rejects a bad-signature block posted by the writer in turn → a forced timeout names it after the deadline", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;
            const writer = await h
                .control(observer)
                .query.getNextToWrite()
                .request();
            const writerPeer = h.peers.find((p) => p.address === writer)!;
            await h.dispute.suppressDisputeInitiation([1, 2]);
            const tasks = await h.rpcStub.recordScheduledTasks(observer.index);
            const recorder = await h.rpcStub.recordDisputeSubmissions(
                observer.index
            );
            try {
                // blocks one and two are stored: the writer owes height 3
                await h.byzantine.postJunkCalldataOnChain(writerPeer.index, {
                    height: 3
                });
                await waitFor(
                    async () => (await recorder.submissions()).length > 0,
                    h.event.hostExecTimeoutMs()
                );
                // the rejection on the event asks for the forced check, and so
                // does each deadline check that hands the block back
                const requests = async () =>
                    (await tasks.tasks()).filter((task) =>
                        task.taskName.startsWith(
                            "timeoutParticipantAfterPostedBlockRejected"
                        )
                    );
                await waitFor(
                    async () => (await requests()).length >= 2,
                    h.event.hostExecTimeoutMs()
                );
                for (const request of await requests())
                    expect(request).to.deep.equal({
                        taskName: `timeoutParticipantAfterPostedBlockRejected - fork ${forkId} - block 3 - participant ${writer}`,
                        delayMs: 0
                    });
                // a later request re-validates but sends nothing: the
                // dispute marker is already set
                expect(
                    (await recorder.submissions()).filter(
                        (submission) =>
                            Codec.decode(
                                submission.encodedDispute,
                                Type.Dispute
                            ).input.timeout.isForced
                    )
                ).to.have.length(1);
                const timeout = Codec.decode(
                    (await recorder.submissions())[0].encodedDispute,
                    Type.Dispute
                ).input.timeout;
                expect(timeout.isForced).to.equal(true);
                expect(timeout.participant).to.equal(writer);
                expect(Number(timeout.blockHeight)).to.equal(3);
            } finally {
                await recorder.restore();
                await tasks.restore();
            }
        });

        it("the chain refuses the forced timeout as too early → it stays stored, the upload waits the remaining time, and the same forced timeout is committed", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;
            const recheck = await h.rpcStub.holdScheduledTasks(
                observer.index,
                DELAYED_UPLOAD_REASON
            );
            const tasks = await h.rpcStub.recordScheduledTasks(observer.index, {
                // block two arms no check of its own: the posted block's check is the only one
                suppressPrefix: "participantTimeout(onSuccess)"
            });
            await h.transition.advanceState({ count: 1 });
            const writer = await h
                .control(observer)
                .query.getNextToWrite()
                .request();
            const writerPeer = h.peers.find((p) => p.address === writer)!;
            await h.dispute.suppressDisputeInitiation([1, 2]);
            const recorder = await h.rpcStub.recordDisputeSubmissions(
                observer.index,
                {
                    forward: true,
                    failWith: {
                        customError:
                            "RaceConditionDisputeTimeoutNotMinTimestamp",
                        customErrorArgs: ["4", "1"],
                        at: "send",
                        times: 1
                    }
                }
            );
            const forcedFlags = async () =>
                (await recorder.submissions()).map(
                    (submission) =>
                        Codec.decode(submission.encodedDispute, Type.Dispute)
                            .input.timeout.isForced
                );
            try {
                // blocks one and two are stored: the writer owes height 3
                await h.byzantine.postJunkCalldataOnChain(writerPeer.index, {
                    height: 3
                });
                await waitFor(
                    async () => (await recheck.heldCount()) === 1,
                    h.event.hostExecTimeoutMs()
                );
                expect(
                    (await tasks.tasks())
                        .filter((task) =>
                            task.taskName.startsWith(DELAYED_UPLOAD_REASON)
                        )
                        .map((task) => task.delayMs)
                ).to.deep.equal([3000]);
                expect(
                    await h.control(observer).query.getTimeout(forkId).request()
                ).to.deep.equal({ isForced: true, participant: writer });
                expect(await forcedFlags()).to.deep.equal([true]);

                await recheck.release(true);
                await h.assert.dispute.committedWait({
                    peersIndices: [observer.index],
                    expectedCount: 1,
                    mode: "atLeast"
                });
                expect(await forcedFlags()).to.deep.equal([true, true]);
            } finally {
                await recheck.release(false);
                await recorder.restore();
                await tasks.restore();
            }
        });

        it("a bad-signature block posted out of turn → the requested forced check never forces", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;
            const writer = await h
                .control(observer)
                .query.getNextToWrite()
                .request();
            const outOfTurn = h.peers.find(
                (p) => p.address !== writer && p.index !== observer.index
            )!;
            await h.dispute.suppressDisputeInitiation([1, 2]);
            // recorded, not run: the direct check below is the only one
            const tasks = await h.rpcStub.recordScheduledTasks(observer.index, {
                suppressPrefix: "timeoutParticipant"
            });
            const recorder = await h.rpcStub.recordDisputeSubmissions(
                observer.index
            );
            try {
                // blocks one and two are stored: the next height is 3
                await h.byzantine.postJunkCalldataOnChain(outOfTurn.index, {
                    height: 3
                });
                await waitFor(
                    async () =>
                        (await tasks.tasks()).some(
                            (task) =>
                                task.taskName ===
                                `timeoutParticipantAfterPostedBlockRejected - fork ${forkId} - block 3 - participant ${outOfTurn.address}`
                        ),
                    h.event.protocolEventTimeoutMs()
                );
                await checkTimeoutAfterDeadline(h, observer.index, {
                    forkId,
                    height: 3,
                    writer: outOfTurn.address,
                    isForced: true
                });
                // the real writer's plain check, armed before the recorder, may still time it out
                expect(
                    (await recorder.submissions()).map(
                        (submission) =>
                            Codec.decode(
                                submission.encodedDispute,
                                Type.Dispute
                            ).input.timeout.participant
                    )
                ).to.not.include(outOfTurn.address);
                expect(
                    (
                        await h
                            .control(observer)
                            .query.getTimeout(forkId)
                            .request()
                    )?.participant
                ).to.not.equal(outOfTurn.address);
            } finally {
                await recorder.restore();
                await tasks.restore();
            }
        });

        it("a forced check for a height whose previous block is not stored → returns without disputing or rescheduling", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;
            const writer = await h
                .control(observer)
                .query.getNextToWrite()
                .request();
            const tasks = await h.rpcStub.recordScheduledTasks(observer.index, {
                suppressPrefix: "timeoutParticipant"
            });
            const recorder = await h.rpcStub.recordDisputeSubmissions(
                observer.index
            );
            try {
                // height 4 while 2 is next: nothing is stored below it
                await h.execOnHost(
                    observer,
                    (sm, args) =>
                        sm.participantTimeoutService["tryTimeoutParticipant"](
                            args.forkId,
                            4,
                            args.writer,
                            true
                        ),
                    { forkId, writer }
                );
                expect(await recorder.submissions()).to.deep.equal([]);
                expect(
                    (await tasks.tasks()).filter((task) =>
                        task.taskName.includes("block 4")
                    )
                ).to.deep.equal([]);
            } finally {
                await recorder.restore();
                await tasks.restore();
            }
        });

        it("a bad-signature block posted into a dispute window opened before the deadline → no forced timeout", async function () {
            const h = TestSession.getHarness();
            const staged = await stageWindowBeforeTimeoutDeadline(h);
            try {
                await h.byzantine.postJunkCalldataOnChain(staged.writer.index, {
                    height: staged.height
                });
                await waitFor(
                    async () =>
                        (await h
                            .control(staged.observer)
                            .query.getBlockCalldataTimestamp(
                                staged.forkId,
                                staged.height,
                                staged.writer.address
                            )
                            .request()) !== null,
                    h.event.protocolEventTimeoutMs()
                );
                await checkTimeoutAfterDeadline(h, staged.observer.index, {
                    forkId: staged.forkId,
                    height: staged.height,
                    writer: staged.writer.address,
                    isForced: true
                });
                expect(await staged.recorder.submissions()).to.deep.equal([]);
            } finally {
                await staged.restore();
            }
        });

        it("a dispute window opened before the deadline and nothing posted → no plain timeout", async function () {
            const h = TestSession.getHarness();
            const staged = await stageWindowBeforeTimeoutDeadline(h);
            try {
                await checkTimeoutAfterDeadline(h, staged.observer.index, {
                    forkId: staged.forkId,
                    height: staged.height,
                    writer: staged.writer.address,
                    isForced: false
                });
                expect(await staged.recorder.submissions()).to.deep.equal([]);
            } finally {
                await staged.restore();
            }
        });
    });

    describe("scheduleCheck", function () {
        it("composes the task label from the reason, fork, height and participant", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 1);
            const forkId = h.activeForkId!;
            const observer = h.getPeer(0);
            const target = h.getPeer(1).address;

            // four call sites build this label; recording it pins all of them
            const recorder = await h.rpcStub.recordScheduledTasks(
                observer.index,
                { suppressPrefix: "participantTimeout(" }
            );

            await h.execOnHost(
                observer,
                async (sm, args) => {
                    sm.participantTimeoutService.scheduleCheck(
                        args.forkId,
                        4242,
                        args.target,
                        1234,
                        "participantTimeout(onSuccess)"
                    );
                    return true;
                },
                { forkId, target }
            );

            const scheduled = (await recorder.tasks()).filter((task) =>
                task.taskName.includes("block 4242")
            );

            expect(scheduled).to.have.length(1);
            expect(scheduled[0].taskName).to.equal(
                `participantTimeout(onSuccess) - fork ${forkId} - block 4242 - participant ${target}`
            );
            expect(scheduled[0].delayMs).to.equal(1234);
        });
    });

    describe("tryTimeoutParticipant → a real timeout", function () {
        it("next writer stays silent past its deadline → stored timeout names it, not forced", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.timeoutSetup(3, 2); // heights 0..1, peer 2 is next

            await h.assert.dispute.initiatedWait({ peersIndices: [0, 1] });

            const timeout = await h
                .control(h.getPeer(0))
                .query.getTimeout(h.activeForkId!)
                .request();

            expect(timeout, "a timeout was stored").to.not.be.null;
            expect(timeout!.participant).to.equal(h.getPeer(2).address);
            // nothing was posted on-chain for that height, so it is a plain
            // timeout rather than a forced one
            expect(timeout!.isForced).to.equal(false);
        });

        it("a stale stored timeout at a passed height → the next height's timeout replaces it and is disputed", async function () {
            const h = TestSession.getHarness();
            // block zero is the genesis block; the start authors blocks 1 and 2
            await h.lifecycle.start(3, 2);
            const forkId = h.activeForkId!;
            const tasks = await Promise.all(
                [0, 1, 2].map((index) =>
                    h.rpcStub.recordScheduledTasks(index, {
                        suppressPrefix: "participantTimeout("
                    })
                )
            );
            await h.transition.advanceState(); // height 3
            const writer = await h
                .control(h.getPeer(0))
                .query.getNextToWrite()
                .request();
            const observer = [0, 1, 2]
                .map((index) => h.getPeer(index))
                .find((peer) => peer.address !== writer)!;
            await waitFor(
                async () =>
                    (await h.execOnHost(
                        observer,
                        (sm, args) =>
                            sm.stateProof.getNextBlockHeight(args.forkId),
                        { forkId }
                    )) === 4
            );
            const passed = await h
                .control(observer)
                .query.getBlockByHeight(forkId, 3)
                .request();
            const recorder = await h.rpcStub.recordDisputeSubmissions(
                observer.index
            );
            try {
                // a timeout for height 3 left stored after its block arrived
                await h.execOnHost(
                    observer,
                    (sm, args) =>
                        sm.storage.timeout.storeTimeout(args.forkId, {
                            participant: args.author,
                            blockHeight: 3n,
                            minTimeStamp: 0n,
                            isForced: false,
                            previousBlockProducer: args.zero,
                            previousBlockProducerPostedCalldata: false,
                            participantSignatureOnPreviousBlock: "0x"
                        }),
                    { forkId, author: passed!.author, zero: ZeroAddress }
                );

                await checkTimeoutAfterDeadline(h, observer.index, {
                    forkId,
                    height: 4,
                    writer,
                    isForced: false
                });

                const submissions = await recorder.submissions();
                expect(submissions).to.have.length(1);
                const { timeout } = Codec.decode(
                    submissions[0].encodedDispute,
                    Type.Dispute
                ).input;
                expect(timeout.participant).to.equal(writer);
                expect(Number(timeout.blockHeight)).to.equal(4);
                expect(
                    await h.execOnHost(
                        observer,
                        (sm, args) => {
                            const t = sm.storage.timeout.getTimeout(
                                args.forkId
                            );
                            return [t?.participant, Number(t?.blockHeight)];
                        },
                        { forkId }
                    )
                ).to.deep.equal([writer, 4]);
            } finally {
                await recorder.restore();
                for (const task of tasks) await task.restore();
            }
        });
    });

    describe("tryTimeoutParticipant → guards", function () {
        it("the target is me → returns without disputing", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            const recorder = await h.rpcStub.recordDisputeSubmissions(
                observer.index
            );

            await h.execOnHost(
                observer,
                async (sm, args) => {
                    await sm.participantTimeoutService["tryTimeoutParticipant"](
                        args.forkId,
                        args.height,
                        sm.signerAddress
                    );
                    return true;
                },
                { forkId: h.activeForkId!, height: 2 }
            );

            expect(await recorder.submissions()).to.deep.equal([]);
        });

        it("I am not a participant → returns without disputing", async function () {
            const h = TestSession.getHarness();
            await h.scenario.spectatorJoinedAndSynced();
            const spectator = h.getPeer(3);
            expect(
                await h.control(spectator).query.getStatus().request()
            ).to.equal(Status.SYNCED);

            const recorder = await h.rpcStub.recordDisputeSubmissions(
                spectator.index
            );

            await h.execOnHost(
                spectator,
                async (sm, args) => {
                    await sm.participantTimeoutService["tryTimeoutParticipant"](
                        args.forkId,
                        args.height,
                        args.target
                    );
                    return true;
                },
                {
                    forkId: h.activeForkId!,
                    height: 99,
                    target: h.getPeer(1).address
                }
            );

            expect(await recorder.submissions()).to.deep.equal([]);
        });

        it("a block already exists at that height → returns without disputing", async function () {
            const h = TestSession.getHarness();
            // block zero is the genesis block; blocks one and two follow and
            // block two, the tip, is retained
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            const recorder = await h.rpcStub.recordDisputeSubmissions(
                observer.index
            );

            const blockTwo = await h
                .control(observer)
                .query.getBlockByHeight(h.activeForkId!, 2)
                .request();

            await h.execOnHost(
                observer,
                async (sm, args) => {
                    await sm.participantTimeoutService["tryTimeoutParticipant"](
                        args.forkId,
                        2,
                        args.target
                    );
                    return true;
                },
                {
                    forkId: h.activeForkId!,
                    target: blockTwo!.author
                }
            );

            expect(await recorder.submissions()).to.deep.equal([]);
        });

        it("an installed later state skipped that height → no stored timeout, no dispute", async function () {
            await assertSkippedHeightNotTimedOut(
                TestSession.getHarness(),
                false
            );
        });

        it("a forced check for a height an installed later state skipped → no stored timeout, no dispute", async function () {
            await assertSkippedHeightNotTimedOut(
                TestSession.getHarness(),
                true
            );
        });

        it("a check fired while a sync install is held waits for it → the installed fork leaves no stored timeout, no dispute", async function () {
            await assertTimeoutCheckWaitsForSyncInstall(
                TestSession.getHarness()
            );
        });

        it("deadline has not passed yet → reschedules instead of disputing", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2, {
                // a long window so the deadline is provably still open when the
                // check runs
                timeConfig: {
                    p2pTime: 10,
                    agreementTime: 10,
                    chainFallbackTime: 30,
                    evidenceTime: 6
                }
            });
            const observer = h.getPeer(0);
            const recorder = await h.rpcStub.recordDisputeSubmissions(
                observer.index
            );
            const scheduled = await h.rpcStub.recordScheduledTasks(
                observer.index,
                { suppressPrefix: "timeoutParticipantDelayed" }
            );

            const nextWriter = await h.query.getNextPeerToWrite();

            await h.execOnHost(
                observer,
                async (sm, args) => {
                    await sm.participantTimeoutService["tryTimeoutParticipant"](
                        args.forkId,
                        args.height,
                        args.target
                    );
                    return true;
                },
                {
                    forkId: h.activeForkId!,
                    // blocks one and two are stored: the next height is 3
                    height: 3,
                    target: nextWriter.address
                }
            );

            expect(await recorder.submissions()).to.deep.equal([]);
            // the discriminating half: the open-deadline branch RESCHEDULES -
            // exactly one deferred re-check with a positive remaining window
            const rescheduled = (await scheduled.tasks()).filter((t) =>
                t.taskName.startsWith("timeoutParticipantDelayed")
            );
            await scheduled.restore();
            expect(rescheduled.length).to.equal(1);
            expect(rescheduled[0].delayMs).to.be.greaterThan(0);
        });
    });

    describe("previous-producer mismatch refusal", function () {
        it("M1 send mismatch false to true → the committed timeout is rebuilt and commits", async function () {
            const h = TestSession.getHarness();
            await assertMismatchRetry(h, "send", 1, {
                expectedPosted: false,
                foundPosted: true
            });
        });

        it("M1 a refusal reporting the true-to-false direction rebuilds the timeout the same way", async function () {
            const h = TestSession.getHarness();
            // the handler must not branch on the refusal's direction arguments
            await assertMismatchRetry(h, "send", 1, {
                expectedPosted: true,
                foundPosted: false
            });
        });

        it("M1 a predecessor posted only in the local view → the claim carries the chain's answer and commits", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.timeoutSetup(3);
            // peer 0 authors height 1; observer 2 will time out writer 1
            await h.transition.advanceState();
            const observer = h.getPeer(2);
            const forkId = h.activeForkId!;
            await h.dispute.suppressDisputeInitiation([h.getPeer(0).index]);
            // The observer alone believes height 1 was posted (e.g. a reorg
            // dropped the post); the chain holds no commitment for it.
            await h.execOnHost(
                observer,
                async (sm, args) => {
                    const block = sm.stateProof.getBlock(args.forkId, 1)!;
                    sm.stateProof.setOnChainTimestamp(
                        block.hash,
                        block.timestamp + 1
                    );
                },
                { forkId }
            );
            const uploads = await h.rpcStub.recordDisputeSubmissions(
                observer.index,
                { forward: true }
            );
            try {
                await h.assert.dispute.committedWait({
                    peersIndices: [observer.index],
                    expectedCount: 1,
                    mode: "atLeast"
                });
                const [first] = await uploads.submissions();
                expect(first.revert).to.equal(null);
                expect(
                    Codec.decode(first.encodedDispute, Type.Dispute).input
                        .timeout.previousBlockProducerPostedCalldata
                ).to.equal(false);
            } finally {
                await uploads.restore();
            }
        });

        it("M2 receipt mismatch → the committed timeout is rebuilt and commits", async function () {
            const h = TestSession.getHarness();
            await assertMismatchRetry(h, "wait", 1, {
                expectedPosted: false,
                foundPosted: true
            });
        });

        it("M3 consecutive mismatches each rebuild the timeout and then commit", async function () {
            await assertMismatchRetry(TestSession.getHarness(), "send", 2, {
                expectedPosted: false,
                foundPosted: true
            });
        });
    });

    describe("predecessor commitment read failure", function () {
        it("a predecessor commitment read that no RPC provider answers → fatal through the runtime's error funnel: nothing is uploaded", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.timeoutSetup(3);
            // peer 0 authors height 1; observer 2 will time out writer 1
            await h.transition.advanceState();
            const observer = h.getPeer(2);
            await h.dispute.suppressDisputeInitiation([h.getPeer(0).index]);
            const uploads = await h.rpcStub.recordDisputeSubmissions(
                observer.index,
                { forward: true }
            );
            await h
                .control(observer)
                .stub.stubFailChainReads(
                    "getBlockCallDataCommitment",
                    Number.MAX_SAFE_INTEGER
                )
                .request();
            try {
                await waitFor(
                    async () =>
                        (
                            await h
                                .control(observer)
                                .stub.getChainReadObservation()
                                .request()
                        ).failed > 0,
                    h.event.hostExecTimeoutMs()
                );
                await TestSession.settleDetached({
                    expectedErrorIncludes:
                        "stubbed chain read failure: getBlockCallDataCommitment"
                });
                expect(await uploads.submissions()).to.deep.equal([]);
            } finally {
                await h
                    .control(observer)
                    .stub.restoreChainReadFailures()
                    .request();
                await uploads.restore();
            }
        });
    });

    describe("chain read failures", function () {
        it("a chain read of the dispute window's creation time that no RPC provider answers → fatal through the runtime's error funnel: the check arms no recheck and uploads nothing", async function () {
            await assertFailingTimeoutCheckRead(
                TestSession.getHarness(),
                "window",
                "transport"
            );
        });

        it("a revert of the chain read of the dispute window's creation time is an answer, not a chain read failure: the check fails, not fatal, arms no recheck and uploads nothing", async function () {
            await assertFailingTimeoutCheckRead(
                TestSession.getHarness(),
                "window",
                "revert"
            );
        });

        it("a chain read of the block's calldata commitment that no RPC provider answers → fatal through the runtime's error funnel: the check arms no recheck and uploads nothing", async function () {
            await assertFailingTimeoutCheckRead(
                TestSession.getHarness(),
                "commitment",
                "transport"
            );
        });

        it("a calldata recovery read of the timeout check that no RPC provider answers → fatal through the runtime's error funnel: the check arms no recheck and uploads nothing", async function () {
            await assertFailingTimeoutCheckRead(
                TestSession.getHarness(),
                "recovery",
                "transport"
            );
        });

        it("a revert of the calldata recovery read of the timeout check is an answer, not a chain read failure: the check fails, not fatal, arms no recheck and uploads nothing", async function () {
            await assertFailingTimeoutCheckRead(
                TestSession.getHarness(),
                "recovery",
                "revert"
            );
        });

        it("a revert of the predecessor commitment read in the timeout construction is an answer, not a chain read failure: the check fails, not fatal, arms no recheck and uploads nothing", async function () {
            await assertFailingTimeoutCheckRead(
                TestSession.getHarness(),
                "predecessor",
                "revert"
            );
        });

        it("a commitment the chain shows before its calldata-posted event is applied → the check recovers the calldata and re-arms, and the block is stored once the event arrives", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            // the held observer writes the next height: the others must not
            // time it out while its confirmation is held
            for (const index of [1, 2])
                await h.rpcStub.suppressTimeoutCheck(index);
            // the observer handles no contract log, as if behind on events,
            // and the gossiped block waits in its confirmation
            const releaseHeldLogs = await h.rpcStub.holdContractLogs(
                observer.index
            );
            let areLogsHeld = true;
            const releaseLogs = async () => {
                if (!areLogsHeld) return;
                areLogsHeld = false;
                await releaseHeldLogs();
            };
            const hold = await h.rpcStub.holdBlockWork(
                observer.index,
                "confirmation"
            );
            const tasks = await h.rpcStub.recordScheduledTasks(observer.index);
            const recorder = await h.rpcStub.recordDisputeSubmissions(
                observer.index
            );
            try {
                const { leader, startHeight, forkId } =
                    await h.transition.postNextBlockOnlyOnChainWait({
                        observerIndex: observer.index
                    });
                await checkTimeoutAfterDeadline(h, observer.index, {
                    forkId,
                    height: startHeight,
                    writer: leader.address,
                    isForced: false
                });
                expect(
                    (await tasks.tasks()).some(({ taskName }) =>
                        taskName.includes("currentOnChainBlockValidation")
                    )
                ).to.equal(true);
                // the plain check found the commitment on the chain only:
                // it recovered the calldata and re-armed instead of returning
                expect(await recorder.submissions()).to.deep.equal([]);
                await hold.release();
                await releaseLogs();
                await waitFor(
                    async () =>
                        (await h
                            .control(observer)
                            .query.getBlockByHeight(forkId, startHeight)
                            .request()) !== null,
                    h.event.protocolEventTimeoutMs()
                );
                expect(await recorder.submissions()).to.deep.equal([]);
            } finally {
                await hold.release();
                await releaseLogs();
                await recorder.restore();
                await tasks.restore();
            }
        });
        it("a commitment the chain shows whose calldata log no search finds → no timeout and no re-arm", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2, { rpcNodeProxiesByPeer: { 0: 1 } });
            const observer = h.getPeer(0);
            const releaseLogs = await h.rpcStub.holdContractLogs(
                observer.index
            );
            const hold = await h.rpcStub.holdBlockWork(
                observer.index,
                "confirmation"
            );
            const [proxy] = h.getRpcNodeProxies(observer.index);
            const tasks = await h.rpcStub.recordScheduledTasks(observer.index);
            const recorder = await h.rpcStub.recordDisputeSubmissions(
                observer.index
            );
            try {
                const { leader, startHeight, forkId } =
                    await h.transition.postNextBlockOnlyOnChainWait({
                        observerIndex: observer.index
                    });
                // the post's log is beyond every search the check makes
                proxy.answerRequests("eth_getLogs", []);
                await h
                    .control(observer)
                    .stub.observeParticipantTimeoutWarnings()
                    .request();
                const tasksBefore = (await tasks.tasks()).length;
                await checkTimeoutAfterDeadline(h, observer.index, {
                    forkId,
                    height: startHeight,
                    writer: leader.address,
                    isForced: false
                });

                // the check reached the guard; the runtime's own check at the
                // deadline may reach it too, and every warning is this one
                const warnings = await h
                    .control(observer)
                    .stub.getParticipantTimeoutWarnings()
                    .request();
                expect(warnings).to.not.deep.equal([]);
                for (const warning of warnings)
                    expect(warning).to.deep.equal({
                        message:
                            "tryTimeoutParticipant - posted commitment's calldata not found; no timeout",
                        forkId,
                        blockHeight: startHeight,
                        participantAddress: leader.address
                    });
                // nothing re-arms the check of this post: no retry after its
                // validation (the runtime's own check at its deadline may
                // still reschedule)
                const label = `block ${startHeight} - participant ${leader.address}`;
                expect(
                    (await tasks.tasks())
                        .slice(tasksBefore)
                        .filter(
                            ({ taskName }) =>
                                taskName.includes(label) &&
                                taskName.startsWith(
                                    "timeoutParticipantAfterOnChainValidation"
                                )
                        )
                ).to.deep.equal([]);
                expect(await recorder.submissions()).to.deep.equal([]);
            } finally {
                await h
                    .control(observer)
                    .stub.restoreParticipantTimeoutWarnings()
                    .request();
                proxy.stopAnsweringRequests("eth_getLogs");
                await hold.release();
                await releaseLogs();
                await recorder.restore();
                await tasks.restore();
            }
        });
    });

    // the last read before the freeze: `isTimeoutCertain`
    describe("a timeout the writer can still refute", function () {
        const UNCERTAIN = {
            recheckDelays: [0],
            stored: null,
            isFrozen: false
        };

        it("the writer's block is posted and its event is not handled → nothing stored, no freeze, a check at the next chain block", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            for (const { index } of h.peers)
                await h.rpcStub.suppressTimeoutCheck(index);
            // nobody learns the post, so no peer signs the block and gossips it
            for (const { index } of h.peers)
                await h.rpcStub.holdContractLogs(index);
            const recorder = await h.rpcStub.recordDisputeSubmissions(
                observer.index
            );
            try {
                const { leader, startHeight, forkId } =
                    await h.transition.postNextBlockOnlyOnChainWait({
                        observerIndex: observer.index
                    });

                const outcome = await buildTimeoutAfterDeadline(h, observer, {
                    forkId,
                    height: startHeight,
                    writer: leader.address
                });

                expect(outcome).to.deep.equal(UNCERTAIN);
                expect(await recorder.submissions()).to.deep.equal([]);
            } finally {
                await recorder.restore();
            }
        });

        it("the predecessor posts another block between the claim's read of its slot and the last read → nothing stored, no freeze, a check at the next chain block", async function () {
            const h = TestSession.getHarness();
            await h.lifecycle.start(3, 2);
            const observer = h.getPeer(0);
            const forkId = h.activeForkId!;
            // the slot's second block is a double sign, and nobody learns it
            for (const { index } of h.peers) {
                await h.rpcStub.suppressTimeoutCheck(index);
                await h.rpcStub.holdContractLogs(index);
            }
            const { query } = h.control(observer);
            const previous = (await query
                .getBlockByHeight(forkId, 2)
                .request())!;
            const predecessor = h.peers.find(
                ({ address }) => address === previous.author
            )!;
            const recorder = await h.rpcStub.recordDisputeSubmissions(
                observer.index
            );
            try {
                const outcome = await buildTimeoutAfterDeadline(
                    h,
                    observer,
                    {
                        forkId,
                        height: 3,
                        writer: await query.getNextToWrite().request()
                    },
                    () =>
                        postRestampedBlock(
                            h,
                            predecessor,
                            previous.encodedSignedBlock
                        )
                );

                expect(outcome).to.deep.equal(UNCERTAIN);
                expect(await recorder.submissions()).to.deep.equal([]);
            } finally {
                await recorder.restore();
            }
        });

        it("a dispute window older than the deadline → nothing stored, no freeze, a check at the next chain block", async function () {
            const h = TestSession.getHarness();
            const staged = await stageWindowBeforeTimeoutDeadline(h);
            try {
                const outcome = await buildTimeoutAfterDeadline(
                    h,
                    staged.observer,
                    {
                        forkId: staged.forkId,
                        height: staged.height,
                        writer: staged.writer.address
                    }
                );

                expect(outcome).to.deep.equal(UNCERTAIN);
                expect(await staged.recorder.submissions()).to.deep.equal([]);
            } finally {
                await staged.restore();
            }
        });
    });

    describe("predecessor post not yet applied", function () {
        it("a writer that signed the predecessor gains no time from its post → the timeout is submitted at the block's own deadline", async function () {
            await assertSignedPredecessorPostGrantsNoTime(
                TestSession.getHarness(),
                RECHECK_TIME_CONFIG
            );
        });

        it("a writer that never signed the predecessor waits for its post → the timeout follows the post-based deadline", async function () {
            await assertUnsignedPredecessorPostDelaysCheck(
                TestSession.getHarness(),
                RECHECK_TIME_CONFIG
            );
        });

        it("a forced check whose deadline the predecessor's post moved past the writer's post → the block is judged again and stored, no timeout", async function () {
            await assertForcedCheckFollowsMovedDeadline(
                TestSession.getHarness(),
                RECHECK_TIME_CONFIG
            );
        });
    });

    describe("shared retry delay", function () {
        it("M5 a check waiting on the predecessor's on-chain validation re-arms after one second", async function () {
            const h = TestSession.getHarness();
            // the parent is posted on chain but its event is held from the
            // observer, so the check must schedule its recovered validation
            const { observer, author, previous, forkId } =
                await h.scenario.previousBlockUnsignedByNextWriter({
                    timeConfig: RECHECK_TIME_CONFIG
                });
            const height = previous.height + 1;
            const tasks = await h.rpcStub.recordScheduledTasks(observer.index);
            const validationRetries = async () =>
                (await tasks.tasks()).filter((task) =>
                    task.taskName.startsWith(
                        "timeoutParticipantAfterOnChainValidation - previousOnChainBlockValidation"
                    )
                );
            try {
                await h.execOnHost(
                    observer,
                    (sm, args) => {
                        sm.participantTimeoutService.scheduleCheck(
                            args.forkId,
                            args.height,
                            args.writer,
                            0,
                            "m5Probe"
                        );
                        return true;
                    },
                    { forkId, height, writer: author.address }
                );
                // an early check first waits out the writer's deadline (the
                // protocol budget for this time config covers it)
                await waitFor(
                    async () => (await validationRetries()).length > 0,
                    protocolEventTimeoutMs(RECHECK_TIME_CONFIG)
                );
                expect((await validationRetries())[0].delayMs).to.equal(1000);
            } finally {
                await tasks.restore();
            }
        });
    });
});
