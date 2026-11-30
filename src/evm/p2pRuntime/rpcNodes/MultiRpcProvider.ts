import {
    isNodeInternalError,
    type NodeSocket,
    NodeSocketSubscriptions,
    paramsOf
} from "./RpcNodeProvider";
import type RpcNodeProvider from "./RpcNodeProvider";
import type { ChannelId } from "@/types/types";
import { sleep } from "@/utils";
import { LoggerUtils } from "@/utils/LoggerUtils";
import type { Logger } from "@/utils/logging/Logger";
import {
    type AbstractProvider,
    type EventFilter,
    JsonRpcApiProvider,
    type JsonRpcError,
    type JsonRpcPayload,
    type JsonRpcResult,
    type Listener,
    Log,
    isError,
    makeError,
    type Network,
    type PerformActionRequest,
    type ProviderEvent,
    type Subscriber,
    type Subscription,
    type TransactionRequest
} from "ethers";

/** A block height. */
type BlockNumber = number;
/** A log's identity on every node of one chain: block hash and index. */
type LogId = string;

/** Block heights below the highest delivered log whose log ids are kept. */
const REMEMBERED_LOG_BLOCKS = 128;

/**
 * Pause before a second pass over the nodes when each answered the latest
 * block read with no block: they import a new head at about the same time.
 */
const MISSING_LATEST_BLOCK_RETRY_MS = 100;

/**
 * Whether a node answered the latest block read with no block. The latest
 * block always exists, so it is a node fault: Besu answers null for an
 * instant around importing a new head. A block read by number may be null:
 * that block is not mined yet.
 */
function isMissingLatestBlock(
    method: string,
    params: unknown[],
    result: unknown
): boolean {
    return (
        result == null &&
        method === "eth_getBlockByNumber" &&
        params[0] === "latest"
    );
}

/**
 * Relays one subscription from every node's socket to the provider. Sockets
 * come and go with reconnects; events missed while a node is down are not
 * read again.
 */
abstract class RpcNodesSocketSubscriber implements Subscriber {
    protected readonly provider: AbstractProvider;
    protected paused = false;
    private readonly nodes: readonly RpcNodeProvider[];
    private readonly event: ProviderEvent;
    private readonly unwatchNodes: (() => void)[] = [];
    /** Node sockets this subscriber listens on. */
    private readonly sockets = new NodeSocketSubscriptions();
    /** Called with each event of any node socket. */
    protected abstract readonly onEvent: Listener;

    constructor(
        provider: AbstractProvider,
        nodes: readonly RpcNodeProvider[],
        event: ProviderEvent
    ) {
        this.provider = provider;
        this.nodes = nodes;
        this.event = event;
    }

    start(): void {
        for (const node of this.nodes) {
            const listener = this.listenerFor(node);
            this.unwatchNodes.push(
                node.watchSockets((socket) => {
                    void this.sockets.add(socket, this.event, listener);
                })
            );
        }
    }

    /** The listener for the events of `node`'s sockets. */
    protected listenerFor(_node: RpcNodeProvider): Listener {
        return this.onEvent;
    }

    stop(): void {
        for (const unwatch of this.unwatchNodes.splice(0)) unwatch();
        void this.sockets.clear();
    }

    pause(): void {
        this.paused = true;
    }

    resume(): void {
        this.paused = false;
    }
}

/**
 * Relays `block` events from every node's socket, each new height once, so
 * a transaction wait reacts to new blocks without polling.
 */
class RpcNodesBlockSubscriber extends RpcNodesSocketSubscriber {
    private latestBlockNumber = -1;
    protected readonly onEvent = (blockNumber: BlockNumber) => {
        if (this.paused || blockNumber <= this.latestBlockNumber) return;
        this.latestBlockNumber = blockNumber;
        void this.provider.emit("block", blockNumber);
    };

    constructor(provider: AbstractProvider, nodes: readonly RpcNodeProvider[]) {
        super(provider, nodes, "block");
    }
}

/**
 * Relays the logs of one filter from every node's socket, each log once. A
 * log older than {@link REMEMBERED_LOG_BLOCKS} below the highest delivered
 * one counts as delivered: nodes of one chain never lag that far apart.
 */
