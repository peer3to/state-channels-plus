// @spec-test-coverage-ignore: shared abort assertions exercised by StateManagerAbort and P2PManager tests
import {
    clientRootFor,
    inlineHostFor,
    runtimeIsClosed
} from "./RuntimeRootObservation";
import Clock from "@/Clock";
import MultiRpcProvider, {
    CLOSE_ANSWER_TIMEOUT_MS
} from "@/evm/p2pRuntime/rpcNodes/MultiRpcProvider";
import { Status } from "@/types";
import { sleep } from "@/utils";
import { config } from "@/utils/config";
import { crashLogUploadOverrides } from "@test/fixtures/logging/crashLogConfig";
import {
    decodeUpload,
    type LogReceiver,
    type ReceivedUpload,
    startLogReceiver
} from "@test/fixtures/logging/LogUploader.fixture";
import type { MathPeerTestHarness } from "@test/fixtures/MathPeerTestHarness";
import { RootCreationControl } from "@test/fixtures/runtimeRpc/RootCreationControl";
import { recordUnhandledRejections } from "@test/fixtures/UnhandledRejectionRecorder";
import { type HarnessOptions, MathTestSession } from "@test/harness";
import { slotAccountIndex } from "@test/harness/core/slotAccounts";
import { deferred } from "@test/utils/deferred";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { ethers, type WebSocketProvider } from "ethers";

/** Longer than the first reconnect delay of a node that still reconnects. */
const RECONNECT_ABSENCE_WINDOW_MS = 1_000;

/** A probe task's delay: the cancellation oracle, not a protocol timeout. */
const PROBE_TIMER_MS = 1_000;

/** The abort's log-flush bound in the bounded-flush case: short, so the case is quick. */
const ABORT_FLUSH_MS = 3_000;

/** Longer than the rest of a worker host's disposal; time is the input. */
const HOST_UPLOAD_HOLD_MS = 2_000;

/** The line an aborting runtime logs before it flushes. */
const ABORT_LINE = "Aborting channel participation";

/** The chain-spending report the disposal logs before the provider closes. */
const GAS_USAGE_LINE = "gas usage";

/** Starts four peers whose realms upload their logs to the receiver; peer 0 is the one to abort. */
async function startPeersUploadingTo(
    receiver: LogReceiver,
    configOverrides: HarnessOptions["configOverrides"]
): Promise<void> {
    await MathTestSession.getHarness().lifecycle.start(4, 0, {
        configOverrides: {
            ...crashLogUploadOverrides(receiver.url),
            ...configOverrides
        }
    });
}

/** Aborts peer 0 and waits until its client root closes; returns the time from the abort to the close. */
async function abortFirstPeerUntilClosed(): Promise<number> {
    const harness = MathTestSession.getHarness();
    const peer = harness.getPeer(0);
    const client = clientRootFor(peer.p2pInstance);
    const closed = new Promise<void>((resolve) => client.onClosed(resolve));
    await harness.control(peer).stub.abortDetached(true).request();
    await harness.event.waitForPeers("onAbort", [0], 1);
    const abortedAtMs = Date.now();
    await closed;
    return Date.now() - abortedAtMs;
}

function hasAbortLine(request: ReceivedUpload): boolean {
    return decodeUpload(request).some((entry) => entry.message === ABORT_LINE);
}

/** Every peer uploads to the same receiver, so a VM upload counts only from the aborting peer. */
function isVmUploadOf(request: ReceivedUpload, peerAddress: string): boolean {
    return request.threadName === "vm" && request.peerAddress === peerAddress;
}

/**
 * An aborting runtime uploads its realms' logs (its VM worker's included)
 * before disposal ends them, and an upload that never answers holds the
 * disposal no longer than the bound.
 */
