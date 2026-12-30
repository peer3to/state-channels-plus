import { ChainReadFailedError } from "./ChainReadFailedError";
import {
    isCannotAnswerNow,
    isRevert,
    isUnlistedNodeAnswer,
    type NodeSocket,
    NodeSocketSubscriptions,
    paramsOf
} from "./RpcNodeProvider";
import type RpcNodeProvider from "./RpcNodeProvider";
import Clock from "@/Clock";
import type { ChannelId } from "@/types/types";
import { sleep } from "@/utils";
import { LoggerUtils } from "@/utils/LoggerUtils";
import type { Logger } from "@/utils/logging/Logger";
import { reportFatal } from "@/utils/reportFatal";
import { settleBy } from "@/utils/settleBy";
import {
    type BaseContract,
    type EventFilter,
    JsonRpcApiProvider,
    type JsonRpcError,
    type JsonRpcPayload,
    type JsonRpcResult,
    type Listener,
    Log,
    isError,
    isHexString,
    makeError,
    type Network,
    type PerformActionRequest,
    type ProviderEvent,
    type Subscriber,
    type Subscription,
    type TransactionRequest
} from "ethers";

/** A block height. */
export type BlockNumber = number;
/** A log's identity on every node of one chain: block hash and index. */
type LogId = string;

/**
 * Block heights below the highest delivered log whose log ids are kept.
 * The value was chosen, not measured or derived.
 */
const REMEMBERED_LOG_BLOCKS = 128;

/**
 * Passes over the nodes a read makes while no node can answer it, the first one included.
 * With one block time between passes, three give a lagging node about two
 * blocks to catch up; the number was chosen, not measured.
 */
export const CHAIN_READ_PASSES = 3;

/** How long close waits for answers; a request unanswered by then is rejected. */
export const CLOSE_ANSWER_TIMEOUT_MS = 5_000;

/**
 * Whether a node answered a block read with no block that it must have. The
 * latest block always exists, so null is a node fault: Besu answers null for
 * an instant around importing a new head. A block read by number is null
 * for a block not mined yet, so it is a fault only at or below the head the
 * node's own socket pushed, or, while it pushed none, the highest head any
 * node pushed: it lags the node that announced that block.
 */
function isMissingBlock(
    method: string,
    params: unknown[],
    result: unknown,
    nodeHead: BlockNumber | undefined
): boolean {
    if (result != null || method !== "eth_getBlockByNumber") return false;
    const [tag] = params;
    if (tag === "latest") return true;
    return (
        nodeHead !== undefined &&
        typeof tag === "string" &&
        isHexString(tag) &&
        Number(tag) <= nodeHead
    );
}

/**
 * Whether `params` read at the pending block: a block no node has pinned, so
 * it is not waited for. The block tag is the last param, the first for a
 * block read.
 */
function isPendingRead(method: string, params: unknown[]): boolean {
    return (
        (method === "eth_getBlockByNumber" ? params[0] : params.at(-1)) ===
        "pending"
    );
}

/** Where each routed method puts its block tag in its params; `eth_getLogs` carries it as the filter's `toBlock`. */
const BLOCK_TAG_POSITIONS: ReadonlyMap<string, number> = new Map([
    ["eth_call", 1],
    ["eth_estimateGas", 1],
    ["eth_getStorageAt", 2],
    ["eth_getBalance", 1],
    ["eth_getCode", 1],
    ["eth_getTransactionCount", 1],
    ["eth_getBlockByNumber", 0]
]);

/** How many block times a read waits for a node to reach its block (REQ-CHAINOBS-5-CKK3ZN). */
const HEAD_WAIT_BLOCK_TIMES = 4;

/**
 * The block number a read is pinned to, or undefined when it is not pinned
 * to a number: `latest`, `safe`, `finalized`, `pending`, a block hash and a
 * `blockHash` log filter are not routed. A number is a hex quantity or an
 * EIP-1898 `{ blockNumber }`.
 */
