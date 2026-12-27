// @spec-test-coverage-ignore: shared live fork-switch staging for mapped reduction tests
import type { MathPeerTestHarness } from "./MathPeerTestHarness";
import { SyncVerdict } from "@/rpc/network/services/spectate/syncVerdict";
import type { ForkId } from "@/types/types";
import type { RaceConditionErrorName } from "@/utils/evmErrorHandler";
import { postSnapshotFrom } from "@test/fixtures/ProofOwnerStaging";
import type { DisputeSubmissionRecording } from "@test/harness/actions/rpcStubActions";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";

export async function assertLiveForkSwitch(
    h: MathPeerTestHarness,
    at: "disputes" | "compute" | "admission",
    resumeWith?: "undefined",
    postOnChain = false
): Promise<void> {
    const { sourceForkId } = await h.scenario.stageReducibleDisputedFork();
    const target = h.getPeer(0);
    const targetHold = await h.rpcStub.holdReductionAttempt(0, at, resumeWith);
    let responderHold: { release(): Promise<void> } | undefined;
    let secondCaller: Promise<unknown> | undefined;
    try {
        await h.control(target).stub.startTryReduce(sourceForkId).request();
        await waitFor(async () => (await targetHold.entered()) === 1);
        if (postOnChain) {
            secondCaller = h.execOnHost(
                target,
                async (sm, args) =>
                    (await sm.reductionManager.tryReduce(args.forkId)) ?? null,
                { forkId: sourceForkId }
            );
            await waitFor(
                async () =>
                    (await h
                        .control(target)
                        .stub.getReductionAttemptsInFlight()
                        .request()) === 2
            );
        }
        if (postOnChain) {
            await h
                .control(target)
                .stub.stubRecordForkLeave(sourceForkId)
                .request();
            await h.execOnHost(
                target,
                (sm, args) => {
                    sm.reductionManager.schedule(
                        args.forkId,
                        Math.floor(Date.now() / 1000) + args.delaySeconds
                    );
                },
                {
                    forkId: sourceForkId,
                    delaySeconds: h.event.protocolEventTimeoutMs() / 1000
                }
            );
        }
        const synced = await syncTargetToUnpostedReduction(
            h,
            0,
            2,
            sourceForkId
        );
        responderHold = synced.responderHold;
        if (secondCaller) expect(await secondCaller).to.equal(null);
        if (postOnChain) {
            const observation = await h
                .control(target)
                .stub.getForkLeaveObservation()
                .request();
            expect(observation.scheduled).to.equal(1);
            expect(observation.cancelled).to.equal(1);
            await h.control(target).stub.restoreForkLeave().request();
        }
        const before = await h.execOnHost(target, async (sm) => ({
            outboundCount: sm.storage.outboundMessages["blockMap"].size,
            disposed: sm.isDisposed
        }));
        const head = await h.control(target).query.getOutboundHead().request();
        const scheduled = await h
            .control(target)
            .stub.getHeldScheduledTaskCount("reduction-")
            .request();
        if (at !== "admission") {
            expect(
                (await h.control(target).stub.getTryReduceOutcome().request())
                    ?.settled === true
            ).to.equal(true);
        }
        await targetHold.release();
        await waitFor(
            async () =>
                (await h
                    .control(target)
                    .stub.getReductionAttemptsInFlight()
                    .request()) === 0
        );
        await waitFor(
            async () =>
                (await h.control(target).stub.getTryReduceOutcome().request())
                    ?.settled === true
        );
        expect(
            await h.control(target).stub.getTryReduceOutcome().request()
        ).to.deep.equal({
            settled: true,
            result: null,
            rejected: null
        });
        expect(
            await h.execOnHost(target, async (sm) => ({
                outboundCount: sm.storage.outboundMessages["blockMap"].size,
                disposed: sm.isDisposed
            }))
        ).to.deep.equal(before);
        expect(before.disposed).to.equal(false);
        expect(
            await h.execOnHost(
                target,
                (sm, args) => sm.reductionManager.hasOperation(args.forkId),
                { forkId: sourceForkId }
            )
        ).to.equal(false);
        expect(
            await h.control(target).query.getOutboundHead().request()
        ).to.deep.equal(head);
        expect(
            await h
                .control(target)
                .stub.getHeldScheduledTaskCount("reduction-")
                .request()
        ).to.equal(scheduled);
        expect(
            (await h.channelManager.getStateSnapshot(h.channelId)).forkId
        ).to.equal(sourceForkId);
        const responderResult = await h.execOnHost(
            h.getPeer(2),
            async (sm, args) => {
                sm.reductionManager.settleForkLeft(args.forkId);
                return (await sm.reductionManager.tryReduce(args.forkId))
                    ?.reducedForkId;
            },
            { forkId: sourceForkId }
        );
        expect(responderResult).to.equal(synced.reducedForkId);
        if (postOnChain) {
            await responderHold.release();
            await waitFor(
                async () =>
                    (await h.channelManager.getStateSnapshot(h.channelId))
                        .forkId === synced.reducedForkId
            );
            const handled = await h.execOnHost(
                target,
                async (sm, args) => {
                    const logs = (
                        await sm.stateChannelManagerContract.queryFilter(
                            sm.stateChannelManagerContract.filters.DisputeReducedResultCommitted(
                                sm.channelId
                            )
                        )
                    ).filter((log) => log.args.forkId === args.forkId);
                    if (!logs.length)
                        throw new Error("Missing reduced-result event");
                    for (const log of logs)
                        await sm.eventSyncService.scheduleLog(log);
                    const genesis = sm.stateProof.getGenesis(sm.forkId)!;
                    const encodedState = sm.stateProof.getFullState(
                        genesis.stateMachineStateHash
                    )!;
                    const installed =
                        await sm.reductionManager.completeWithGenesis(
                            args.forkId,
                            sm.forkId,
                            {
                                genesisSnapshot: genesis.toStruct(),
                                encodedState
                            }
                        );
                    return {
                        installed,
                        hasOperation: sm.reductionManager.hasOperation(
                            args.forkId
                        ),
                        oldResult:
                            (await sm.reductionManager.tryReduce(
                                args.forkId
                            )) ?? null,
                        eventBlock: logs.at(-1)!.blockNumber
                    };
                },
                { forkId: sourceForkId }
            );
            expect(handled.hasOperation).to.equal(false);
            expect(handled.installed).to.equal(false);
            expect(handled.oldResult).to.equal(null);
            // The watermark also waits for other logs in this and earlier blocks.
            await waitFor(
                async () =>
                    (await h.execOnHost(target, (sm) =>
                        sm.storage.eventSync.getLatestProcessedBlock(
                            sm.channelId
                        )
                    ))! >= handled.eventBlock,
                h.event.protocolEventTimeoutMs()
            );
        }
    } finally {
        await h.control(target).stub.restoreForkLeave().request();
        await targetHold.release();
        await responderHold?.release();
    }
}

