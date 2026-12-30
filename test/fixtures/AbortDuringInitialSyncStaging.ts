// @spec-test-coverage-ignore: shared initial-sync staging exercised by mapped P2PManager declarations

import { clientRootFor } from "./RuntimeRootObservation";
import { isRootDisposedError } from "@/rpc/internal/RemoteRoot";
import type { P2pRuntimeHostRoot } from "@/rpc/internal/roots/P2pRuntimeHostRoot";
import { Status } from "@/types";
import { sleep } from "@/utils";
import type { HarnessControlRpcShape } from "@test/fixtures/customRpc/harnessControl/HarnessControlRpc";
import {
    INITIAL_SYNC_CONNECTION_TASK,
    INITIAL_SYNC_DEADLINE_TASK,
    type ParticipantCheckAnswer
} from "@test/fixtures/customRpc/harnessControl/services/stub/StubService";
import type { PeerTestHarness } from "@test/fixtures/PeerTestHarness";

import type { HeldScheduledTasks } from "@test/harness/actions/rpcStubActions";
import { slotAccountIndex } from "@test/harness/core/slotAccounts";
import type { TestPeer } from "@test/harness/core/types";
import { rejectionOf } from "@test/utils/rejectionOf";
import { waitFor } from "@test/utils/waitFor";
import type { MathStateMachine } from "@typechain-types";
import { expect } from "chai";

/** Keep the participants authoring through a fresh observer's spawn and test body. */
export async function withFreshInitialSyncObserver<
    THost extends P2pRuntimeHostRoot<HarnessControlRpcShape>
>(
    h: PeerTestHarness<THost, MathStateMachine>,
    run: (observer: TestPeer<THost, MathStateMachine>) => Promise<void>
): Promise<void> {
    await h.lifecycle.openChannelForParticipants([0, 1]);
    await h.network.joinSelectedKey([0, 1], String(h.channelId));
    // A slow spawn must not leave the first writer idle long enough to
    // open a timeout dispute before the observer begins its initial sync.
    let finished = false;
    const keepAlive = h.transition.keepAuthoringUntil({
        until: () => finished,
        waitForPeers: [0, 1],
        maximumBlocks: 40,
        txFn: (contract) => contract.add(1)
    });
    void keepAlive.catch(() => undefined);
    try {
        const observerIndex = h.peers.length;
        await h.createPeer(
            observerIndex,
            h.signerFor(slotAccountIndex(observerIndex))
        );
        await run(h.getPeer(observerIndex));
    } finally {
        finished = true;
        await keepAlive;
    }
}

/**
 * A two-participant channel whose participants are in no discovery yet, and
 * an observer of it: whoever joins the channel's key next is its first peer.
 * No peer times a participant out. The observer's connection and initial-sync
 * deadlines are held and recorded with their delays; an abort's disposal is
 * held until `run` ends.
 */
export async function withPeerlessInitialSyncObserver<
    THost extends P2pRuntimeHostRoot<HarnessControlRpcShape>
>(
    h: PeerTestHarness<THost, MathStateMachine>,
    run: (staged: {
        observer: TestPeer<THost, MathStateMachine>;
        /** connects `peerIndex` to the observer and waits for the handshake */
        connectPeer: (peerIndex: number) => Promise<void>;
        connectionDeadline: HeldScheduledTasks;
        connectionDelaysMs: () => Promise<number[]>;
        deadline: HeldScheduledTasks;
        deadlineDelaysMs: () => Promise<number[]>;
    }) => Promise<void>
): Promise<void> {
    await h.lifecycle.openChannelForParticipants([0, 1]);
    for (const index of [0, 1]) await h.rpcStub.suppressTimeoutCheck(index);
    const index = h.peers.length;
    await h.createPeer(index, h.signerFor(slotAccountIndex(index)));
    const observer = h.getPeer(index);
    const deadline = await h.rpcStub.holdScheduledTasks(
        index,
        INITIAL_SYNC_DEADLINE_TASK
    );
    const connectionDeadline = await h.rpcStub.holdScheduledTasks(
        index,
        INITIAL_SYNC_CONNECTION_TASK
    );
    const schedules = await h.rpcStub.recordScheduledTasks(index);
    const delaysMs = async (name: string) =>
        (await schedules.tasks())
            .filter(({ taskName }) => taskName === name)
            .map(({ delayMs }) => delayMs);
    const releaseDisposal = await h.rpcStub.holdRuntimeDisposal(index);
    try {
        await run({
            observer,
            connectPeer: async (peerIndex) => {
                await h.network.joinSelectedKey(
                    [peerIndex],
                    String(h.channelId)
                );
                await waitFor(
                    () =>
                        h
                            .control(observer)
                            .query.isConnectedTo(h.getPeer(peerIndex).address)
                            .request(),
                    h.event.protocolEventTimeoutMs()
                );
            },
            connectionDeadline,
            connectionDelaysMs: () => delaysMs(INITIAL_SYNC_CONNECTION_TASK),
            deadline,
            deadlineDelaysMs: () => delaysMs(INITIAL_SYNC_DEADLINE_TASK)
        });
    } finally {
        await releaseDisposal();
    }
}

