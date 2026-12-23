// @spec-test-coverage-ignore: fixture support; executable evidence belongs to its calling test declarations.
import {
    protocolEventTimeoutMs,
    MIN_TEST_TIME_CONFIG
} from "../harness/core/testTimeConfig";
import { waitFor } from "../utils/waitFor";
import { withWebRTCBridge } from "./node/WebRTCBridgeFixture";
import { withRuntimeRpc } from "./RpcRouterFixture";
import Clock from "@/Clock";
import type P2PManager from "@/P2PManager";
import { P2pRuntimeHostRoot } from "@/rpc/internal/roots/P2pRuntimeHostRoot";
import type { WebRTCDataChannelLike } from "@/rpc/network/services/WebRTCSetup/connection/WebRTCConnectionTypes";
import { ARpcRouter } from "@/rpc/router/ARpcRouter";
import { NetworkRpcRouter } from "@/rpc/router/NetworkRpcRouter";
import { MAX_RPC_FRAME_BYTES, serializeRpc } from "@/rpc/Rpc";
import { SourceEligibility } from "@/stateManager/membership/MembershipService";
import LocalPeerInfo from "@/transport/LocalPeerInfo";
import LocalTransport from "@/transport/LocalTransport";
import WebRTCTransport from "@/transport/WebRTCTransport";
import { MathTestSession, type MathPeerTestHarness } from "@test/harness";
import { Buffer } from "buffer";
import { expect } from "chai";
import { ethers } from "ethers";
import type { AddressInfo } from "net";
import sinon from "sinon";
import WebSocket, { WebSocketServer } from "ws";

export async function assertNetworkRouterOwnership(): Promise<void> {
    await withRuntimeRpc(async (sdk) => {
        const host = [...sdk.roots].find(
            (root): root is P2pRuntimeHostRoot =>
                root instanceof P2pRuntimeHostRoot
        );
        if (!host) throw new Error("Expected the real SDK host");
        const manager = host.hostRpc.requireManager();
        expect(
            // @ts-expect-error - internal transports are deliberately rejected by this network API.
            manager.profileManager.getProfileByTransport(sdk.parentTransport)
        ).to.equal(undefined);
        expect(manager instanceof ARpcRouter).to.equal(false);
        expect(manager.rpcRouter instanceof NetworkRpcRouter).to.equal(true);
        expect(manager.rpcRouter.p2pManager).to.equal(manager);
        expect(manager.loopbackTransport.router).to.equal(manager.rpcRouter);
        const service = manager.localRpc.initHandshakeService;
        const methods = service.createRPCMethods(manager.loopbackTransport);
        expect(methods.service).to.equal(service);
        expect(methods.p2pManager).to.equal(manager);
        expect(
            Object.prototype.hasOwnProperty.call(methods, "p2pManager")
        ).to.equal(false);
        expect(
            Object.values(manager.localRpc)
                .filter(
                    (value) =>
                        value &&
                        typeof value === "object" &&
                        "createRPCMethods" in value
                )
                .every(
                    (service) =>
                        Reflect.get(service, "router") === manager.rpcRouter
                )
        ).to.equal(true);
        expect(await sdk.instance.hostRpc.query.getForkId().request()).to.equal(
            manager.stateManager.forkId
        );
        expect(manager.rpcRouter.pendingRequestCount).to.equal(0);
    });
}