export function pinnedBlockOf(
    method: string,
    params: unknown[]
): BlockNumber | undefined {
    let tag: unknown;
    if (method === "eth_getLogs") {
        const [filter] = params;
        tag =
            typeof filter === "object" && filter !== null && "toBlock" in filter
                ? filter.toBlock
                : undefined;
    } else {
        const position = BLOCK_TAG_POSITIONS.get(method);
        if (position === undefined) return undefined;
        tag = params[position];
    }
    if (typeof tag === "object" && tag !== null && "blockNumber" in tag)
        tag = tag.blockNumber;
    return typeof tag === "string" && isHexString(tag) && tag.length > 2
        ? Number(tag)
        : undefined;
}

/**
 * Relays one subscription from every node's socket to the provider. Sockets
 * come and go with reconnects; events missed while a node is down are not
 * read again.
 */
abstract class RpcNodesSocketSubscriber implements Subscriber {
    protected readonly provider: MultiRpcProvider;
    protected paused = false;
    private isStopped = false;
    private readonly event: ProviderEvent;
    private readonly unwatchNodes: (() => void)[] = [];
    /** Node sockets this subscriber listens on. */
    private readonly sockets = new NodeSocketSubscriptions();
    /** Called with each event of any node socket. */
    protected abstract readonly onEvent: Listener;

    constructor(provider: MultiRpcProvider, event: ProviderEvent) {
        this.provider = provider;
        this.event = event;
    }

    start(): void {
        for (const node of this.provider.nodes)
            this.unwatchNodes.push(
                node.watchSockets((socket) => {
                    void this.sockets.add(socket, this.event, this.onEvent);
                })
            );
    }

    /** Emits `event`, seen at the block `blockNumber`, once the provider's reads see that block too. */
    protected emit(
        blockNumber: BlockNumber,
        event: ProviderEvent,
        ...args: unknown[]
    ): void {
        void this.provider.untilSyncedTo(blockNumber).then(() => {
            // stopped, a listener added since has a subscriber of its own
            if (!this.paused && !this.isStopped)
                void this.provider.emit(event, ...args);
        });
    }

