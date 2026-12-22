import type { NodeId, ReadSource } from "./lightClient/LightClient";
import {
    LightClientReadFailure,
    type LightClientNodeAccess
} from "./lightClient/LightClientBoundary";
import type { LightClientChain } from "./lightClient/LightClientChain";
import type {
    GasComparisonCounters,
    GasEstimateRecord,
    LightClientCounters,
    PushedBlockTiming,
    PushedStateCounters,
    ReadComparisonCounters
} from "./lightClient/LightClientCounters";
import {
    LightClientSubscriptions,
    type ContractAddress,
    type SubscriptionKey
} from "./lightClient/LightClientSubscriptions";
import {
    NotLocalError,
    type LeftToNodeReason
} from "./lightClient/LightClientUnavailableError";
import { LIGHT_CLIENT_METHODS } from "./lightClient/lightClientWire";
import {
    paramsAtBlock,
    parseEstimate,
    parseLocalRead,
    type LightClientReads,
    type LocalAnswer,
    type LocalRead
} from "./lightClient/LocalReadParser";
import type { ProvenBlock } from "./lightClient/proof/AProvenStateReader";
import { RemoteLightClient } from "./lightClient/RemoteLightClient";
import MultiRpcProvider from "./MultiRpcProvider";
import {
    isMethodNotServed,
    markNodeAnswer,
    NodeSocketSubscriptions,
    paramsOf
} from "./RpcNodeProvider";
import type RpcNodeProvider from "./RpcNodeProvider";
import type { EvmCustomPrecompileManifest } from "@/evm/EvmCustomPrecompiles";
import type { AInternalRpcRoot } from "@/rpc/internal/AInternalRpcRoot";
import { deserializeError } from "@/rpc/internal/errorWire";
import { RootHungError, type RemoteRoot } from "@/rpc/internal/RemoteRoot";
import type { LightClientRoot } from "@/rpc/internal/roots/LightClientRoot";
import type { ChannelId } from "@/types/types";
import { indexedTopic } from "@/utils/bytes32";
import { LoggerUtils } from "@/utils/LoggerUtils";
import type { Logger } from "@/utils/logging/Logger";
import { settleBy } from "@/utils/settleBy";
import {
    isError,
    isHexString,
    toQuantity,
    type JsonRpcError,
    type JsonRpcPayload,
    type JsonRpcResult
} from "ethers";

export type {
    GasComparisonCounters,
    GasEstimateRecord,
    LightClientCounters,
    PushedBlockTiming,
    PushedStateCounters,
    ReadComparisonCounters
} from "./lightClient/LightClientCounters";

/**
 * Most accepted pushed blocks whose timings are kept; past it the oldest goes.
 * The value was chosen, not measured or derived.
 */
const MAX_PUSHED_BLOCK_TIMINGS = 1024;

/**
 * Most compared gas estimates whose records are kept; past it the oldest goes.
 * The value was chosen, not measured or derived.
 */
const MAX_GAS_ESTIMATE_RECORDS = 4096;

/** The longest wait, in block times, before a root is started again after failed starts in a row (REQ-LC-15-X13XBD). */
const ROOT_START_MAX_WAIT_BLOCKS = 8;

/**
 * How many block times from the start of a root reads wait for it; then the
 * nodes answer while the start goes on. Decided 22 Dec 2026.
 */
const ROOT_START_READ_WAIT_BLOCKS = 4;

/**
 * A root not started in this many block times, and in at least
 * {@link ROOT_START_MIN_BOUND_MS}, is hung, and its start is ended. Decided
 * 22 Dec 2026; the values were chosen, not measured.
 */
const ROOT_START_BOUND_BLOCKS = 32;
const ROOT_START_MIN_BOUND_MS = 60_000;

/**
 * A request the light client root has not answered in this many block times
 * has the root pinged. Decided 11 Dec 2026: the same bound a read waits for a
 * node to reach its block.
 */
const ROOT_ANSWER_WAIT_BLOCKS = 4;

/** How many block times a root has to answer a ping. Decided 11 Dec 2026. */
const ROOT_PING_WAIT_BLOCKS = 1;

/**
 * A root that misses this many pings in a row is hung, and ended. One missed
 * ping may be a stall of this thread, whose timer runs before the answer
 * already waiting is read. Decided 22 Dec 2026.
 */
const ROOT_MISSED_PINGS = 2;

/**
 * No root serves now: earlier starts failed in a row and the next one waits,
 * or the start under way takes long. The nodes answer meanwhile.
 */
class RootStartWaitError extends Error {
    constructor() {
        super("The light client root has not started");
        this.name = "RootStartWaitError";
    }
}

/** Which light client endpoints a node lists. */
type ListedEndpoints = {
    /** The subscription endpoints: the light client is on. */
    subscriptions: boolean;
    /** The watch of keys a read proves. */
    watch: boolean;
};

/** The light client root, once started, and the reads it answers. */
type StartedLightClient = {
    root: RemoteRoot<LightClientRoot>;
    reads: LightClientReads;
};

/** A read's answer reduced to what must match: its return data, revert data or failure. */
type ComparedAnswer =
    | { result: unknown }
    | { revert: string }
    | { failure: string };

/** A simulated gas estimate: how it ended, the block it ran at, where its state came from and how it counts. */
type SimulatedEstimate = {
    /** Absent when the nodes do not serve the light client's endpoints. */
    local?: GasEstimateRecord["local"];
    block?: number;
    source?: ReadSource;
    counted: keyof GasComparisonCounters | "unsupported";
    /** Why the light client left it to the node, when it did not run it. */
    reason?: LeftToNodeReason;
};

