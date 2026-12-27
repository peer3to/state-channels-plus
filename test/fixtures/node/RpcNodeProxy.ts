// @spec-test-coverage-ignore: test-owned WebSocket proxy in front of the test node; executable evidence belongs to its calling test declarations
import { toQuantity } from "ethers";
import { once } from "node:events";
import { type RawData, WebSocket, WebSocketServer } from "ws";

/** A JSON-RPC method name, e.g. `eth_sendRawTransaction`. */
type JsonRpcMethod = string;

/** A JSON-RPC request or response id. */
type JsonRpcId = number | string;

/** A subscription notification held at the proxy, and the log's transaction. */
type WithheldNotification = { transactionHash: unknown; send: () => void };

/** The `error` object of a JSON-RPC error answer. */
type JsonRpcErrorObject = { code: number; message: string; data?: unknown };

/** JSON-RPC's internal error, as Besu sends it: no revert data. */
const NODE_INTERNAL_ERROR: JsonRpcErrorObject = {
    code: -32603,
    message: "Internal error"
};

/** Hardhat's answer to a revert without a reason: -32603 with data "0x". */
const HARDHAT_REVERT_ERROR: JsonRpcErrorObject = {
    code: -32603,
    message: "Error: Transaction reverted without a reason string",
    data: {
        message: "Error: Transaction reverted without a reason string",
        data: "0x"
    }
};

/** The `lightClient_watchStorage` method, whose request {@link RpcNodeProxy.limitWatchedKeys} rewrites. */
const WATCH_STORAGE_METHOD = "lightClient_watchStorage";

/** A watch the proxy asked of the node for a subset of the keys, and the proof it fetched for all of them. */
type LimitedWatch = {
    /** The id of the proxy's own `state_getReadProof` request. */
    proofId: JsonRpcId;
    /** The node's answer to the watch, once it arrived. */
    watchReply?: { result?: unknown; error?: unknown };
    /** The node's answer to the proof request, once it arrived. */
    proofReply?: { result?: unknown; error?: unknown };
};

/** One request a client sent through the proxy. */
export type ForwardedRequest = { method: JsonRpcMethod; params: unknown };

/**
 * A request or notification as a proxy recorded it: `sequence` orders it
 * among every proxy's records in this process, `at` is when it passed (Unix
 * milliseconds).
 */
export type RecordedMessage = ForwardedRequest & {
    sequence: number;
    at: number;
    /**
     * How the node answered a request: `"result"`, or the error it replied
     * with. Unset while unanswered, for a reply the proxy made itself, and for
     * notifications.
     */
    reply?: "result" | { error: unknown };
    /** The node's result for a method in {@link KEPT_RESULT_METHODS}, when it answered with one. */
    replyValue?: unknown;
    /** For a notification: the length in bytes of the frame sent to the client. */
    frameBytes?: number;
};

/** The requests whose result the proxy keeps with the record: gas estimates, sent transactions and their receipts. */
const KEPT_RESULT_METHODS: ReadonlySet<string> = new Set([
    "eth_estimateGas",
    "eth_sendRawTransaction",
    "eth_getTransactionReceipt"
]);

/** The sequence number of the next record, shared by every proxy in this process. */
let nextRecordSequence = 0;

function record(
    method: JsonRpcMethod,
    params: unknown,
    frameBytes?: number
): RecordedMessage {
    return {
        method,
        params,
        sequence: nextRecordSequence++,
        at: Date.now(),
        frameBytes
    };
}

/** The bytes of one WebSocket frame. */
function frameBytes(data: RawData): number {
    if (Array.isArray(data))
        return data.reduce((total, chunk) => total + chunk.length, 0);
    return data instanceof ArrayBuffer ? data.byteLength : data.length;
}

