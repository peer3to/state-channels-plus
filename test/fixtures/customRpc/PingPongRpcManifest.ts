// @spec-test-coverage-ignore: shared custom-RPC support manifest; executable evidence is mapped from its test files

import { ARpcServiceProbeService } from "./aRpcServiceProbe/ARpcServiceProbeService";
import { ATransportProbeService } from "./aTransportProbe/ATransportProbeService";
import { HandshakeCompletedGuardProbeService } from "./handshakeCompletedGuardProbe/HandshakeCompletedGuardProbeService";
import { HarnessControlRpc } from "./harnessControl/HarnessControlRpc";
import { LoopbackGuardProbeService } from "./loopbackGuardProbe/LoopbackGuardProbeService";
import { P2PManagerProbeService } from "./p2pManagerProbe/P2PManagerProbeService";
import { RpcHandlerProbeService } from "./rpcHandlerProbe/RpcHandlerProbeService";
import type P2PManager from "@/P2PManager";
import ANetworkRpcMethods from "@/rpc/network/ANetworkRpcMethods";
import ANetworkRpcService from "@/rpc/network/ANetworkRpcService";
import type NetworkTransport from "@/transport/NetworkTransport";
import { Codec, Type } from "@/utils";
import { AConsumerFacet__factory } from "@typechain-types";
import { ethers } from "ethers";

/**
 * Showcase custom RPC: proves typed peer-to-peer custom RPCs work across the
 * runtime port in BOTH delivery styles, targeted by EVM address (not transport,
 * which can't cross the boundary):
 *
 * - fire-and-forget: `sendPing` → peer records the ping, pongs back, and the
 *   relay service records it (all `void`, `sendOne(address)`);
 * - request/response: `requestSum` → peer computes and returns a value
 *   (`request(address)`).
 *
 * The harness drives it over `hostRpc` (loopback) and reads the recorded state
 * back; the service content itself is not important beyond demonstrating this.
 */
export type SumResponse = {
    sum: number;
    nonce: string;
    requester: string | undefined;
};

export class PingPongRpc extends HarnessControlRpc {
    aRpcServiceProbe: ARpcServiceProbeService;
    aTransportProbe: ATransportProbeService;
    pingService: PingService;
    relayService: RelayService;
    rpcHandlerProbe: RpcHandlerProbeService;
    p2pManagerProbe: P2PManagerProbeService;
    handshakeCompletedGuardProbe: HandshakeCompletedGuardProbeService;
    loopbackGuardProbe: LoopbackGuardProbeService;

    constructor(p2pManager: P2PManager<PingPongRpc>) {
        super(p2pManager as unknown as P2PManager<HarnessControlRpc>);
        this.aRpcServiceProbe = new ARpcServiceProbeService(p2pManager);
        this.aTransportProbe = new ATransportProbeService(p2pManager);
        this.pingService = new PingService(p2pManager);
        this.relayService = new RelayService(p2pManager);
        this.rpcHandlerProbe = new RpcHandlerProbeService(p2pManager);
        this.p2pManagerProbe = new P2PManagerProbeService(p2pManager);
        this.handshakeCompletedGuardProbe =
            new HandshakeCompletedGuardProbeService(p2pManager);
        this.loopbackGuardProbe = new LoopbackGuardProbeService(p2pManager);
    }
}

class PingService extends ANetworkRpcService<
    PingRpcMethods,
    P2PManager<PingPongRpc>
> {
    public receivedPingNonces: string[] = [];
    public receivedPongNonces: string[] = [];
    public receivedSumNonces: string[] = [];

    constructor(p2pManager: P2PManager<PingPongRpc>) {
        super(
            p2pManager.rpcRouter,
            p2pManager.stateManager.logger.child({ component: "PingService" })
        );
    }

    public createRPCMethods(transport: NetworkTransport): PingRpcMethods {
        return new PingRpcMethods(transport, this);
    }
}

class PingRpcMethods extends ANetworkRpcMethods<PingService> {
    constructor(transport: NetworkTransport, service: PingService) {
        super(transport, service);
    }