/** The node's answer to a compared read, or undefined when it gave none at that block. */
function comparedAnswerOf(error: unknown): ComparedAnswer | undefined {
    if (!isError(error, "CALL_EXCEPTION")) return undefined;
    return typeof error.data === "string"
        ? { revert: error.data }
        : { failure: error.shortMessage };
}

function isSameAnswer(local: ComparedAnswer, node: ComparedAnswer): boolean {
    const normalized = (answer: ComparedAnswer) =>
        JSON.stringify(answer).toLowerCase();
    return normalized(local) === normalized(node);
}

/** The block numbers a node's answer to `request` shows it has seen. */
function seenBlockNumbers(request: JsonRpcPayload, result: unknown): unknown[] {
    const field = (value: unknown, name: string): unknown =>
        typeof value === "object" && value !== null
            ? (value as Record<string, unknown>)[name]
            : undefined;
    switch (request.method) {
        case "eth_blockNumber":
            return [result];
        case "eth_getTransactionReceipt":
            return [field(result, "blockNumber")];
        case "eth_getBlockByNumber":
            // a pending block is not mined, so it shows no block the node has
            return Array.isArray(request.params) &&
                request.params[0] === "pending"
                ? []
                : [field(result, "number")];
        case "eth_getLogs":
            return Array.isArray(result)
                ? result.map((log) => field(log, "blockNumber"))
                : [];
        default:
            return [];
    }
}

/**
 * {@link MultiRpcProvider} that answers `eth_call`, `eth_getStorageAt`,
 * `eth_getCode`, `eth_getBalance` and `eth_getTransactionCount` at the latest
 * block from state the nodes prove, instead of trusting their answers, when
 * the nodes list the light client endpoints. Everything else goes to the
 * nodes as before, and so does every read the light client cannot answer: a
 * read at another block or a pending one, a call with a gas limit or a fee
 * field, and any read while the nodes serve no light client endpoints or a
 * proof fails. Such a fallback keeps the peer working; a failure is logged as
 * an error and counted, because the light client is relied on.
 *
 * For the channel the runtime follows, the nodes push the channel's partition
 * of the contract's state with its proof at every block, and the light client
 * reads it without a request.
 */
export default class LightClientRpcProvider extends MultiRpcProvider {
    readonly lightClientCounters: LightClientCounters = {
        fromPushedState: 0,
        withFallbackRead: 0,
        leftToNodes: 0,
        failed: 0,
        unsupported: 0
    };
    /** The reads counted in `leftToNodes`, by why the light client left them. */
    readonly leftToNodesFor: Partial<Record<LeftToNodeReason, number>> = {};
    readonly pushedStateCounters: PushedStateCounters = {
        acceptedBlocks: 0,
        refusedBlocks: 0,
        resubscriptions: 0
    };
    /** The stages of the last accepted pushed blocks, oldest first, at most 1024. */
    readonly pushedBlockTimings: PushedBlockTiming[] = [];
    /** How the compared reads matched; counted only with `comparesReads`. */
    readonly readComparisons: ReadComparisonCounters = {
        matched: 0,
        differed: 0,
        notCompared: 0
    };
    /** How the `eth_estimateGas` requests were simulated; counted only with `comparesReads`. */
    readonly gasComparisons: GasComparisonCounters = {
        compared: 0,
        notLocal: 0,
        failed: 0
    };
    /** The compared estimates, oldest first, at most 4096; recorded only with `comparesReads`. */
    readonly gasEstimates: GasEstimateRecord[] = [];
    /** Whether each read answered locally is also asked of the node, for tests. */
    private readonly comparesReads: boolean;
    /** The root the runtime disposes, and under which the light client root runs; none without one. */
    private readonly owner?: AInternalRpcRoot;
    /** Whether the light client root runs in a worker of its own, not in this thread. */
    private readonly dedicatedThread: boolean;
    /** The application's precompiles, which the light client root's EVM runs. */
    private readonly customPrecompiles: EvmCustomPrecompileManifest[];
    private readonly chain: LightClientChain;
    private readonly subscriptions: LightClientSubscriptions;
    /** The name each node has for the light client root. */
    private readonly nodeIds = new Map<RpcNodeProvider, NodeId>();
    /**
     * Started by the first read it may answer or the first channel followed,
     * so that a provider that does neither loads no EVM.
     */
    private lightClient?: Promise<StartedLightClient>;
    /** The light client once started, for the pushes that arrive meanwhile. */
    private startedLightClient?: StartedLightClient;
    /** Starts of the light client root that failed in a row; one that succeeds resets it. */
    private failedRootStarts = 0;
    /** Until when, in ms since the epoch, no root is started after failed starts in a row. */
    private rootStartWaitUntil = 0;
    /** Until when, in ms since the epoch, reads wait for the start under way. */
    private readsWaitForStartUntil = 0;
    /** Whether the start under way was logged as taking longer than reads wait for it. */
    private isLongStartLogged = false;
    /** The host root of the light client root, once created; disposed with the provider. */
    private hostRoot?: { dispose(): Promise<void> };
    /** Whether the nodes' sockets are watched for the serving node and the new heads. */
    private isWatchingNodes = false;
    /** The serving node and block floor the root was last told, to tell it only changes. */
    private toldServing?: { node?: NodeId; blockFloor?: number };
    /** The contract and node of each subscription the root was told of. */
    private readonly subscribed = new Map<
        SubscriptionKey,
        { contract: ContractAddress; node: RpcNodeProvider }
    >();
    /** Which light client endpoints each node lists, once it answered. */
    private readonly endpointsListed = new Map<
        RpcNodeProvider,
        Promise<ListedEndpoints>
    >();
    /** The start of the subscriptions, once a channel is followed; unset again after it failed. */
    private subscriptionsStart?: Promise<void>;
    /** The pending retry of a failed start of the subscriptions. */
    private subscriptionsStartRetry?: ReturnType<typeof setTimeout>;
    /**
     * Per node, the highest block number in its own new heads, the logs it
     * delivered, and the receipts, blocks, logs and block numbers it
     * answered: no read is answered at an earlier block than the serving
     * node's. Another node's blocks never
     * raise it, so a node ahead of the serving one, or one that names a block
     * that does not exist, cannot keep reads off the pushed state.
     */
    private readonly highestSeenBlocks = new Map<RpcNodeProvider, number>();
    /** The node sockets whose new heads raise {@link highestSeenBlocks}. */
    private readonly headSockets = new NodeSocketSubscriptions();
    /** Stop watching each node's new sockets. */
    private readonly unwatchNodes: (() => void)[] = [];

