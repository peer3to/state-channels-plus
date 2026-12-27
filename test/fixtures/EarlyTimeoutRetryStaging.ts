// @spec-test-coverage-ignore: shared timeout check staging (deadline, early window, refusals) exercised by ParticipantTimeoutService cases
import { syncTargetToUnpostedReduction } from "./ReductionForkSwitchStaging";
import { runtimeIsClosed } from "./RuntimeRootObservation";
import Clock from "@/Clock";
import {
    EARLY_TIMEOUT_RECHECK_REASON,
    MISMATCH_TIMEOUT_RECHECK_REASON,
    PREDECESSOR_POSTED_RECHECK_REASON
} from "@/stateManager/chainFallback/ParticipantTimeoutService";
import { earliestTimeoutTimestamp, TimeConfig, timeoutWaitTime } from "@/types";
import type { Address, BlockHeight, ForkId } from "@/types/types";
import { Codec, Type, sleep } from "@/utils";
import type { CustomErrorArg } from "@test/factory";
import { CHAIN_READ_FAILED_MESSAGE } from "@test/fixtures/customRpc/harnessControl/services/chainReads/ChainReadsService";
import type {
    DisputeSubmissionFailureSpec,
    RecordedDisputeSubmission
} from "@test/fixtures/customRpc/harnessControl/services/stub/StubService";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import { MathTestSession as TestSession } from "@test/harness";
import { protocolEventTimeoutMs } from "@test/harness/core/testTimeConfig";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ZeroAddress, hexlify } from "ethers";

export const MISMATCH_TIMEOUT_ERROR =
    "RaceConditionDisputeTimeoutPreviousBlockProducerPostedCalldataMismatch";

/** The refused (expected, found) posting state of the previous producer. */
export type MismatchDirection = {
    expectedPosted: boolean;
    foundPosted: boolean;
};

export function mismatchRefusalArgs(
    producer: string,
    height: number,
    { expectedPosted, foundPosted }: MismatchDirection
): CustomErrorArg[] {
    // Real booleans: the string "false" is truthy and would ABI-encode as true.
    return [producer, String(height), expectedPosted, foundPosted];
}

/**
 * Hold, task recorder and submission recorder for one peer's re-armed timeout
 * check, with a single teardown. Hold before recording: a held re-arm only
 * reaches the recorder when the hold wraps outside it. Releasing the hold
 * restores the pre-record scheduler, so re-arms queued after the release are
 * invisible here; callers prove those through the submission count instead.
 */
async function installRetryProbes(
    h: MathPeerTestHarness,
    peerIndex: number,
    reason: string,
    failWith: DisputeSubmissionFailureSpec
) {
    const held = await h.rpcStub.holdScheduledTasks(peerIndex, reason);
    const tasks = await h.rpcStub.recordScheduledTasks(peerIndex);
    const recorder = await h.rpcStub.recordDisputeSubmissions(peerIndex, {
        forward: true,
        failWith
    });
    return {
        held,
        recorder,
        retryTasks: async () =>
            (await tasks.tasks()).filter((task) =>
                task.taskName.startsWith(reason)
            ),
        // One refusal so far, and its re-arm is held after exactly `delayMs`.
        expectOneHeldRearm: async (delayMs: number) => {
            await waitFor(
                async () => (await held.heldCount()) === 1,
                h.event.hostExecTimeoutMs()
            );
            const parked = (await tasks.tasks()).filter((task) =>
                task.taskName.startsWith(reason)
            );
            expect(parked).to.have.length(1);
            expect(parked[0].delayMs).to.equal(delayMs);
            expect(await recorder.submissions()).to.have.length(1);
        },
        restore: async () => {
            await held.release(false);
            await recorder.restore();
            await tasks.restore();
        }
    };
}

/**
 * The refused timeout is deleted and the dispute is rebuilt at once from
 * storage: with no reason of its own and no known window it uploads nothing,
 * and its attempt drops the own-upload marker once it ends.
 */
async function expectRebuiltAttemptUploadsNothing(
    h: MathPeerTestHarness,
    peerIndex: number,
    forkId: ForkId,
    submissions: () => Promise<unknown[]>,
    refusals: number
): Promise<void> {
    await waitFor(
        async () => (await didDispute(h, peerIndex, forkId)) === false,
        h.event.hostExecTimeoutMs()
    );
    expect(await submissions()).to.have.length(refusals);
}

function didDispute(h: MathPeerTestHarness, peerIndex: number, forkId: ForkId) {
    return h.execOnHost(
        h.getPeer(peerIndex),
        (sm, args) => sm.storage.disputes.didIDispute(args.forkId),
        { forkId }
    );
}

/** Every submission must carry the same timeout as the first, refused one. */
function expectSameTimeout(encodedDisputes: string[]): void {
    const timeouts = encodedDisputes.map(
        (encoded) => Codec.decode(encoded, Type.Dispute).input.timeout
    );
    for (const timeout of timeouts.slice(1))
        expect(timeout).to.deep.equal(timeouts[0]);
}