export async function assertAbortUploadsLogsWithinBound(): Promise<void> {
    const held = deferred();
    // VM uploads answer, so the VM worker's own disposal drain ends at once:
    // only the abort flush can hold the close until the bound.
    const receiver = await startLogReceiver({
        respond: async (received) => {
            if (received.threadName !== "vm") await held.promise;
            return 200;
        }
    });
    try {
        await startPeersUploadingTo(receiver, {
            VM_DEDICATED_THREAD: true,
            CRASH_LOG_FLUSH_MS: ABORT_FLUSH_MS
        });
        const peer = MathTestSession.getHarness().getPeer(0);

        const elapsedMs = await abortFirstPeerUntilClosed();

        expect(receiver.requests.some(hasAbortLine)).to.equal(true);
        // The VM worker's logs too: the flush reached the thread disposal ends.
        expect(
            receiver.requests.some((request) =>
                isVmUploadOf(request, peer.address)
            )
        ).to.equal(true);
        // The uploads never answer: disposal waited for the bound, and no longer. The lower limit is
        // loose since the abort time follows the onAbort event round trip.
        expect(elapsedMs).to.be.at.least(ABORT_FLUSH_MS / 2);
        // The main realm stops waiting at the deadline, so the close does not wait past it.
        expect(elapsedMs).to.be.below(ABORT_FLUSH_MS + 3_000);
        await peer.p2pInstance.dispose();
    } finally {
        held.resolve();
        await receiver.close();
    }
}

// far above a dispose without a flush, far below the abort flush bound
const DISPOSE_FLUSH_MS = 4_000;

/**
 * A plain dispose flushes its logs before the port closes, but an upload that
 * never answers holds it only for DISPOSE_LOG_FLUSH_MS, not the abort's bound.
 */
export async function assertDisposeFlushWithinDisposeBound(): Promise<void> {
    const held = deferred();
    const receiver = await startLogReceiver({
        respond: async () => {
            await held.promise;
            return 200;
        }
    });
    try {
        await startPeersUploadingTo(receiver, {
            CRASH_LOG_FLUSH_MS: 30_000,
            DISPOSE_LOG_FLUSH_MS: DISPOSE_FLUSH_MS
        });
        const peer = MathTestSession.getHarness().getPeer(0);
        const started = Date.now();
        await peer.p2pInstance.dispose();
        const elapsedMs = Date.now() - started;

        // peer 0 reached the endpoint, which never answers
        expect(
            receiver.requests.some(
                (request) => request.peerAddress === peer.address
            )
        ).to.equal(true);
        // the disposal waited for its flush up to its own bound, not the abort's 30 s
        expect(elapsedMs).to.be.at.least(DISPOSE_FLUSH_MS - 100);
        expect(elapsedMs).to.be.below(DISPOSE_FLUSH_MS + 8_000);
    } finally {
        held.resolve();
        await receiver.close();
    }
}

/**
 * The aborting runtime's VM worker ends while its upload is still held: the
 * thread end cancels that upload, so the worker drains at once and the client
 * closes soon after the bound, without the parent's drain-timeout warning.
 */
export async function assertVmThreadEndCancelsHeldUpload(): Promise<void> {
    const held = deferred();
    let abortingAddress: string | undefined;
    // Only the aborting peer's VM uploads are held; they are still open when its VM worker ends.
    const receiver = await startLogReceiver({
        respond: async (received) => {
            if (abortingAddress && isVmUploadOf(received, abortingAddress))
                await held.promise;
            return 200;
        }
    });
    try {
        await startPeersUploadingTo(receiver, {
            VM_DEDICATED_THREAD: true,
            CRASH_LOG_FLUSH_MS: ABORT_FLUSH_MS
        });
        const peer = MathTestSession.getHarness().getPeer(0);
        abortingAddress = peer.address;

        const elapsedMs = await abortFirstPeerUntilClosed();

        expect(
            receiver.requests.some((request) =>
                isVmUploadOf(request, peer.address)
            )
        ).to.equal(true);
        // The held upload kept the flush to its bound; the lower limit is loose as in the bound case.
        expect(elapsedMs).to.be.at.least(ABORT_FLUSH_MS / 2);
        // Without the cancel the VM worker's loop holds the close until its drain timeout.
        expect(elapsedMs).to.be.below(ABORT_FLUSH_MS + 1_000);
        await peer.p2pInstance.dispose();
    } finally {
        held.resolve();
        await receiver.close();
    }
}

/**
 * A runtime disposed right after an error: the error's upload reaches the VM worker, still in its
 * jitter wait when disposal ends that thread. The ending thread sends it first, so the VM
 * worker's logs reach the receiver.
 */