    constructor(
        nodes: readonly RpcNodeProvider[],
        logger: Logger,
        chain: LightClientChain,
        {
            blockTimeMs,
            comparesReads = false,
            dedicatedThread = true,
            owner,
            customPrecompiles = []
        }: {
            /** The chain's block time, which a read waits before another pass over the nodes. */
            blockTimeMs: () => number;
            comparesReads?: boolean;
            /** Whether the light client root runs in a worker of its own. */
            dedicatedThread?: boolean;
            owner?: AInternalRpcRoot;
            /** The application's precompiles, which the light client's EVM runs. */
            customPrecompiles?: EvmCustomPrecompileManifest[];
        }
    ) {
        super(nodes, logger, { blockTimeMs });
        this.chain = chain;
        this.comparesReads = comparesReads;
        this.owner = owner;
        this.dedicatedThread = dedicatedThread;
        this.customPrecompiles = customPrecompiles;
        nodes.forEach((node, index) => this.nodeIds.set(node, `node-${index}`));
        // a node on a new socket may be another node behind the same URL: it is asked again
        for (const node of nodes)
            this.unwatchNodes.push(
                node.watchSockets((_, reopened) => {
                    if (reopened) this.endpointsListed.delete(node);
                })
            );
        // a light client that did not start follows nothing
        this.subscriptions = new LightClientSubscriptions(
            nodes,
            this.logger,
            blockTimeMs,
            {
                subscribed: (key, contract, node) =>
                    this.subscribedToLightClient(key, contract, node),
                unsubscribed: (key) => this.unsubscribedFromLightClient(key),
                pushed: (key, message, receivedAt) =>
                    this.pushedToLightClient(key, message, receivedAt),
                resubscribed: () => this.pushedStateCounters.resubscriptions++,
                servesWatch: (node) => this.servesWatch(node)
            }
        );
    }

    // Overrides MultiRpcProvider.followChannel: the nodes push the channel's
    // partition of the contract's state from now on. A failure is logged and
    // never reaches the runtime, which works without the light client.
    override followChannel(contract: string, channelId: ChannelId): void {
        try {
            this.subscriptions.follow(
                contract.toLowerCase(),
                indexedTopic(channelId)
            );
            this.startSubscriptions();
        } catch (error) {
            this.logger.error("Light client could not follow the channel", {
                contract,
                error
            });
        }
    }

    // Overrides MultiRpcProvider.followContract: the nodes keep the contract's
    // subscription from now on, and with it the keys its reads had proven.
    // Like followChannel it never throws.
    override followContract(contract: string): void {
        try {
            this.subscriptions.followContract(contract.toLowerCase());
            this.startSubscriptions();
        } catch (error) {
            this.logger.error("Light client could not follow the contract", {
                contract,
                error
            });
        }
    }

    // Overrides MultiRpcProvider.unfollowChannel: ends what followChannel
    // began, and like it never throws.
    override unfollowChannel(contract: string, channelId: ChannelId): void {
        try {
            this.subscriptions.unfollow(
                contract.toLowerCase(),
                indexedTopic(channelId)
            );
        } catch (error) {
            this.logger.error("Light client could not unfollow the channel", {
                contract,
                error
            });
        }
    }

    // Overrides MultiRpcProvider.destroy: also ends the subscriptions, and
    // logs the counts once, so that every runtime's reach the log pipeline.
    override destroy(): void {
        if (!this.destroyed)
            this.logger.info("Light client counts", {
                ...this.lightClientCounters,
                leftToNodesFor: this.leftToNodesFor,
                ...this.pushedStateCounters,
                ...(this.comparesReads && {
                    comparedReads: this.readComparisons,
                    comparedGas: this.gasComparisons
                })
            });
        clearTimeout(this.subscriptionsStartRetry);
        this.subscriptions.close();
        for (const unwatch of this.unwatchNodes.splice(0)) unwatch();
        void this.headSockets.clear();
        super.destroy();
        const hostRoot = this.hostRoot;
        this.hostRoot = undefined;
        // the runtime's disposal may have disposed it already: that is safe
        void hostRoot
            ?.dispose()
            .catch((error: unknown) =>
                this.logger.warn("Light client root disposal failed", { error })
            );
    }

    // Overrides MultiRpcProvider.noteDeliveredLog: a log a node delivered
    // raises the block it was seen at.
    protected override noteDeliveredLog(
        node: RpcNodeProvider,
        blockNumber: number
    ): void {
        this.raiseSeenBlock(node, blockNumber);
    }