/** The method, id and params of a JSON-RPC request, or the id of a response. */
function readJsonRpcFrame(data: RawData): {
    method?: JsonRpcMethod;
    id?: JsonRpcId;
    params?: unknown;
    result?: unknown;
    error?: unknown;
} {
    try {
        const message: unknown = JSON.parse(data.toString());
        if (typeof message !== "object" || message === null) return {};
        const method =
            "method" in message && typeof message.method === "string"
                ? message.method
                : undefined;
        const id =
            "id" in message &&
            (typeof message.id === "number" || typeof message.id === "string")
                ? message.id
                : undefined;
        const params = "params" in message ? message.params : undefined;
        const result = "result" in message ? message.result : undefined;
        const error = "error" in message ? message.error : undefined;
        return { method, id, params, result, error };
    } catch {
        // not JSON: forwarded unread
        return {};
    }
}

/** The transaction hash of the log an eth_subscription notification carries. */
function notifiedTransactionHash(params: unknown): unknown {
    if (typeof params !== "object" || params === null || !("result" in params))
        return undefined;
    const { result } = params;
    if (typeof result !== "object" || result === null) return undefined;
    return "transactionHash" in result ? result.transactionHash : undefined;
}

/** The [fromBlock, toBlock] of an eth_getLogs request, from its hex bounds. */
function logBounds(params: unknown): [number, number] | undefined {
    if (!Array.isArray(params)) return undefined;
    const [filter]: unknown[] = params;
    if (
        typeof filter !== "object" ||
        filter === null ||
        !("fromBlock" in filter) ||
        !("toBlock" in filter) ||
        typeof filter.fromBlock !== "string" ||
        typeof filter.toBlock !== "string"
    )
        return undefined;
    return [Number(filter.fromBlock), Number(filter.toBlock)];
}

/** The [fromBlock, toBlock] of each eth_getLogs among `requests`, in order. */
function toLogWindows(requests: ForwardedRequest[]): [number, number][] {
    return requests
        .filter((request) => request.method === "eth_getLogs")
        .map((request) => {
            const bounds = logBounds(request.params);
            if (!bounds) throw new Error("eth_getLogs without block bounds");
            return bounds;
        });
}

/** Blocks an eth_getLogs request spans; 0 without explicit bounds. */
function logSpan(params: unknown): number {
    const bounds = logBounds(params);
    return bounds ? bounds[1] - bounds[0] + 1 : 0;
}

/**
 * A WebSocket proxy in front of one RPC node, so a test can stand it in for
 * a separate node. `cut()` drops every socket through it and refuses new ones
 * until `restore()`; `blackhole()` keeps sockets open but forwards nothing.
 * Per-method faults hold, swallow or fail requests, or hold or swallow
 * replies. It acts only on the sockets through it: the node's state and
 * every other client of the node are untouched.
 */