export async function assertNetworkByteForwarding(): Promise<void> {
    await withWebRTCBridge(async (bridge) => {
        const connected = await bridge.negotiate();
        const transport = new WebRTCTransport(
            connected.channel,
            bridge.manager.rpcRouter
        );
        const router = bridge.manager.rpcRouter;
        const original = router.onRpc;
        const observed: string[] = [];
        router.onRpc = (frame, sender) => {
            expect(sender).to.equal(transport);
            observed.push(frame);
            return original.call(router, frame, sender);
        };
        try {
            const response = JSON.stringify({
                rpcResponse: true,
                requestId: "unknown-network-response",
                ok: true,
                result: "é"
            });
            const pendingBefore = router.pendingRequestCount;
            transport.onMessage(response);
            transport.onMessage(Buffer.from(response));
            transport.onMessage(new Uint8Array(Buffer.from(response)));
            expect(observed).to.deep.equal([response, response, response]);
            expect(router.pendingRequestCount).to.equal(pendingBefore);
        } finally {
            router.onRpc = original;
            transport.close(true);
        }
    });
}

/** Opens a real ws pair and returns the server-side socket. */
async function withWebSocketPair(
    operation: (serverSocket: WebSocket, client: WebSocket) => Promise<void>
): Promise<void> {
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    const accepted = new Promise<WebSocket>((resolve) =>
        server.once("connection", resolve)
    );
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const { port } = server.address() as AddressInfo;
    const client = new WebSocket(`ws://127.0.0.1:${port}`);
    try {
        await new Promise<void>((resolve, reject) => {
            client.once("open", resolve);
            client.once("error", reject);
        });
        await operation(await accepted, client);
    } finally {
        client.terminate();
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }
}

async function withRateAccountingSockets(
    operation: (
        manager: P2PManager,
        socket: WebSocket,
        client: WebSocket
    ) => Promise<void>
) {
    await withRuntimeRpc(async (sdk) => {
        const host = [...sdk.roots].find(
            (root) => root instanceof P2pRuntimeHostRoot
        );
        if (!host) throw new Error("Expected the real SDK host");
        const manager = host.hostRpc.requireManager();
        await withWebSocketPair((socket, client) =>
            operation(manager, socket, client)
        );
    });
}

export async function assertRejectedFrameAccounting(
    kind: "malformed" | "oversized"
) {
    await withRateAccountingSockets(async (manager, socket, client) => {
        const transport = new LocalTransport(socket, manager.rpcRouter);
        const frame =
            kind === "oversized"
                ? "x".repeat(MAX_RPC_FRAME_BYTES + 1)
                : JSON.stringify("é");
        const before = manager.rpcRateLimiter.snapshot();
        try {
            client.send(frame);
            await waitFor(() => transport.isClosed);
            const after = manager.rpcRateLimiter.snapshot();
            expect(
                after.optional.receive.demand - before.optional.receive.demand
            ).to.equal(Buffer.byteLength(frame));
            expect(after.optional.receive.dropped).to.equal(
                before.optional.receive.dropped
            );
            expect(after.optional.execute).to.deep.equal(
                before.optional.execute
            );
            expect(after.critical).to.deep.equal(before.critical);
        } finally {
            transport.close(true);
        }
    });
}

export async function assertAcknowledgmentRateAccounting() {
    await withRateAccountingSockets(async (manager, socket, client) => {
        const service = manager.localRpc.initHandshakeService;
        const first = new LocalTransport(socket, manager.rpcRouter);
        const second = new LocalTransport(client, manager.rpcRouter);
        try {
            const before = manager.rpcRateLimiter.snapshot();
            service.initHandshake(first);
            await waitFor(() => service.didReceiveAck(second));
            // The second transport has its peer's ack before its own challenge completes.
            service.initHandshake(second);
            await waitFor(() => service.didReceiveAck(first));
            const after = manager.rpcRateLimiter.snapshot();
            expect(
                after.critical.send.admitted - before.critical.send.admitted
            ).to.equal(6);
            expect(
                after.critical.receive.admitted -
                    before.critical.receive.admitted
            ).to.equal(6);
            expect(
                after.critical.execute.demand - before.critical.execute.demand
            ).to.equal(4);
            expect(manager.rpcRouter.pendingRequestCount).to.equal(0);
        } finally {
            first.close(true);
            second.close(true);
        }
    });
}

