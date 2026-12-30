import { errorMessage } from "@/utils/errorMessage";
import { LoggerUtils } from "@/utils/LoggerUtils";
import type { Logger } from "@/utils/logging/Logger";
import { getDoublingDelayMs } from "@/utils/retry";
import {
    isError,
    isHexString,
    JsonRpcApiProvider,
    type JsonRpcError,
    type Listener,
    type ProviderEvent,
    type JsonRpcPayload,
    type JsonRpcResult,
    makeError,
    type Network,
    SocketBlockSubscriber,
    type SocketProvider,
    type Subscriber,
    type Subscription,
    WebSocketProvider,
    ZeroAddress
} from "ethers";

/**
 * First reconnect delay after a dropped or refused socket.
 * The value was chosen, not measured or derived.
 */
export const RECONNECT_INITIAL_DELAY_MS = 250;
/**
 * Upper bound of the doubling reconnect delay.
 * The value was chosen, not measured or derived.
 */
const RECONNECT_MAX_DELAY_MS = 5_000;
/**
 * How long one connection attempt may take before it counts as failed.
 * The value was chosen, not measured or derived.
 */
const CONNECT_TIMEOUT_MS = 10_000;
/**
 * How often an open socket proves it still answers.
 * The value was chosen, not measured or derived.
 */
const HEARTBEAT_INTERVAL_MS = 10_000;
/**
 * How long a heartbeat may take before the socket counts as dead.
 * The value was chosen, not measured or derived.
 */
const HEARTBEAT_TIMEOUT_MS = 5_000;
/**
 * Least time between two warnings about one node's failed reconnects.
 * The value was chosen, not measured or derived.
 */
const RECONNECT_WARNING_INTERVAL_MS = 60_000;

/** Marks a request whose socket ended before it answered. */
const SOCKET_ENDED = Symbol("socket ended");

/** JSON-RPC's error code for a node that failed to process a request. */
const JSON_RPC_INTERNAL_ERROR = -32603;

/** Geth's code for a read the node could not serve, e.g. "header not found". */
const JSON_RPC_SERVER_ERROR = -32000;

/** The message of a node that does not have the block a read names. */
const HEADER_NOT_FOUND_MESSAGE = "header not found";

/** The code of a Substrate node that does not know the block a read names (`UnknownBlock`). */
const UNKNOWN_BLOCK_CODE = 4003;

/**
 * The EIP-1474 codes of a request to try later: the resource is unavailable
 * now (-32002), or the endpoint limits its requests (-32005, rate limiting).
 */
const TRY_LATER_CODES: ReadonlySet<number> = new Set([-32002, -32005]);

/**
 * Error codes of a node that does not serve a method: JSON-RPC's "method not
 * found", and the "method not supported" Hardhat answers with.
 */
const METHOD_NOT_SERVED_CODES: ReadonlySet<number> = new Set([-32601, -32004]);

/**
 * Sends a signed transaction. Its internal error never fails over: the node
 * may have pooled the transaction, and a second send can fail it twice.
 */
const SEND_TRANSACTION_METHOD = "eth_sendRawTransaction";

/** The method of a log read; the state check of its first block goes with it. */
const GET_LOGS_METHOD = "eth_getLogs";

/** The errors of reads a node could not answer now: no answer about the request. */
const unansweredErrors = new WeakSet<Error>();

/** The errors of reads a node answered with a failed execution: the chain's answer. */
const executionFailureErrors = new WeakSet<Error>();

/** The errors of requests a node answered that it does not serve the method. */
const methodNotServedErrors = new WeakSet<Error>();

/**
 * The errors of reads a node answered with an error no rule here names: no
 * revert data, no listed execution failure, not "cannot answer now" and not
 * an unserved method. It may be fixed or temporary.
 */
const unlistedAnswerErrors = new WeakSet<Error>();