    // ===== Peer-to-peer endpoints (the RPC being showcased) =====

    /** Fire-and-forget: record the ping, pong back, and have the relay log it. */
    public ping(nonce: string): void {
        this.service.receivedPingNonces.push(nonce);
        this.remoteRpc.pingService.pong(nonce).sendOne(this.senderTransport);
        this.remoteRpc.relayService
            .recordPing(nonce)
            .sendOne(this.senderTransport);
    }

    public pong(nonce: string): void {
        this.service.receivedPongNonces.push(nonce);
    }

    /** Request/response: compute a value and return it to the caller. */
    public async sum(
        a: number,
        b: number,
        nonce: string
    ): Promise<SumResponse> {
        this.service.receivedSumNonces.push(nonce);
        return {
            sum: a + b,
            nonce,
            requester: this.senderTransport.peerAddress
        };
    }

    /** Request/response error: the rejection is propagated back to the caller. */
    public async fail(reason: string): Promise<string> {
        throw new Error(reason);
    }

    /** Sends a raw call to the consumer's `deposit` hook at the host's manager address and returns the revert
     * reason: the binding no longer carries the hook, and the manager refuses it to an outside caller. */
    public async callConsumerDeposit(
        encodedJoinChannel: string
    ): Promise<string> {
        const joinChannel = Codec.decode(encodedJoinChannel, Type.JoinChannel);
        const contract: ethers.BaseContract =
            this.service.p2pManager.stateManager.stateChannelManagerContract;
        const data =
            AConsumerFacet__factory.createInterface().encodeFunctionData(
                "deposit",
                [joinChannel]
            );
        const runner = contract.runner;
        if (!runner?.call) throw new Error("manager binding cannot call");
        try {
            await runner.call({ to: await contract.getAddress(), data });
        } catch (error) {
            if (ethers.isCallException(error) && error.reason !== null)
                return error.reason;
            throw error;
        }
        throw new Error("consumer deposit hook was callable from outside");
    }

    /** Calls the consumer-defined `consumerProbe` through the host's manager binding. */
    public async callConsumerProbe(
        encodedJoinChannel: string
    ): Promise<boolean> {
        const joinChannel = Codec.decode(encodedJoinChannel, Type.JoinChannel);
        const contract: ethers.BaseContract =
            this.service.p2pManager.stateManager.stateChannelManagerContract;
        return Boolean(
            await contract.getFunction("consumerProbe").staticCall(joinChannel)
        );
    }

    public never(): Promise<string> {
        return new Promise(() => {});
    }

    public recordPing(nonce: string): void {
        this.service.receivedPingNonces.push(nonce);
    }

    // ===== State reads (driven over hostRpc, loopback to self) =====

    public getReceivedPingNonces(): string[] {
        return this.service.receivedPingNonces;
    }
    public getReceivedPongNonces(): string[] {
        return this.service.receivedPongNonces;
    }
    public getReceivedSumNonces(): string[] {
        return this.service.receivedSumNonces;
    }
}

class RelayService extends ANetworkRpcService<
    RelayRpcMethods,
    P2PManager<PingPongRpc>
> {
    public receivedRelayPingNonces: string[] = [];

    constructor(p2pManager: P2PManager<PingPongRpc>) {
        super(
            p2pManager.rpcRouter,
            p2pManager.stateManager.logger.child({ component: "RelayService" })
        );
    }

    public createRPCMethods(transport: NetworkTransport): RelayRpcMethods {
        return new RelayRpcMethods(transport, this);
    }
}

class RelayRpcMethods extends ANetworkRpcMethods<RelayService> {
    constructor(transport: NetworkTransport, service: RelayService) {
        super(transport, service);
    }

    /** Peer-to-peer: record a relayed ping nonce. */
    public recordPing(nonce: string): void {
        this.service.receivedRelayPingNonces.push(nonce);
    }

    public getReceivedRelayPingNonces(): string[] {
        return this.service.receivedRelayPingNonces;
    }
}

export default PingPongRpc;