export async function assertGuardRateAccounting() {
    await withRateAccountingSockets(async (manager, socket) => {
        const transport = new LocalTransport(socket, manager.rpcRouter);
        try {
            const before = manager.rpcRateLimiter.snapshot();
            const frame = serializeRpc({
                service: "isForkDisputedService",
                method: "onDisputeAcknowledgmentRequest",
                params: [
                    manager.stateManager.channelId,
                    manager.stateManager.forkId
                ],
                requestId: "before-proof"
            });
            await manager.rpcRouter.onRpc(frame, transport);
            const after = manager.rpcRateLimiter.snapshot();
            expect(transport.isClosed).to.equal(true);
            expect(
                after.optional.receive.demand - before.optional.receive.demand
            ).to.equal(Buffer.byteLength(frame));
            expect(after.optional.execute).to.deep.equal(
                before.optional.execute
            );
            expect(after.critical.execute).to.deep.equal(
                before.critical.execute
            );
        } finally {
            transport.close(true);
        }
    });
}

export async function assertHandshakeRateAccounting() {
    await withRateAccountingSockets(async (manager, socket, client) => {
        const initiating = new LocalTransport(socket, manager.rpcRouter);
        const responding = new LocalTransport(client, manager.rpcRouter);
        try {
            const before = manager.rpcRateLimiter.snapshot();
            await manager.remoteRpc.initHandshakeService
                .onInitHandshakeRequest(
                    ethers.hexlify(ethers.randomBytes(32)),
                    Clock.getTimeInSeconds()
                )
                .request(initiating);
            const after = manager.rpcRateLimiter.snapshot();
            expect(manager.rpcRouter.pendingRequestCount).to.equal(0);
            expect(
                after.critical.send.admitted - before.critical.send.admitted
            ).to.equal(2);
            expect(
                after.critical.receive.admitted -
                    before.critical.receive.admitted
            ).to.equal(2);
            expect(
                after.critical.execute.demand - before.critical.execute.demand
            ).to.equal(1);
            expect(after.optional).to.deep.equal(before.optional);
        } finally {
            initiating.close(true);
            responding.close(true);
        }
    });
}

export async function assertNetworkClosedAdmission(): Promise<void> {
    await withRuntimeRpc(async (sdk) => {
        const host = [...sdk.roots].find(
            (root): root is P2pRuntimeHostRoot =>
                root instanceof P2pRuntimeHostRoot
        );
        if (!host) throw new Error("Expected the real SDK host");
        const manager = host.hostRpc.requireManager();
        await withWebSocketPair(async (serverSocket) => {
            const transport = new LocalTransport(
                serverSocket,
                manager.rpcRouter
            );
            const router = manager.rpcRouter;
            const service = manager.localRpc.initHandshakeService;
            const originalOnRpc = router.onRpc;
            const originalRunRpc = service.runRPC;
            const ingress: Promise<void>[] = [];
            let dispatched = 0;
            router.onRpc = (frame, sender) => {
                const handled = originalOnRpc.call(router, frame, sender);
                ingress.push(handled);
                return handled;
            };
            service.runRPC = function (rpc, sender) {
                dispatched++;
                return originalRunRpc.call(this, rpc, sender);
            };
            const loggerSandbox = sinon.createSandbox();
            const verbose = loggerSandbox.spy(manager.logger, "verbose");
            const error = loggerSandbox.spy(manager.logger, "error");
            try {
                transport.close(true);
                expect(serverSocket.readyState).to.equal(WebSocket.CLOSING);
                verbose.resetHistory();
                error.resetHistory();
                // ws in CLOSING still emits frames that were already received.
                serverSocket.emit(
                    "message",
                    Buffer.from(
                        serializeRpc({
                            service: "initHandshakeService",
                            method: "onInitHandshakeRequest",
                            params: [ethers.ZeroHash, 0],
                            requestId: "late-network-request"
                        })
                    ),
                    false
                );
                expect(ingress.length).to.equal(1);
                await ingress[0];
                expect(dispatched).to.equal(0);
                expect(
                    [...verbose.getCalls(), ...error.getCalls()].map(
                        (call) => call.args[0]
                    )
                ).to.deep.equal([]);
                expect(router.pendingRequestCount).to.equal(0);
            } finally {
                loggerSandbox.restore();
                router.onRpc = originalOnRpc;
                service.runRPC = originalRunRpc;
            }
        });
    });
}