export async function assertEarlyTimeoutRetry(
    h: MathPeerTestHarness,
    at: "send" | "wait",
    failures: number,
    differenceSeconds = 1,
    mismatch?: MismatchDirection
): Promise<void> {
    await h.lifecycle.timeoutSetup(3);
    // A mismatch needs a stored predecessor block: advance once, so peer 0
    // authored it and observer 2 times out writer 1. Delays are literal so a
    // changed TIMEOUT_RECHECK_DELAY_MS turns these checks red.
    if (mismatch) await h.transition.advanceState();
    const scenario = mismatch
        ? {
              observerIndex: 2,
              suppressedIndex: 0,
              reason: MISMATCH_TIMEOUT_RECHECK_REASON,
              delayMs: 1000,
              failWith: {
                  customError: MISMATCH_TIMEOUT_ERROR,
                  customErrorArgs: mismatchRefusalArgs(
                      h.getPeer(0).address,
                      0,
                      mismatch
                  ),
                  at,
                  times: failures
              } satisfies DisputeSubmissionFailureSpec
          }
        : {
              observerIndex: 1,
              suppressedIndex: 2,
              reason: EARLY_TIMEOUT_RECHECK_REASON,
              delayMs: Math.max(1, differenceSeconds) * 1000,
              failWith: {
                  customError: "RaceConditionDisputeTimeoutNotMinTimestamp",
                  customErrorArgs: [String(differenceSeconds + 1), "1"],
                  at,
                  times: failures
              } satisfies DisputeSubmissionFailureSpec
          };
    const forkId = h.activeForkId!;
    await h.dispute.suppressDisputeInitiation([
        h.getPeer(scenario.suppressedIndex).index
    ]);
    const probes = await installRetryProbes(
        h,
        scenario.observerIndex,
        scenario.reason,
        scenario.failWith
    );
    try {
        await probes.expectOneHeldRearm(scenario.delayMs);
        await expectRebuiltAttemptUploadsNothing(
            h,
            scenario.observerIndex,
            forkId,
            probes.recorder.submissions,
            1
        );
        if (failures > 1) {
            // While the first re-arm is held nothing else may submit (no spin).
            await sleep(1000);
            expect(await probes.held.heldCount()).to.equal(1);
            expect(await probes.recorder.submissions()).to.have.length(1);
        }
        await probes.held.release(true);
        await waitFor(
            async () =>
                (await probes.recorder.submissions()).length === failures + 1,
            h.event.hostExecTimeoutMs()
        );
        await h.assert.dispute.committedWait({
            peersIndices: [scenario.observerIndex],
            expectedCount: 1,
            mode: "atLeast"
        });
        const submissions = await probes.recorder.submissions();
        expect(submissions).to.have.length(failures + 1);
        expectSameTimeout(
            submissions.map((submission) => submission.encodedDispute)
        );
        expect(await didDispute(h, scenario.observerIndex, forkId)).to.equal(
            true
        );
        // Exactly one re-arm is ever recorded: the held first one. Later
        // re-arms are scheduled after the hold's release, past the recorder
        // (see above), so their count is proven by the attempt count instead.
        expect(await probes.retryTasks()).to.have.length(1);
    } finally {
        await probes.restore();
    }
}

/**
 * Two consecutive predecessor-mismatch refusals, each re-arm held and
 * released alone, then one committed timeout. The second refusal is driven by
 * re-running the check on the host instead of releasing several held tasks
 * at once, so every scheduled re-arm is individually observed and no bulk
 * release can hide spin.
 */
export async function assertConsecutiveMismatchRetry(
    h: MathPeerTestHarness
): Promise<void> {
    await h.lifecycle.timeoutSetup(3);
    await h.transition.advanceState();
    const observerIndex = 2;
    const peer = h.getPeer(observerIndex);
    const writer = h.getPeer(1);
    const predecessor = h.getPeer(0);
    const forkId = h.activeForkId!;
    await h.dispute.suppressDisputeInitiation([predecessor.index]);
    const failWith: DisputeSubmissionFailureSpec = {
        customError: MISMATCH_TIMEOUT_ERROR,
        customErrorArgs: mismatchRefusalArgs(predecessor.address, 0, {
            expectedPosted: false,
            foundPosted: true
        }),
        at: "send",
        times: 1
    };
    let firstEncoded: string;
    const first = await installRetryProbes(
        h,
        observerIndex,
        MISMATCH_TIMEOUT_RECHECK_REASON,
        failWith
    );
    try {
        await first.expectOneHeldRearm(1000);
        await expectRebuiltAttemptUploadsNothing(
            h,
            observerIndex,
            forkId,
            first.recorder.submissions,
            1
        );
        await sleep(1000);
        expect(await first.held.heldCount()).to.equal(1);
        firstEncoded = (await first.recorder.submissions())[0].encodedDispute;
    } finally {
        await first.restore();
    }

    const second = await installRetryProbes(
        h,
        observerIndex,
        MISMATCH_TIMEOUT_RECHECK_REASON,
        failWith
    );
    try {
        await h.execOnHost(
            peer,
            async (sm, args) => {
                await sm.participantTimeoutService["tryTimeoutParticipant"](
                    args.forkId,
                    args.height,
                    args.writer
                );
                return true;
            },
            // peer 0 authored block 1 (after the genesis block zero): writer
            // 1 owes block 2
            { forkId, height: 2, writer: writer.address },
            { timeoutMs: h.event.hostExecTimeoutMs() }
        );
        await second.expectOneHeldRearm(1000);
        await expectRebuiltAttemptUploadsNothing(
            h,
            observerIndex,
            forkId,
            second.recorder.submissions,
            1
        );
        await second.held.release(true);
        await waitFor(
            async () => (await second.recorder.submissions()).length === 2,
            h.event.hostExecTimeoutMs()
        );
        await h.assert.dispute.committedWait({
            peersIndices: [observerIndex],
            expectedCount: 1,
            mode: "atLeast"
        });
        const submissions = await second.recorder.submissions();
        expect(submissions).to.have.length(2);
        expectSameTimeout([
            firstEncoded,
            ...submissions.map((submission) => submission.encodedDispute)
        ]);
        expect(await didDispute(h, observerIndex, forkId)).to.equal(true);
    } finally {
        await second.restore();
    }
}