/**
 * The reduction attempt of the peer the reduction removes is held at `at`,
 * and its chain events are held: the successor's snapshot event is not
 * under test. The other peers reduce the fork, the chain adopts the
 * successor and a snapshot post on it clears the windows. Released, the
 * held attempt finds no window: its completion settles with nothing
 * installed, no retry is scheduled, no dispute is sent and the runtime keeps
 * running on the fork.
 */
export async function assertWindowClearedDuringAttempt(
    h: MathPeerTestHarness,
    at: "attempt" | "disputes"
): Promise<void> {
    const { sourceForkId, maliciousPeerIndex } =
        await h.scenario.stageReducibleDisputedFork();
    const target = h.getPeer(maliciousPeerIndex);
    const others = h.peers
        .map((peer) => peer.index)
        .filter((index) => index !== target.index);
    const { stub } = h.control(target);
    await h.rpcStub.holdContractLogs(target.index);
    // cut off from the successor, it would time out the fork's next writer
    await h.rpcStub.suppressTimeoutCheck(target.index);
    const uploads = await h.rpcStub.recordDisputeSubmissions(target.index);
    const hold = await h.rpcStub.holdReductionAttempt(target.index, at);
    try {
        await stub.startTryReduce(sourceForkId).request();
        await waitFor(async () => (await hold.entered()) === 1);
        await h
            .control(h.getPeer(others[0]))
            .stub.startTryReduce(sourceForkId)
            .request();
        await h.assert.sync.forkChangedWait({
            originalForkId: sourceForkId,
            honestPeerIndices: others
        });
        await waitFor(
            async () =>
                (await h.channelManager.getStateSnapshot(h.channelId))
                    .forkId !== sourceForkId,
            h.event.protocolEventTimeoutMs()
        );
        await h.transition.advanceState({
            waitForPeers: others,
            waitForFinalization: true
        });
        expect(await postSnapshotFrom(h, others[0])).to.equal("posted");
        expect(
            (
                await h.channelManager.getDisputeWindows(h.channelId, [
                    sourceForkId
                ])
            )[0].evidence.creationTimestamp,
            "premise - the chain cleared the window"
        ).to.equal(0n);
        expect(await stub.getTryReduceOutcome().request()).to.deep.equal({
            settled: false,
            result: null,
            rejected: null
        });
        const scheduled = await stub
            .getHeldScheduledTaskCount("reduction-")
            .request();
        await hold.release();
        await waitFor(
            async () =>
                (await stub.getTryReduceOutcome().request())?.settled === true
        );
        expect(await stub.getTryReduceOutcome().request()).to.deep.equal({
            settled: true,
            result: null,
            rejected: null
        });
        expect(
            await h.execOnHost(
                target,
                (sm, args) => ({
                    forkId: sm.forkId,
                    hasOperation: sm.reductionManager.hasOperation(args.forkId),
                    disposed: sm.isDisposed
                }),
                { forkId: sourceForkId }
            )
        ).to.deep.equal({
            forkId: sourceForkId,
            hasOperation: false,
            disposed: false
        });
        expect(
            await stub.getHeldScheduledTaskCount("reduction-").request()
        ).to.equal(scheduled);
        expect(await uploads.submissions()).to.deep.equal([]);
        expect(h.event.getEventCallCount(target.index, "onAbort")).to.equal(0);
    } finally {
        await hold.release();
    }
}