export class RpcNodeProxy {
    /** JSON-RPC methods clients sent to this proxy, in order, forwarded or not. */
    readonly forwardedMethods: JsonRpcMethod[] = [];
    /** The requests behind {@link forwardedMethods}, with their params. */
    readonly forwardedRequests: RecordedMessage[] = [];
    /** The notifications of the node this proxy sent on to a client, in order. */
    readonly sentNotifications: RecordedMessage[] = [];
    /** Bytes of every request frame clients sent to this proxy. */
    requestBytes = 0;
    /** Bytes of every reply frame the node sent back, notifications not included. */
    replyBytes = 0;
    private readonly server: WebSocketServer;
    private readonly upstreamUrl: string;
    /** Each client socket and its upstream socket to the node. */
    private readonly links = new Map<WebSocket, WebSocket>();
    /** Methods whose requests are recorded but never forwarded. */
    private readonly swallowedMethods = new Set<JsonRpcMethod>();
    /** Methods whose requests are forwarded but whose replies are dropped. */
    private readonly swallowedReplyMethods = new Set<JsonRpcMethod>();
    /** Ids of forwarded requests whose replies are dropped. */
    private readonly swallowedReplyIds = new Set<JsonRpcId>();
    /** Method -> the replies to its requests waiting here until released. */
    private readonly heldReplyMethods = new Map<
        JsonRpcMethod,
        (() => void)[]
    >();
    /** Request id -> the held replies it joins when it is answered. */
    private readonly heldReplyIds = new Map<JsonRpcId, (() => void)[]>();
    /** Method -> how many of its next requests this proxy answers with an error. */
    private readonly failingMethods = new Map<JsonRpcMethod, number>();
    /** Method -> how many of its next requests pass before one fails. */
    private readonly delayedFailures = new Map<JsonRpcMethod, number>();
    /** Method -> the -32603 error its next request is answered with. */
    private readonly internallyFailingMethods = new Map<
        JsonRpcMethod,
        JsonRpcErrorObject
    >();
    /** Method -> the error this proxy answers every request of it with, unforwarded. */
    private readonly rejectedMethods = new Map<
        JsonRpcMethod,
        JsonRpcErrorObject
    >();
    /** Method -> the block tag and the error this proxy answers every request of it at that tag with, unforwarded. */
    private readonly rejectedAtBlockTags = new Map<
        JsonRpcMethod,
        { blockTag: unknown; error: JsonRpcErrorObject }
    >();
    /** Method -> the error {@link failRequests} answers it with instead of -32000 "request failed". */
    private readonly failingMethodErrors = new Map<
        JsonRpcMethod,
        JsonRpcErrorObject
    >();
    /** Requests this proxy answered with an error, in order. */
    private readonly failedRequests: ForwardedRequest[] = [];
    /** Method -> the result this proxy answers its requests with, unforwarded. */
    private readonly answeredMethods = new Map<JsonRpcMethod, unknown>();
    /** Methods {@link answeredMethods} answers only once. */
    private readonly answeredOnceMethods = new Set<JsonRpcMethod>();
    /** The keys of each watch this proxy asked the node for, in order, after {@link limitWatchedKeys}. */
    readonly limitedWatches: string[][] = [];
    /** Picks the keys a watch asks the node for; undefined while watches pass unchanged. */
    private watchedKeysLimit?: (keys: string[]) => string[];
    /** Id of the next `state_getReadProof` request this proxy sends the node itself. */
    private nextOwnProofId = 0;
    /** Most blocks an eth_getLogs may span before this proxy rejects it. */
    private maxLogSpan?: number;
    /**
     * Method -> its requests waiting here until their hold is released, and
     * how many more of its requests the hold takes.
     */
    private readonly heldMethods = new Map<
        JsonRpcMethod,
        { forwards: (() => void)[]; remaining: number }
    >();
    /**
     * Subscription notifications kept here until released, with the
     * transaction hash of the log each carries; undefined while they pass.
     */
    private withheldNotifications?: WithheldNotification[];
    /** The block `latest` reads as while {@link stallHead} holds the head. */
    private stalledHeight?: number;
    /** Method -> the sends of its notifications waiting here until released. */
    private readonly heldNotifications = new Map<
        JsonRpcMethod,
        (() => void)[]
    >();
    /**
     * Method -> what this proxy sends in place of the `params` of each of
     * its notifications; `undefined` drops the notification.
     */
    private readonly notificationChanges = new Map<
        JsonRpcMethod,
        (params: unknown) => unknown
    >();
    private isCut = false;
    private isBlackholed = false;

    private constructor(server: WebSocketServer, upstreamUrl: string) {
        this.server = server;
        this.upstreamUrl = upstreamUrl;
        server.on("connection", (client) => this.link(client));
    }

    /** A proxy on a free local port to the node at `nodeUrl` (http or ws). */
    static async start(nodeUrl: string): Promise<RpcNodeProxy> {
        const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
        await once(server, "listening");
        return new RpcNodeProxy(server, nodeUrl.replace(/^http/i, "ws"));
    }

    get url(): string {
        const address = this.server.address();
        if (!address || typeof address === "string")
            throw new Error("Expected the proxy's TCP address");
        return `ws://127.0.0.1:${address.port}`;
    }