    // Overrides MultiRpcProvider.answer: reads and gas estimates the light
    // client can answer are answered from proven state, everything else goes to
    // the nodes.
    protected override async answer(
        request: JsonRpcPayload
    ): Promise<JsonRpcResult | JsonRpcError> {
        if (request.method === "eth_estimateGas")
            return await this.answerEstimate(request);
        const read = parseLocalRead(request);
        const answer = read && (await this.answerLocally(request, read));
        if (answer) return answer;
        const { answer: forwarded, answeredBy } = await this.forward(request);
        this.noteSeenBlock(answeredBy, request, forwarded.result);
        return forwarded;
    }

    // Overrides JsonRpcApiProvider.getRpcError: an error the light client
    // answers itself is marked as the node's same answer is (see
    // markNodeAnswer), so callers classify both alike. The nodes' answers
    // reach callers already marked by their sockets.
    override getRpcError(payload: JsonRpcPayload, error: JsonRpcError): Error {
        const converted = super.getRpcError(payload, error);
        markNodeAnswer(
            payload,
            error,
            converted,
            this.chain.executionFailureMessages
        );
        return converted;
    }

    /**
     * Answers the `eth_estimateGas` `request` with the light client's
     * simulation at the chain's prices when it ran to its end; the nodes answer
     * one that reverted or that it cannot run. With the reads compared the nodes are
     * asked meanwhile, and their answer is kept next to the simulation's.
     */
    private async answerEstimate(
        request: JsonRpcPayload
    ): Promise<JsonRpcResult | JsonRpcError> {
        const forwarding = this.comparesReads
            ? this.forward(request).then(
                  (forwarded) => ({ forwarded }),
                  (error: unknown) => ({ error })
              )
            : undefined;
        const simulated = await this.simulateEstimate(request);
        const local = simulated && this.localEstimateAnswer(simulated);
        if (!local) {
            if (simulated?.counted === "failed")
                this.lightClientCounters.failed++;
            else if (simulated?.counted === "unsupported")
                this.lightClientCounters.unsupported++;
            else if (simulated)
                this.countLeftToNodes(
                    simulated.reason ??
                        (simulated.local?.kind === "estimate"
                            ? "precompilePriceGap"
                            : "estimateNotRunToItsEnd")
                );
        } else if (simulated.source === "pushedState")
            this.lightClientCounters.fromPushedState++;
        else if (simulated.source === "nodeProof")
            this.lightClientCounters.withFallbackRead++;
        const outcome = forwarding && (await forwarding);
        if (outcome) {
            if ("forwarded" in outcome)
                this.noteSeenBlock(
                    outcome.forwarded.answeredBy,
                    request,
                    outcome.forwarded.answer.result
                );
            if (simulated) this.recordEstimate(request, outcome, simulated);
        }
        if (local) return { id: request.id, ...local };
        if (outcome) {
            if ("error" in outcome) throw outcome.error;
            return outcome.forwarded.answer;
        }
        const { answer: forwarded, answeredBy } = await this.forward(request);
        this.noteSeenBlock(answeredBy, request, forwarded.result);
        return forwarded;
    }

    private countLeftToNodes(reason: LeftToNodeReason): void {
        this.lightClientCounters.leftToNodes++;
        this.leftToNodesFor[reason] = (this.leftToNodesFor[reason] ?? 0) + 1;
    }

    /** What the light client answers for an estimate it simulated, or undefined when the nodes must. */
    private localEstimateAnswer({
        local
    }: SimulatedEstimate): LocalAnswer | undefined {
        // a revert is no answer: the nodes estimate on their pending block, the simulation at the head's timestamp
        // LeftToNodeReason estimateNotRunToItsEnd
        if (local?.kind !== "estimate" || !local.chain) return undefined;
        // a run with a price below the chain's would answer less than the chain uses
        // LeftToNodeReason precompilePriceGap
        if (local.chain.hasPriceGap) return undefined;
        return { result: toQuantity(local.chain.gas) };
    }

    /**
     * The light client's simulation of the `eth_estimateGas` `request`: how
     * it ended, the number of the block it ran at, and where its state came
     * from. Never rejects; undefined when the provider is closed.
     */
    private async simulateEstimate(
        request: JsonRpcPayload
    ): Promise<SimulatedEstimate | undefined> {
        try {
            const node = this.servingNode();
            if (!node || !(await this.hasEndpoints(node)))
                return { counted: "unsupported" };
            const parsed = parseEstimate(paramsOf(request));
            // LeftToNodeReason unknownField
            if (!parsed)
                return {
                    local: {
                        kind: "notLocal",
                        message:
                            "The request is not a call the light client simulates"
                    },
                    counted: "notLocal",
                    reason: "unknownField"
                };
            this.startSubscriptions();
            const { root, reads } = await this.getLightClientForRead();
            this.tellServing();
            const { value, block, source } = await this.askRoot(
                root,
                reads.estimateGas(parsed.estimate, parsed.blockNumber)
            );
            return {
                local: value,
                block: block.number,
                source,
                counted: "compared"
            };
        } catch (error) {
            if (this.isClosed) return undefined;
            if (error instanceof NotLocalError)
                return {
                    local: { kind: "notLocal", message: error.message },
                    counted: "notLocal",
                    reason: error.reason
                };
            // the failed start that began the wait was logged
            if (error instanceof RootStartWaitError)
                return { counted: "unsupported" };
            const failure =
                error instanceof LightClientReadFailure ? error.failure : error;
            this.logger.error("Light client failed a gas simulation", {
                ...LoggerUtils.getChainReadMetadata(request),
                error: failure
            });
            return {
                local: {
                    kind: "failed",
                    message:
                        failure instanceof Error
                            ? failure.message
                            : String(failure)
                },
                counted: "failed"
            };
        }
    }