/**
 * Whether `error` is a node's answer to a read that says it cannot answer
 * now, not an answer about the request: its internal error without revert
 * data (Besu sends it e.g. for a call at a head block whose state it has not
 * stored yet), "header not found", an unknown block, or an EIP-1474 code to
 * try later (resource unavailable, limit exceeded). Another node of the
 * chain, or the same node later, can answer.
 */
export function isCannotAnswerNow(error: unknown): boolean {
    return error instanceof Error && unansweredErrors.has(error);
}

/**
 * Whether `error` is a node's answer that the call's execution failed
 * without reverting (e.g. out of gas), recognized by the chain's listed
 * messages. The chain's answer: another node gives the same one.
 */
export function isExecutionFailure(error: unknown): boolean {
    return error instanceof Error && executionFailureErrors.has(error);
}

/** Whether `error` is a node's answer that it does not serve the method. */
export function isMethodNotServed(error: unknown): boolean {
    return error instanceof Error && methodNotServedErrors.has(error);
}

/**
 * Whether `error` is a node's answer to a read that no rule here names (see
 * `unlistedAnswerErrors`). The provider asks again for its remaining passes,
 * and passes the answer on as final after the last one.
 */
export function isUnlistedNodeAnswer(error: unknown): boolean {
    return error instanceof Error && unlistedAnswerErrors.has(error);
}

/**
 * Whether `error` is the chain's revert of a call: ethers makes every node
 * answer to a call a CALL_EXCEPTION, so a node answer no rule names, an
 * unserved method and a listed execution failure (out of gas) are no
 * revert.
 */
export function isRevert(error: unknown): boolean {
    return (
        isError(error, "CALL_EXCEPTION") &&
        !isUnlistedNodeAnswer(error) &&
        !isMethodNotServed(error) &&
        !isExecutionFailure(error)
    );
}

/**
 * Marks `converted`, the error ethers made of the JSON-RPC `error` answering
 * `payload`, as a node's answer of its kind. A read's answer that says the
 * node cannot serve it now marks a node fault, and one that carries a listed
 * execution failure marks the chain's answer. The light client marks its
 * local answers here too, so callers see them as they see the node's.
 */
export function markNodeAnswer(
    payload: JsonRpcPayload,
    error: JsonRpcError,
    converted: Error,
    executionFailureMessages: readonly string[]
): void {
    if (payload.method !== SEND_TRANSACTION_METHOD) {
        const { code, message = "" } = error.error;
        if (code === JSON_RPC_INTERNAL_ERROR && !hasRevertData(error)) {
            // out of gas arrives as an internal error without data, as
            // pruned state does: the chain's listed messages tell them apart
            if (isExecutionFailureMessage(message, executionFailureMessages))
                executionFailureErrors.add(converted);
            else unansweredErrors.add(converted);
        } else if (
            (code === JSON_RPC_SERVER_ERROR &&
                message.includes(HEADER_NOT_FOUND_MESSAGE)) ||
            code === UNKNOWN_BLOCK_CODE ||
            TRY_LATER_CODES.has(code)
        )
            unansweredErrors.add(converted);
        else if (!hasRevertData(error) && !METHOD_NOT_SERVED_CODES.has(code))
            unlistedAnswerErrors.add(converted);
    }
    if (METHOD_NOT_SERVED_CODES.has(error.error.code))
        methodNotServedErrors.add(converted);
}

/** Whether `message` starts with one of the chain's listed execution failures. */
function isExecutionFailureMessage(
    message: string,
    executionFailureMessages: readonly string[]
): boolean {
    return executionFailureMessages.some((listed) =>
        message.startsWith(listed)
    );
}

/**
 * Whether a JSON-RPC error carries revert data: a hex `data`, or a `data`
 * object holding one. Hardhat answers every revert with -32603 and such
 * data, "0x" included; Besu's internal error has none.
 */
function hasRevertData({ error }: JsonRpcError): boolean {
    const { data } = error;
    if (isHexString(data)) return true;
    return (
        typeof data === "object" &&
        data !== null &&
        "data" in data &&
        isHexString(data.data)
    );
}

