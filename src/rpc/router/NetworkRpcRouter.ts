import { ARpcRouter } from "./ARpcRouter";
import { RateDecision, Priority, Source } from "./RpcRateLimiter";
import { DisconnectPolicy } from "@/DisconnectPolicy";
import type P2PManager from "@/P2PManager";
import Rpc, { MAX_RPC_FRAME_BYTES, deserializeRpcFrame } from "@/rpc/Rpc";
import { SourceEligibility } from "@/stateManager/membership/MembershipService";
import NetworkTransport from "@/transport/NetworkTransport";
import { TransportType } from "@/transport/TransportType";
import { errorMessage } from "@/utils/errorMessage";
import { LoggerUtils } from "@/utils/LoggerUtils";
import { hasRpcService } from "@/utils/ObjectChecks";
import { Buffer } from "buffer";

export class NetworkRpcRouter<
    TManager extends P2PManager = P2PManager
> extends ARpcRouter<NetworkTransport> {
    private readonly calls = new WeakMap<
        Rpc,
        {
            priority: Priority;
            received?: RateDecision;
            beforeAuthentication?: boolean;
        }
    >();

    constructor(public readonly p2pManager: TManager) {
        super();
    }

    public broadcastRpc(rpc: Rpc) {
        const debugConnections = this.p2pManager.openConnections.map(
            (transport) => {
                return {
                    transportType: transport.transportType,
                    peerAddress: transport.peerAddress
                };
            }
        );
        this.p2pManager.logger.debug("broadcastRpc", {
            rpc: LoggerUtils.getRpcLogMetadata(rpc),
            debugConnections
        });
        for (const transport of this.p2pManager.openConnections) {
            transport.send(rpc);
        }
    }

    public admitSend(
        transport: NetworkTransport,
        bytes: number,
        rpc?: Rpc,
        reply = false
    ) {
        if (transport.isTrusted || transport.isClosed) return true;
        const source = this.source(transport);
        const priority =
            (reply && rpc ? this.calls.get(rpc)?.priority : undefined) ??
            this.priority(transport, source, rpc, "send");
        if (rpc?.requestId !== undefined && !reply)
            this.calls.set(rpc, { priority });
        const decision = this.rateLimiter.frame(
            source,
            priority,
            "send",
            bytes,
            performance.now()
        );
        if (
            reply ||
            !rpc ||
            rpc.requestId !== undefined ||
            priority === "critical"
        )
            return true;
        const root = this.rpcRoot;
        return (
            !hasRpcService(root, rpc.service) ||
            root[rpc.service].bestEffortCost?.(rpc.method) === undefined ||
            !this.rateLimiter.shouldDrop("send", decision)
        );
    }

    public beginExecution(
        rpc: Rpc,
        transport: NetworkTransport,
        cost?: number
    ) {
        const source = this.source(transport);
        const receipt = this.calls.get(rpc);
        // The handshake guard can replay a pre-proof frame after verifying the sender.
        if (receipt?.beforeAuthentication && source.address) {
            receipt.priority = this.priority(transport, source, rpc);
            receipt.beforeAuthentication = false;
        }
        const priority =
            receipt?.priority ?? this.priority(transport, source, rpc);
        const bestEffort =
            priority === "optional" &&
            rpc.requestId === undefined &&
            cost !== undefined;
        if (
            bestEffort &&
            receipt?.received &&
            this.rateLimiter.shouldDrop("receive", receipt.received)
        )
            return undefined;
        return this.rateLimiter.beginExecution(
            source,
            priority,
            cost ?? 1,
            bestEffort,
            performance.now()
        );
    }

    public get defaultRequestTimeoutMs(): number {
        // `agreementTime` is in seconds; the RPC timeout is in milliseconds.
        return this.p2pManager.stateManager.timeConfig.agreementTime * 1000;
    }

    public async onRpc(serializedRpc: string, transport: NetworkTransport) {
        // A closed socket can still emit frames; its runtime may be disposed.
        if (transport.isClosed) return;
        try {
            // Reject oversized frames before parsing so a peer can't force
            // unbounded JSON.parse/dispatch work.
            const frameBytes = Buffer.byteLength(serializedRpc, "utf8");
            const oversized = frameBytes > MAX_RPC_FRAME_BYTES;
            const frame = oversized
                ? undefined
                : deserializeRpcFrame(serializedRpc);
            if (!frame && !transport.isTrusted) {
                // An invalid envelope has no critical classification. Its existing rejection still applies.
                this.rateLimiter.frame(
                    this.source(transport),
                    "optional",
                    "receive",
                    frameBytes,
                    performance.now()
                );
            }
            if (oversized) {
                this.p2pManager.logger.warn(
                    "Oversized RPC frame; rejecting peer",
                    {
                        bytes: frameBytes,
                        transportType: TransportType[transport.transportType],
                        peerAddress: transport.peerAddress
                    }
                );
                this.p2pManager.disconnectConnection(
                    transport,
                    DisconnectPolicy.BLACKLIST,
                    "oversized RPC frame"
                );
                return;
            }
            if (frame?.kind === "response") {
                if (!transport.isTrusted) {
                    const pending = this.pendingCall(frame.response.requestId);
                    const priority =
                        pending &&
                        NetworkTransport.isSamePeer(
                            transport,
                            pending.transport
                        )
                            ? this.calls.get(pending.rpc)?.priority
                            : undefined;
                    this.rateLimiter.frame(
                        this.source(transport),
                        priority ?? "optional",
                        "receive",
                        frameBytes,
                        performance.now()
                    );
                }
                this.handleRpcResponse(frame.response, transport);
                return;
            }
            const rpc = frame?.rpc;
            this.p2pManager.logger.verbose("onRpc", {
                rpc: rpc ? LoggerUtils.getRpcLogMetadata(rpc) : undefined,
                transportType: TransportType[transport.transportType],
                peerAddress: transport.peerAddress
            });
            if (!rpc) {
                this.p2pManager.disconnectConnection(
                    transport,
                    DisconnectPolicy.BLACKLIST,
                    "malformed RPC frame"
                );
                return;
            }
            if (!transport.isTrusted) {
                const source = this.source(transport);
                const priority = this.priority(transport, source, rpc);
                const received = this.rateLimiter.frame(
                    source,
                    priority,
                    "receive",
                    frameBytes,
                    performance.now()
                );
                this.calls.set(rpc, {
                    priority,
                    received,
                    beforeAuthentication: !source.address
                });
            }
            const success = await this.dispatchRpc(rpc, transport);
            if (!success) {
                this.p2pManager.disconnectConnection(
                    transport,
                    DisconnectPolicy.BLACKLIST,
                    "RPC dispatch refused"
                );
                return;
            }
        } catch (e) {
            this.p2pManager.disconnectConnection(
                transport,
                DisconnectPolicy.ALLOW
            );
            this.p2pManager.logger.error("onRpc - error handling RPC frame", {
                error: errorMessage(e),
                stack: e instanceof Error ? e.stack : undefined,
                transportType: TransportType[transport.transportType],
                peerAddress: transport.peerAddress
            });
        }
    }

    protected get rpcRoot(): object {
        return this.p2pManager.localRpc;
    }

    // Overrides ARpcRouter.scheduleRpcTimeout: schedule through the state manager instead of setTimeout.
    protected override scheduleRpcTimeout(
        callback: () => void,
        timeoutMs: number,
        rpc: Rpc
    ) {
        return this.p2pManager.stateManager.timeoutManager.scheduleTask(
            callback,
            timeoutMs,
            `rpcRequest:${rpc.service}.${rpc.method}`
        );
    }

    // Overrides ARpcRouter.cancelRpcTimeout: cancel through the same timeout manager used for scheduling.
    protected override cancelRpcTimeout(
        timeout: ReturnType<typeof setTimeout>
    ): void {
        this.p2pManager.stateManager.timeoutManager.cancelTask(timeout);
    }

    protected admitRpcResponse(
        transport: NetworkTransport,
        expected: NetworkTransport
    ): boolean {
        if (NetworkTransport.isSamePeer(transport, expected)) return true;
        this.p2pManager.disconnectConnection(
            transport,
            DisconnectPolicy.BLACKLIST,
            "response from a different peer"
        );
        return false;
    }

    private get rateLimiter() {
        return this.p2pManager.rpcRateLimiter;
    }

    private source(transport: NetworkTransport): Source {
        const address = transport.peerAddress;
        return {
            address,
            connection: transport,
            participant:
                !!address &&
                this.p2pManager.stateManager.membershipService.getCachedSourceEligibility(
                    address
                ) === SourceEligibility.ELIGIBLE
        };
    }

    private priority(
        transport: NetworkTransport,
        source: Source,
        rpc: Rpc | undefined,
        direction: "send" | "receive" = "receive"
    ): Priority {
        if (!rpc) return "optional";
        const { service, method } = rpc;
        if (
            service === "initHandshakeService" &&
            ((!source.address && method === "onInitHandshakeRequest") ||
                // An early incoming ack can finish authentication just before we send ours.
                (method === "onInitHandshakeAck" &&
                    (direction === "send" || !source.address) &&
                    this.p2pManager.localRpc.initHandshakeService.isNegotiating(
                        transport
                    )))
        )
            return "critical";
        if (!source.participant) return "optional";
        if (
            (service === "stateTransitionService" &&
                method === "onBlockConfirmation") ||
            (service === "isForkDisputedService" &&
                method === "onDisputeAcknowledgmentRequest") ||
            (service === "spectateService" && method === "onSpectateRequest")
        )
            return "critical";
        return "optional";
    }
}
