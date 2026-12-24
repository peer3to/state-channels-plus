// @spec-test-coverage-ignore: shared fixture triggers production behavior; executable evidence belongs to its calling test declarations
import { LIGHT_CLIENT_METHODS } from "@/evm/p2pRuntime/rpcNodes/lightClient/lightClientWire";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { type WebSocket, WebSocketServer } from "ws";

/** A JSON-RPC request id of the connected socket. */
type RequestId = number | string;

/** How the node answers a request: with a result or a JSON-RPC error. */
export type ScriptedAnswer =
    | { result: unknown }
    | { error: { code: number; message: string } };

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
 * subscribe's answer or instead of it. Every other request is answered at once,
 * with the answer the test scripted for its method, or `"0x1"`.
 */
export class ScriptedLightClientNode {
    readonly url: string;
    /** Every subscribe the node received, in order. */
    readonly subscribes: HeldSubscribe[] = [];
    /** Every request the node received, in order. */
    readonly requests: { method: string; params: unknown[] }[] = [];
    /** The answers each method gets from now on, and the ones that go before them. */
    private readonly answers = new Map<string, ScriptedAnswer>();
    private readonly nextAnswers = new Map<string, ScriptedAnswer[]>();
    /** The methods whose requests wait for their release, and the answers they wait to send. */
    private readonly heldMethods = new Map<string, (() => void)[]>();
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

    /** Sends the error notification that ends the subscription `subscriptionId`, as the node does when it fell behind. */
    notifyError(subscriptionId: string, message: string): void {
        this.socket?.send(
            JSON.stringify({
                jsonrpc: "2.0",
                method: LIGHT_CLIENT_METHODS.notification,
                params: {
                    subscription: subscriptionId,
                    error: { code: -32000, message }
                }
            })
        );
    }

    /** Answers every later request of `method` with `answer`. */
    answerRequests(method: string, answer: ScriptedAnswer): void {
        this.answers.set(method, answer);
    }

    /** Answers the next request of `method` with `answer`, and the ones after it as before. */
    answerNextRequest(method: string, answer: ScriptedAnswer): void {
        this.nextAnswers.set(method, [
            ...(this.nextAnswers.get(method) ?? []),
            answer
        ]);
    }

    /** Holds the answer of every later request of `method`; the returned function answers the held ones and stops holding. */
    holdRequests(method: string): () => void {
        const held: (() => void)[] = [];
        this.heldMethods.set(method, held);
        return () => {
            this.heldMethods.delete(method);
            for (const answer of held) answer();
        };
    }

    /** How many requests of `method` the node received. */
    requestCount(method: string): number {
        return this.requests.filter((request) => request.method === method)
            .length;
    }

    /** Drops every open socket; the server goes on listening, so a client can connect again. */
    dropSockets(): void {
        for (const socket of this.server.clients) socket.terminate();
    }

    async close(): Promise<void> {
        this.dropSockets();
        this.server.close();
        await once(this.server, "close");
    }

    private onRequest(socket: WebSocket, data: unknown): void {
        const { id, method, params } = JSON.parse(String(data)) as {
            id: RequestId;
            method: string;
            params: unknown[];
        };
        this.requests.push({ method, params });
        const held = this.heldMethods.get(method);
        if (held) {
            held.push(() => this.answerNow(socket, id, method, params));
            return;
        }
        this.answerNow(socket, id, method, params);
    }

    private answerNow(
        socket: WebSocket,
        id: RequestId,
        method: string,
        params: unknown[]
    ): void {
        const answer = (body: object) =>
            socket.send(JSON.stringify({ jsonrpc: "2.0", id, ...body }));
        const scripted =
            this.nextAnswers.get(method)?.shift() ?? this.answers.get(method);
        if (scripted) answer(scripted);
        else if (method === "eth_chainId") answer({ result: "0x1" });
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