/** Long enough for a released retry to run on and submit what it would. */
const AFTER_CUT_WINDOW_MS = 1_000;

/**
 * A timeout refused at the chain boundary schedules its retry; the retry is
 * held, then made obsolete by `change`: the writer's block arrives, or the
 * runtime aborts and the held retry runs after the cut. Either way there is
 * no second submission.
 */
export async function assertObsoleteEarlyTimeoutRetry(
    h: MathPeerTestHarness,
    change: "block" | "disposed",
    refusal: "early" | "mismatch" = "early"
): Promise<void> {
    await h.lifecycle.start(3, 0);
    const peer = h.getPeer(1);
    const forkId = h.activeForkId!;
    const retryReason =
        refusal === "mismatch"
            ? MISMATCH_TIMEOUT_RECHECK_REASON
            : EARLY_TIMEOUT_RECHECK_REASON;
    const held = await h.rpcStub.holdScheduledTasks(1, retryReason);
    // the first produced block is block one, on block zero (the genesis)
    const state = await h.execOnHost(peer, async (sm) => ({
        timestamp: sm.stateProof.getPrevious({
            forkId: sm.forkId,
            height: 1
        }).block!.timestamp,
        timeConfig: sm.timeConfig
    }));
    const minimum = earliestTimeoutTimestamp(
        state.timeConfig,
        1,
        state.timestamp
    );
    const recorder = await h.rpcStub.recordDisputeSubmissions(1, {
        failWith:
            refusal === "mismatch"
                ? {
                      customError: MISMATCH_TIMEOUT_ERROR,
                      // Block one's predecessor is block zero, authored by no one.
                      customErrorArgs: mismatchRefusalArgs(ZeroAddress, 1, {
                          expectedPosted: false,
                          foundPosted: true
                      }),
                      at: "send",
                      times: 1
                  }
                : {
                      customError: "RaceConditionDisputeTimeoutNotMinTimestamp",
                      customErrorArgs: [String(minimum), String(minimum - 1)],
                      at: "send",
                      times: 1
                  }
    });
    try {
        // Enter the real timeout constructor before the local deadline. The
        // chain-boundary refusal then schedules the check under test.
        await h.execOnHost(
            peer,
            (sm, args) =>
                sm.participantTimeoutService["createTimeOutDispute"](
                    args.forkId,
                    1,
                    args.writer,
                    args.minimum,
                    false
                ),
            { forkId, writer: h.getPeer(0).address, minimum }
        );
        await waitFor(async () => (await held.heldCount()) === 1);
        expect(await recorder.submissions()).to.have.length(1);
        if (change === "disposed") {
            // keeps the control RPC reachable after the abort
            const releaseDisposal = await h.rpcStub.holdRuntimeDisposal(1);
            try {
                await h.control(peer).stub.abortDetached().request();
                await h.event.waitForPeers("onAbort", [1], 1);
                // the held retry runs after the cut
                await held.release(true);
                await sleep(AFTER_CUT_WINDOW_MS);
                expect(await recorder.submissions()).to.have.length(1);
            } finally {
                await releaseDisposal();
            }
            await waitFor(
                () => runtimeIsClosed(peer.p2pInstance),
                h.event.protocolEventTimeoutMs()
            );
            return;
        }
        await h.transition.advanceState();
        await held.release(true);
        expect(await recorder.submissions()).to.have.length(1);
        if (refusal === "mismatch") {
            // The chain refused this claim for good, so it must not stay
            // stored for a later dispute on the fork to carry.
            expect(
                await h.control(peer).query.getTimeout(forkId).request()
            ).to.equal(null);
            await h
                .control(peer)
                .dispute.startSelfRemovalDispute(forkId)
                .request();
            const submissions = await recorder.submissions();
            expect(submissions).to.have.length(2);
            expect(
                Codec.decode(submissions[1].encodedDispute, Type.Dispute).input
                    .timeout.participant
            ).to.equal(ZeroAddress);
        }
    } finally {
        // a disposed runtime ends with its holds
        if (change === "block") {
            await held.release(false);
            await recorder.restore();
        }
    }
}

