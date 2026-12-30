// @spec-test-coverage-ignore: shared fixture triggers production behavior; executable evidence belongs to its calling test declarations
import {
    LIGHT_CLIENT_METHODS,
    type LightClientSubscription
} from "@/evm/p2pRuntime/rpcNodes/lightClient/lightClientWire";
import {
    peer3CallProof,
    peer3CallProofPush
} from "@test/fixtures/lightClient/peer3CallProof";
import { toQuantity, ZeroAddress } from "ethers";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { type WebSocket, WebSocketServer } from "ws";

/** A JSON-RPC request id of the connected socket. */
type RequestId = number | string;

/** How the node answers a request: with a result or a JSON-RPC error. */
export type ScriptedAnswer =
    | { result: unknown }
    | { error: { code: number; message: string } };

/** What the node answers a method no script names: also the id of a `newHeads` subscription. */
const DEFAULT_RESULT = "0x1";

/** The id of the subscription {@link ScriptedLightClientNode.serveRecordedBlock} answers. */
export const RECORDED_BLOCK_SUBSCRIPTION = "recorded block";

/** A light client subscribe the node holds: the test answers it. */
export type HeldSubscribe = {
    address: string;
    topics: string[];
    wholeContracts: string[];
    keys: string[];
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
    /** Whether the subscribe of no contract gets the block {@link peer3CallProof} recorded. */
    private servesRecordedBlock = false;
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

    /** Pushes the head of block `blockNumber` to the socket's `newHeads` subscription. */
    notifyHead(blockNumber: number): void {
        this.socket?.send(
            JSON.stringify({
                jsonrpc: "2.0",
                method: "eth_subscription",
                params: {
                    subscription: DEFAULT_RESULT,
                    result: { number: toQuantity(blockNumber) }
                }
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

    /**
     * Lists the light client endpoints, pushes the block
     * {@link peer3CallProof} recorded, and its head, to a provider that follows no contract,
     * and proves what was recorded of it.
     */
    serveRecordedBlock(): void {
        this.answerRequests("rpc_methods", {
            result: {
                methods: [
                    LIGHT_CLIENT_METHODS.subscribe,
                    LIGHT_CLIENT_METHODS.unsubscribe
                ]
            }
        });
        this.answerRequests("state_getReadProof", {
            result: { at: peer3CallProof.hash, proof: peer3CallProof.proof }
        });
        this.servesRecordedBlock = true;
        if (this.requestCount("eth_subscribe") > 0)
            this.notifyHead(peer3CallProof.number);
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
            const [{ address, topics, wholeContracts, keys }] = params as [
                LightClientSubscription
            ];
            if (this.servesRecordedBlock && address === ZeroAddress) {
                answer({ result: RECORDED_BLOCK_SUBSCRIPTION });
                this.notify(RECORDED_BLOCK_SUBSCRIPTION, peer3CallProofPush);
                return;
            }
            this.subscribes.push({
                address,
                topics,
                wholeContracts,
                keys,
                reply: (subscriptionId) => answer({ result: subscriptionId }),
                fail: (message) => answer({ error: { code: -32000, message } })
            });
        } else if (method === LIGHT_CLIENT_METHODS.unsubscribe)
            answer({ result: true });
        else {
            answer({ result: DEFAULT_RESULT });
            if (this.servesRecordedBlock && method === "eth_subscribe")
                this.notifyHead(peer3CallProof.number);
        }
    }
}