/** The observer's next ask of a participant that gave no verdict. */
export const INITIAL_SYNC_RETRY_TASK = "InitialSync - ask a participant again";

/**
 * Hold the observer's participant checks and its initial-sync deadline,
 * start its connect and wait until the first check and the deadline are
 * held. `run` gets the connect, a run of the deadline, the count of checks
 * that started and a release of every held check (later checks are not held
 * any more). Checks still held when `run` ends are released with "chain".
 */
export async function withHeldParticipantCheck<
    THost extends P2pRuntimeHostRoot<HarnessControlRpcShape>
>(
    h: PeerTestHarness<THost, MathStateMachine>,
    observer: TestPeer<THost, MathStateMachine>,
    run: (staged: {
        connect: Promise<boolean>;
        elapseDeadline: () => Promise<void>;
        checkCount: () => Promise<number>;
        releaseChecks: (answer: ParticipantCheckAnswer) => Promise<number>;
    }) => Promise<void>
): Promise<void> {
    const { stub } = h.control(observer);
    // an abort's disposal is held: the observer is still read after it
    const releaseDisposal = await h.rpcStub.holdRuntimeDisposal(observer.index);
    await stub.holdParticipantCheck().request();
    const deadline = await h.rpcStub.holdScheduledTasks(
        observer.index,
        INITIAL_SYNC_DEADLINE_TASK
    );
    const checkCount = () => stub.getHeldParticipantCheckCount().request();
    let isReleased = false;
    let isDeadlineRun = false;
    try {
        const connect = observer.p2pInstance.p2pSigner.connectToChannel(
            h.channelId
        );
        await waitFor(
            async () =>
                (await checkCount()) === 1 &&
                (await deadline.heldCount()) === 1,
            h.event.protocolEventTimeoutMs()
        );
        await run({
            connect,
            elapseDeadline: async () => {
                isDeadlineRun = true;
                expect(await deadline.runHeld()).to.deep.equal({
                    ran: 1,
                    errors: []
                });
            },
            checkCount,
            releaseChecks: async (answer) => {
                isReleased = true;
                return await stub.releaseParticipantCheck(answer).request();
            }
        });
    } finally {
        if (!isDeadlineRun) await deadline.release(false);
        if (!isReleased) await stub.releaseParticipantCheck("chain").request();
        await releaseDisposal();
    }
}

/**
 * Start the observer's connect, run its initial-sync deadline while its sync
 * is held, then release the sync. The observer must not abort before the
 * release. Returns how the initial sync ended; an abort's disposal is held
 * until that is read.
 */
export async function passInitialSyncDeadline<
    THost extends P2pRuntimeHostRoot<HarnessControlRpcShape>
>(
    h: PeerTestHarness<THost, MathStateMachine>,
    observer: TestPeer<THost, MathStateMachine>,
    sync: {
        isSyncHeld: () => Promise<boolean>;
        releaseSync: () => Promise<unknown>;
    }
) {
    const isAborted = () => observer.eventSpies.onAbort?.called ?? false;
    const releaseDisposal = await h.rpcStub.holdRuntimeDisposal(observer.index);
    await h.rpcStub.recordSpectateSync(observer.index, { forward: true });
    const deadline = await h.rpcStub.holdScheduledTasks(
        observer.index,
        INITIAL_SYNC_DEADLINE_TASK
    );
    let connect: Promise<boolean>;
    let ended: { status: Status; isAborted: boolean; syncCount: number };
    try {
        connect = observer.p2pInstance.p2pSigner.connectToChannel(h.channelId);
        await waitFor(sync.isSyncHeld, h.event.protocolEventTimeoutMs());
        expect(await deadline.runHeld()).to.deep.equal({ ran: 1, errors: [] });
        expect(isAborted(), "the running sync ends first").to.equal(false);
        await sync.releaseSync();
        const { query } = h.control(observer);
        await waitFor(
            async () =>
                isAborted() ||
                (await query.getStatus().request()) !== Status.OPENED,
            h.event.protocolEventTimeoutMs()
        );
        ended = {
            status: await query.getStatus().request(),
            isAborted: isAborted(),
            syncCount: await h.rpcStub.spectateSyncCallCount(observer.index)
        };
    } finally {
        await sync.releaseSync();
        await releaseDisposal();
    }
    return { connected: await connect, ...ended };
}