export async function assertTimeoutRetryAfterForkSwitch(
    h: MathPeerTestHarness
): Promise<void> {
    const { sourceForkId } = await h.scenario.stageReducibleDisputedFork();
    const target = h.getPeer(0);
    const held = await h.rpcStub.holdScheduledTasks(
        0,
        EARLY_TIMEOUT_RECHECK_REASON
    );
    const tasks = await h.rpcStub.recordScheduledTasks(0);
    const recorder = await h.rpcStub.recordDisputeSubmissions(0);
    try {
        await h.execOnHost(
            target,
            async (sm, args) => {
                sm.participantTimeoutService.scheduleCheck(
                    args.forkId,
                    sm.stateProof.getNextBlockHeight(args.forkId),
                    args.participant,
                    1,
                    args.reason
                );
            },
            {
                forkId: sourceForkId,
                participant: h.getPeer(2).address,
                reason: EARLY_TIMEOUT_RECHECK_REASON
            }
        );
        await waitFor(async () => (await held.heldCount()) === 1);
        await expectOldForkCheckIgnored(
            h,
            sourceForkId,
            EARLY_TIMEOUT_RECHECK_REASON,
            {
                runHeld: held.runHeld,
                submissions: recorder.submissions,
                tasks: tasks.tasks
            },
            "none"
        );
    } finally {
        await held.release(false);
        await recorder.restore();
        await tasks.restore();
    }
}

/**
 * An injected previous-producer mismatch refusal (the stub fails the upload
 * at send) queues the real handler's re-arm on the target's
 * fork before that fork is disputed; a verified sync then replaces the fork.
 * The released re-arm, and any later schedule of that old-fork check, must
 * create no work.
 */
export async function assertMismatchRetryAfterForkSwitch(
    h: MathPeerTestHarness
): Promise<void> {
    let probes:
        | {
              release: (runHeld: boolean) => Promise<void>;
              runHeld: () => Promise<{ ran: number; errors: string[] }>;
              submissions: () => Promise<RecordedDisputeSubmission[]>;
              tasks: () => Promise<{ taskName: string; delayMs: number }[]>;
              restore: () => Promise<void>;
          }
        | undefined;
    try {
        const { sourceForkId } = await h.scenario.stageReducibleDisputedFork({
            beforeDispute: async () => {
                const target = h.getPeer(0);
                const forkId = h.activeForkId!;
                const { query, stub } = h.control(target);
                const writer = await query.getNextToWrite().request();
                const height = await query.getNextBlockHeight(forkId).request();
                const installed = await installRetryProbes(
                    h,
                    0,
                    MISMATCH_TIMEOUT_RECHECK_REASON,
                    {
                        customError: MISMATCH_TIMEOUT_ERROR,
                        customErrorArgs: mismatchRefusalArgs(ZeroAddress, 0, {
                            expectedPosted: false,
                            foundPosted: true
                        }),
                        at: "send",
                        times: 1
                    }
                );
                const tasks = await h.rpcStub.recordScheduledTasks(0);
                probes = {
                    release: installed.held.release,
                    runHeld: installed.held.runHeld,
                    submissions: installed.recorder.submissions,
                    tasks: tasks.tasks,
                    restore: async () => {
                        await installed.restore();
                        await tasks.restore();
                    }
                };
                // the stub refuses the target's own timeout upload; the real
                // handler queues the held re-arm on the still-current fork.
                // The claim is sent before the writer's deadline, so no other
                // peer times the writer out during the staging
                await stub
                    .startTimeoutConstruction(writer, height)
                    .request({ timeoutMs: h.event.hostExecTimeoutMs() });
                await installed.expectOneHeldRearm(1000);
            }
        });
        // the first upload is the refused timeout claim against the writer
        const [refused] = await probes!.submissions();
        expect(
            Codec.decode(refused.encodedDispute, Type.Dispute).input.timeout
                .participant
        ).to.not.equal(ZeroAddress);
        await expectOldForkCheckIgnored(
            h,
            sourceForkId,
            MISMATCH_TIMEOUT_RECHECK_REASON,
            probes!,
            "nothing-new"
        );
    } finally {
        await probes?.release(false);
        await probes?.restore();
    }
}

// Sync the target past `sourceForkId`, release its held old-fork re-arm, then
// queue that same old-fork check again: neither may submit, touch the old
// fork's timeout, or schedule more old-fork work.
async function expectOldForkCheckIgnored(
    h: MathPeerTestHarness,
    sourceForkId: ForkId,
    reason: string,
    probes: {
        runHeld: () => Promise<{ ran: number; errors: string[] }>;
        submissions: () => Promise<RecordedDisputeSubmission[]>;
        tasks: () => Promise<{ taskName: string; delayMs: number }[]>;
    },
    // "none": the target must never have uploaded; "nothing-new": uploads the
    // caller already accounted for may exist, but none may follow the release
    uploads: "none" | "nothing-new"
): Promise<void> {
    const target = h.getPeer(0);
    const { responderHold } = await syncTargetToUnpostedReduction(
        h,
        0,
        2,
        sourceForkId
    );
    try {
        const before = await h
            .control(target)
            .query.getTimeout(sourceForkId)
            .request();
        const oldForkTasks = async () =>
            (await probes.tasks()).filter(
                (task) =>
                    task.taskName.startsWith("timeoutParticipant") &&
                    task.taskName.includes(hexlify(sourceForkId))
            );
        const count = (await oldForkTasks()).length;
        const submitted = (await probes.submissions()).length;
        // the held old-fork re-arm really runs, to completion, without error
        expect(await probes.runHeld()).to.deep.equal({ ran: 1, errors: [] });
        // New attempts to queue that same old-fork check must also be ignored.
        await h.execOnHost(
            target,
            (sm, args) => {
                sm.participantTimeoutService.scheduleCheck(
                    args.forkId,
                    0,
                    args.participant,
                    1,
                    args.reason
                );
            },
            {
                forkId: sourceForkId,
                participant: h.getPeer(2).address,
                reason
            }
        );
        if (uploads === "none")
            expect(await probes.submissions()).to.deep.equal([]);
        else expect((await probes.submissions()).length).to.equal(submitted);
        expect(
            await h.control(target).query.getTimeout(sourceForkId).request()
        ).to.deep.equal(before);
        expect((await oldForkTasks()).length).to.equal(count);
    } finally {
        await responderHold?.release();
    }
}