    /** Drop every open socket and refuse new ones until {@link restore}. */
    cut(): void {
        this.isCut = true;
        for (const [client, upstream] of this.links) {
            client.terminate();
            upstream.terminate();
        }
        this.links.clear();
    }

    /**
     * Record `method`'s requests but never forward them, so a request stays
     * in flight on this proxy until the test cuts it.
     */
    swallowRequests(method: JsonRpcMethod): void {
        this.swallowedMethods.add(method);
    }

    /** Forward `method`'s requests but drop the node's replies to them. */
    swallowReplies(method: JsonRpcMethod): void {
        this.swallowedReplyMethods.add(method);
    }

    /** Answer the next `method` request with a final JSON-RPC error (-32000), unforwarded. */
    failNextRequest(method: JsonRpcMethod): void {
        this.failingMethods.set(method, 1);
    }

    /**
     * Answer the next `method` request, unforwarded, with JSON-RPC's internal
     * error, as Besu does for a call at a head block it has not stored yet.
     */
    failNextRequestInternally(method: JsonRpcMethod): void {
        this.internallyFailingMethods.set(method, NODE_INTERNAL_ERROR);
    }

    /**
     * Answer the next `method` request, unforwarded, with a revert as
     * Hardhat sends it: JSON-RPC's internal error carrying revert data.
     */
    revertNextRequestInternally(method: JsonRpcMethod): void {
        this.internallyFailingMethods.set(method, HARDHAT_REVERT_ERROR);
    }

    /** Let `passing` `method` requests through, then fail the next one. */
    failRequestAfter(method: JsonRpcMethod, passing: number): void {
        this.delayedFailures.set(method, passing);
    }

    /** How many `method` requests this proxy answered with an error. */
    failedCount(method: JsonRpcMethod): number {
        return this.failedRequests.filter((failed) => failed.method === method)
            .length;
    }

    /** The [fromBlock, toBlock] of every eth_getLogs this proxy failed, in order. */
    failedLogWindows(): [number, number][] {
        return toLogWindows(this.failedRequests);
    }

    /** Answer every `method` request with `error`, unforwarded, as a node that does not serve it. */
    rejectRequests(method: JsonRpcMethod, error: JsonRpcErrorObject): void {
        this.rejectedMethods.set(method, error);
    }

    /**
     * Answer every `method` request whose last param is `blockTag` with
     * `error`, unforwarded; the same method at another block is forwarded.
     */
    rejectRequestsAtBlockTag(
        method: JsonRpcMethod,
        blockTag: unknown,
        error: JsonRpcErrorObject
    ): void {
        this.rejectedAtBlockTags.set(method, { blockTag, error });
    }

    /**
     * Answer every `method` request with `error` until
     * {@link stopFailingRequests}; by default an unnamed error (-32000).
     */
    failRequests(method: JsonRpcMethod, error?: JsonRpcErrorObject): void {
        this.failingMethods.set(method, Number.POSITIVE_INFINITY);
        if (error) this.failingMethodErrors.set(method, error);
    }

    stopFailingRequests(method: JsonRpcMethod): void {
        this.failingMethods.delete(method);
        this.failingMethodErrors.delete(method);
    }

    /** Answer every `method` request with `result` itself, unforwarded. */
    answerRequests(method: JsonRpcMethod, result: unknown): void {
        this.answeredMethods.set(method, result);
        this.answeredOnceMethods.delete(method);
    }

    /** Answer the next `method` request with `result` itself, unforwarded. */
    answerNextRequest(method: JsonRpcMethod, result: unknown): void {
        this.answeredMethods.set(method, result);
        this.answeredOnceMethods.add(method);
    }

    /** Forward `method`'s requests to the node again after {@link answerRequests}. */
    stopAnsweringRequests(method: JsonRpcMethod): void {
        this.answeredMethods.delete(method);
        this.answeredOnceMethods.delete(method);
    }

