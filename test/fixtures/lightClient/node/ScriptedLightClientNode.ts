// @spec-test-coverage-ignore: shared fixture triggers production behavior; executable evidence belongs to its calling test declarations
import { LIGHT_CLIENT_METHODS } from "@/evm/p2pRuntime/rpcNodes/lightClient/lightClientWire";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { type WebSocket, WebSocketServer } from "ws";

/** A JSON-RPC request id of the connected socket. */
type RequestId = number | string;

/** A light client subscribe the node holds: the test answers it. */
export type HeldSubscribe = {
    address: string;
    topics: string[];
    /** Answers it with the id of the subscription. */
    reply(subscriptionId: string): void;
    /** Answers it with a JSON-RPC error. */
    fail(message: string): void;
};

/**
 * A test-owned WebSocket JSON-RPC endpoint that serves the light client
 * methods by script: it holds each subscribe until the test answers it, and
 * pushes `lightClient_storage` notifications when the test says so, before the
 * subscribe's answer or instead of it. Every other request is answered at once.
 */
export class ScriptedLightClientNode {
    readonly url: string;
    /** Every subscribe the node received, in order. */
    readonly subscribes: HeldSubscribe[] = [];
    private readonly server: WebSocketServer;
    private socket?: WebSocket;

    private constructor(server: WebSocketServer) {
        this.server = server;
        this.url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
        server.on("connection", (socket) => {
            this.socket = socket;
            socket.on("message", (data) => this.onRequest(socket, data));
        });
    }

    static async start(): Promise<ScriptedLightClientNode> {
        const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
        await once(server, "listening");
        return new ScriptedLightClientNode(server);
    }

    /** Pushes `result` to the subscription `subscriptionId`, as the node pushes a block. */
    notify(subscriptionId: string, result: unknown): void {
        this.socket?.send(
            JSON.stringify({
                jsonrpc: "2.0",
                method: LIGHT_CLIENT_METHODS.notification,
                params: { subscription: subscriptionId, result }
            })
        );
    }

    async close(): Promise<void> {
        for (const socket of this.server.clients) socket.terminate();
        this.server.close();
        await once(this.server, "close");
    }

    private onRequest(socket: WebSocket, data: unknown): void {
        const { id, method, params } = JSON.parse(String(data)) as {
            id: RequestId;
            method: string;
            params: unknown[];
        };
        const answer = (body: object) =>
            socket.send(JSON.stringify({ jsonrpc: "2.0", id, ...body }));
        if (method === "eth_chainId") answer({ result: "0x1" });
        else if (method === LIGHT_CLIENT_METHODS.subscribe) {
            const [{ address, topics }] = params as [
                { address: string; topics: string[] }
            ];
            this.subscribes.push({
                address,
                topics,
                reply: (subscriptionId) => answer({ result: subscriptionId }),
                fail: (message) => answer({ error: { code: -32000, message } })
            });
        } else if (method === LIGHT_CLIENT_METHODS.unsubscribe)
            answer({ result: true });
        else answer({ result: "0x1" });
    }
}