export async function assertDisposeAfterErrorUploadsVmLogs(): Promise<void> {
    const receiver = await startLogReceiver();
    try {
        await startPeersUploadingTo(receiver, {
            VM_DEDICATED_THREAD: true,
            // Far longer than the disposal: a thread end that cancels the upload loses it.
            CRASH_LOG_UPLOAD_JITTER_MAX_MS: 5_000
        });
        const harness = MathTestSession.getHarness();
        const peer = harness.getPeer(0);
        // Only uploads the error starts count: startup may have sent VM logs already.
        const startupRequests = receiver.requests.length;

        await harness.execOnHost(peer, (sm) => {
            sm.logger.error("hit right before the dispose");
            return true;
        });
        await peer.p2pInstance.dispose();

        await waitFor(() =>
            receiver.requests
                .slice(startupRequests)
                .some((request) => isVmUploadOf(request, peer.address))
        );
    } finally {
        await receiver.close();
    }
}

/**
 * An SDK host in a worker thread aborts while the receiver holds the host's
 * own abort-line upload: the client closes only after that upload is
 * answered, its abort line, the main thread's logs and its VM worker's logs
 * all reach the receiver, and the close does not wait for the bound.
 */
export async function assertWorkerHostAbortUploadsLogs(): Promise<void> {
    let releasedAtMs: number | undefined;
    const receiver = await startLogReceiver({
        respond: async (received) => {
            if (received.threadName === "sdk" && hasAbortLine(received)) {
                await sleep(HOST_UPLOAD_HOLD_MS);
                releasedAtMs = Date.now();
            }
            return 200;
        }
    });
    try {
        await startPeersUploadingTo(receiver, {
            RUN_SDK_IN_THREAD: true,
            VM_DEDICATED_THREAD: true
        });
        const peer = MathTestSession.getHarness().getPeer(0);
        // A main-thread line written just before the abort. The flush uploads it; an
        // error-level gossip upload could also carry it.
        const marker = `worker-host-abort-${Date.now()}`;
        peer.p2pInstance.logger.warn(marker);

        const elapsedMs = await abortFirstPeerUntilClosed();
        const closedAtMs = Date.now();

        // The host worker's own abort line: the client closed only after its upload was answered.
        expect(releasedAtMs).not.to.equal(undefined);
        expect(closedAtMs).to.be.at.least(releasedAtMs!);
        // The flush crossed up to the main thread and down to the VM worker.
        expect(
            receiver.requests.some(
                (request) =>
                    request.threadName === "main" &&
                    decodeUpload(request).some(
                        (entry) => entry.message === marker
                    )
            )
        ).to.equal(true);
        expect(
            receiver.requests.some((request) =>
                isVmUploadOf(request, peer.address)
            )
        ).to.equal(true);
        // Every other upload answered at once, so the close did not wait for the bound.
        expect(elapsedMs).to.be.below(config.CRASH_LOG_FLUSH_MS / 2);
        await peer.p2pInstance.dispose();
    } finally {
        await receiver.close();
    }
}

/**
 * An SDK host in a worker thread aborts with every upload answered at once:
 * the gas report its disposal logs after the abort flush started reaches the
 * receiver before the client closes.
 */
export async function assertWorkerHostAbortUploadsGasReport(): Promise<void> {
    const receiver = await startLogReceiver();
    try {
        await startPeersUploadingTo(receiver, { RUN_SDK_IN_THREAD: true });
        const peer = MathTestSession.getHarness().getPeer(0);

        await abortFirstPeerUntilClosed();

        expect(
            receiver.requests.some(
                (request) =>
                    request.peerAddress === peer.address &&
                    decodeUpload(request).some(
                        (entry) => entry.message === GAS_USAGE_LINE
                    )
            )
        ).to.equal(true);
        await peer.p2pInstance.dispose();
    } finally {
        await receiver.close();
    }
}