/** The previous block's relevant timestamp for `writer` and the time config: a timeout deadline's inputs. */
type TimeoutDeadlineInputs = {
    relevantTimestamp: number;
    timeConfig: TimeConfig;
};

/** {@link TimeoutDeadlineInputs} of the check for `height`, read on the observer while it holds the previous block. */
export async function readTimeoutDeadlineInputs(
    h: MathPeerTestHarness,
    observerIndex: number,
    args: { forkId: ForkId; height: BlockHeight; writer: Address }
): Promise<TimeoutDeadlineInputs> {
    return await h.execOnHost(
        h.getPeer(observerIndex),
        async (sm, args) => {
            const previous = sm.stateProof.getPrevious({
                forkId: args.forkId,
                height: args.height
            }).block;
            if (!previous)
                throw new Error(
                    `the observer lacks the block before ${args.height}`
                );
            return {
                relevantTimestamp: previous.getRelevantTimestamp(args.writer),
                timeConfig: sm.timeConfig
            };
        },
        args
    );
}

/**
 * Waits past the writer's timeout deadline exactly as the observer's check
 * computes it, then runs that real check once.
 */
export async function checkTimeoutAfterDeadline(
    h: MathPeerTestHarness,
    observerIndex: number,
    args: {
        forkId: ForkId;
        height: BlockHeight;
        writer: Address;
        isForced: boolean;
    },
    /** read beforehand when a later final block prunes the previous block */
    deadlineInputs?: TimeoutDeadlineInputs
): Promise<void> {
    const observer = h.getPeer(observerIndex);
    const { relevantTimestamp, timeConfig } =
        deadlineInputs ??
        (await readTimeoutDeadlineInputs(h, observerIndex, args));
    const deadline =
        relevantTimestamp + timeoutWaitTime(timeConfig, args.height);
    await waitFor(
        // one second of slack for the host clock's own rounding
        async () => Clock.getTimeInSeconds() > deadline + 1,
        h.event.hostExecTimeoutMs()
    );
    await h.execOnHost(
        observer,
        (sm, args) =>
            sm.participantTimeoutService["tryTimeoutParticipant"](
                args.forkId,
                args.height,
                args.writer,
                args.isForced
            ),
        args,
        { timeoutMs: h.event.hostExecTimeoutMs() }
    );
}

/**
 * Participant 1 opens a real self-removal dispute window before the next
 * writer's timeout deadline, and the observer's reductions are held so the
 * fork stays active past that deadline. The observer's uploads are recorded,
 * not sent.
 */
export async function stageWindowBeforeTimeoutDeadline(h: MathPeerTestHarness) {
    await h.lifecycle.start(3, 2);
    const observer = h.getPeer(0);
    const forkId = h.activeForkId!;
    const writerAddress = await h
        .control(observer)
        .query.getNextToWrite()
        .request();
    const writer = h.peers.find((peer) => peer.address === writerAddress)!;
    const race = await h.rpcStub.holdReductionRace(observer.index);
    const recorder = await h.rpcStub.recordDisputeSubmissions(observer.index);
    // The request returns only after its dispute is confirmed, which can
    // outlast the request's budget; the window existing is all that is needed,
    // so it may time out and is settled in restore.
    const opening = h
        .control(h.getPeer(1))
        .dispute.startSelfRemovalDispute(forkId)
        .request()
        .catch(() => undefined);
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
    return {
        observer,
        writer,
        forkId,
        // blocks one and two are stored: the writer owes height 3
        height: 3,
        recorder,
        restore: async () => {
            await opening;
            await recorder.restore();
            await race.release({ replayEvents: false, keepTasksHeld: true });
        }
    };
}

/**
 * The participants author two blocks from `height`, the observer's next
 * height. Once the later one is final the observer holds a later state but
 * no block at `height`: blocks under the final point are pruned. Returns the
 * skipped block's author, the writer owed at `height`.
 */
export async function skipHeightOnObserver(
    h: MathPeerTestHarness,
    observerIndex: number,
    forkId: ForkId,
    height: BlockHeight
): Promise<Address> {
    const observer = h.getPeer(observerIndex);
    const nextHeight = () =>
        h.execOnHost(
            observer,
            (sm, args) => sm.stateProof.getNextBlockHeight(args.forkId),
            { forkId }
        );
    expect(await nextHeight()).to.equal(height);
    const writer = await h.control(observer).query.getNextToWrite().request();
    await h.transition.advanceState({ count: 2 });
    await waitFor(
        async () =>
            (await h
                .control(observer)
                .query.getBlockByHeight(forkId, height)
                .request()) === null,
        h.event.protocolEventTimeoutMs()
    );
    expect(await nextHeight()).to.equal(height + 2);
    return writer;
}