export async function assertInternalClosedAdmission(): Promise<void> {
    await withRuntimeRpc(async (sdk) => {
        const transport = sdk.parentTransport;
        transport.close(true);
        let responses = 0;
        const original = transport.sendRpcResponse;
        transport.sendRpcResponse = (frame) => {
            responses++;
            original.call(transport, frame);
        };
        try {
            // A malformed correlatable request would produce a response on an open connection.
            transport.onMessage({
                service: "runtimeProbe",
                method: "echo",
                params: null,
                requestId: "late-internal"
            });
            sdk.clientRoot.router.onMessage(
                {
                    service: "runtimeProbe",
                    method: "echo",
                    params: null,
                    requestId: "late-router"
                },
                transport
            );
            expect(responses).to.equal(0);
            expect(sdk.clientRoot.router.pendingRequestCount).to.equal(0);
        } finally {
            transport.sendRpcResponse = original;
        }
    });
}

export async function assertWebRTCTransportDelivery(
    mode: "queue" | "open" | "repeat" | "send" | "closed" | "receiveAfterClose"
): Promise<void> {
    await withWebRTCBridge(async (bridge) => {
        const service = bridge.manager.localRpc.initHandshakeService;
        const original = service.initHandshake;
        let handshakes = 0;
        const order: string[] = [];
        service.initHandshake = function (transport) {
            handshakes++;
            order.push("handshake");
            return original.call(this, transport);
        };
        let transport: WebRTCTransport | undefined;
        let restoreSend: (() => void) | undefined;
        const first = JSON.stringify({
            rpcResponse: true,
            requestId: "transport-first",
            ok: true,
            result: 1
        });
        const second = JSON.stringify({
            rpcResponse: true,
            requestId: "transport-second",
            ok: true,
            result: 2
        });
        try {
            const observe = (channel: WebRTCDataChannelLike) => {
                const send = channel.send;
                channel.send = function (data) {
                    order.push(String(data));
                    return send.call(this, data);
                };
                restoreSend = () => {
                    channel.send = send;
                };
                transport = new WebRTCTransport(
                    channel,
                    bridge.manager.rpcRouter
                );
            };
            const connected = await bridge.negotiate(
                false,
                mode === "queue"
                    ? (channel) => {
                          expect(channel.readyState).to.equal("connecting");
                          observe(channel);
                          // A non-open channel must not send, handshake, or throw on construction.
                          expect(handshakes).to.equal(0);
                          transport!._send(first);
                          transport!._send(second);
                          expect(order).to.deep.equal([]);
                      }
                    : undefined
            );
            if (mode !== "queue") {
                if (mode === "closed") connected.channel.close();
                observe(connected.channel);
            }
            if (!transport) throw new Error("Expected actual WebRTC transport");
            if (mode === "queue") {
                // Once the channel opens, queued RPCs flush in order and the handshake starts.
                await waitFor(
                    () => connected.received.includes(second),
                    protocolEventTimeoutMs(MIN_TEST_TIME_CONFIG),
                    10
                );
                expect(order.slice(0, 3)).to.deep.equal([
                    first,
                    second,
                    "handshake"
                ]);
                expect(connected.received.indexOf(first)).to.be.lessThan(
                    connected.received.indexOf(second)
                );
                expect(handshakes).to.equal(1);
            } else if (mode === "repeat") {
                // Constructed open (handshake #1); a redundant open event must not re-handshake.
                connected.channel.onopen?.();
                expect(handshakes).to.equal(1);
            } else if (mode === "open") {
                expect(handshakes).to.equal(1);
                expect(transport.webRTCChannel.readyState).to.equal("open");
            } else if (mode === "send") {
                transport._send(first);
                await waitFor(
                    () => connected.received.includes(first),
                    protocolEventTimeoutMs(MIN_TEST_TIME_CONFIG),
                    10
                );
                expect(
                    order.filter((frame) => frame === first).length
                ).to.equal(1);
            } else if (mode === "receiveAfterClose") {
                // The channel can still deliver a frame after the transport closed.
                transport.close(true);
                const router = bridge.manager.rpcRouter;
                const sandbox = sinon.createSandbox();
                const onRpc = sandbox.spy(router, "onRpc");
                const debug = sandbox.spy(bridge.manager.logger, "debug");
                try {
                    transport.webRTCChannel.onmessage?.({ data: first });
                    transport.webRTCChannel.onmessage?.({
                        data: new Uint8Array(Buffer.from(second))
                    });
                    expect(onRpc.callCount).to.equal(0);
                    expect(
                        debug
                            .getCalls()
                            .filter(
                                (call) =>
                                    call.args[0] === "Received RPC over WebRTC"
                            )
                    ).to.deep.equal([]);
                } finally {
                    sandbox.restore();
                }
            } else {
                transport._send(first);
                expect(order).to.deep.equal([]);
                expect(handshakes).to.equal(0);
            }
        } finally {
            service.initHandshake = original;
            transport?.close(true);
            restoreSend?.();
        }
    });
}