/**
 * The first block a log read covers, as the hex quantity the read names, or
 * undefined when the filter names no number there (a `blockHash` filter, a
 * tag such as `latest`).
 */
function logWindowStartOf(params: unknown[]): string | undefined {
    const [filter] = params;
    if (typeof filter !== "object" || filter === null) return undefined;
    const fromBlock = "fromBlock" in filter ? filter.fromBlock : undefined;
    return typeof fromBlock === "string" &&
        isHexString(fromBlock) &&
        fromBlock.length > 2
        ? fromBlock
        : undefined;
}

/**
 * Called with each open socket of a node. `reopened` is false for the call
 * made at registration on an already open socket, and true for every socket
 * opened after registration: events may have been missed before it.
 */
export type RpcNodeSocketWatcher = (
    socket: NodeSocket,
    reopened: boolean
) => void;

/** The method of a JSON-RPC notification a node pushes, e.g. `lightClient_storage`. */
type NotificationMethod = string;

/** Called with the `params` of each notification of one method. */
export type NodeNotificationListener = (params: unknown) => void;

/** One open socket and the end of its life. */
type NodeConnection = {
    socket: NodeSocket;
    /** The chain the socket's own network detection found it serving. */
    network: Network;
    ended: Promise<typeof SOCKET_ENDED>;
    hasEnded: boolean;
    /** Ends the connection, e.g. after a failed heartbeat. */
    end: (reason: Error) => void;
    heartbeat: ReturnType<typeof setInterval>;
};

/**
 * The chain every node of one runtime must serve. The first node to connect
 * pins it; a node that serves another chain is refused and keeps retrying.
 */
export type ExpectedChain = { chainId?: bigint };

/** The method and params of `message` when it is a notification: a frame with a method and no id. */
function readNotification(
    message: string
): { method: NotificationMethod; params: unknown } | undefined {
    const frame: unknown = JSON.parse(message);
    if (typeof frame !== "object" || frame === null || "id" in frame)
        return undefined;
    if (!("method" in frame) || typeof frame.method !== "string")
        return undefined;
    return {
        method: frame.method,
        params: "params" in frame ? frame.params : undefined
    };
}

/**
 * No block's time in seconds reaches this (the year 5138); in milliseconds,
 * every block's since 1973 does.
 */
const FIRST_MILLISECOND_TIMESTAMP = 100_000_000_000;

/** Announces a new head with its timestamp in seconds, which ethers leaves out of the event. */
class HeadSubscriber extends SocketBlockSubscriber {
    // Overrides SocketBlockSubscriber._emit, which gives the number only.
    override async _emit(
        provider: SocketProvider,
        head: { number: string; timestamp: string }
    ): Promise<void> {
        const timestamp = Number(head.timestamp);
        await provider.emit(
            "block",
            Number(head.number),
            // Frontier gives a new head's time in milliseconds, though a block read's in seconds
            timestamp < FIRST_MILLISECOND_TIMESTAMP
                ? timestamp
                : Math.floor(timestamp / 1000)
        );
    }
}

/** A node's WebSocket. */
export class NodeSocket extends WebSocketProvider {
    /** The chain's messages of a failed execution that arrives as an internal error without data. */
    private readonly executionFailureMessages: readonly string[];
    /** Who listens to the notifications ethers does not know, by their method. */
    private readonly notificationListeners = new Map<
        NotificationMethod,
        Set<NodeNotificationListener>
    >();

    constructor(url: string, executionFailureMessages: readonly string[]) {
        super(url);
        this.executionFailureMessages = executionFailureMessages;
    }

    /**
     * Calls `listener` with each notification of `method` this socket
     * receives. Returns the function that stops the calls.
     */
    watchNotifications(
        method: NotificationMethod,
        listener: NodeNotificationListener
    ): () => void {
        const listeners = this.notificationListeners.get(method) ?? new Set();
        listeners.add(listener);
        this.notificationListeners.set(method, listeners);
        return () => {
            listeners.delete(listener);
            if (listeners.size === 0) this.notificationListeners.delete(method);
        };
    }