    /** Counts and keeps what the nodes answered to the estimate `request` next to the light client's `simulated` one. */
    private recordEstimate(
        request: JsonRpcPayload,
        outcome: { forwarded: { answer: JsonRpcResult } } | { error: unknown },
        simulated: SimulatedEstimate
    ): void {
        if (!simulated.local || simulated.counted === "unsupported") return;
        const node: GasEstimateRecord["node"] =
            "forwarded" in outcome
                ? { result: String(outcome.forwarded.answer.result) }
                : {
                      error:
                          outcome.error instanceof Error
                              ? outcome.error.message
                              : String(outcome.error)
                  };
        this.gasComparisons[simulated.counted]++;
        const [tx] = paramsOf(request) as [Record<string, string> | undefined];
        this.gasEstimates.push({
            params: {
                from: tx?.from,
                to: tx?.to,
                data: tx?.data ?? tx?.input,
                value: tx?.value
            },
            ...(tx?.value !== undefined &&
                BigInt(tx.value) !== 0n && { value: true as const }),
            block: simulated.block,
            node,
            local: simulated.local
        });
        if (this.gasEstimates.length > MAX_GAS_ESTIMATE_RECORDS)
            this.gasEstimates.shift();
    }

    /** Raises the block `node` was seen at by a receipt, block, logs or block number it answered. */
    private noteSeenBlock(
        node: RpcNodeProvider,
        request: JsonRpcPayload,
        result: unknown
    ): void {
        for (const blockNumber of seenBlockNumbers(request, result))
            if (typeof blockNumber === "string" && isHexString(blockNumber))
                this.raiseSeenBlock(node, Number(blockNumber));
    }

    private raiseSeenBlock(node: RpcNodeProvider, blockNumber: number): void {
        if (blockNumber > (this.highestSeenBlocks.get(node) ?? -1)) {
            this.highestSeenBlocks.set(node, blockNumber);
            this.tellServing();
        }
    }

    /** The light client's answer to `request`, or undefined when the nodes answer it. */
    private async answerLocally(
        request: JsonRpcPayload,
        read: LocalRead
    ): Promise<JsonRpcResult | JsonRpcError | undefined> {
        try {
            const node = this.servingNode();
            if (!node || !(await this.hasEndpoints(node))) {
                this.lightClientCounters.unsupported++;
                return undefined;
            }
            // a node that serves the endpoints now pushes what is followed
            this.startSubscriptions();
            const { root, reads } = await this.getLightClientForRead();
            // a read sees the serving node and floor this provider holds as it sends the read
            this.tellServing();
            const {
                value: answer,
                block,
                source
            } = await this.askRoot(root, read(reads));
            if (source === "pushedState")
                this.lightClientCounters.fromPushedState++;
            else if (source === "nodeProof")
                this.lightClientCounters.withFallbackRead++;
            if (this.comparesReads)
                await this.compareWithNode(node, request, answer, block);
            return { id: request.id, ...answer };
        } catch (error) {
            // closed while the read ran: the read fails as a plain one would
            if (this.isClosed) throw error;
            if (error instanceof NotLocalError) {
                this.countLeftToNodes(error.reason);
            } else if (error instanceof RootStartWaitError) {
                // the failed start that began the wait was logged
                this.lightClientCounters.unsupported++;
            } else {
                this.lightClientCounters.failed++;
                const failure =
                    error instanceof LightClientReadFailure ? error : undefined;
                this.logger.error(
                    "Light client failed a read; asking the nodes",
                    {
                        ...LoggerUtils.getChainReadMetadata(request),
                        reason: failure?.reason ?? "read failed",
                        error: failure?.failure ?? error
                    }
                );
            }
            return undefined;
        }
    }

    /**
     * Asks `node` the read `request` at `block`, which proved `answer`, and
     * counts whether it answers alike; a different answer is logged as an error.
     */
    private async compareWithNode(
        node: RpcNodeProvider,
        request: JsonRpcPayload,
        answer: LocalAnswer,
        block: ProvenBlock
    ): Promise<void> {
        let nodeAnswer: ComparedAnswer | undefined;
        let failure: unknown;
        try {
            const sent = await node.trySendOnCurrentSocket(
                request.method,
                paramsAtBlock(request, block.ethereumBlockHash)
            );
            nodeAnswer = sent && { result: sent.result };
        } catch (error) {
            nodeAnswer = comparedAnswerOf(error);
            failure = error;
        }
        // a call at a block the node no longer has fails without being compared
        if (
            nodeAnswer &&
            "failure" in nodeAnswer &&
            !(await this.knowsBlock(node, block))
        )
            nodeAnswer = undefined;
        if (!nodeAnswer) {
            // no answer, or the node's socket ended before it answered
            this.readComparisons.notCompared++;
            this.logger.warn("RPC node did not answer a compared read", {
                ...LoggerUtils.getChainReadMetadata(request),
                block: block.number,
                ...(failure !== undefined && { error: failure })
            });
            return;
        }
        const localAnswer: ComparedAnswer =
            "result" in answer
                ? { result: answer.result }
                : { revert: String(answer.error.data) };
        if (isSameAnswer(localAnswer, nodeAnswer)) {
            this.readComparisons.matched++;
            return;
        }
        this.readComparisons.differed++;
        this.logger.error(
            "Light client answered a read otherwise than the RPC node at the same block",
            {
                ...LoggerUtils.getChainReadMetadata(request),
                block: block.number,
                local: localAnswer,
                node: nodeAnswer
            }
        );
    }