export async function assertUnauthenticatedTransportCleanup(): Promise<void> {
    await withWebRTCBridge(async (bridge) => {
        const { channel } = await bridge.negotiate();
        const transport = new WebRTCTransport(
            channel,
            bridge.manager.rpcRouter
        );
        expect(transport.peerAddress).to.equal(undefined);
        expect(
            bridge.manager.profileManager.getProfileByTransport(transport)
        ).not.to.equal(undefined);
        await bridge.manager.dispose();
        expect(transport.isClosed).to.equal(true);
        expect(
            bridge.manager.profileManager.getProfileByTransport(transport)
        ).to.equal(undefined);
    });
}

/**
 * Disposing the manager closes its live transports in the same call. A
 * transport that links after the network cut (a late swarm or discovery
 * connection) sends no frame and dispatches no inbound frame, so it can
 * neither handshake nor sync.
 */
export async function assertDisposedManagerLateTransport(): Promise<void> {
    await withRuntimeRpc(async (sdk) => {
        const host = [...sdk.roots].find(
            (root): root is P2pRuntimeHostRoot =>
                root instanceof P2pRuntimeHostRoot
        );
        if (!host) throw new Error("Expected the real SDK host");
        const manager = host.hostRpc.requireManager();
        await withWebSocketPair(async (liveSocket) => {
            const live = new LocalTransport(liveSocket, manager.rpcRouter);
            const disposal = manager.dispose();
            // the cut is synchronous: nothing waits for a later turn
            expect(manager.isDisposed).to.equal(true);
            expect(live.isClosed).to.equal(true);
            await disposal;
        });
        await withWebSocketPair(async (serverSocket) => {
            const sent = sinon.spy(serverSocket, "send");
            const service = manager.localRpc.initHandshakeService;
            const originalRunRpc = service.runRPC;
            let dispatched = 0;
            service.runRPC = function (rpc, sender) {
                dispatched++;
                return originalRunRpc.call(this, rpc, sender);
            };
            try {
                // registered as the local discovery registers a link
                const transport = new LocalTransport(
                    serverSocket,
                    manager.rpcRouter
                );
                manager.profileManager.setBannablePeerInfo(
                    transport,
                    new LocalPeerInfo(manager, ethers.ZeroAddress)
                );
                expect(transport.isClosed).to.equal(true);
                expect(serverSocket.readyState).to.not.equal(WebSocket.OPEN);
                const frame = {
                    service: "initHandshakeService",
                    method: "onInitHandshakeRequest",
                    params: [ethers.ZeroHash, 0],
                    requestId: "late-link-request"
                };
                await manager.rpcRouter.onRpc(serializeRpc(frame), transport);
                expect(sent.callCount).to.equal(0);
                expect(dispatched).to.equal(0);
                expect(manager.rpcRouter.pendingRequestCount).to.equal(0);
            } finally {
                sent.restore();
                service.runRPC = originalRunRpc;
            }
        });
    });
}