    // Overrides SocketProvider._getSubscriber: a block event carries the
    // block's timestamp too.
    override _getSubscriber(sub: Subscription): Subscriber {
        return sub.type === "block"
            ? new HeadSubscriber(this)
            : super._getSubscriber(sub);
    }

    // Overrides SocketProvider._processMessage: a notification of a watched
    // method goes to its listeners. ethers knows eth_subscription only and
    // reports any other notification as an unexpected message.
    override async _processMessage(message: string): Promise<void> {
        // only a frame that names a watched method is parsed here; ethers
        // parses every frame again
        if (
            this.notificationListeners.size > 0 &&
            [...this.notificationListeners.keys()].some((method) =>
                message.includes(method)
            )
        ) {
            const notification = readNotification(message);
            const listeners = notification
                ? this.notificationListeners.get(notification.method)
                : undefined;
            if (notification && listeners) {
                for (const listener of [...listeners])
                    listener(notification.params);
                return;
            }
        }
        await super._processMessage(message);
    }

    // Overrides JsonRpcApiProvider.send: ethers sends a removed subscription's
    // eth_unsubscribe unawaited, so any failure (e.g. the socket destroyed
    // before the answer) is settled here; the subscription ends with the socket.
    // ethers also keeps an eth_subscribe answer unhandled: one cancelled by
    // this socket's destroy never settles, as the subscription is gone with it.
    override send(
        method: string,
        params: unknown[] | Record<string, unknown>
    ): Promise<unknown> {
        const answer = super.send(method, params);
        if (method === "eth_unsubscribe") answer.catch(() => undefined);
        if (method === "eth_subscribe")
            return answer.catch((error: unknown) => {
                if (this.destroyed) return new Promise<never>(() => undefined);
                throw error;
            });
        return answer;
    }

    // Overrides JsonRpcApiProvider.getRpcError: ethers turns every error
    // answer to a call into a CALL_EXCEPTION, so the answer's code is read
    // here, where the node's own answer is still at hand (see markNodeAnswer).
    override getRpcError(payload: JsonRpcPayload, error: JsonRpcError): Error {
        const converted = super.getRpcError(payload, error);
        markNodeAnswer(
            payload,
            error,
            converted,
            this.executionFailureMessages
        );
        return converted;
    }
}

/**
 * A socket to `url`. A URL the WebSocket constructor rejects becomes an error
 * that names the endpoint by scheme and host only: its text would carry the
 * whole URL, credentials included.
 */
function openSocket(
    url: string,
    executionFailureMessages: readonly string[]
): NodeSocket {
    try {
        return new NodeSocket(url, executionFailureMessages);
    } catch {
        throw new Error(
            `Cannot open a WebSocket to ${LoggerUtils.getRpcNodeMetadata(url).rpcNode}`
        );
    }
}

/** Rejects with `message` after `ms`; `cancel` stops the timer. */
function deadline(ms: number, message: string) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
    });
    return { expired, cancel: () => clearTimeout(timer) };
}

/**
 * The delay before reconnect attempt `failedAttempts + 1`: doubling from
 * {@link RECONNECT_INITIAL_DELAY_MS}, bounded by {@link RECONNECT_MAX_DELAY_MS}.
 */
export function getReconnectDelayMs(failedAttempts: number): number {
    return getDoublingDelayMs(
        RECONNECT_INITIAL_DELAY_MS,
        RECONNECT_MAX_DELAY_MS,
        failedAttempts
    );
}

function getSocketConnectionError(event: unknown): Error {
    if (event instanceof Error) return event;
    if (
        typeof event === "object" &&
        event !== null &&
        "error" in event &&
        event.error instanceof Error
    ) {
        return event.error;
    }
    return new Error("WebSocket connection failed");
}