export async function assertAbortClosesRuntime(worker: boolean): Promise<void> {
    const harness = MathTestSession.getHarness();
    await harness.lifecycle.start(4, 0, {
        configOverrides: {
            RUN_SDK_IN_THREAD: worker,
            VM_DEDICATED_THREAD: worker
        }
    });
    const peer = harness.getPeer(0);
    const control = harness.control(peer);
    const participants = await control.query.getParticipants().request();
    const client = clientRootFor(peer.p2pInstance);
    const host = client.p2pRuntimeHostRemoteRoot!;
    const localHost = worker ? undefined : inlineHostFor(peer.p2pInstance);
    const localChildren = localHost
        ? [...localHost.connections.values()]
              .map((entry) => entry["localPeerRemoteRoot"]?.["owner"])
              .filter((root) => root !== undefined)
        : [];
    let rootClosures = 0;
    host.onClosed(() => {
        rootClosures++;
    });
    const closed = new Promise<void>((resolve) => client.onClosed(resolve));
    await control.stub.abortDetached(true).request();
    await harness.event.waitForPeers("onAbort", [0], 1);
    await closed;
    await peer.p2pInstance.dispose();
    expect(host.isClosed).to.equal(true);
    expect(rootClosures).to.equal(1);
    expect(peer.eventSpies.onAbort?.callCount).to.equal(1);
    expect(client.children.size).to.equal(0);
    expect(client.connections.size).to.equal(0);
    await expect(control.query.getParticipants().request()).to.be.rejected;
    await expect(control.query.getNextToWrite().request()).to.be.rejected;
    if (localHost) {
        expect(localHost.connections.size).to.equal(0);
        expect(RootCreationControl.roots.has(localHost)).to.equal(false);
        for (const child of localChildren) {
            expect(child.connections.size).to.equal(0);
            expect(RootCreationControl.roots.has(child)).to.equal(false);
        }
        // A queued network close callback can arrive after final host cleanup.
        expect(() =>
            localHost.hostRpc
                .requireManager()
                .stateManager.p2pEventHooks.onDisconnection?.(
                    harness.getPeer(1).address
                )
        ).not.to.throw();
    }
    expect(
        await harness
            .control(harness.getPeer(1))
            .query.getParticipants()
            .request()
    ).to.deep.equal(participants);
    await peer.p2pInstance.dispose();
}

/**
 * An abort cancels the runtime's timers: a task due while the disposal is
 * held after its children never runs, and the runtime is disconnected.
 */
export async function assertAbortCancelsTimeout(): Promise<void> {
    const h = MathTestSession.getHarness();
    await h.lifecycle.start(4, 0);
    const peer = h.getPeer(0);
    const control = h.control(peer);
    // keeps the control RPC reachable past the task's deadline
    const releaseDisposal = await h.rpcStub.holdRuntimeDisposal(
        0,
        "providerRelease"
    );
    try {
        await control.stub.observeRuntimeCallbacks(PROBE_TIMER_MS).request();
        await control.stub.abortDetached().request();
        await h.event.waitForPeers("onAbort", [0], 1);
        await waitFor(
            async () =>
                (await control.stub
                    .getRuntimeDisposalHoldEntered()
                    .request()) === 1,
            h.event.protocolEventTimeoutMs()
        );
        // a second full interval past the deadline, in which an incorrectly
        // retained task could run
        await sleep(2 * PROBE_TIMER_MS);
        expect(await control.query.getStatus().request()).to.equal(
            Status.OPENED
        );
        expect(
            (await control.stub.getRuntimeCallbacks().request()).timer
        ).to.equal(0);
        expect(
            await h.execOnHost(
                peer,
                (sm) => sm.p2pManager.getConnectedPeers().size
            )
        ).to.equal(0);
    } finally {
        await releaseDisposal();
    }
    await waitFor(
        () => runtimeIsClosed(peer.p2pInstance),
        h.event.protocolEventTimeoutMs()
    );
}

/**
 * Inline peers share one realm, so the Clock reads through another
 * runtime's provider: a disposed runtime destroys its own provider after
 * its host work stopped, and its nodes, sockets and listeners end with it.
 * A test of inline mode's shared realm: a worker realm's Clock always reads
 * through the runtime's own provider.
 */
export async function assertProviderShutdownOrder(): Promise<void> {
    const h = MathTestSession.getHarness();
    await h.lifecycle.start(4, 0, {
        configOverrides: {
            RUN_SDK_IN_THREAD: false,
            VM_DEDICATED_THREAD: false
        }
    });
    const peer = h.getPeer(0);
    const provider = inlineProviderOf(h, 0);
    // each node's open socket carries the channel's event subscription
    const sockets = provider.nodes.map((node) => {
        let socket: WebSocketProvider | undefined;
        node.watchSockets((open) => {
            socket = open;
        })();
        if (!socket) throw new Error("Expected every node to be connected");
        return socket;
    });
    const socketListenerCounts = await Promise.all(
        sockets.map((socket) => socket.listenerCount())
    );
    for (const count of socketListenerCounts)
        expect(count).to.be.greaterThan(0);
    await peer.p2pInstance.dispose();
    expect(provider.destroyed).to.equal(true);
    expect(await provider.listenerCount()).to.equal(0);
    expect(provider.nodes.map((node) => node.destroyed)).to.deep.equal(
        provider.nodes.map(() => true)
    );
    expect(sockets.map((socket) => socket.destroyed)).to.deep.equal(
        sockets.map(() => true)
    );
    expect(
        await Promise.all(sockets.map((socket) => socket.listenerCount()))
    ).to.deep.equal(sockets.map(() => 0));
    await peer.p2pInstance.dispose();
}