export function readRates(h: MathPeerTestHarness, index: number) {
    return h.execOnHost(h.getPeer(index), (sm) =>
        sm.p2pManager.rpcRateLimiter.snapshot()
    );
}

export async function disconnectPair(
    h: MathPeerTestHarness,
    from: number,
    to: number
) {
    const sender = h.getPeer(from);
    const receiver = h.getPeer(to);
    await Promise.all([
        h
            .control(sender)
            .network.blacklistAndDisconnectPeerByAddress(receiver.address)
            .request(),
        h
            .control(receiver)
            .network.blacklistAndDisconnectPeerByAddress(sender.address)
            .request()
    ]);
}

async function restoreParticipantPair(
    h: MathPeerTestHarness,
    from: number,
    to: number
) {
    await h.network.restorePairDiscovery(from, to);
    // Harness discovery reselects the channel, clearing both membership caches.
    await Promise.all(
        [from, to].map(async (index) => {
            const other = h.getPeer(index === from ? to : from);
            const eligibility = await h.execOnHost(
                h.getPeer(index),
                (sm, args) =>
                    sm.membershipService.resolveSourceEligibility(args.address),
                { address: other.address }
            );
            expect(eligibility).to.equal(SourceEligibility.ELIGIBLE);
        })
    );
}

/** Stop just before one side publishes its peer address, with the other side ready to send. */
export async function reconnectBeforeProof(
    h: MathPeerTestHarness,
    from: number,
    to: number
) {
    const sender = h.getPeer(from);
    const receiver = h.getPeer(to);
    const release = await h.rpcStub.holdHandshakeFinalization(to);
    const initial = await readRates(h, to);
    await restoreParticipantPair(h, from, to);
    await h.rpc.waitForHandshakeCompleted(from, receiver.address);
    await waitFor(async () => {
        const current = await readRates(h, to);
        return (
            current.critical.execute.demand >=
                initial.critical.execute.demand + 2 &&
            current.running.critical === 0
        );
    }, h.event.protocolEventTimeoutMs());
    const before = await readRates(h, to);
    return {
        before,
        async replay() {
            try {
                await waitFor(
                    async () =>
                        (await readRates(h, to)).optional.receive.demand >
                        before.optional.receive.demand,
                    h.event.protocolEventTimeoutMs()
                );
                const held = await readRates(h, to);
                expect(held.critical.execute).to.deep.equal(
                    before.critical.execute
                );
                expect(held.optional.execute).to.deep.equal(
                    before.optional.execute
                );
                expect(
                    held.optional.receive.admitted -
                        before.optional.receive.admitted
                ).to.equal(1);
            } finally {
                await release();
            }
            await h.rpc.waitForHandshakeCompleted(to, sender.address);
        }
    };
}