/** The params of a JSON-RPC `request` as a list. */
export function paramsOf(request: JsonRpcPayload): unknown[] {
    return Array.isArray(request.params) ? request.params : [request.params];
}

/**
 * Resolves with the reason once the socket errors or closes. ethers never
 * reconnects its socket.
 */
function watchSocketEnd(socket: WebSocketProvider): Promise<Error> {
    // ethers does not install an `onerror` handler on its underlying socket.
    // In Node, `ws` therefore promotes a failed initial connection to an
    // uncaught Error instead of rejecting the provider readiness request.
    const websocket = socket.websocket;
    return new Promise((resolve) => {
        websocket.onerror = (event: unknown) =>
            resolve(getSocketConnectionError(event));
        // `ws` and the browser WebSocket both have `onclose`; ethers' socket
        // type does not declare it.
        if ("onclose" in websocket)
            websocket.onclose = () => resolve(new Error("WebSocket closed"));
    });
}

/**
 * The node sockets one subscriber listens on, each with its event and
 * callback. Sockets come and go with reconnects; this is the one owner of
 * subscribing on a socket, forgetting destroyed ones and unsubscribing the
 * live ones.
 */
export class NodeSocketSubscriptions {
    /** Each subscribed socket and the event and callback it carries. */
    private readonly subscriptions = new Map<
        WebSocketProvider,
        { event: ProviderEvent; callback: Listener }
    >();

    /** Subscribe `callback` to `event` on `socket`. */
    add(
        socket: WebSocketProvider,
        event: ProviderEvent,
        callback: Listener
    ): Promise<WebSocketProvider> {
        for (const subscribed of this.subscriptions.keys()) {
            if (subscribed.destroyed) this.subscriptions.delete(subscribed);
        }
        this.subscriptions.set(socket, { event, callback });
        return socket.on(event, callback);
    }

    /** Unsubscribe every socket still open and forget them all. */
    async clear(): Promise<void> {
        const subscriptions = [...this.subscriptions];
        this.subscriptions.clear();
        // a destroyed socket has already dropped its subscriptions
        await Promise.all(
            subscriptions
                .filter(([socket]) => !socket.destroyed)
                .map(([socket, { event, callback }]) =>
                    socket.off(event, callback)
                )
        );
    }
}

/**
 * One RPC node behind a stable provider. Requests go to the node's current
 * WebSocket. A dropped socket, or one that stops answering its heartbeat, is
 * reconnected with a bounded doubling backoff; requests wait for the
 * reconnect and are then sent again, so a node that dropped never answers
 * with a connection error. A node that never connected fails its requests at
 * once. Each open socket is handed to the registered
 * {@link RpcNodeSocketWatcher}s for subscriptions.
 */
export default class RpcNodeProvider extends JsonRpcApiProvider {
    readonly url: string;
    /** Settles once the first connection attempt succeeded or failed. */
    readonly firstAttempt: Promise<Error | undefined>;
    private readonly logger: Logger;
    private readonly watchers = new Set<RpcNodeSocketWatcher>();
    /** Called when an open socket of this node ends. */
    private readonly lossWatchers = new Set<() => void>();
    /** Requests waiting for this node to reconnect. */
    private readonly connectionWaiters = new Set<() => void>();
    private readonly expectedChain: ExpectedChain;
    private readonly executionFailureMessages: readonly string[];
    private connection?: NodeConnection;
    /** The chain the first connection served; every later one serves it too. */
    private network?: Network;
    private failedAttempts = 0;
    private lastReconnectWarningAt?: number;
    private reconnectTimer?: ReturnType<typeof setTimeout>;
    private hasConnected = false;
    private stopped = false;
    /** False once the owning runtime is gone: no reconnect and no log. */
    private reconnects = true;