    /**
     * Ask the node to watch only `limit(keys)` of the keys of each
     * `lightClient_watchStorage` request, as a node at its cap of watched keys
     * would, while the client still gets a read proof of all the keys it
     * asked: the proxy fetches it from the node at the same block. The
     * client gets the node's real `watched`. The returned function stops the
     * limit. A watch at the node's best block (no block hash) is not limited.
     */
    limitWatchedKeys(limit: (keys: string[]) => string[]): () => void {
        this.watchedKeysLimit = limit;
        return () => {
            if (this.watchedKeysLimit === limit)
                this.watchedKeysLimit = undefined;
        };
    }

    /** Reject eth_getLogs requests spanning more than `maxSpan` blocks. */
    rejectLogSpansAbove(maxSpan: number): void {
        this.maxLogSpan = maxSpan;
    }

    /** The [fromBlock, toBlock] of every eth_getLogs request, in order. */
    forwardedLogWindows(): [number, number][] {
        return toLogWindows(this.forwardedRequests);
    }

    /** How many `method` requests clients sent through this proxy. */
    forwardedCount(method: JsonRpcMethod): number {
        return this.forwardedMethods.filter((sent) => sent === method).length;
    }

    /**
     * Keep the next `count` of `method`'s requests (every one when omitted)
     * at the proxy until the returned release runs, then forward them.
     */
    holdRequests(
        method: JsonRpcMethod,
        count = Number.POSITIVE_INFINITY
    ): () => void {
        const hold = { forwards: [] as (() => void)[], remaining: count };
        this.heldMethods.set(method, hold);
        return () => {
            if (this.heldMethods.get(method) === hold)
                this.heldMethods.delete(method);
            for (const forward of hold.forwards.splice(0)) forward();
        };
    }

    /**
     * Keep the node's replies to `method` at the proxy until the returned
     * release sends them; `heldReplies` counts the ones waiting.
     */
    holdReplies(method: JsonRpcMethod): {
        heldReplies: () => number;
        release: () => void;
    } {
        const sends: (() => void)[] = [];
        this.heldReplyMethods.set(method, sends);
        return {
            heldReplies: () => sends.length,
            release: () => {
                if (this.heldReplyMethods.get(method) === sends)
                    this.heldReplyMethods.delete(method);
                // replies still in flight pass straight through
                for (const [id, held] of this.heldReplyIds)
                    if (held === sends) this.heldReplyIds.delete(id);
                for (const send of sends.splice(0)) send();
            }
        };
    }

    /**
     * Keep the node's subscription notifications at the proxy until
     * `release` sends the one carrying the log of a transaction; `holds`
     * tells whether one is kept; `stop` lets later notifications pass again
     * and keeps the withheld ones.
     */
    withholdNotifications(): {
        holds: (transactionHash: string) => boolean;
        release: (transactionHash: string) => void;
        stop: () => void;
    } {
        const withheld: WithheldNotification[] = [];
        this.withheldNotifications = withheld;
        return {
            holds: (transactionHash) =>
                withheld.some(
                    (notification) =>
                        notification.transactionHash === transactionHash
                ),
            release: (transactionHash) => {
                const index = withheld.findIndex(
                    (notification) =>
                        notification.transactionHash === transactionHash
                );
                if (index < 0)
                    throw new Error(
                        `No withheld notification for ${transactionHash}`
                    );
                withheld.splice(index, 1)[0].send();
            },
            stop: () => {
                if (this.withheldNotifications === withheld)
                    this.withheldNotifications = undefined;
            }
        };
    }

    /**
     * Act as a node whose head stopped at `height` until the returned resume:
     * the block number and the latest block read as that block, a block
     * above it reads as no block, no subscription notification passes, and
     * the node lists no methods, so no light client reads past the stall.
     * Notifications from the stall are dropped; other reads still reach the
     * node.
     */
    stallHead(height: number): () => void {
        this.answerRequests("eth_blockNumber", toQuantity(height));
        this.answerRequests("rpc_methods", { methods: [] });
        this.stalledHeight = height;
        const notifications = this.withholdNotifications();
        return () => {
            this.stopAnsweringRequests("eth_blockNumber");
            this.stopAnsweringRequests("rpc_methods");
            this.stalledHeight = undefined;
            notifications.stop();
        };
    }