    stop(): void {
        this.isStopped = true;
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
 * Relays `block` events (a block's number and timestamp) from every node's
 * socket, each new height once, so a transaction wait reacts to new blocks
 * without polling.
 */
class RpcNodesBlockSubscriber extends RpcNodesSocketSubscriber {
    private latestBlockNumber = -1;
    protected readonly onEvent = (
        blockNumber: BlockNumber,
        timestamp: number
    ) => {
        if (this.paused || blockNumber <= this.latestBlockNumber) return;
        this.latestBlockNumber = blockNumber;
        this.emit(blockNumber, "block", blockNumber, timestamp);
    };

    constructor(provider: MultiRpcProvider) {
        super(provider, "block");
    }
}

/**
 * Relays the logs of one filter from every node's socket, each log once. A
 * log older than {@link REMEMBERED_LOG_BLOCKS} below the highest delivered
 * one counts as delivered: nodes of one chain never lag that far apart.
 */
class RpcNodesLogSubscriber extends RpcNodesSocketSubscriber {
    private readonly filter: EventFilter;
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
        this.emit(log.blockNumber, this.filter, new Log(log, this.provider));
    };

    constructor(provider: MultiRpcProvider, filter: EventFilter) {
        super(provider, filter);
        this.filter = filter;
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
    /** Set once close began: a request no node is left for is cancelled, not fatal. */
    protected isClosing = false;
    /** Requests queued or sent and not yet answered or failed. */
    private readonly requestsInFlight = new Set<Promise<unknown>>();
    /**
     * Per node, the newest head its own open socket pushed. Absent until the
     * socket pushed one and again once the socket ended.
     */
    private readonly nodeHeads = new Map<RpcNodeProvider, BlockNumber>();
    /** Reads waiting for a node's head to move. */
    private readonly headWaiters = new Set<() => void>();
    /**
     * The params of requests whose caller has another answer when no node
     * answers: a gas estimate at the implicit pending block (`estimateGas`
     * asks the latest block) and a light client's proof read (the light
     * client reports it). Their failure is not reported here.
     */
    private readonly unreportedRequests = new WeakSet<unknown[]>();
    /** The failures of requests in {@link unreportedRequests}. */
    private readonly unreportedFailures = new WeakSet<Error>();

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
                this.releaseHeadWaiters();
                this.onNodeLost();
            });
            node.watchSockets((socket) => {
                this.allNodesDownWarned = false;
                // a node with no head known yet is asked: waiting reads look again
                this.releaseHeadWaiters();
                this.trackNodeHead(node, socket);
            });
        }
        // network detection and the request queue start now
        this._start();
    }

    /** The provider of the runtime `contract` belongs to. */
    static of(contract: Pick<BaseContract, "runner">): MultiRpcProvider {
        const provider = contract.runner?.provider;
        if (!(provider instanceof MultiRpcProvider))
            throw new Error(
                "The contract is not connected to the runtime's RPC node provider"
            );
        return provider;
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
     * Destroys the provider once the requests queued or sent are answered, at
     * most {@link CLOSE_ANSWER_TIMEOUT_MS} later. ethers' transaction wait
     * reads the head from its listener and leaves that read unhandled -> a
     * destroy under it is an unhandled rejection. Its listeners go first; an
     * emit already under way still calls the ones it read, and an answer may
     * lead to another read -> each round yields a macrotask before it looks.
     * A request waiting for a node to connect is cancelled at once.
     */
    async close(): Promise<void> {
        this.isClosing = true;
        this.stopReconnecting();
        await this.removeAllListeners();
        const deadlineMs = Date.now() + CLOSE_ANSWER_TIMEOUT_MS;
        for (;;) {
            // also drains ethers' request queue, which sends on a timer
            await sleep(0);
            if (this.requestsInFlight.size === 0 || Date.now() >= deadlineMs)
                break;
            await settleBy(
                Promise.allSettled([...this.requestsInFlight]),
                deadlineMs
            );
        }
        this.destroy();
    }

    // Overrides JsonRpcApiProvider.send: tracks each request from the moment
    // ethers queues it, so close waits for it too.
    override send(
        ...args: Parameters<JsonRpcApiProvider["send"]>
    ): ReturnType<JsonRpcApiProvider["send"]> {
        const answer = super.send(...args);
        this.requestsInFlight.add(answer);
        const settled = () => this.requestsInFlight.delete(answer);
        answer.then(settled, settled);
        return answer;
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
     * from now on, whichever channel it follows: its storage `slots`, which
     * belong to no channel, and the whole storage of `wholeContracts`. Plain
     * chain access has no use for it; a subclass may.
     */
    followContract(
        _contract: string,
        _wholeContracts: readonly string[] = [],
        _slots: readonly string[] = []
    ): void {
        // nothing to do
    }

    /**
     * Tells the provider the channel agreement time, in ms. Plain chain
     * access has no use for it; a subclass may.
     */
    setAgreementTime(_agreementTimeMs: number): void {
        // nothing to do
    }

    /**
     * Resolves once every later read at the latest block sees the block
     * `blockNumber`, which a node showed in an event: an event is handled
     * only then. Plain chain access asks a node for each read, so it waits
     * for nothing; a subclass that keeps state may, and never resolves once
     * that state failed.
     */
    async untilSyncedTo(_blockNumber: BlockNumber): Promise<void> {
        // nothing to wait for
    }

    /** Tells the provider that the runtime no longer follows the channel. */
    unfollowChannel(_contract: string, _channelId: ChannelId): void {
        // nothing to do
    }

    // Implements JsonRpcApiProvider._send: each request goes to the first
    // connected node and fails over to the next one when that node drops,
    // cannot answer a read now (see isCannotAnswerNow), answers a read with
    // an error no rule names (see isUnlistedNodeAnswer) or answers a block
    // read with a block it must have as null. When no node answers, the nodes
    // are tried again after a block time, CHAIN_READ_PASSES passes in all.
    async _send(
        payload: JsonRpcPayload | Array<JsonRpcPayload>
    ): Promise<Array<JsonRpcResult | JsonRpcError>> {
        // batchMaxCount is 1, so the request queue never batches
        const requests = Array.isArray(payload) ? payload : [payload];
        this.sentRequestCount += requests.length;
        return Promise.all(requests.map((request) => this.answer(request)));
    }

    // Overrides JsonRpcApiProvider._detectNetwork: a connected node already
    // knows the chain its socket served, so its network is taken instead of
    // sending eth_chainId through it again. With no node connected the
    // default asks the first node that connects. The constructor starts it,
    // so it calls nothing a subclass overrides.
    override async _detectNetwork(): Promise<Network> {
        const node = this.firstConnectedNode();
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
            // an explicit block tag has no fallback; any other failed read
            // (the fee data ethers reads first) was reported where it failed
            if (
                tx.blockTag != null ||
                !(
                    isError(error, "CALL_EXCEPTION") ||
                    this.unreportedFailures.has(error as Error)
                )
            )
                throw error;
            try {
                return await super.estimateGas({ ...tx, blockTag: "latest" });
            } catch (latestError) {
                // the pending revert stands only against a latest revert;
                // a latest read that got no answer is fatal and wins over a
                // pending revert, which may never land
                throw isRevert(error) && isRevert(latestError)
                    ? error
                    : latestError;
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
        if (req.transaction.blockTag != null)
            return {
                method: request.method,
                args: [...request.args, req.transaction.blockTag]
            };
        const args = [...request.args, "pending"];
        this.unreportedRequests.add(args);
        return { method: request.method, args };
    }

    // Overrides JsonRpcApiProvider._getSubscriber: block events and contract
    // logs come from the nodes' sockets. The defaults poll one node through
    // this provider, and a log filter id is known to that node only.
    override _getSubscriber(sub: Subscription): Subscriber {
        if (sub.type === "block") return new RpcNodesBlockSubscriber(this);
        if (sub.type === "event")
            return new RpcNodesLogSubscriber(this, sub.filter);
        return super._getSubscriber(sub);
    }

    // Overrides JsonRpcApiProvider.destroy: also destroys every node and
    // rejects the requests waiting for or in flight on a node.
    override destroy(): void {
        for (const node of this.nodes) node.destroy();
        super.destroy();
        this.releaseConnectionWaiters();
        this.releaseHeadWaiters();
    }

    private firstConnectedNode(): RpcNodeProvider | undefined {
        return this.nodes.find((node) => node.isConnected);
    }

    /** The highest head any node's open socket pushed, or undefined when none did. */
    private highestNodeHead(): BlockNumber | undefined {
        return this.nodeHeads.size === 0
            ? undefined
            : Math.max(...this.nodeHeads.values());
    }

    /** Records the heads `socket` pushes as `node`'s own, from a clean slate. */
    private trackNodeHead(node: RpcNodeProvider, socket: NodeSocket): void {
        this.nodeHeads.delete(node);
        socket
            .on("block", (blockNumber: BlockNumber) => {
                // a head of a socket that has since ended is not the node's
                if (socket.destroyed || !node.isConnected) return;
                this.sawNodeHead(node, blockNumber);
            })
            .catch(() => undefined);
    }

    /** `node` has the block `blockNumber`: it pushed it as its new head, or answered it as its block number. */
    protected sawNodeHead(
        node: RpcNodeProvider,
        blockNumber: BlockNumber
    ): void {
        if (blockNumber <= (this.nodeHeads.get(node) ?? -1)) return;
        this.nodeHeads.set(node, blockNumber);
        this.releaseHeadWaiters();
    }

    /** Answers one request by forwarding it to the nodes; a subclass may answer it itself. */
    protected async answer(
        request: JsonRpcPayload
    ): Promise<JsonRpcResult | JsonRpcError> {
        return (await this.forward(request)).answer;
    }

    /**
     * Sends one auxiliary request to the nodes as {@link forward} does; a
     * node's rejection is thrown. Its failure is the caller's to report.
     */
    protected requestNode(method: string, params: unknown[]): Promise<unknown> {
        this.unreportedRequests.add(params);
        return this.send(method, params);
    }

    /**
     * Forwards a copy of `request` next to another answer its caller has: a
     * failure no node answered is not reported. A caller left without its
     * other answer throws {@link asFailureOf} of that failure.
     */
    protected forwardBeside(
        request: JsonRpcPayload,
        lowestBlock?: BlockNumber
    ): Promise<{ answer: JsonRpcResult; answeredBy: RpcNodeProvider }> {
        const params = [...paramsOf(request)];
        this.unreportedRequests.add(params);
        return this.forward({ ...request, params }, lowestBlock);
    }

    /**
     * `error`, the failure of {@link forwardBeside}'s copy of `request`, as
     * the failure of `request` itself: reported when no node answered and a
     * failure of `request` is reported (see {@link failRead}).
     */
    protected asFailureOf(request: JsonRpcPayload, error: unknown): unknown {
        if (
            !(error instanceof ChainReadFailedError) ||
            this.unreportedRequests.has(paramsOf(request))
        )
            return error;
        this.unreportedFailures.delete(error);
        return reportFatal(error);
    }

    /** The node a request goes to now: the first with an open socket. */
    protected servingNode(): RpcNodeProvider | undefined {
        return this.firstConnectedNode();
    }

    /**
     * The answer to `request` from the first node that gives one, and that
     * node. A pass over the nodes in which none could answer is repeated
     * after one block time; after {@link CHAIN_READ_PASSES} passes (one for a
     * gas estimate at the pending block) the read fails with a
     * `ChainReadFailedError` (`failRead`).
     * A node's answer no rule names (see `isUnlistedNodeAnswer`) counts as no
     * answer until the last pass, which throws it as the node gave it.
     * A request not pinned to a block goes only to a node that has reached
     * `lowestBlock`, when given, by a head known of it.
     */
    protected async forward(
        request: JsonRpcPayload,
        lowestBlock?: BlockNumber
    ): Promise<{ answer: JsonRpcResult; answeredBy: RpcNodeProvider }> {
        const params = paramsOf(request);
        // a gas estimate at the pending block makes one pass: it is no
        // pinned read
        const passes =
            request.method === "eth_estimateGas" &&
            isPendingRead(request.method, params)
                ? 1
                : CHAIN_READ_PASSES;
        const pinnedBlock = pinnedBlockOf(request.method, params);
        const neededBlock = pinnedBlock ?? lowestBlock;
        // a node with no head known yet is asked for a pinned block, which it
        // answers or lacks; its latest block may be below the lowest one
        // without a sign of it, so its first head is waited for
        const isBehind = (node: RpcNodeProvider) =>
            neededBlock !== undefined &&
            (this.nodeHeads.get(node) ?? pinnedBlock ?? -1) < neededBlock;
        // the read gives up on a node reaching its block at this time
        let headWaitDeadline: number | undefined;
        // the nodes' block numbers were asked once the head wait ended
        let hasAskedBlockNumbers = false;
        for (let pass = 1; ; ) {
            this.assertServing(request.method);
            let unanswered: unknown;
            let unlistedAnswer: unknown;
            let missingBlock: Error | undefined;
            let isConnectedNodeBehind = false;
            for (const node of this.nodes) {
                if (isBehind(node)) {
                    isConnectedNodeBehind ||= node.isConnected;
                    continue;
                }
                let fault: unknown;
                try {
                    const sent = await node.trySendOnCurrentSocket(
                        request.method,
                        params
                    );
                    if (!sent) continue;
                    if (
                        !isMissingBlock(
                            request.method,
                            params,
                            sent.result,
                            this.nodeHeads.get(node) ?? this.highestNodeHead()
                        )
                    )
                        return {
                            answer: { id: request.id, result: sent.result },
                            answeredBy: node
                        };
                    fault = missingBlock = makeError(
                        "RPC node answered a block read with no block",
                        "UNKNOWN_ERROR",
                        { request }
                    );
                } catch (error) {
                    if (isUnlistedNodeAnswer(error))
                        fault = unlistedAnswer = error;
                    else if (isCannotAnswerNow(error))
                        fault = unanswered = error;
                    else throw error;
                }
                this.logger.warn("RPC node failed a request", {
                    method: request.method,
                    error: fault,
                    ...LoggerUtils.getRpcNodeMetadata(node.url)
                });
            }
            const failure = unlistedAnswer ?? unanswered ?? missingBlock;
            if (failure) {
                if (pass++ >= passes)
                    throw unlistedAnswer ?? this.failRead(failure, params);
                await sleep(Clock.getBlockSpanMs(1));
                continue;
            }
            // destroyed while the request was on a node
            this.assertServing(request.method);
            if (isConnectedNodeBehind) {
                if (headWaitDeadline === undefined) {
                    headWaitDeadline =
                        Date.now() +
                        Clock.getBlockSpanMs(HEAD_WAIT_BLOCK_TIMES);
                    this.logger.warn(
                        "RPC read waits for a node to reach its block",
                        { method: request.method, block: neededBlock }
                    );
                }
                if (!(await this.waitForHead(headWaitDeadline - Date.now()))) {
                    // a node's head stream may have stalled while the node itself moved on
                    if (!hasAskedBlockNumbers) {
                        hasAskedBlockNumbers = true;
                        if (await this.raiseHeadsFromBlockNumbers(isBehind))
                            continue;
                        // destroyed while the nodes were asked
                        this.assertServing(request.method);
                    }
                    throw this.failRead(
                        new Error(
                            `no RPC node reached block ${neededBlock} in ${HEAD_WAIT_BLOCK_TIMES} block times`
                        ),
                        params
                    );
                }
                continue;
            }
            if (this.isClosing) throw this.cancelledRequest(request.method);
            if (!this.reconnects)
                throw this.failRead(
                    new Error("no RPC node is connected and none reconnects"),
                    params
                );
            await this.waitForConnectedNode();
        }
    }

    /**
     * A request with `params` no node answered: fatal for the runtime,
     * reported here so no caller handles it. A request whose caller has
     * another answer is not reported (see {@link unreportedRequests}).
     */
    private failRead(cause: unknown, params: unknown[]): ChainReadFailedError {
        const error = new ChainReadFailedError(cause);
        if (!this.unreportedRequests.has(params)) return reportFatal(error);
        this.unreportedFailures.add(error);
        return error;
    }

    private assertServing(method: string): void {
        if (this.destroyed) throw this.cancelledRequest(method);
    }

    private cancelledRequest(method: string): Error {
        return makeError(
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

    /** Resolves once a node is connected, or at once when none will be. */
    protected waitForConnectedNode(): Promise<void> {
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

    /**
     * Asks each connected node that `isBehind` for its block number once, and
     * raises its head to the answer: its head stream may have stalled while
     * its socket stays open. Whether a node is not behind now, as soon as one
     * is: a node that does not answer in one block time is not waited for, and
     * keeps its head until it answers.
     */
    private async raiseHeadsFromBlockNumbers(
        isBehind: (node: RpcNodeProvider) => boolean
    ): Promise<boolean> {
        const behind = this.nodes.filter(
            (node) => node.isConnected && isBehind(node)
        );
        const hasNodeAtBlock = () =>
            this.nodes.some((node) => node.isConnected && !isBehind(node));
        let isEveryNodeAsked = false;
        void Promise.all(
            behind.map(async (node) => {
                const sent = await node
                    .trySendOnCurrentSocket("eth_blockNumber", [])
                    .catch(() => undefined);
                if (!sent || typeof sent.result !== "string") return;
                const answered = Number(sent.result);
                const head = this.nodeHeads.get(node);
                if (!Number.isSafeInteger(answered) || answered <= (head ?? -1))
                    return;
                this.logger.warn(
                    "RPC node answered a block number past its pushed head; its head stream may have stalled",
                    {
                        pushedHead: head,
                        blockNumber: answered,
                        ...LoggerUtils.getRpcNodeMetadata(node.url)
                    }
                );
                this.sawNodeHead(node, answered);
            })
        ).then(() => {
            isEveryNodeAsked = true;
            this.releaseHeadWaiters();
        });
        // a head may be raised by another read's question or a push: every move is looked at
        const deadline = Date.now() + Clock.getBlockSpanMs(1);
        while (
            !hasNodeAtBlock() &&
            !isEveryNodeAsked &&
            (await this.waitForHead(deadline - Date.now()))
        );
        return hasNodeAtBlock();
    }

    /** Resolves true once a node's head moves or a node is lost, false after `ms`. */
    private waitForHead(ms: number): Promise<boolean> {
        if (ms <= 0) return Promise.resolve(false);
        return new Promise<boolean>((resolve) => {
            const timer = setTimeout(() => {
                this.headWaiters.delete(release);
                resolve(false);
            }, ms);
            const release = () => {
                clearTimeout(timer);
                this.headWaiters.delete(release);
                resolve(true);
            };
            this.headWaiters.add(release);
        });
    }

    private releaseHeadWaiters(): void {
        for (const release of [...this.headWaiters]) release();
    }

    private releaseConnectionWaiters(): void {
        for (const resume of [...this.connectionWaiters]) resume();
    }
}