    /** Whether `node` still has `block`; false when it does not answer. */
    private async knowsBlock(
        node: RpcNodeProvider,
        block: ProvenBlock
    ): Promise<boolean> {
        const sent = await node
            .trySendOnCurrentSocket("eth_getBlockByHash", [
                block.ethereumBlockHash,
                false
            ])
            .catch(() => undefined);
        return sent?.result !== undefined && sent.result !== null;
    }

    /**
     * The light client for a read. A start under way is waited for until
     * {@link ROOT_START_READ_WAIT_BLOCKS} block times after it began; past
     * that the read rejects with a `RootStartWaitError` and the start goes on.
     */
    private async getLightClientForRead(): Promise<StartedLightClient> {
        const starting = this.getLightClient();
        if (
            !this.startedLightClient &&
            !(await settleBy(starting, this.readsWaitForStartUntil))
        ) {
            if (!this.isLongStartLogged) {
                this.isLongStartLogged = true;
                this.logger.warn(
                    "Light client root takes long to start; the nodes answer until it has started",
                    { waitedBlocks: ROOT_START_READ_WAIT_BLOCKS }
                );
            }
            throw new RootStartWaitError();
        }
        return await starting;
    }

    private getLightClient(): Promise<StartedLightClient> {
        if (!this.lightClient && Date.now() < this.rootStartWaitUntil)
            return Promise.reject(new RootStartWaitError());
        // a failed start is not kept: the next read starts it again
        this.lightClient ??= this.startLightClient().then(
            (started) => {
                this.failedRootStarts = 0;
                return started;
            },
            (error: unknown) => {
                this.lightClient = undefined;
                this.failedRootStarts++;
                // a start that fails again waits one block time, doubling up to eight
                if (this.failedRootStarts > 1)
                    this.rootStartWaitUntil =
                        Date.now() +
                        Math.min(
                            2 ** (this.failedRootStarts - 2),
                            ROOT_START_MAX_WAIT_BLOCKS
                        ) *
                            this.blockTimeMs();
                throw error;
            }
        );
        return this.lightClient;
    }

    private async startLightClient(): Promise<StartedLightClient> {
        this.isLongStartLogged = false;
        this.readsWaitForStartUntil =
            Date.now() + ROOT_START_READ_WAIT_BLOCKS * this.blockTimeMs();
        // Loaded here, not at import: the light client brings the EVM's
        // module graph, which only a provider that answers reads pays for.
        const [{ createRoot }, { LightClientHostRoot }] = await Promise.all([
            import("@/rpc/internal/createRoot"),
            import("@/rpc/internal/roots/LightClientHostRoot")
        ]);
        let lightClientRoot: RemoteRoot<LightClientRoot> | undefined;
        const options = {
            args: {
                placement: this.dedicatedThread
                    ? ("worker" as const)
                    : ("inline" as const),
                startMaxMs: Math.max(
                    ROOT_START_BOUND_BLOCKS * this.blockTimeMs(),
                    ROOT_START_MIN_BOUND_MS
                ),
                lightClient: {
                    chain: this.chain.name,
                    blockTimeMs: this.blockTimeMs(),
                    customPrecompiles: this.customPrecompiles.map(
                        (precompile) => ({
                            address: precompile.address.toString(),
                            module: precompile.module,
                            exportName: precompile.exportName,
                            options: precompile.options
                        })
                    )
                }
            },
            local: {
                access: this.nodeAccess(),
                lightClientStarted: (root: RemoteRoot<LightClientRoot>) => {
                    lightClientRoot = root;
                },
                lightClientFailed: (
                    root: RemoteRoot<LightClientRoot>,
                    error: Error
                ) => this.lightClientFailed(root, error)
            },
            logger: this.logger.child({ component: LightClientHostRoot.name })
        };
        // the runtime's disposal covers a host root under its owner
        const hostRoot = this.owner
            ? await createRoot(LightClientHostRoot, {
                  ...options,
                  parent: this.owner,
                  mode: "inline"
              })
            : await createRoot(LightClientHostRoot, options);
        // a root closed before it is recorded (its worker died) is no light client either: lightClientFailed ignores it until it is recorded
        if (this.destroyed || !lightClientRoot || lightClientRoot.isClosed) {
            await hostRoot.dispose();
            throw new Error(
                this.destroyed
                    ? "RPC node provider destroyed; no light client"
                    : "The light client root did not start"
            );
        }
        this.hostRoot = hostRoot;
        this.startedLightClient = {
            root: lightClientRoot,
            reads: new RemoteLightClient(lightClientRoot)
        };
        this.toldServing = undefined;
        this.tellServing();
        // the new root holds nothing the subscriptions pushed to an earlier one: the nodes sync them again
        this.subscriptions.reopenAll();
        // watched once, whatever number of roots come and go
        if (!this.isWatchingNodes) {
            this.isWatchingNodes = true;
            // the serving node changes when a node connects or its socket ends
            for (const node of this.nodes)
                this.unwatchNodes.push(
                    node.watchSockets(() => this.tellServing()),
                    node.watchConnectionLoss(() => this.tellServing())
                );
            // each node's new heads come over its sockets, without polling
            for (const node of this.nodes)
                this.unwatchNodes.push(
                    node.watchSockets((socket) => {
                        void this.headSockets.add(
                            socket,
                            "block",
                            (blockNumber: number) =>
                                this.raiseSeenBlock(node, blockNumber)
                        );
                    })
                );
        }
        return this.startedLightClient;
    }