class RpcNodesLogSubscriber extends RpcNodesSocketSubscriber {
    private readonly filter: EventFilter;
    /** Told of each log a node delivers, before duplicates are dropped. */
    private readonly onNodeLog: (node: RpcNodeProvider, log: Log) => void;
    /** The ids of the delivered logs, per block height. */
    private readonly deliveredLogs = new Map<BlockNumber, Set<LogId>>();
    private highestBlockNumber = -1;
    protected readonly onEvent = (log: Log) => {
        if (this.paused) return;
        if (log.blockNumber <= this.highestBlockNumber - REMEMBERED_LOG_BLOCKS)
            return;
        const logId = `${log.blockHash}:${log.index}`;
        const delivered = this.deliveredLogs.get(log.blockNumber) ?? new Set();
        if (delivered.has(logId)) return;
        delivered.add(logId);
        this.deliveredLogs.set(log.blockNumber, delivered);
        this.forgetLogsBelow(log.blockNumber);
        void this.provider.emit(this.filter, new Log(log, this.provider));
    };

    constructor(
        provider: AbstractProvider,
        nodes: readonly RpcNodeProvider[],
        filter: EventFilter,
        onNodeLog: (node: RpcNodeProvider, log: Log) => void
    ) {
        super(provider, nodes, filter);
        this.filter = filter;
        this.onNodeLog = onNodeLog;
    }

    // Overrides RpcNodesSocketSubscriber.listenerFor: also tells which node
    // delivered each log, a duplicate included.
    protected override listenerFor(node: RpcNodeProvider): Listener {
        return (log: Log) => {
            this.onNodeLog(node, log);
            this.onEvent(log);
        };
    }

    private forgetLogsBelow(blockNumber: BlockNumber): void {
        if (blockNumber <= this.highestBlockNumber) return;
        this.highestBlockNumber = blockNumber;
        for (const remembered of this.deliveredLogs.keys())
            if (remembered <= blockNumber - REMEMBERED_LOG_BLOCKS)
                this.deliveredLogs.delete(remembered);
    }
}

/**
 * The runtime's chain provider over several RPC nodes in list order. Every
 * request, read or transaction, goes to the first node with an open socket
 * and moves to the next one when that node has no open socket, loses it
 * before answering, answers that it failed internally or answers the latest
 * block read with no block. When no other node answers, that internal error
 * is the request's; a missing latest block gets one more pass first. While
 * no node is connected a request waits for the first one to reconnect; the
 * wait is warned about once per outage and ends with a rejection on destroy
 * or stopReconnecting.
 * Block events and contract log subscriptions come from every node's socket,
 * each block and each log once, so `on(filter)` keeps delivering while any
 * node is connected; logs emitted while a node is down are not read again
 * from it.
 */
export default class MultiRpcProvider extends JsonRpcApiProvider {
    readonly nodes: readonly RpcNodeProvider[];
    protected readonly logger: Logger;
    /** Requests waiting for any node to connect. */
    private readonly connectionWaiters = new Set<() => void>();
    /** False once the owning runtime is gone; waiting requests are rejected. */
    private reconnects = true;
    /** Whether this outage of every node was already warned about. */
    private allNodesDownWarned = false;
    /** Requests sent so far; a slow setup's step timings count them. */
    private sentRequestCount = 0;
    /**
     * Per node, the newest head its own open socket pushed. Absent until the
     * socket pushed one and again once the socket ended.
     */
    private readonly nodeHeads = new Map<RpcNodeProvider, BlockNumber>();

    get requestCount(): number {
        return this.sentRequestCount;
    }

    /**
     * Whether a request can no longer be answered: the provider is destroyed,
     * or no node is connected and none reconnects.
     */
    protected get isClosed(): boolean {
        return (
            this.destroyed ||
            (!this.reconnects && !this.nodes.some((node) => node.isConnected))
        );
    }

    constructor(nodes: readonly RpcNodeProvider[], logger: Logger) {
        // cacheTimeout -1: ethers keeps a failed answer for 250 ms and would
        // hand it to a retry of the same request without asking a node
        super(undefined, {
            staticNetwork: true,
            batchMaxCount: 1,
            cacheTimeout: -1
        });
        this.nodes = nodes;
        this.logger = logger.child({ component: "RpcNodes" });
        for (const node of nodes) {
            node.watchConnectionLoss(() => {
                this.nodeHeads.delete(node);
                this.onNodeLost();
            });
            node.watchSockets((socket) => {
                this.allNodesDownWarned = false;
                this.trackNodeHead(node, socket);
            });
        }
        // network detection and the request queue start now
        this._start();
    }

    /**
     * The newest head the serving node's own open socket pushed, or
     * `undefined` when that socket pushed none since it (re)connected. Heads
     * pushed by other nodes never count, so it is the head the serving node
     * itself reached.
     */
    servingNodeHead(): BlockNumber | undefined {
        const node = this.servingNode();
        return node ? this.nodeHeads.get(node) : undefined;
    }