export async function assertParticipantRequestAccounting(
    kind: "dispute" | "spectate" | "deferred"
) {
    const h = MathTestSession.getHarness();
    if (kind === "spectate") await h.lifecycle.start(2, 1);
    else {
        await h.lifecycle.start(3, 2);
        // The automatic dispute broadcast must not consume the first request for this pair.
        await disconnectPair(h, 2, 0);
        await h.byzantine.submitDoubleSignBlock(1);
        await h.assert.dispute.committedWait();
        if (kind === "dispute") {
            await restoreParticipantPair(h, 2, 0);
            await Promise.all([
                h.rpc.waitForHandshakeCompleted(2, h.getPeer(0).address),
                h.rpc.waitForHandshakeCompleted(0, h.getPeer(2).address)
            ]);
        }
    }
    const sender = h.getPeer(kind === "spectate" ? 1 : 2);
    const receiver = h.getPeer(0);
    const window =
        kind === "deferred"
            ? await reconnectBeforeProof(h, sender.index, receiver.index)
            : undefined;
    const before = window?.before ?? (await readRates(h, receiver.index));
    const result = h.execOnHost(
        sender,
        async (sm, args) => {
            const rpc = sm.p2pManager.remoteRpc;
            if (args.kind === "spectate") {
                const proof = await rpc.spectateService
                    .onSpectateRequest({ channelId: sm.channelId })
                    .request(args.address);
                return "encodedSyncPayload" in proof;
            }
            return rpc.isForkDisputedService
                .onDisputeAcknowledgmentRequest(sm.channelId, sm.forkId)
                .request(args.address);
        },
        { kind, address: receiver.address }
    );
    const [accepted] = await Promise.all([result, window?.replay()]);
    expect(accepted).to.equal(true);
    const after = await readRates(h, receiver.index);
    expect(
        after.critical.execute.demand - before.critical.execute.demand
    ).to.equal(1);
    expect(
        after.critical.send.admitted - before.critical.send.admitted
    ).to.equal(1);
    expect(after.critical.send.demand).to.be.greaterThan(
        before.critical.send.demand
    );
    expect(
        after.critical.receive.admitted - before.critical.receive.admitted
    ).to.equal(window ? 0 : 1);
    expect(after.optional.send).to.deep.equal(before.optional.send);
    expect(after.optional.execute).to.deep.equal(before.optional.execute);
    if (window)
        expect(
            after.optional.receive.admitted - before.optional.receive.admitted
        ).to.equal(1);
    else expect(after.optional.receive).to.deep.equal(before.optional.receive);
    expect(after.running).to.deep.equal({ critical: 0, optional: 0 });
}

export async function assertGuestAccounting(kind: "block" | "ack") {
    const h = MathTestSession.getHarness();
    await h.lifecycle.start(2, 1);
    const guest = await h.join.addSpectatorWait();
    await h.assert.sync.peersInSyncWait();
    // An unknown source also starts a sync. Separate that response from the tested receipt.
    const release =
        kind === "block"
            ? await h.rpcStub.holdSpectateResponses(guest.index)
            : undefined;
    try {
        const before = await readRates(h, 0);
        await h.execOnHost(
            h.getPeer(guest.index),
            (sm, args) => {
                const rpc = sm.p2pManager.remoteRpc;
                if (args.kind === "ack")
                    rpc.initHandshakeService
                        .onInitHandshakeAck()
                        .sendOne(args.address);
                else
                    rpc.stateTransitionService
                        .onBlockConfirmation(
                            sm.storage.blocks.getLatestBlock(sm.forkId)!
                                .blockConfirmationStruct
                        )
                        .sendOne(args.address);
            },
            { kind, address: h.getPeer(0).address }
        );
        await waitFor(async () => {
            const current = await readRates(h, 0);
            return (
                current.optional.execute.demand >
                    before.optional.execute.demand &&
                current.running.optional === 0
            );
        }, h.event.protocolEventTimeoutMs());
        const after = await readRates(h, 0);
        expect(
            after.optional.receive.admitted - before.optional.receive.admitted
        ).to.equal(1);
        expect(
            after.optional.execute.demand - before.optional.execute.demand
        ).to.equal(1);
        expect(after.critical).to.deep.equal(before.critical);
    } finally {
        await release?.();
    }
}