/** The RPC node provider an inline peer's runtime reads the chain through. */
function inlineProviderOf(
    h: MathPeerTestHarness,
    peerIndex: number
): MultiRpcProvider {
    const provider = inlineHostFor(
        h.getPeer(peerIndex).p2pInstance
    ).hostRpc.requireManager().stateManager.stateChannelManagerContract.runner!
        .provider!;
    if (!(provider instanceof MultiRpcProvider))
        throw new Error("Expected the host RPC node provider");
    return provider;
}

/**
 * A runtime whose provider the Clock does not read through closes it on
 * dispose. A transaction wait's head read, held at the proxy while the
 * disposal is held inside that close, is answered after the disposal goes
 * on: nothing is left unhandled, the disposal completes and the provider
 * and its nodes end destroyed.
 */
export async function assertDisposeClosesProviderAfterHeadRead(): Promise<void> {
    const h = MathTestSession.getHarness();
    const proxied = 2;
    await h.lifecycle.start(3, 0, {
        configOverrides: {
            RUN_SDK_IN_THREAD: false,
            VM_DEDICATED_THREAD: false
        },
        rpcNodeProxiesByPeer: { [proxied]: 1 }
    });
    const [proxy] = h.getRpcNodeProxies(proxied);
    const provider = inlineProviderOf(h, proxied);
    await Clock.init(inlineProviderOf(h, 0));
    expect(Clock.ownsProvider(provider)).to.equal(false);
    // an unused account of this slot, so no peer nonce races it
    const sender = h.signerFor(slotAccountIndex(h.peers.length));
    const selfTransfer = async () =>
        (
            await sender.sendTransaction({
                to: await sender.getAddress(),
                value: 0n
            })
        ).wait();
    const mined = await selfTransfer();
    const response = await provider.getTransaction(mined!.hash);
    if (!response) throw new Error(`No transaction ${mined!.hash}`);
    // never reached: each block's receipt check reads the head again
    void response.wait(1_000_000);
    // the held head read is then the listener's, which ethers leaves unhandled
    await waitFor(async () => (await provider.listenerCount(mined!.hash)) > 0);
    const headReads = proxy.holdReplies("eth_blockNumber");
    await selfTransfer();
    await waitFor(() => headReads.heldReplies() > 0);
    const releaseDisposal = await h.rpcStub.holdRuntimeDisposal(
        proxied,
        "providerRelease"
    );
    const unhandled = recordUnhandledRejections();
    try {
        const disposal = h.getPeer(proxied).p2pInstance.dispose();
        await waitFor(
            async () =>
                (await h
                    .control(h.getPeer(proxied))
                    .stub.getRuntimeDisposalHoldEntered()
                    .request()) === 1,
            h.event.protocolEventTimeoutMs()
        );
        await releaseDisposal();
        headReads.release();
        await disposal;
        expect(await unhandled.settled()).to.deep.equal([]);
    } finally {
        unhandled.stop();
    }
    expect(provider.destroyed).to.equal(true);
    expect(provider.nodes.map((rpcNode) => rpcNode.destroyed)).to.deep.equal(
        provider.nodes.map(() => true)
    );
}

/**
 * A runtime whose provider the Clock does not read through is disposed
 * while its node proxy swallows a read on that provider: the disposal
 * completes at the close bound and the read is rejected as cancelled.
 */
export async function assertDisposeEndsAtProviderCloseBound(): Promise<void> {
    const h = MathTestSession.getHarness();
    const proxied = 2;
    await h.lifecycle.start(3, 0, {
        configOverrides: {
            RUN_SDK_IN_THREAD: false,
            VM_DEDICATED_THREAD: false
        },
        rpcNodeProxiesByPeer: { [proxied]: 1 }
    });
    const [proxy] = h.getRpcNodeProxies(proxied);
    const provider = inlineProviderOf(h, proxied);
    await Clock.init(inlineProviderOf(h, 0));
    // a read the light client always sends to the node, whether it is on or not
    proxy.swallowRequests("eth_getTransactionByHash");
    const read = provider.getTransaction(ethers.ZeroHash).then(
        () => undefined,
        (failure: unknown) => failure
    );
    await waitFor(() =>
        proxy.forwardedMethods.includes("eth_getTransactionByHash")
    );
    const startedAt = Date.now();

    await h.getPeer(proxied).p2pInstance.dispose();

    const disposedAfterMs = Date.now() - startedAt;
    expect(disposedAfterMs).to.be.at.least(CLOSE_ANSWER_TIMEOUT_MS);
    expect(disposedAfterMs).to.be.lessThan(CLOSE_ANSWER_TIMEOUT_MS * 2);
    expect(provider.destroyed).to.equal(true);
    expect(ethers.isError(await read, "UNSUPPORTED_OPERATION")).to.equal(true);
}