    /**
     * The light client root reported `error`. One that closed the root
     * (its worker died) ends it: reads fall back to the nodes, as for any
     * failed read, and the next read starts a new root. Anything else is logged.
     */
    private lightClientFailed(
        root: RemoteRoot<LightClientRoot>,
        error: Error
    ): void {
        // a hung root was logged and is ended by who declared it hung
        if (this.isClosed || error instanceof RootHungError) return;
        if (!root.isClosed) {
            this.logger.error("Light client root reported an error", {
                error
            });
            return;
        }
        this.logger.error(
            "Light client root ended; the nodes answer until a new one starts",
            { error }
        );
        this.endLightClient(root);
    }

    /**
     * The answer to `request`, sent to `root`. A request not answered in
     * {@link ROOT_ANSWER_WAIT_BLOCKS} block times has the root pinged, and
     * again after each such wait while the root answers: a read may wait that
     * long on the nodes. A root that misses {@link ROOT_MISSED_PINGS} pings in
     * a row is hung: it is ended as a root whose worker died, and every
     * request in flight on it rejects with a `RootHungError`.
     */
    private async askRoot<T>(
        root: RemoteRoot<LightClientRoot>,
        request: Promise<T>
    ): Promise<T> {
        const settled = request.then(
            () => undefined,
            () => undefined
        );
        while (
            !(await settleBy(
                settled,
                Date.now() + ROOT_ANSWER_WAIT_BLOCKS * this.blockTimeMs()
            ))
        ) {
            // a closed root or provider rejects the request itself
            if (this.isClosed || root.isClosed) break;
            if (await this.answersPing(root)) continue;
            if (this.isClosed || root.isClosed) break;
            this.logger.error(
                "Light client root did not answer a ping; the nodes answer until a new one starts",
                {
                    waitedBlocks:
                        ROOT_ANSWER_WAIT_BLOCKS +
                        ROOT_MISSED_PINGS * ROOT_PING_WAIT_BLOCKS
                }
            );
            // closed first: every request in flight rejects, and nothing waits for the hung worker's reply
            root.fail(
                new RootHungError(
                    "The light client root did not answer a ping; it was ended"
                )
            );
            this.endLightClient(root);
            // ends the worker where that is safe; on Node this waits, unawaited, until the worker comes back
            void root.dispose().catch((disposal: unknown) =>
                this.logger.warn("Light client root disposal failed", {
                    error: disposal
                })
            );
            break;
        }
        return request;
    }

    /** Whether `root` answers one of {@link ROOT_MISSED_PINGS} pings, each in {@link ROOT_PING_WAIT_BLOCKS} block times. */
    private async answersPing(
        root: RemoteRoot<LightClientRoot>
    ): Promise<boolean> {
        for (let ping = 0; ping < ROOT_MISSED_PINGS; ping++) {
            if (this.isClosed || root.isClosed) return false;
            const answered = root.rpc.lightClient
                .ping()
                .request()
                .catch(() => undefined);
            if (
                await settleBy(
                    answered,
                    Date.now() + ROOT_PING_WAIT_BLOCKS * this.blockTimeMs()
                )
            )
                return true;
        }
        return false;
    }

    /** Ends `root`, if it is the started one: the next read starts a new root. */
    private endLightClient(root: RemoteRoot<LightClientRoot>): void {
        if (this.startedLightClient?.root !== root) return;
        const hostRoot = this.hostRoot;
        this.hostRoot = undefined;
        this.startedLightClient = undefined;
        this.lightClient = undefined;
        this.subscribed.clear();
        void hostRoot?.dispose().catch((disposal: unknown) =>
            this.logger.warn("Light client root disposal failed", {
                error: disposal
            })
        );
    }

    /** What the light client root asks of the nodes, answered in this thread. */
    private nodeAccess(): LightClientNodeAccess {
        return {
            requestNode: (method, params) => this.requestNode(method, params),
            repeatedKeys: async (keys, block) => {
                const repeated = this.subscriptions.repeatedKeys(keys, block);
                const node = this.servingNode();
                if (!node || !(await this.servesWatch(node))) return [];
                return repeated;
            },
            watchKeys: async (keys, block) => {
                const node = this.servingNode();
                if (!node || !(await this.servesWatch(node))) return undefined;
                return await this.subscriptions.watchKeys(node, keys, block);
            },
            chainId: async () => (await this.getNetwork()).chainId
        };
    }

    /**
     * Tells the light client root the serving node and its block floor when
     * they changed since it was last told. Sent in order with the reads and
     * pushes that follow, so that each sees what this provider held when it
     * sent it.
     */
    private tellServing(): void {
        const started = this.startedLightClient;
        if (!started) return;
        const node = this.servingNode();
        const serving = {
            node: node && this.nodeIds.get(node),
            blockFloor: node && this.highestSeenBlocks.get(node)
        };
        const told = this.toldServing;
        if (
            told &&
            told.node === serving.node &&
            told.blockFloor === serving.blockFloor
        )
            return;
        this.toldServing = serving;
        this.tellLightClient(() =>
            started.root.rpc.lightClient
                .servingChanged(serving.node, serving.blockFloor)
                .send()
        );
    }