/**
 * Peer 0 skips height 3 ({@link skipHeightOnObserver}); its check for that
 * height then runs after the deadline (`isForced` picks the path). Only this
 * check runs: the scheduled ones are recorded or suppressed. Neither a
 * dispute nor a stored timeout follows.
 */
export async function assertSkippedHeightNotTimedOut(
    h: MathPeerTestHarness,
    isForced: boolean
): Promise<void> {
    await h.lifecycle.start(3, 2);
    const observer = h.getPeer(0);
    const forkId = h.activeForkId!;
    for (const index of [1, 2]) await h.rpcStub.suppressTimeoutCheck(index);
    const tasks = await h.rpcStub.recordScheduledTasks(observer.index, {
        suppressPrefix: "participantTimeout("
    });
    const recorder = await h.rpcStub.recordDisputeSubmissions(observer.index);
    try {
        // the deadline is read while block 2 is held: the skip's later final
        // block prunes it
        const deadlineInputs = await readTimeoutDeadlineInputs(
            h,
            observer.index,
            {
                forkId,
                height: 3,
                writer: await h
                    .control(observer)
                    .query.getNextToWrite()
                    .request()
            }
        );
        // blocks one and two are stored: the next two are 3 and 4
        const writer = await skipHeightOnObserver(h, observer.index, forkId, 3);
        await checkTimeoutAfterDeadline(
            h,
            observer.index,
            { forkId, height: 3, writer, isForced },
            deadlineInputs
        );
        expect(await recorder.submissions()).to.deep.equal([]);
        expect(
            await h.control(observer).query.getTimeout(forkId).request()
        ).to.equal(null);
    } finally {
        await recorder.restore();
        await tasks.restore();
    }
}

/**
 * Stores the predecessor's posted calldata on the observer the way the
 * posted-event handler does before validating it, so the stored block keeps
 * no on-chain timestamp yet. Returns whether the writer signed that block.
 */
async function storeUnappliedPost(
    h: MathPeerTestHarness,
    observerIndex: number,
    args: {
        forkId: ForkId;
        height: BlockHeight;
        writer: Address;
        onChainTimestamp: number;
    }
): Promise<boolean> {
    const { applied, writerSigned } = await h.execOnHost(
        h.getPeer(observerIndex),
        (sm, args) => {
            const proof = sm.stateProof;
            const block = proof.getBlock(args.forkId, args.height)!;
            sm.storage.blockCalldata.storeBlockCalldata({
                signedBlock: block.signedBlock,
                onChainTimestamp: args.onChainTimestamp
            });
            return {
                applied: Boolean(block.onChainTimestamp),
                writerSigned: Boolean(block.findSignature(args.writer))
            };
        },
        args
    );
    expect(applied, "the stored predecessor already applied the post").to.equal(
        false
    );
    return writerSigned;
}

// A check that waits for the predecessor's post waits about as long as the
// post lagged the block; a reschedule rounding up to the block's own deadline
// waits a second or two. Both stagings post well over this bound after the
// block, so a check running several seconds late still clears it.
const POST_WAIT_MIN_MS = 3000;

/** The recorded checks that waited for the predecessor's post. */
async function waitsForPost(tasks: {
    tasks: () => Promise<{ taskName: string; delayMs: number }[]>;
}): Promise<number[]> {
    return (await tasks.tasks())
        .filter(
            (task) =>
                task.taskName.startsWith("timeoutParticipantDelayed") &&
                task.delayMs >= POST_WAIT_MIN_MS
        )
        .map((task) => task.delayMs);
}

/**
 * The writer signed the predecessor, whose post lands after the block reached
 * the observer. The observer's own check must neither wait for the post nor
 * raise the claim's minimum: it submits against the block's own deadline.
 */