    /**
     * Send `change(params)` in place of the `params` of every `method`
     * notification of the node; a notification `change` answers `undefined`
     * for is dropped.
     */
    changeNotifications(
        method: JsonRpcMethod,
        change: (params: unknown) => unknown
    ): void {
        this.notificationChanges.set(method, change);
    }

    /** Send every open client a `method` notification with `params`, as if the node had pushed it. */
    pushNotification(method: JsonRpcMethod, params: unknown): void {
        const frame = JSON.stringify({ jsonrpc: "2.0", method, params });
        for (const client of this.links.keys())
            if (client.readyState === WebSocket.OPEN) client.send(frame);
    }

    /**
     * Keep the node's `method` notifications at the proxy until `release`
     * sends them on in order; later ones pass again.
     */
    holdNotifications(method: JsonRpcMethod): { release: () => void } {
        const held: (() => void)[] = [];
        this.heldNotifications.set(method, held);
        return {
            release: () => {
                if (this.heldNotifications.get(method) === held)
                    this.heldNotifications.delete(method);
                for (const send of held.splice(0)) send();
            }
        };
    }

    /** Send `method`'s notifications on as the node sent them, after {@link changeNotifications}. */
    stopChangingNotifications(method: JsonRpcMethod): void {
        this.notificationChanges.delete(method);
    }

    /** Keep every socket open but forward nothing in either direction. */
    blackhole(): void {
        this.isBlackholed = true;
    }

    /** Undo {@link cut} and {@link blackhole}. */
    restore(): void {
        this.isCut = false;
        this.isBlackholed = false;
    }

    async close(): Promise<void> {
        this.cut();
        await new Promise<void>((resolve) =>
            this.server.close(() => resolve())
        );
    }

    /** The [subscription, keys, block hash] of a watch {@link limitWatchedKeys} limits; undefined for any other request. */
    private limitedWatchAt(
        method: JsonRpcMethod | undefined,
        params: unknown
    ): [unknown, string[], string] | undefined {
        if (method !== WATCH_STORAGE_METHOD || !this.watchedKeysLimit)
            return undefined;
        if (!Array.isArray(params)) return undefined;
        const [subscription, keys, at]: unknown[] = params;
        if (!Array.isArray(keys) || typeof at !== "string") return undefined;
        return [subscription, keys as string[], at];
    }