    /**
     * See {@link RpcNodeProvider.stopReconnecting}; applies to every node and
     * rejects the requests waiting for a node to connect. Requests in flight
     * on an open socket still get their answers.
     */
    stopReconnecting(): void {
        this.reconnects = false;
        for (const node of this.nodes) node.stopReconnecting();
        this.releaseConnectionWaiters();
    }

    /**
     * Tells the provider that the runtime follows the channel `channelId` of
     * the contract at `contract` from now on. Plain chain access has no use
     * for it; a subclass may.
     */
    followChannel(_contract: string, _channelId: ChannelId): void {
        // nothing to do
    }

    /**
     * Tells the provider that the runtime reads the contract at `contract`
     * from now on, whichever channel it follows. Plain chain access has no
     * use for it; a subclass may.
     */
    followContract(_contract: string): void {
        // nothing to do
    }

    /** Tells the provider that the runtime no longer follows the channel. */
    unfollowChannel(_contract: string, _channelId: ChannelId): void {
        // nothing to do
    }

    // Implements JsonRpcApiProvider._send: each request goes to the first
    // connected node and fails over to the next one when that node drops,
    // answers a read with its internal error and no revert data, or answers
    // the latest block read with no block.
    async _send(
        payload: JsonRpcPayload | Array<JsonRpcPayload>
    ): Promise<Array<JsonRpcResult | JsonRpcError>> {
        // batchMaxCount is 1, so the request queue never batches
        const requests = Array.isArray(payload) ? payload : [payload];
        this.sentRequestCount += requests.length;
        return Promise.all(requests.map((request) => this.answer(request)));
    }

    // Overrides JsonRpcApiProvider._detectNetwork: the serving node already
    // knows the chain its socket served, so its network is taken instead of
    // sending eth_chainId through it again. With no node connected the
    // default asks the first node that connects.
    override async _detectNetwork(): Promise<Network> {
        const node = this.servingNode();
        return node ? await node.getNetwork() : await super._detectNetwork();
    }

    // Overrides AbstractProvider.estimateGas: a revert at the pending block is
    // confirmed against the latest block before it stands, and the pending
    // block's revert is the one reported. The pending block holds other
    // senders' unmined transactions -> a competitor's pending reduce makes
    // ours revert there, but it may never land. A node that could not build
    // its pending block gives no verdict: the latest block's revert stands.
    override async estimateGas(tx: TransactionRequest): Promise<bigint> {
        try {
            return await super.estimateGas(tx);
        } catch (error) {
            if (!isError(error, "CALL_EXCEPTION") || tx.blockTag != null)
                throw error;
            try {
                return await super.estimateGas({ ...tx, blockTag: "latest" });
            } catch (latestError) {
                throw isNodeInternalError(error) ? latestError : error;
            }
        }
    }

    // Overrides JsonRpcApiProvider.getRpcRequest: estimate gas against the
    // pending block, the one the transaction will land in, unless the request
    // names a block. ethers sends no block, so geth and Frontier estimate
    // against the latest block and its older timestamp -> a transaction that
    // only became valid since then (a timeout claim right at its
    // minTimeStamp) fails the estimate.
    override getRpcRequest(
        req: PerformActionRequest
    ): null | { method: string; args: Array<unknown> } {
        const request = super.getRpcRequest(req);
        if (req.method !== "estimateGas" || !request) return request;
        const block = req.transaction.blockTag ?? "pending";
        return { method: request.method, args: [...request.args, block] };
    }

    // Overrides JsonRpcApiProvider._getSubscriber: block events and contract
    // logs come from the nodes' sockets. The defaults poll one node through
    // this provider, and a log filter id is known to that node only.
    override _getSubscriber(sub: Subscription): Subscriber {
        if (sub.type === "block")
            return new RpcNodesBlockSubscriber(this, this.nodes);
        if (sub.type === "event")
            return new RpcNodesLogSubscriber(
                this,
                this.nodes,
                sub.filter,
                (node, log) => this.noteDeliveredLog(node, log.blockNumber)
            );
        return super._getSubscriber(sub);
    }

    // Overrides JsonRpcApiProvider.destroy: also destroys every node and
    // rejects the requests waiting for or in flight on a node.
    override destroy(): void {
        for (const node of this.nodes) node.destroy();
        super.destroy();
        this.releaseConnectionWaiters();
    }