/**
 * A runtime whose provider the process-wide Clock reads through is disposed:
 * the provider stays open for the Clock, its nodes never reconnect, and the
 * Clock destroys it once a new provider replaces it. A test of inline
 * mode's shared realm: only there does the Clock outlive the runtime and
 * take another runtime's provider.
 */
export async function assertClockOwnedProviderReleasedOnDispose(): Promise<void> {
    const h = MathTestSession.getHarness();
    const proxied = 2;
    await h.lifecycle.start(3, 0, {
        configOverrides: {
            RUN_SDK_IN_THREAD: false,
            VM_DEDICATED_THREAD: false
        },
        rpcNodeProxiesByPeer: { [proxied]: 1 }
    });
    const [proxy] = h.getRpcNodeProxies(proxied);
    const provider = inlineProviderOf(h, proxied);
    const replacement = inlineProviderOf(h, 0);
    // this runtime's provider is now the one the Clock reads through
    await Clock.init(provider);

    await h.getPeer(proxied).p2pInstance.dispose();

    expect(provider.destroyed).to.equal(false);
    const [node] = provider.nodes;
    const chainIdReads = proxy.forwardedCount("eth_chainId");
    proxy.cut();
    await waitFor(() => !node.isConnected);
    proxy.restore();
    // time is the input: the first reconnect would come within 250 ms
    await sleep(RECONNECT_ABSENCE_WINDOW_MS);
    expect(node.isConnected).to.equal(false);
    expect(proxy.forwardedCount("eth_chainId")).to.equal(chainIdReads);

    await Clock.init(replacement);

    expect(provider.destroyed).to.equal(true);
    expect(provider.nodes.map((rpcNode) => rpcNode.destroyed)).to.deep.equal(
        provider.nodes.map(() => true)
    );
}

/**
 * A worker realm's Clock reads through the runtime's own provider. The
 * disposal, held after its children, has left that provider open for the
 * Clock with no listener on it, and its node does not reconnect. The hold
 * sits after `removeAllListeners`, so reaching it is the listener oracle.
 */
export async function assertWorkerClockProviderReleasedOnDispose(): Promise<void> {
    const h = MathTestSession.getHarness();
    const proxied = 2;
    await h.lifecycle.start(3, 0, { rpcNodeProxiesByPeer: { [proxied]: 1 } });
    const peer = h.getPeer(proxied);
    const [proxy] = h.getRpcNodeProxies(proxied);
    const stub = h.control(peer).stub;
    const releaseDisposal = await h.rpcStub.holdRuntimeDisposal(
        proxied,
        "providerRelease"
    );
    const disposal = peer.p2pInstance.dispose();
    try {
        await waitFor(
            async () =>
                (await stub.getRuntimeDisposalHoldEntered().request()) === 1,
            h.event.protocolEventTimeoutMs()
        );
        expect(
            await h.execOnHost(peer, async (sm, _args, modules) => {
                const provider =
                    sm.stateChannelManagerContract.runner!.provider!;
                return {
                    isClockOwned: modules.Clock.ownsProvider(provider),
                    listeners: await provider.listenerCount()
                };
            })
        ).to.deep.equal({ isClockOwned: true, listeners: 0 });
        const chainIdReads = proxy.forwardedCount("eth_chainId");
        expect(chainIdReads).to.be.greaterThan(0);
        // time is the input: a node that still reconnects would within 250 ms
        proxy.cut();
        await sleep(RECONNECT_ABSENCE_WINDOW_MS);
        proxy.restore();
        await sleep(RECONNECT_ABSENCE_WINDOW_MS);
        expect(proxy.forwardedCount("eth_chainId")).to.equal(chainIdReads);
    } finally {
        await releaseDisposal();
    }
    await disposal;
}