/**
 * Peer 0's upload is parked at its send while a sync installs the successor
 * fork; then the chain refuses it with `customError`, whose recovery reads
 * the chain on the active fork. The fork was left: the attempt ends quietly
 * with no recovery read and no retry.
 */
export async function assertRefusalAfterLiveForkSwitch(
    h: MathPeerTestHarness,
    refusal: {
        customError: RaceConditionErrorName;
        customErrorArgs?: string[];
    } = { customError: "RaceConditionDisputeWindowNotOpen" }
): Promise<void> {
    // peers exist once staging starts them
    const target = () => h.getPeer(0);
    let recording: DisputeSubmissionRecording | undefined;
    let attempt: Promise<{ marker: boolean; disposed: boolean }> | undefined;
    let reduced: { release(): Promise<void> } | undefined;
    try {
        // The upload must reach its send while the evidence period is open:
        // after it, a window holding evidence makes `dispute` a no-op.
        const { sourceForkId } = await h.scenario.stageReducibleDisputedFork({
            disputingPeerIndices: [2, 3],
            timeConfig: { evidenceTime: 6 },
            beforeDispute: async () => {
                await h.dispute.suppressDisputeInitiation([target().index]);
            },
            afterDispute: async () => {
                await h
                    .control(target())
                    .stub.restoreDisputeInitiation()
                    .request();
                recording = await h.rpcStub.recordDisputeSubmissions(
                    target().index,
                    {
                        hold: true,
                        failWith: { ...refusal, at: "send" }
                    }
                );
                await h
                    .control(target())
                    .stub.recordSlashRecoveries()
                    .request();
                attempt = h.execOnHost(
                    target(),
                    async (sm, args) => {
                        await sm.disputeManager.dispute(args.forkId);
                        return {
                            marker: sm.storage.disputes.didIDispute(
                                args.forkId
                            ),
                            disposed: sm.isDisposed
                        };
                    },
                    { forkId: h.activeForkId! }
                );
                await recording.waitUntilHeld();
            }
        });
        const synced = await syncTargetToUnpostedReduction(
            h,
            target().index,
            2,
            sourceForkId
        );
        reduced = synced.responderHold;
        const forkId = synced.reducedForkId;
        await recording!.release();
        expect({
            ...(await attempt!),
            recoveries: await h
                .control(target())
                .stub.getSlashRecoveryCount()
                .request()
        }).to.deep.equal({
            recoveries: 0,
            marker: false,
            disposed: false
        });
        expect(await recording!.submissions()).to.have.length(1);
        expect(await h.control(target()).query.getForkId().request()).to.equal(
            forkId
        );
        expect(
            await h
                .control(target())
                .query.isBlacklisted(h.getPeer(2).address)
                .request()
        ).to.equal(false);
    } finally {
        if (recording) {
            await recording.release();
            await recording.restore();
            await h.control(target()).stub.restoreSlashRecoveries().request();
        }
        await reduced?.release();
    }
}