    /** Subscription `key` on a socket of `node` began: the light client root holds a partition for it. */
    private subscribedToLightClient(
        key: SubscriptionKey,
        contract: ContractAddress,
        node: RpcNodeProvider
    ): void {
        const started = this.startedLightClient;
        if (!started) return;
        this.subscribed.set(key, { contract, node });
        this.tellLightClient(() =>
            started.root.rpc.lightClient
                .subscribed(key, contract, this.nodeIds.get(node)!)
                .send()
        );
    }

    private unsubscribedFromLightClient(key: SubscriptionKey): void {
        this.subscribed.delete(key);
        const started = this.startedLightClient;
        if (!started) return;
        this.tellLightClient(() =>
            started.root.rpc.lightClient.unsubscribed(key).send()
        );
    }

    /**
     * Hands a message pushed to subscription `key` to the light client root.
     * False when it refuses the message: the subscription is opened again.
     */
    private async pushedToLightClient(
        key: SubscriptionKey,
        message: unknown,
        receivedAt: number
    ): Promise<boolean> {
        const started = this.startedLightClient;
        if (!started) return true;
        this.tellServing();
        let reply;
        try {
            reply = await this.askRoot(
                started.root,
                started.root.rpc.lightClient
                    .pushed(key, message, receivedAt)
                    .request()
            );
        } catch (error) {
            // closed while the root took the push: nothing is left to follow
            if (this.isClosed) return true;
            this.logger.error("Light client could not take a pushed block", {
                error
            });
            return false;
        }
        if (reply.status === "accepted") {
            // the block it already holds, pushed again, has no timing
            if (reply.timing) {
                this.pushedStateCounters.acceptedBlocks++;
                this.pushedBlockTimings.push(reply.timing);
                if (this.pushedBlockTimings.length > MAX_PUSHED_BLOCK_TIMINGS)
                    this.pushedBlockTimings.shift();
            }
            return true;
        }
        this.pushedStateCounters.refusedBlocks++;
        const subscription = this.subscribed.get(key);
        this.logger.error("Light client refused a pushed block", {
            contract: subscription?.contract,
            ...(subscription &&
                LoggerUtils.getRpcNodeMetadata(subscription.node.url)),
            error: deserializeError(reply.error)
        });
        return false;
    }

    /** Sends to the light client root; a root that is gone is a closed provider's, and only then silent. */
    private tellLightClient(send: () => void): void {
        try {
            send();
        } catch (error) {
            if (this.isClosed) return;
            this.logger.error("Light client root could not be told", {
                error
            });
        }
    }

    /**
     * Starts the subscriptions once the serving node lists the light client
     * endpoints and the light client runs, so that it takes the first push.
     * Without the endpoints they stay off until the next channel is followed.
     * A failed start is logged and tried again.
     */
    private startSubscriptions(): void {
        this.subscriptionsStart ??= (async () => {
            const node = this.servingNode();
            // awaited even without a node, so that the reset follows the assignment
            const isServed = await (node ? this.hasEndpoints(node) : false);
            if (!isServed) {
                this.subscriptionsStart = undefined;
                return;
            }
            await this.getLightClient();
            this.subscriptions.start();
        })().catch((error: unknown) => {
            this.subscriptionsStart = undefined;
            if (this.isClosed) return;
            // the failed start that began the wait was logged
            if (!(error instanceof RootStartWaitError))
                this.logger.error(
                    "Light client could not start following; trying again",
                    { error }
                );
            this.subscriptionsStartRetry = setTimeout(() => {
                if (!this.isClosed) this.startSubscriptions();
            }, this.blockTimeMs());
        });
    }

    /** Whether `node` lists the light client endpoints; it is asked once. */
    private async hasEndpoints(node: RpcNodeProvider): Promise<boolean> {
        return (await this.listedEndpoints(node)).subscriptions;
    }

    /** Whether `node` lists the light client endpoints and the watch of keys. */
    private async servesWatch(node: RpcNodeProvider): Promise<boolean> {
        const listed = await this.listedEndpoints(node);
        return listed.subscriptions && listed.watch;
    }

    /** Which light client endpoints `node` lists; it is asked once. */
    private listedEndpoints(node: RpcNodeProvider): Promise<ListedEndpoints> {
        let listed = this.endpointsListed.get(node);
        if (!listed) {
            // an unanswered question is not kept: the next read asks again
            listed = this.askForEndpoints(node).catch((error) => {
                this.endpointsListed.delete(node);
                throw error;
            });
            this.endpointsListed.set(node, listed);
        }
        return listed;
    }

    private async askForEndpoints(
        node: RpcNodeProvider
    ): Promise<ListedEndpoints> {
        const sent = await node
            .trySendOnCurrentSocket("rpc_methods", [])
            .catch((error: unknown) => {
                // a node without the Substrate RPC does not serve rpc_methods
                if (isMethodNotServed(error)) return { result: undefined };
                throw error;
            });
        if (!sent)
            throw new Error(
                "The RPC node's socket ended before it listed its methods"
            );
        const { result } = sent;
        const listed =
            typeof result === "object" && result !== null && "methods" in result
                ? result.methods
                : undefined;
        const methods: unknown[] = Array.isArray(listed) ? listed : [];
        const hasEndpoints =
            methods.includes(LIGHT_CLIENT_METHODS.subscribe) &&
            methods.includes(LIGHT_CLIENT_METHODS.unsubscribe);
        // the light client is optional: without the endpoints it is off
        if (!hasEndpoints)
            this.logger.info(
                "RPC node doesn't support LC endpoints; it answers the chain reads itself",
                LoggerUtils.getRpcNodeMetadata(node.url)
            );
        return {
            subscriptions: hasEndpoints,
            watch: methods.includes(LIGHT_CLIENT_METHODS.watch)
        };
    }
}