    private link(client: WebSocket): void {
        if (this.isCut) {
            client.terminate();
            return;
        }
        const upstream = new WebSocket(this.upstreamUrl);
        this.links.set(client, upstream);
        // client frames sent before the node socket opened
        const pending: { data: RawData; isBinary: boolean }[] = [];
        // the requests on this link the node has not answered yet, by their id
        const awaitingReply = new Map<JsonRpcId, RecordedMessage>();
        // the limited watches on this link by the id of the client's watch
        const limitedWatches = new Map<JsonRpcId, LimitedWatch>();
        const answerLimitedWatch = (id: JsonRpcId, limited: LimitedWatch) => {
            const { watchReply, proofReply } = limited;
            if (!watchReply || !proofReply) return;
            limitedWatches.delete(id);
            const failure = watchReply.error ?? proofReply.error;
            const watched = watchReply.result as { proof?: unknown };
            const proven = proofReply.result as { proof?: unknown };
            const answer =
                failure === undefined
                    ? { result: { ...watched, proof: proven.proof } }
                    : { error: failure };
            if (client.readyState === WebSocket.OPEN)
                client.send(JSON.stringify({ jsonrpc: "2.0", id, ...answer }));
        };
        const end = () => {
            this.links.delete(client);
            client.terminate();
            upstream.terminate();
        };
        const forward = (data: RawData, isBinary: boolean) => {
            if (upstream.readyState === WebSocket.OPEN)
                upstream.send(data, { binary: isBinary });
            else pending.push({ data, isBinary });
        };
        client.on("message", (data, isBinary) => {
            const { method, id, params } = readJsonRpcFrame(data);
            this.requestBytes += frameBytes(data);
            if (method) {
                this.forwardedMethods.push(method);
                const recorded = record(method, params);
                this.forwardedRequests.push(recorded);
                if (id !== undefined) awaitingReply.set(id, recorded);
            }
            // recorded, then lost: the path to the node is dead
            if (this.isBlackholed) return;
            if (method && this.swallowedMethods.has(method)) return;
            const reply = (answer: object) =>
                client.send(JSON.stringify({ jsonrpc: "2.0", id, ...answer }));
            const passing = method
                ? this.delayedFailures.get(method)
                : undefined;
            if (method && id !== undefined && passing !== undefined) {
                if (passing === 0) {
                    this.delayedFailures.delete(method);
                    this.failingMethods.set(method, 1);
                } else this.delayedFailures.set(method, passing - 1);
            }
            const internalError = method
                ? this.internallyFailingMethods.get(method)
                : undefined;
            if (method && id !== undefined && internalError) {
                this.internallyFailingMethods.delete(method);
                this.failedRequests.push({ method, params });
                reply({ error: internalError });
                return;
            }
            const rejection = method
                ? this.rejectedMethods.get(method)
                : undefined;
            if (method && id !== undefined && rejection) {
                this.failedRequests.push({ method, params });
                reply({ error: rejection });
                return;
            }
            const rejectedAtTag = method
                ? this.rejectedAtBlockTags.get(method)
                : undefined;
            if (
                method &&
                id !== undefined &&
                rejectedAtTag &&
                Array.isArray(params) &&
                params.at(-1) === rejectedAtTag.blockTag
            ) {
                this.failedRequests.push({ method, params });
                reply({ error: rejectedAtTag.error });
                return;
            }
            const failures = method
                ? this.failingMethods.get(method)
                : undefined;
            if (method && id !== undefined && failures) {
                if (failures === 1) this.failingMethods.delete(method);
                else this.failingMethods.set(method, failures - 1);
                this.failedRequests.push({ method, params });
                // -32000 with no "header not found": an answer no rule names,
                // asked again for the provider's passes and then final
                // (EIP-1474's -32002 and -32005 fail a read over at once)
                reply({
                    error: this.failingMethodErrors.get(method) ?? {
                        code: -32000,
                        message: "request failed"
                    }
                });
                return;
            }
            if (
                method &&
                id !== undefined &&
                this.answeredMethods.has(method)
            ) {
                reply({ result: this.answeredMethods.get(method) });
                if (this.answeredOnceMethods.delete(method))
                    this.answeredMethods.delete(method);
                return;
            }
            if (
                method === "eth_getLogs" &&
                id !== undefined &&
                this.maxLogSpan !== undefined &&
                logSpan(params) > this.maxLogSpan
            ) {
                reply({
                    error: { code: -32005, message: "block range too large" }
                });
                return;
            }
            const limitedAt = this.limitedWatchAt(method, params);
            if (limitedAt && id !== undefined) {
                const [subscription, keys, at] = limitedAt;
                const asked = this.watchedKeysLimit!(keys);
                this.limitedWatches.push(asked);
                const proofId = `proxy-proof-${this.nextOwnProofId++}`;
                limitedWatches.set(id, { proofId });
                forward(
                    Buffer.from(
                        JSON.stringify({
                            jsonrpc: "2.0",
                            id,
                            method,
                            params: [subscription, asked, at]
                        })
                    ),
                    false
                );
                forward(
                    Buffer.from(
                        JSON.stringify({
                            jsonrpc: "2.0",
                            id: proofId,
                            method: "state_getReadProof",
                            params: [keys, at]
                        })
                    ),
                    false
                );
                return;
            }
            if (
                method &&
                id !== undefined &&
                this.swallowedReplyMethods.has(method)
            )
                this.swallowedReplyIds.add(id);
            const heldReplies = method
                ? this.heldReplyMethods.get(method)
                : undefined;
            if (heldReplies && id !== undefined)
                this.heldReplyIds.set(id, heldReplies);
            // a stalled node has no block above its head
            if (
                method === "eth_getBlockByNumber" &&
                id !== undefined &&
                this.stalledHeight !== undefined &&
                Array.isArray(params) &&
                typeof params[0] === "string" &&
                params[0].startsWith("0x") &&
                Number(params[0]) > this.stalledHeight
            ) {
                reply({ result: null });
                return;
            }
            if (
                method === "eth_getBlockByNumber" &&
                this.stalledHeight !== undefined &&
                Array.isArray(params) &&
                params[0] === "latest"
            ) {
                data = Buffer.from(
                    JSON.stringify({
                        jsonrpc: "2.0",
                        id,
                        method,
                        params: [
                            toQuantity(this.stalledHeight),
                            ...params.slice(1)
                        ]
                    })
                );
                isBinary = false;
            }
            const hold = method ? this.heldMethods.get(method) : undefined;
            if (hold && hold.remaining > 0) {
                hold.remaining -= 1;
                hold.forwards.push(() => forward(data, isBinary));
            } else forward(data, isBinary);
        });
        upstream.on("open", () => {
            for (const frame of pending.splice(0))
                upstream.send(frame.data, { binary: frame.isBinary });
        });
        upstream.on("message", (data, isBinary) => {
            if (this.isBlackholed) return;
            const { method, id, params, result, error } =
                readJsonRpcFrame(data);
            if (!method && id !== undefined) {
                for (const [watchId, limited] of limitedWatches) {
                    if (id !== watchId && id !== limited.proofId) continue;
                    const reply = JSON.parse(data.toString());
                    if (id === watchId) limited.watchReply = reply;
                    else limited.proofReply = reply;
                    answerLimitedWatch(watchId, limited);
                    return;
                }
            }
            const answered =
                !method && id !== undefined ? awaitingReply.get(id) : undefined;
            if (answered && id !== undefined) {
                awaitingReply.delete(id);
                answered.reply = error === undefined ? "result" : { error };
                if (
                    error === undefined &&
                    KEPT_RESULT_METHODS.has(answered.method)
                )
                    answered.replyValue = result;
            }
            if (!method && id !== undefined && this.swallowedReplyIds.has(id))
                return;
            const send = () => {
                if (client.readyState === WebSocket.OPEN)
                    client.send(data, { binary: isBinary });
            };
            if (method === "eth_subscription" && this.withheldNotifications) {
                this.withheldNotifications.push({
                    transactionHash: notifiedTransactionHash(params),
                    send
                });
                return;
            }
            if (method && id === undefined) {
                const change = this.notificationChanges.get(method);
                const sentParams = change ? change(params) : params;
                if (sentParams === undefined) return;
                const changedFrame = JSON.stringify({
                    jsonrpc: "2.0",
                    method,
                    params: sentParams
                });
                const deliver = () => {
                    this.sentNotifications.push(
                        record(
                            method,
                            sentParams,
                            change
                                ? Buffer.byteLength(changedFrame)
                                : frameBytes(data)
                        )
                    );
                    if (change && client.readyState === WebSocket.OPEN)
                        client.send(changedFrame);
                    else send();
                };
                const held = this.heldNotifications.get(method);
                if (held) held.push(deliver);
                else deliver();
                return;
            }
            this.replyBytes += frameBytes(data);
            const heldReplies =
                !method && id !== undefined
                    ? this.heldReplyIds.get(id)
                    : undefined;
            if (heldReplies && id !== undefined) {
                this.heldReplyIds.delete(id);
                heldReplies.push(send);
            } else send();
        });
        client.on("close", end);
        client.on("error", end);
        upstream.on("close", end);
        upstream.on("error", end);
    }
}