    constructor(
        url: string,
        logger: Logger,
        expectedChain: ExpectedChain = {},
        executionFailureMessages: readonly string[] = []
    ) {
        // cacheTimeout -1: ethers keeps a failed answer for 250 ms and would
        // hand it to a retry of the same request without asking the node
        super(undefined, {
            staticNetwork: true,
            batchMaxCount: 1,
            cacheTimeout: -1
        });
        this.url = url;
        this.logger = logger.child({ component: "RpcNode" });
        this.expectedChain = expectedChain;
        this.executionFailureMessages = executionFailureMessages;
        this.firstAttempt = this.connect();
    }

    get isConnected(): boolean {
        return this.connection !== undefined;
    }

    /**
     * Calls `watcher` with the open socket now and with every later socket.
     * Returns the function that stops the calls.
     */
    watchSockets(watcher: RpcNodeSocketWatcher): () => void {
        this.watchers.add(watcher);
        if (this.connection) watcher(this.connection.socket, false);
        return () => {
            this.watchers.delete(watcher);
        };
    }

    /** Calls `watcher` whenever an open socket of this node ends. */
    watchConnectionLoss(watcher: () => void): () => void {
        this.lossWatchers.add(watcher);
        return () => {
            this.lossWatchers.delete(watcher);
        };
    }

    /**
     * Sends one request on the current socket without waiting for a
     * reconnect. `undefined` when the node has no open socket or the socket
     * ended before it answered; a node's rejection is thrown.
     */
    async trySendOnCurrentSocket(
        method: string,
        params: unknown[]
    ): Promise<{ result: unknown } | undefined> {
        const connection = this.connection;
        if (!connection) return undefined;
        const outcome = await this.sendOn(connection, method, params);
        return outcome === SOCKET_ENDED ? undefined : { result: outcome };
    }

    /**
     * Keeps the open socket serving requests but never reconnects or logs
     * again, and rejects the requests waiting for a reconnect. A request in
     * flight on the open socket still gets its answer, and fails only if the
     * socket drops. For a runtime that is gone while the process-wide Clock
     * still reads through this provider.
     */
    stopReconnecting(): void {
        this.reconnects = false;
        if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
        this.reconnectTimer = undefined;
        if (this.connection) clearInterval(this.connection.heartbeat);
        // nothing will reconnect for requests still waiting
        this.releaseConnectionWaiters();
    }

    // Implements JsonRpcApiProvider._send: forwards each request to the
    // node's current socket and sends it again after a reconnect.
    async _send(
        payload: JsonRpcPayload | Array<JsonRpcPayload>
    ): Promise<Array<JsonRpcResult | JsonRpcError>> {
        // batchMaxCount is 1, so the request queue never batches
        const requests = Array.isArray(payload) ? payload : [payload];
        return Promise.all(requests.map((request) => this.forward(request)));
    }

    // Overrides JsonRpcApiProvider._detectNetwork: each connection attempt
    // already asked the node for its chain id and checked it, so that network
    // is taken instead of sending eth_chainId on the socket again. Before the
    // first connection it waits for one, as a request would.
    override async _detectNetwork(): Promise<Network> {
        return (
            this.network ?? (await this.awaitConnection("eth_chainId")).network
        );
    }

    // Overrides JsonRpcApiProvider.destroy: also stops reconnecting, closes
    // the current socket and fails the requests waiting for a reconnect.
    override destroy(): void {
        this.stopped = true;
        this.reconnects = false;
        if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
        this.reconnectTimer = undefined;
        const connection = this.connection;
        this.connection = undefined;
        if (connection) {
            connection.hasEnded = true;
            clearInterval(connection.heartbeat);
            // a request in flight on the socket answers as dropped
            connection.end(new Error("RPC node provider destroyed"));
            void connection.socket.destroy();
        }
        this.releaseConnectionWaiters();
        this.watchers.clear();
        this.lossWatchers.clear();
        super.destroy();
    }

    private async forward(request: JsonRpcPayload): Promise<JsonRpcResult> {
        for (;;) {
            const connection = await this.awaitConnection(request.method);
            const params = paramsOf(request);
            const outcome = await this.sendOn(
                connection,
                request.method,
                params
            );
            // the socket dropped before answering: send it on the next one
            if (outcome !== SOCKET_ENDED)
                return { id: request.id, result: outcome };
        }
    }