    /** Records the heads `socket` pushes as `node`'s own, from a clean slate. */
    private trackNodeHead(node: RpcNodeProvider, socket: NodeSocket): void {
        this.nodeHeads.delete(node);
        socket
            .on("block", (blockNumber: BlockNumber) => {
                // a head of a socket that has since ended is not the node's
                if (socket.destroyed || !node.isConnected) return;
                if (blockNumber > (this.nodeHeads.get(node) ?? -1))
                    this.nodeHeads.set(node, blockNumber);
            })
            .catch(() => undefined);
    }

    /** Answers one request by forwarding it to the nodes; a subclass may answer it itself. */
    protected async answer(
        request: JsonRpcPayload
    ): Promise<JsonRpcResult | JsonRpcError> {
        return (await this.forward(request)).answer;
    }

    /** Called with each log a node's socket delivers, at its block; a subclass may track it. */
    protected noteDeliveredLog(
        _node: RpcNodeProvider,
        _blockNumber: BlockNumber
    ): void {}

    /** Sends one request to the nodes as {@link forward} does; a node's rejection is thrown. */
    protected requestNode(method: string, params: unknown[]): Promise<unknown> {
        return this.send(method, params);
    }

    /** The node a request goes to now: the first with an open socket. */
    protected servingNode(): RpcNodeProvider | undefined {
        return this.nodes.find((node) => node.isConnected);
    }

    /** The answer to `request` from the first node that gives one, and that node. */
    protected async forward(
        request: JsonRpcPayload
    ): Promise<{ answer: JsonRpcResult; answeredBy: RpcNodeProvider }> {
        const params = paramsOf(request);
        let hasRetriedMissingBlock = false;
        for (;;) {
            this.assertServing(request.method);
            let internalError: unknown;
            let missingBlock: Error | undefined;
            for (const node of this.nodes) {
                let fault: unknown;
                try {
                    const sent = await node.trySendOnCurrentSocket(
                        request.method,
                        params
                    );
                    if (!sent) continue;
                    if (
                        !isMissingLatestBlock(
                            request.method,
                            params,
                            sent.result
                        )
                    )
                        return {
                            answer: { id: request.id, result: sent.result },
                            answeredBy: node
                        };
                    fault = missingBlock = makeError(
                        "RPC node answered the latest block read with no block",
                        "UNKNOWN_ERROR",
                        { request }
                    );
                } catch (error) {
                    if (!isNodeInternalError(error)) throw error;
                    fault = internalError = error;
                }
                this.logger.warn("RPC node failed a request", {
                    method: request.method,
                    error: fault,
                    ...LoggerUtils.getRpcNodeMetadata(node.url)
                });
            }
            if (internalError) throw internalError;
            if (missingBlock) {
                if (hasRetriedMissingBlock) throw missingBlock;
                hasRetriedMissingBlock = true;
                await sleep(MISSING_LATEST_BLOCK_RETRY_MS);
                continue;
            }
            // destroyed while the request was on a node
            this.assertServing(request.method);
            if (!this.reconnects)
                throw makeError(
                    "no RPC node is connected and none reconnects",
                    "NETWORK_ERROR",
                    { event: request.method }
                );
            await this.waitForConnectedNode();
        }
    }

    private assertServing(method: string): void {
        if (this.destroyed)
            throw makeError(
                "RPC node provider destroyed; cancelled request",
                "UNSUPPORTED_OPERATION",
                { operation: method }
            );
    }

    private onNodeLost(): void {
        if (this.allNodesDownWarned || !this.reconnects) return;
        if (this.nodes.some((node) => node.isConnected)) return;
        this.allNodesDownWarned = true;
        this.logger.warn(
            "Every RPC node is disconnected; chain requests wait for a reconnect",
            LoggerUtils.getRpcNodesMetadata(this.nodes.map((node) => node.url))
        );
    }

    private waitForConnectedNode(): Promise<void> {
        return new Promise<void>((resolve) => {
            const unwatchNodes: (() => void)[] = [];
            let resumed = false;
            const resume = () => {
                if (resumed) return;
                resumed = true;
                this.connectionWaiters.delete(resume);
                for (const unwatch of unwatchNodes.splice(0)) unwatch();
                resolve();
            };
            if (this.destroyed || !this.reconnects) {
                resume();
                return;
            }
            this.connectionWaiters.add(resume);
            // a node connected now calls resume at once
            for (const node of this.nodes)
                unwatchNodes.push(node.watchSockets(resume));
            if (resumed)
                for (const unwatch of unwatchNodes.splice(0)) unwatch();
        });
    }

    private releaseConnectionWaiters(): void {
        for (const resume of [...this.connectionWaiters]) resume();
    }
}