export async function syncTargetToUnpostedReduction(
    h: MathPeerTestHarness,
    targetIndex: number,
    responderIndex: number,
    sourceForkId: ForkId
) {
    const target = h.getPeer(targetIndex);
    const responder = h.getPeer(responderIndex);
    const responderHold = await h.rpcStub.holdReductionAttempt(
        responderIndex,
        "submit"
    );
    try {
        await h.control(responder).stub.startTryReduce(sourceForkId).request();
        await waitFor(async () => (await responderHold.entered()) === 1);
        const reducedForkId = await h
            .control(responder)
            .query.getForkId()
            .request();
        expect(reducedForkId).to.not.equal(sourceForkId);
        expect(
            (await h.channelManager.getStateSnapshot(h.channelId)).forkId
        ).to.equal(sourceForkId);
        expect(
            await h.execOnHost(
                target,
                async (sm, args) =>
                    (
                        await sm.p2pManager.localRpc.spectateService.requestSync(
                            args.address,
                            sm.channelId,
                            args.forkId
                        )
                    ).verdict,
                { address: responder.address, forkId: reducedForkId }
            )
        ).to.equal(SyncVerdict.Verified);
        expect(await h.control(target).query.getForkId().request()).to.equal(
            reducedForkId
        );
        expect(
            await h
                .control(target)
                .query.isBlacklisted(responder.address)
                .request()
        ).to.equal(false);
        return { reducedForkId, responderHold };
    } catch (error) {
        await responderHold.release();
        throw error;
    }
}

export async function assertDirectCompletionLosesForkInMutex(
    h: MathPeerTestHarness
): Promise<void> {
    const { sourceForkId } = await h.scenario.stageReducibleDisputedFork();
    const target = h.getPeer(2);
    const source = h.getPeer(0);
    const sourceHold = await h.rpcStub.holdReductionAttempt(
        source.index,
        "submit"
    );
    const mutex = await h.rpcStub.holdStateMutex(target.index);
    try {
        await waitFor(async () => (await mutex.entered()) === 1);
        await h.control(source).stub.startTryReduce(sourceForkId).request();
        await waitFor(async () => (await sourceHold.entered()) === 1);
        const reducedForkId = await h
            .control(source)
            .query.getForkId()
            .request();
        await h
            .control(target)
            .stub.startCompleteWithGenesis(reducedForkId)
            .request();
        await waitFor(
            async () =>
                (await h
                    .control(target)
                    .stub.getStateMutexWaiterCount()
                    .request()) >= 1
        );
        // Use the real successor coordinate without calling the normal fork-left
        // settlement; the completion's in-mutex guard must settle it itself.
        await h.execOnHost(
            target,
            (sm, args) => {
                sm.forkId = args.reducedForkId;
                return true;
            },
            { reducedForkId }
        );
        await mutex.release();
        await waitFor(
            async () =>
                (
                    await h
                        .control(target)
                        .stub.getCompleteWithGenesisOutcome()
                        .request()
                )?.settled === true
        );
        expect(
            await h
                .control(target)
                .stub.getCompleteWithGenesisOutcome()
                .request()
        ).to.deep.equal({ settled: true, result: "false", rejected: null });
        expect(
            await h.execOnHost(
                target,
                (sm, args) => sm.reductionManager.hasOperation(args.forkId),
                { forkId: sourceForkId }
            )
        ).to.equal(false);
    } finally {
        await mutex.release();
        // Restore the teleported coordinate before the real snapshot event can
        // arrive from the source's held submission.
        await h.execOnHost(
            target,
            (sm, args) => {
                sm.forkId = args.sourceForkId;
                return true;
            },
            { sourceForkId }
        );
        await sourceHold.release();
    }
}