export async function assertSignedPredecessorPostGrantsNoTime(
    h: MathPeerTestHarness,
    timeConfig: TimeConfig
): Promise<void> {
    await h.lifecycle.start(3, 1, { timeConfig });
    const forkId = h.activeForkId!;
    await h.transition.advanceState();
    const leader = h.getPeer(0);
    const writer = await h.control(leader).query.getNextToWrite().request();
    const height = await h
        .control(leader)
        .query.getNextBlockHeight(forkId)
        .request();
    const previous = (await h
        .control(leader)
        .query.getBlockByHeight(forkId, height - 1)
        .request())!;
    const author = h.peers.find((p) => p.address === previous.author)!;
    const observer = h.peers.find(
        (p) => p.address !== writer && p.index !== author.index
    )!;
    await h.rpcStub.suppressTimeoutCheck(author.index);
    await h.rpcStub.holdCalldataPostedEventsExceptLeader(author.index);
    // post well after the block reached the observer
    await sleep((timeConfig.p2pTime + timeConfig.agreementTime) * 1000);
    const { onChainTimestamp } =
        await h.transition.postBlockCalldataOnChainWait(
            author,
            previous.encodedSignedBlock
        );
    await h.control(observer).stub.waitForHeldCalldataPostedEvent().request();
    expect(
        await storeUnappliedPost(h, observer.index, {
            forkId,
            height: previous.height,
            writer,
            onChainTimestamp
        }),
        "the writer signed the predecessor"
    ).to.equal(true);
    const tasks = await h.rpcStub.recordScheduledTasks(observer.index);
    const recorder = await h.rpcStub.recordDisputeSubmissions(observer.index);
    try {
        await waitFor(
            async () => (await recorder.submissions()).length > 0,
            protocolEventTimeoutMs(timeConfig)
        );
        expect(
            await waitsForPost(tasks),
            "the check waited for the post"
        ).to.deep.equal([]);
        expect(
            (await tasks.tasks()).filter((task) =>
                task.taskName.startsWith(PREDECESSOR_POSTED_RECHECK_REASON)
            )
        ).to.deep.equal([]);
        const [first] = await recorder.submissions();
        const { timeout } = Codec.decode(
            first.encodedDispute,
            Type.Dispute
        ).input;
        expect(timeout.participant).to.equal(writer);
        expect(timeout.previousBlockProducerPostedCalldata).to.equal(true);
        expect(Number(timeout.minTimeStamp)).to.equal(
            previous.timestamp + timeoutWaitTime(timeConfig, height) + 1
        );
    } finally {
        await recorder.restore();
        await tasks.restore();
    }
}

/**
 * The writer never signed the predecessor, whose post lands after the block
 * reached the observer. The observer's own check must wait for the post time
 * plus the wait itself, so the claim it then submits follows the post with no
 * predecessor-posted recheck at construction.
 */
export async function assertUnsignedPredecessorPostDelaysCheck(
    h: MathPeerTestHarness,
    timeConfig: TimeConfig
): Promise<void> {
    const { observer, author, parentAuthor, previous, forkId, postParent } =
        await h.scenario.unpostedParentUnsignedByNextWriter({ timeConfig });
    await h.rpcStub.suppressTimeoutCheck(parentAuthor.index);
    // post well after the block reached the observer
    await sleep(timeConfig.agreementTime * 1000);
    const onChainTimestamp = await postParent();
    expect(
        await storeUnappliedPost(h, observer.index, {
            forkId,
            height: previous.height,
            writer: author.address,
            onChainTimestamp
        }),
        "the writer signed the predecessor"
    ).to.equal(false);
    const firstValidSecond =
        onChainTimestamp + timeoutWaitTime(timeConfig, previous.height + 1) + 1;
    const tasks = await h.rpcStub.recordScheduledTasks(observer.index);
    const recorder = await h.rpcStub.recordDisputeSubmissions(observer.index);
    try {
        await waitFor(
            async () => (await recorder.submissions()).length > 0,
            protocolEventTimeoutMs(timeConfig)
        );
        expect(
            await waitsForPost(tasks),
            "the check waited for the post"
        ).to.not.deep.equal([]);
        expect(
            (await tasks.tasks()).filter((task) =>
                task.taskName.startsWith(PREDECESSOR_POSTED_RECHECK_REASON)
            )
        ).to.deep.equal([]);
        const [first] = await recorder.submissions();
        const { timeout } = Codec.decode(
            first.encodedDispute,
            Type.Dispute
        ).input;
        expect(timeout.participant).to.equal(author.address);
        expect(Number(timeout.minTimeStamp)).to.equal(firstValidSecond);
    } finally {
        await recorder.restore();
        await tasks.restore();
    }
}

/**
 * The writer's block is posted after the deadline of the unposted
 * predecessor: the observer rejects it as late and requests the forced
 * timeout. The predecessor's post lands before that forced check runs and
 * moves the deadline past the writer's post. The check must have the block
 * judged again, not force.
 */
export async function assertForcedCheckFollowsMovedDeadline(
    h: MathPeerTestHarness,
    timeConfig: TimeConfig
): Promise<void> {
    const { observer, author, parentAuthor, previous, forkId } =
        await h.scenario.unpostedParentUnsignedByNextWriter({ timeConfig });
    const height = previous.height + 1;
    const wait = timeoutWaitTime(timeConfig, height);
    const restores = await Promise.all(
        h.peers.map(({ index }) => h.rpcStub.suppressTimeoutCheck(index))
    );
    const forcedCheck = "timeoutParticipantAfterPostedBlockRejected";
    const scheduled = await h.rpcStub.recordScheduledTasks(observer.index, {
        suppressPrefix: forcedCheck
    });
    const readBlock = (blockHeight: number) =>
        h
            .control(observer)
            .query.getBlockByHeight(forkId, blockHeight)
            .request();
    await h.control(observer).stub.restoreCalldataPostedEvents().request();

    // signed in time, kept by its author, posted late
    await author.p2pInstance.p2pContractInstance.add(1);
    const writerBlock = (await h
        .control(author)
        .query.getBlockByHeight(forkId, height)
        .request())!;
    await h.event.waitUntilTimestamp(previous.timestamp + wait + 1);
    await h.transition.postBlockCalldataOnChainWait(
        author,
        writerBlock.encodedSignedBlock
    );
    await waitFor(
        async () =>
            (await scheduled.tasks()).some(({ taskName }) =>
                taskName.startsWith(forcedCheck)
            ),
        protocolEventTimeoutMs(timeConfig)
    );
    await scheduled.restore();
    expect(await readBlock(height)).to.equal(null);

    await h.transition.postBlockCalldataOnChainWait(
        parentAuthor,
        previous.encodedSignedBlock
    );
    await waitFor(
        async () =>
            (await readBlock(previous.height))!.onChainTimestamp !== null,
        protocolEventTimeoutMs(timeConfig)
    );

    const recorder = await h.rpcStub.recordDisputeSubmissions(observer.index);
    try {
        await restores[observer.index]();
        // the request the rejection made
        await h.execOnHost(
            observer,
            (sm, args) => {
                sm.participantTimeoutService.scheduleCheck(
                    args.forkId,
                    args.height,
                    args.writer,
                    0,
                    args.forcedCheck,
                    true
                );
                return true;
            },
            { forkId, height, writer: author.address, forcedCheck }
        );
        await waitFor(
            async () =>
                (await readBlock(height)) !== null ||
                (await recorder.submissions()).length > 0,
            protocolEventTimeoutMs(timeConfig)
        );
        expect(await recorder.submissions()).to.deep.equal([]);
        expect((await readBlock(height))?.hash).to.equal(writerBlock.hash);
    } finally {
        await recorder.restore();
    }
}