    private async sendOn(
        connection: NodeConnection,
        method: string,
        params: unknown[]
    ): Promise<unknown> {
        try {
            const windowStart =
                method === GET_LOGS_METHOD
                    ? logWindowStartOf(params)
                    : undefined;
            if (
                windowStart !== undefined &&
                (await this.readStateAt(connection, windowStart)) ===
                    SOCKET_ENDED
            )
                return SOCKET_ENDED;
            return await Promise.race([
                connection.socket.send(method, params),
                connection.ended
            ]);
        } catch (error) {
            // a destroyed socket rejects what it still held
            if (connection.hasEnded) return SOCKET_ENDED;
            throw error;
        }
    }

    /**
     * A node that has pruned a block's state answers a log read over it with
     * no logs and no error, so a read of one state value at the window's
     * first block (the zero address's balance) comes first: a node that
     * cannot serve it cannot answer the log read now.
     */
    private async readStateAt(
        connection: NodeConnection,
        blockTag: string
    ): Promise<undefined | typeof SOCKET_ENDED> {
        try {
            const outcome = await Promise.race([
                connection.socket.send("eth_getBalance", [
                    ZeroAddress,
                    blockTag
                ]),
                connection.ended
            ]);
            return outcome === SOCKET_ENDED ? SOCKET_ENDED : undefined;
        } catch (error) {
            if (connection.hasEnded) return SOCKET_ENDED;
            const block = Number(blockTag);
            const unanswered = new Error(
                `RPC node holds no state for block ${block}; the SDK's RPC nodes must keep archive state (${errorMessage(error)})`
            );
            unansweredErrors.add(unanswered);
            throw unanswered;
        }
    }

    private async awaitConnection(method: string): Promise<NodeConnection> {
        await this.firstAttempt;
        for (;;) {
            if (this.stopped)
                throw makeError(
                    "RPC node provider destroyed; cancelled request",
                    "UNSUPPORTED_OPERATION",
                    { operation: method }
                );
            if (this.connection) return this.connection;
            if (!this.hasConnected)
                throw makeError("RPC node never connected", "NETWORK_ERROR", {
                    event: method
                });
            if (!this.reconnects)
                throw makeError(
                    "RPC node stopped reconnecting; cancelled request",
                    "NETWORK_ERROR",
                    { event: method }
                );
            await new Promise<void>((resolve) =>
                this.connectionWaiters.add(resolve)
            );
        }
    }

    // never rejects: a failed attempt schedules the next one
    private async connect(): Promise<Error | undefined> {
        let socket: NodeSocket | undefined;
        const attemptDeadline = deadline(
            CONNECT_TIMEOUT_MS,
            "RPC node connection attempt timed out"
        );
        try {
            socket = openSocket(this.url, this.executionFailureMessages);
            const socketEnd = watchSocketEnd(socket);
            const network = await Promise.race([
                socket.getNetwork(),
                socketEnd.then((reason) => Promise.reject(reason)),
                attemptDeadline.expired
            ]);
            const expected = this.expectedChain.chainId;
            if (expected !== undefined && network.chainId !== expected)
                throw new Error(
                    `RPC node serves chain ${network.chainId}, expected ${expected}`
                );
            if (this.stopped || !this.reconnects) {
                await socket.destroy();
                return undefined;
            }
            this.expectedChain.chainId = network.chainId;
            this.network ??= network;
            this.attach(socket, socketEnd, network);
            return undefined;
        } catch (error) {
            await socket?.destroy();
            const reason =
                error instanceof Error ? error : new Error(String(error));
            // the owner is gone, and so may be its logger
            if (this.stopped || !this.reconnects) return reason;
            this.logFailedAttempt(reason);
            this.scheduleReconnect();
            return reason;
        } finally {
            attemptDeadline.cancel();
        }
    }