/**
 * Open a two-participant channel, spawn an observer, start its connect and
 * abort (or dispose) the runtime as soon as the status is OPENED. `stage`
 * runs on the observer before the connect and decides which phase the end
 * lands in. The connect must reject with RootDisposedError within
 * `settledWithinMs`, the connect frozen at the cut must not hold the
 * disposal, and the host root must close afterwards.
 */
export async function assertObserverConnectRejectsOnEnd<
    THost extends P2pRuntimeHostRoot<HarnessControlRpcShape>
>(
    h: PeerTestHarness<THost, MathStateMachine>,
    options: {
        settledWithinMs: number;
        end?: "abort" | "dispose";
        stage?: (observer: TestPeer<THost, MathStateMachine>) => Promise<void>;
    }
): Promise<void> {
    await h.lifecycle.openChannelForParticipants([0, 1]);
    await h.network.joinSelectedKey([0, 1], String(h.channelId));
    const observerIndex = h.peers.length;
    await h.createPeer(
        observerIndex,
        h.signerFor(slotAccountIndex(observerIndex))
    );
    const observer = h.getPeer(observerIndex);
    const host = clientRootFor(observer.p2pInstance).p2pRuntimeHostRemoteRoot!;
    await options.stage?.(observer);
    const startedAt = Date.now();
    const connect = observer.p2pInstance.p2pSigner.connectToChannel(
        h.channelId
    );
    await h.event.waitUntilPeerStatus(observerIndex, Status.OPENED);
    // observed before the end: a dispose rejects the connect while it runs
    const rejection = rejectionOf(connect);
    if (options.end === "dispose") await observer.p2pInstance.dispose();
    else await h.control(observer).stub.abortDetached().request();
    const error = await rejection;
    expect(isRootDisposedError(error), String(error)).to.equal(true);
    expect(Date.now() - startedAt).to.be.lessThan(options.settledWithinMs);
    await waitFor(() => host.isClosed, h.event.protocolEventTimeoutMs());
}

/**
 * Open a two-participant channel, hold the participants' sync responses so
 * the observer's real initial sync request is in flight, abort the observer,
 * then release the held response as a success or a failure. The cut fails
 * the in-flight sync request, so the connect answers `false`, and the late
 * result changes nothing.
 */
export async function assertLateSyncResultAfterAbortChangesNothing<
    THost extends P2pRuntimeHostRoot<HarnessControlRpcShape>
>(
    h: PeerTestHarness<THost, MathStateMachine>,
    lateResult: "success" | "failure"
): Promise<void> {
    await withFreshInitialSyncObserver(h, async (observer) => {
        const observerIndex = observer.index;
        const root = clientRootFor(observer.p2pInstance);
        const host = root.p2pRuntimeHostRemoteRoot!;
        const releases = await Promise.all(
            [0, 1].map((index) =>
                h.rpcStub.holdSpectateResponses(index, lateResult === "failure")
            )
        );
        try {
            const connect = observer.p2pInstance.p2pSigner.connectToChannel(
                h.channelId
            );
            await h.event.waitUntilPeerStatus(observerIndex, Status.OPENED);
            // The observer's sync request has reached a participant and waits
            // on the held response.
            await waitFor(async () => {
                const counts = await Promise.all(
                    [0, 1].map((index) =>
                        h
                            .control(h.getPeer(index))
                            .stub.getHeldSpectateResponseCount()
                            .request()
                    )
                );
                return counts.some((count) => count >= 1);
            });
            await h.control(observer).stub.abortDetached().request();
            // the cut fails the in-flight sync request: the sync-failure
            // path answers false before the port closes
            expect(await connect).to.equal(false);
            await waitFor(() => host.isClosed);
            const syncedAtAbort = h.event.getEventCallCount(
                observerIndex,
                "onSetState"
            );

            // The late result lands on a settled, disposed observer.
            await Promise.all(releases.map((release) => release()));
            await sleep(500);
            expect(host.isClosed).to.equal(true);
            expect(root.connections.size).to.equal(0);
            expect(
                h.event.getEventCallCount(observerIndex, "onSetState")
            ).to.equal(syncedAtAbort);
            await expect(h.control(observer).query.getStatus().request()).to.be
                .rejected;
        } finally {
            await Promise.all(releases.map((release) => release()));
        }
    });
}