/** A chain read of the timeout check that fails. */
export type TimeoutCheckRead =
    | "window"
    | "commitment"
    | "recovery"
    | "predecessor";

/** The reads of the failing method the check makes before `read`. */
const PASSED_READS_BEFORE: Record<TimeoutCheckRead, number> = {
    window: 0,
    commitment: 0,
    // the check's own commitment read
    recovery: 1,
    // the predecessor's recovery, the commitment read, the recovery
    predecessor: 3
};

/**
 * The observer's timeout check reads `read`, and that read fails once with
 * `fault`. "window": the dispute window's creation time; peer 0 authors
 * height 0 first and observer 2 times out writer 1. "commitment": the
 * height's calldata commitment at height 0, whose predecessor is the genesis
 * snapshot, so the check's own read is its first chain read of it.
 * "recovery": the calldata recovery's read of that commitment, after the
 * check's own read passed. "predecessor": as "window", the timeout
 * construction's read of the predecessor's commitment, after the check's
 * own reads of it passed. Returns once the read failed and a recheck would
 * have been armed (within its one second delay): the read's failure codes,
 * the uploads, and the timeout checks scheduled after the failure.
 */
async function runTimeoutCheckWithFailingRead(
    h: MathPeerTestHarness,
    read: TimeoutCheckRead,
    fault: "transport" | "revert"
) {
    await h.lifecycle.timeoutSetup(3);
    const observer = h.getPeer(2);
    if (read === "window" || read === "predecessor") {
        await h.transition.advanceState();
        await h.dispute.suppressDisputeInitiation([h.getPeer(0).index]);
    } else {
        // the writer of height 0 stays silent; only the observer disputes
        await h.dispute.suppressDisputeInitiation([
            h.getPeer(0).index,
            h.getPeer(1).index
        ]);
    }
    const tasks = await h.rpcStub.recordScheduledTasks(observer.index);
    const uploads = await h.rpcStub.recordDisputeSubmissions(observer.index, {
        forward: true
    });
    const method =
        read === "window"
            ? "getDisputeWindowCreationTimestamp"
            : "getBlockCallDataCommitment";
    const observed = await h.chainReads.observe(observer.index, method);
    await h.chainReads.failNextChainRead(
        observer.index,
        method,
        fault,
        PASSED_READS_BEFORE[read]
    );
    try {
        await waitFor(
            async () =>
                (await observed.observation()).chain.failures.length > 0,
            h.event.hostExecTimeoutMs()
        );
        const tasksAtFailure = (await tasks.tasks()).length;
        await sleep(3000);
        return {
            checksAfterFailure: (await tasks.tasks())
                .slice(tasksAtFailure)
                .map(({ taskName }) => taskName)
                .filter((taskName) => taskName.includes(" - participant ")),
            submissions: await uploads.submissions(),
            failureCodes: (await observed.observation()).chain.failureCodes
        };
    } finally {
        await observed.restore();
        await uploads.restore();
        await tasks.restore();
    }
}

/**
 * A timeout check whose chain read fails (`runTimeoutCheckWithFailingRead`)
 * uploads nothing and arms no recheck. No answer from any RPC provider is
 * fatal through the runtime's error funnel; a revert is an answer and only
 * fails the check.
 */
export async function assertFailingTimeoutCheckRead(
    h: MathPeerTestHarness,
    read: TimeoutCheckRead,
    fault: "transport" | "revert"
): Promise<void> {
    const r = await runTimeoutCheckWithFailingRead(h, read, fault);
    await TestSession.settleDetached({
        expectedErrorIncludes:
            fault === "transport" ? CHAIN_READ_FAILED_MESSAGE : undefined
    });
    expect(r.failureCodes).to.deep.equal([
        fault === "transport" ? "ECONNREFUSED" : "CALL_EXCEPTION"
    ]);
    expect(r.checksAfterFailure).to.deep.equal([]);
    expect(r.submissions).to.deep.equal([]);
}