    // the first failure of an outage warns, later ones at most once a minute
    private logFailedAttempt(reason: Error): void {
        const now = Date.now();
        const metadata = {
            ...LoggerUtils.getRpcNodeMetadata(this.url),
            failedAttempts: this.failedAttempts + 1,
            error: reason
        };
        if (
            this.failedAttempts === 0 ||
            this.lastReconnectWarningAt === undefined ||
            now - this.lastReconnectWarningAt >= RECONNECT_WARNING_INTERVAL_MS
        ) {
            this.lastReconnectWarningAt = now;
            this.logger.warn("RPC node connection attempt failed", metadata);
        } else {
            this.logger.debug("RPC node connection attempt failed", metadata);
        }
    }

    private attach(
        socket: NodeSocket,
        socketEnd: Promise<Error>,
        network: Network
    ) {
        let end!: (reason: Error) => void;
        const endReason = new Promise<Error>((resolve) => {
            end = resolve;
        });
        void socketEnd.then(end);
        const connection: NodeConnection = {
            socket,
            network,
            ended: endReason.then(() => SOCKET_ENDED),
            hasEnded: false,
            end,
            heartbeat: setInterval(
                () => void this.checkHeartbeat(connection),
                HEARTBEAT_INTERVAL_MS
            )
        };
        const reopened = this.hasConnected;
        this.connection = connection;
        this.failedAttempts = 0;
        this.lastReconnectWarningAt = undefined;
        if (!this.hasConnected) {
            this.hasConnected = true;
            // network detection and the request queue start now
            this._start();
        }
        this.logger.info(
            reopened ? "RPC node reconnected" : "RPC node connected",
            LoggerUtils.getRpcNodeMetadata(this.url)
        );
        void endReason.then((reason) => this.onSocketEnded(connection, reason));
        this.releaseConnectionWaiters();
        for (const watcher of this.watchers) watcher(socket, true);
    }

    // a socket whose path died silently reports no close: it must answer
    private async checkHeartbeat(connection: NodeConnection): Promise<void> {
        if (connection.hasEnded) return;
        const heartbeatDeadline = deadline(
            HEARTBEAT_TIMEOUT_MS,
            "RPC node heartbeat timed out"
        );
        // an error answer is still an answer: the socket is alive
        const answered = connection.socket.send("eth_blockNumber", []).then(
            () => undefined,
            (error: unknown) => {
                if (connection.hasEnded || this.stopped || !this.reconnects)
                    return;
                this.logger.debug("RPC node heartbeat answered with an error", {
                    ...LoggerUtils.getRpcNodeMetadata(this.url),
                    error
                });
            }
        );
        try {
            await Promise.race([
                answered,
                connection.ended,
                heartbeatDeadline.expired
            ]);
        } catch (error) {
            connection.end(
                error instanceof Error ? error : new Error(String(error))
            );
        } finally {
            heartbeatDeadline.cancel();
        }
    }

    private onSocketEnded(connection: NodeConnection, reason: Error): void {
        connection.hasEnded = true;
        clearInterval(connection.heartbeat);
        if (this.connection !== connection) return;
        this.connection = undefined;
        void connection.socket.destroy();
        if (!this.reconnects) return;
        this.logger.warn("RPC node connection lost", {
            ...LoggerUtils.getRpcNodeMetadata(this.url),
            error: reason
        });
        for (const watcher of this.lossWatchers) watcher();
        this.scheduleReconnect();
    }

    private scheduleReconnect(): void {
        if (this.stopped || !this.reconnects || this.reconnectTimer) return;
        const delayMs = getReconnectDelayMs(this.failedAttempts);
        this.failedAttempts += 1;
        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = undefined;
            void this.connect();
        }, delayMs);
    }

    private releaseConnectionWaiters(): void {
        const waiters = [...this.connectionWaiters];
        this.connectionWaiters.clear();
        for (const resume of waiters) resume();
    }
}
