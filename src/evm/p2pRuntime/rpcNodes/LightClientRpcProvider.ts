import { ChainReadFailedError } from "./ChainReadFailedError";
import type {
    NodeId,
    ReadSource,
    ServingState
} from "./lightClient/LightClient";
import type { LightClientNodeAccess } from "./lightClient/LightClientBoundary";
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
import { LIGHT_CLIENT_METHODS } from "./lightClient/lightClientWire";
import {
    atBlock,
    parseEstimate,
    parseLocalRead,
    type LightClientReads,
    type LocalAnswer,
    type LocalRead
} from "./lightClient/LocalReadParser";
import {
    NotLocalError,
    type LeftToNodeReason
} from "./lightClient/NotLocalError";
import type { ProvenBlock } from "./lightClient/proof/AProvenStateReader";
import { RemoteLightClient } from "./lightClient/RemoteLightClient";
import MultiRpcProvider, {
    CHAIN_READ_PASSES,
    type BlockNumber
} from "./MultiRpcProvider";
import { isMethodNotServed, markNodeAnswer, paramsOf } from "./RpcNodeProvider";
import type RpcNodeProvider from "./RpcNodeProvider";
import Clock from "@/Clock";
import type { EvmCustomPrecompileManifest } from "@/evm/EvmCustomPrecompiles";
import type { AInternalRpcRoot } from "@/rpc/internal/AInternalRpcRoot";
import {
    isRootDisposedError,
    type RemoteRoot
} from "@/rpc/internal/RemoteRoot";
import type { LightClientRoot } from "@/rpc/internal/roots/LightClientRoot";
import type { ChannelId } from "@/types/types";
import { sleep } from "@/utils";
import { indexedTopic } from "@/utils/bytes32";
import { LoggerUtils } from "@/utils/LoggerUtils";
import type { Logger } from "@/utils/logging/Logger";
import { reportFatal } from "@/utils/reportFatal";
import {
    Block,
    ZeroAddress,
    isError,
    isHexString,
    toQuantity,
    type BlockParams,
    type JsonRpcError,
    type JsonRpcPayload,
    type JsonRpcResult,
    type Network,
    type TransactionResponse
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

/** A light client root not started in this time, in ms, is hung. The value was chosen, not measured. */
const ROOT_START_MAX_MS = 60_000;

/** Which light client endpoints a node lists. */
type ListedEndpoints = {
    /** The subscription endpoints: the light client is on. */
    hasSubscriptions: boolean;
    /** The watch of keys a read proves. */
    hasWatch: boolean;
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
    const fields = comparedFieldsOf(local);
    const normalized = (answer: ComparedAnswer) =>
        JSON.stringify(fields ? pick(answer, fields) : answer).toLowerCase();
    return normalized(local) === normalized(node);
}

/**
 * The fields to compare of a block the light client answered, undefined for
 * any other answer. It holds the header, not the transactions, and shows a
 * fixed base fee, which the chain moves with its load (FIND-LC-2-FZC8G1).
 */
function comparedFieldsOf(local: ComparedAnswer): string[] | undefined {
    if (!("result" in local) || !isRecord(local.result)) return undefined;
    return Object.keys(local.result).filter(
        (field) => field !== "baseFeePerGas"
    );
}

/** Of a block in `answer`, only `fields`, in their order. */
function pick(answer: ComparedAnswer, fields: string[]): ComparedAnswer {
    if (!("result" in answer) || !isRecord(answer.result)) return answer;
    const { result } = answer;
    return {
        result: Object.fromEntries(
            fields.map((field) => [field, result[field]])
        )
    };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

/** The latest block as the light client answers it: its header, without the transactions. */
class HeaderBlock extends Block {
    // Overrides Block's transaction getters: none of them can answer.
    override get transactions(): readonly string[] {
        return this.missingTransactions();
    }
    override get prefetchedTransactions(): TransactionResponse[] {
        return this.missingTransactions();
    }
    override get length(): number {
        return this.missingTransactions();
    }
    private missingTransactions(): never {
        throw new Error(
            "The light client holds the block's header, not its transactions"
        );
    }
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
        case "eth_getBlockByHash":
            return [field(result, "number")];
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
 * {@link MultiRpcProvider} that answers `eth_call`, `eth_estimateGas`,
 * `eth_getStorageAt`, `eth_getCode`, `eth_getBalance`,
 * `eth_getTransactionCount`, `eth_blockNumber` and the header of
 * `eth_getBlockByNumber` at the latest block from state the nodes prove,
 * instead of trusting their answers, when the serving node lists the light
 * client endpoints. Everything else goes to the nodes as before, and so does
 * every read the light client leaves to them ({@link LeftToNodeReason}).
 *
 * The highest block any node showed is the lowest one a later read is made
 * at, and an event is handed on once the light client verified its block. The
 * light client is relied on: when a proof is wrong, no node answers it, or its
 * root dies or hangs, the runtime ends. No unproven answer replaces it.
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
        notLocal: 0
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
    /** How long, in ms, the root may take to start before it is hung. */
    private readonly rootStartMaxMs: number;
    /** How long, in ms, the root may take to answer a ping before it is hung, once known. */
    private agreementTimeMs?: number;
    private readonly chain: LightClientChain;
    private readonly subscriptions: LightClientSubscriptions;
    /** The name each node has for the light client root. */
    private readonly nodeIds = new Map<RpcNodeProvider, NodeId>();
    /**
     * Started by the first read it may answer, event or channel followed, so
     * that a provider without any loads no EVM.
     */
    private lightClient?: Promise<StartedLightClient>;
    /** The light client once started, for the pushes that arrive meanwhile. */
    private startedLightClient?: StartedLightClient;
    /** The host root of the light client root, once created; disposed with the provider. */
    private hostRoot?: { dispose(): Promise<void> };
    private areCountsLogged = false;
    /** The failure that ended the light client, once reported. */
    private failure?: ChainReadFailedError;
    /** The serving node and block floor the root was last told, to tell it only changes. */
    private toldServing?: ServingState;
    /** The contract and node of each subscription the root was told of. */
    private readonly subscribed = new Map<
        SubscriptionKey,
        { contract: ContractAddress; node: RpcNodeProvider }
    >();
    /** Which light client endpoints each node lists, once asked; undefined when its socket ended first. */
    private readonly endpointsListed = new Map<
        RpcNodeProvider,
        Promise<ListedEndpoints | undefined>
    >();
    /** The nodes that answered that they serve no light client endpoints. */
    private readonly nodesWithoutEndpoints = new Set<RpcNodeProvider>();
    /** The nodes that kept failing the question of their methods on their open socket: another connected node serves instead, and they are asked again once none is left. */
    private readonly nodesFailingMethods = new Set<RpcNodeProvider>();
    /**
     * The highest block any node showed: in its new heads, its verified
     * pushes, the logs it delivered, and the receipts, blocks, logs and block numbers it answered.
     * No read is answered at an earlier block.
     */
    private highestSeenBlock?: number;
    /** Stop watching each node's sockets. */
    private readonly unwatchNodes: (() => void)[] = [];

    constructor(
        nodes: readonly RpcNodeProvider[],
        logger: Logger,
        chain: LightClientChain,
        {
            comparesReads = false,
            dedicatedThread = true,
            owner,
            customPrecompiles = [],
            rootStartMaxMs = ROOT_START_MAX_MS
        }: {
            comparesReads?: boolean;
            /** Whether the light client root runs in a worker of its own. */
            dedicatedThread?: boolean;
            owner?: AInternalRpcRoot;
            /** The application's precompiles, which the light client's EVM runs. */
            customPrecompiles?: EvmCustomPrecompileManifest[];
            /** How long the root may take to start before it is hung, for tests. */
            rootStartMaxMs?: number;
        }
    ) {
        super(nodes, logger);
        this.chain = chain;
        this.comparesReads = comparesReads;
        this.owner = owner;
        this.dedicatedThread = dedicatedThread;
        this.customPrecompiles = customPrecompiles;
        this.rootStartMaxMs = rootStartMaxMs;
        nodes.forEach((node, index) => this.nodeIds.set(node, `node-${index}`));
        for (const node of nodes)
            this.unwatchNodes.push(
                node.watchSockets((_, reopened) => {
                    if (reopened) {
                        // it may be another node behind the same URL
                        this.endpointsListed.delete(node);
                        this.nodesWithoutEndpoints.delete(node);
                        this.nodesFailingMethods.delete(node);
                    }
                    this.servingNodeChanged();
                }),
                node.watchConnectionLoss(() => this.servingNodeChanged())
            );
        this.subscriptions = new LightClientSubscriptions(nodes, this.logger, {
            subscribed: (key, contract, node) =>
                this.subscribedToLightClient(key, contract, node),
            unsubscribed: (key) => this.unsubscribedFromLightClient(key),
            pushed: (key, message, receivedAt) =>
                this.pushedToLightClient(key, message, receivedAt),
            resubscribed: () => this.pushedStateCounters.resubscriptions++,
            servesWatch: (node) => this.servesWatch(node)
        });
    }

    // Overrides MultiRpcProvider.followChannel: the nodes push the channel's
    // partition of the contract's state from now on.
    override followChannel(contract: string, channelId: ChannelId): void {
        this.subscriptions.follow(
            contract.toLowerCase(),
            indexedTopic(channelId)
        );
        this.startInBackground();
    }

    // Overrides MultiRpcProvider.followContract: the nodes keep the contract's
    // subscription from now on, and with it `slots` of the contract, the keys
    // its reads had proven and the whole storage of `wholeContracts`.
    override followContract(
        contract: string,
        wholeContracts: readonly string[] = [],
        slots: readonly string[] = []
    ): void {
        this.subscriptions.followContract(
            contract.toLowerCase(),
            wholeContracts.map((address) => address.toLowerCase()),
            slots.map((slot) => this.chain.storageKey(contract, slot))
        );
        this.startInBackground();
    }

    // Overrides MultiRpcProvider.unfollowChannel: ends what followChannel began.
    override unfollowChannel(contract: string, channelId: ChannelId): void {
        this.subscriptions.unfollow(
            contract.toLowerCase(),
            indexedTopic(channelId)
        );
    }

    // Overrides MultiRpcProvider.setAgreementTime: a light client root that
    // does not answer a ping in this time is hung.
    override setAgreementTime(agreementTimeMs: number): void {
        this.agreementTimeMs = agreementTimeMs;
    }

    // Overrides MultiRpcProvider.untilSyncedTo: waits as a read does, until
    // the light client verified the serving node's push of the block or a
    // later one.
    override async untilSyncedTo(blockNumber: number): Promise<void> {
        this.raiseSeenBlock(blockNumber);
        try {
            const started = await this.useLightClient();
            this.tellServing();
            await started?.reads.getLatestHeader();
        } catch (error) {
            // a node that pushes nothing answers the later reads itself; any other
            // error ends this provider, and nothing is handed on any more
            if (!(error instanceof NotLocalError)) {
                this.fail(error);
                return await new Promise<never>(() => undefined);
            }
        }
        if (this.failure) await new Promise<never>(() => undefined);
    }

    // Overrides MultiRpcProvider.stopReconnecting: with no node left, the
    // reads that wait for a push end too. The counts are logged here for a
    // provider the Clock keeps, as its runtime's logger ends; one that closes
    // logs them when destroyed, after its last reads.
    override stopReconnecting(): void {
        super.stopReconnecting();
        this.tellServing();
        if (!this.isClosing) this.logCounts();
    }

    // Overrides MultiRpcProvider.destroy: also ends the subscriptions, and
    // logs the counts when they were not logged yet.
    override destroy(): void {
        this.logCounts();
        this.subscriptions.close();
        for (const unwatch of this.unwatchNodes.splice(0)) unwatch();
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

    // Overrides AbstractProvider._wrapBlock: a block the light client answers
    // has no transactions, and says so instead of showing none.
    override _wrapBlock(value: BlockParams, network: Network): Block {
        if ((value as Partial<BlockParams>).transactions)
            return super._wrapBlock(value, network);
        const header = super._wrapBlock(
            { ...value, transactions: [] },
            network
        );
        return new HeaderBlock(header, this);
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

    // Overrides MultiRpcProvider.sawNodeHead: later reads see the head too.
    protected override sawNodeHead(
        node: RpcNodeProvider,
        blockNumber: number
    ): void {
        super.sawNodeHead(node, blockNumber);
        this.raiseSeenBlock(blockNumber);
    }

    // Overrides MultiRpcProvider.servingNode: a node that keeps failing the
    // question of its methods is passed over while another one is connected.
    protected override servingNode(): RpcNodeProvider | undefined {
        return this.connectedUnfailedNode() ?? super.servingNode();
    }

    // Overrides MultiRpcProvider.answer: reads and gas estimates the light
    // client can answer are answered from proven state, everything else goes to
    // the nodes.
    protected override async answer(
        request: JsonRpcPayload
    ): Promise<JsonRpcResult | JsonRpcError> {
        const read = parseLocalRead(request);
        const isEstimate = request.method === "eth_estimateGas";
        if (!read && !isEstimate) return await this.answerFromNodes(request);
        try {
            const answer = read
                ? ((await this.answerLocally(request, read)) ??
                  (await this.answerFromNodes(
                      request,
                      this.blockFloorForNodes()
                  )))
                : await this.answerEstimate(request);
            if (!this.failure) return answer;
        } catch (error) {
            if (!this.failure) throw error;
        }
        // the light client failed, maybe while a node was asked
        throw this.failure;
    }

    /**
     * The answer to `request` of a node that has reached `lowestBlock`, when
     * given; later reads see the blocks it shows.
     */
    private async answerFromNodes(
        request: JsonRpcPayload,
        lowestBlock?: BlockNumber
    ): Promise<JsonRpcResult> {
        const { answer } = await this.forward(request, lowestBlock);
        this.noteSeenBlocks(request, answer.result);
        return answer;
    }

    /**
     * Answers the `eth_estimateGas` `request` with the light client's
     * simulation at the chain's prices when it ran to its end; the nodes answer
     * one that reverted or that it cannot run. With the reads compared the nodes are
     * asked meanwhile, and their answer is kept next to the simulation's;
     * their failure fails the estimate only when the simulation gave none.
     */
    private async answerEstimate(
        request: JsonRpcPayload
    ): Promise<JsonRpcResult | JsonRpcError> {
        const forwarding = this.comparesReads
            ? this.forwardBeside(request, this.blockFloorForNodes()).then(
                  (forwarded) => ({ forwarded }),
                  (error: unknown) => ({ error })
              )
            : undefined;
        const simulated = await this.simulateEstimate(request);
        const settled = this.localEstimateAnswer(simulated);
        const local = "answer" in settled && settled.answer;
        if (!local) {
            if (simulated.counted === "unsupported")
                this.lightClientCounters.unsupported++;
            else if ("reason" in settled) this.countLeftToNodes(settled.reason);
        } else if (simulated.source === "pushedState")
            this.lightClientCounters.fromPushedState++;
        else if (simulated.source === "nodeProof")
            this.lightClientCounters.withFallbackRead++;
        const outcome = forwarding && (await forwarding);
        if (outcome) this.recordEstimate(request, outcome, simulated);
        if (local) return { id: request.id, ...local };
        if (outcome) {
            if ("error" in outcome)
                throw this.asFailureOf(request, outcome.error);
            return outcome.forwarded.answer;
        }
        return await this.answerFromNodes(request, this.blockFloorForNodes());
    }

    /**
     * The lowest block a node may answer a read of the latest state at that
     * the light client left to it. None while the serving node lists no light
     * client endpoints: a read then goes to it as through plain chain access.
     */
    private blockFloorForNodes(): BlockNumber | undefined {
        const node = this.servingNode();
        return node && this.nodesWithoutEndpoints.has(node)
            ? undefined
            : this.highestSeenBlock;
    }

    /** Logs the counts, once: every runtime's reach the log pipeline. */
    private logCounts(): void {
        if (this.areCountsLogged) return;
        this.areCountsLogged = true;
        this.logger.info("Light client counts", {
            ...this.lightClientCounters,
            leftToNodesFor: this.leftToNodesFor,
            ...this.pushedStateCounters,
            ...(this.comparesReads && {
                comparedReads: this.readComparisons,
                comparedGas: this.gasComparisons
            })
        });
    }

    private countLeftToNodes(reason: LeftToNodeReason): void {
        this.lightClientCounters.leftToNodes++;
        this.leftToNodesFor[reason] = (this.leftToNodesFor[reason] ?? 0) + 1;
    }

    /** What the light client answers for an estimate it simulated, or why the nodes must. */
    private localEstimateAnswer({
        local,
        reason
    }: SimulatedEstimate):
        | { answer: LocalAnswer }
        | { reason: LeftToNodeReason } {
        // a revert is no answer: the nodes estimate on their pending block, the simulation at the head's timestamp
        if (local?.kind !== "estimate")
            return { reason: reason ?? "estimateNotRunToItsEnd" };
        return { answer: { result: toQuantity(local.gas) } };
    }

    /**
     * The light client's simulation of the `eth_estimateGas` `request`: how
     * it ended, the number of the block it ran at, and where its state came
     * from.
     */
    private async simulateEstimate(
        request: JsonRpcPayload
    ): Promise<SimulatedEstimate> {
        try {
            const started = await this.useLightClient();
            if (!started) return { counted: "unsupported" };
            const parsed = parseEstimate(paramsOf(request));
            if (!parsed)
                throw new NotLocalError(
                    "unknownField",
                    "The request is not a call the light client simulates"
                );
            this.tellServing();
            const { value, block, source } = await started.reads.estimateGas(
                parsed.estimate,
                parsed.blockNumber
            );
            return {
                local: value,
                block: block.number,
                source,
                counted: "compared"
            };
        } catch (error) {
            if (!(error instanceof NotLocalError))
                throw this.fail(error, request);
            this.logMissingSlots(request, error);
            return {
                local: { kind: "notLocal", message: error.message },
                counted: "notLocal",
                reason: error.reason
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

    /** Later reads see the blocks a node's `result` for `request` shows. */
    private noteSeenBlocks(request: JsonRpcPayload, result: unknown): void {
        for (const blockNumber of seenBlockNumbers(request, result))
            if (typeof blockNumber === "string" && isHexString(blockNumber))
                this.raiseSeenBlock(Number(blockNumber));
    }

    private raiseSeenBlock(blockNumber: number): void {
        if (blockNumber <= (this.highestSeenBlock ?? -1)) return;
        this.highestSeenBlock = blockNumber;
        this.tellServing();
    }

    /** The light client's answer to `request`, or undefined when the nodes answer it. */
    private async answerLocally(
        request: JsonRpcPayload,
        read: LocalRead
    ): Promise<JsonRpcResult | JsonRpcError | undefined> {
        try {
            const started = await this.useLightClient();
            if (!started) {
                this.lightClientCounters.unsupported++;
                return undefined;
            }
            // a read sees the serving node and floor this provider holds as it sends the read
            this.tellServing();
            const { value: answer, block, source } = await read(started.reads);
            if (source === "pushedState")
                this.lightClientCounters.fromPushedState++;
            else this.lightClientCounters.withFallbackRead++;
            const node = this.comparesReads && this.servingNode();
            if (node) await this.compareWithNode(node, request, answer, block);
            return { id: request.id, ...answer };
        } catch (error) {
            if (!(error instanceof NotLocalError))
                throw this.fail(error, request);
            this.logMissingSlots(request, error);
            this.countLeftToNodes(error.reason);
            return undefined;
        }
    }

    /** Logs the call `request` the nodes run because no push holds storage slots it needs. */
    private logMissingSlots(
        request: JsonRpcPayload,
        { reason, message }: NotLocalError
    ): void {
        if (reason !== "missingSlots") return;
        this.logger.warn(
            "Light client lacks storage slots; an RPC node runs the call",
            { ...LoggerUtils.getChainReadMetadata(request), missing: message }
        );
    }

    /**
     * What a caller gets for `error`, which ended the read `request` or the
     * light client: a `ChainReadFailedError`, logged and reported fatal once,
     * since every later read fails with it too. `error` itself while the
     * provider or its runtime ends.
     */
    private fail(error: unknown, request?: JsonRpcPayload): unknown {
        if (this.failure) return this.failure;
        if (this.isEnding(error)) return error;
        this.logger.error("Light client failed", {
            ...(request && LoggerUtils.getChainReadMetadata(request)),
            error
        });
        this.failure = reportFatal(
            error instanceof ChainReadFailedError
                ? error
                : new ChainReadFailedError(error)
        );
        return this.failure;
    }

    /** Whether `error` came as the provider closed or the runtime disposed the light client. */
    private isEnding(error: unknown): boolean {
        return (
            this.isClosed ||
            isRootDisposedError(error) ||
            this.isLightClientDisposed
        );
    }

    /** Whether the runtime disposed the light client; the Clock may keep the provider after that. */
    private get isLightClientDisposed(): boolean {
        return (
            this.owner?.isDisposing === true ||
            this.startedLightClient?.root.isDisposing === true
        );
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
        const compared = atBlock(request, block.ethereumBlockHash);
        if (!compared) return;
        const { method, params } = compared;
        let nodeAnswer: ComparedAnswer | undefined;
        let failure: unknown;
        try {
            const sent = await node.trySendOnCurrentSocket(method, params);
            // a node without the proving block answers a block read null
            const isBlockMissing =
                method === "eth_getBlockByHash" && sent?.result === null;
            if (sent && !isBlockMissing) nodeAnswer = { result: sent.result };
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
     * The light client, started and following what it was told to, or
     * undefined when the nodes answer the reads themselves: the serving node
     * lists no light client endpoints, the provider is closed, or the runtime
     * disposed the light client.
     * With no node connected it waits for one.
     */
    private async useLightClient(): Promise<StartedLightClient | undefined> {
        for (;;) {
            if (this.failure) throw this.failure;
            if (this.isLightClientDisposed) return undefined;
            const node = this.servingNode();
            if (!node) {
                if (this.isClosed) return undefined;
                await this.waitForConnectedNode();
                continue;
            }
            const listed = await this.listedEndpoints(node);
            // another node may serve now, or answer behind the same URL
            const listing = this.endpointsListed.get(node);
            const isServing = () =>
                this.servingNode() === node &&
                this.endpointsListed.get(node) === listing;
            if (!listed || !isServing()) continue;
            if (!listed.hasSubscriptions) {
                this.subscriptions.serve(undefined);
                return undefined;
            }
            this.lightClient ??= this.startLightClient();
            const started = await this.lightClient;
            if (this.isLightClientDisposed) return undefined;
            if (!isServing()) continue;
            // with nothing followed, the nodes still push each block's header
            if (!this.subscriptions.isFollowing)
                this.subscriptions.followContract(ZeroAddress, [], []);
            this.subscriptions.serve(node);
            return started;
        }
    }

    /** Starts the light client if the nodes serve it; a failure is reported fatal. */
    private startInBackground(): void {
        this.useLightClient().then(
            () => this.tellServing(),
            (error: unknown) => void this.fail(error)
        );
    }

    private connectedUnfailedNode(): RpcNodeProvider | undefined {
        return this.nodes.find(
            (node) => node.isConnected && !this.nodesFailingMethods.has(node)
        );
    }

    /** The node the requests go to may be another one now, or none. */
    private servingNodeChanged(): void {
        // the last node that did not fail is gone: the others are asked again
        if (!this.connectedUnfailedNode()) this.nodesFailingMethods.clear();
        if (!this.startedLightClient) return;
        this.tellServing();
        // asks a new serving node for its endpoints
        this.startInBackground();
    }

    private async startLightClient(): Promise<StartedLightClient> {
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
                startMaxMs: this.rootStartMaxMs,
                lightClient: {
                    chain: this.chain.name,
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
                answerMaxMs: () => this.agreementTimeMs ?? this.rootStartMaxMs,
                lightClientStarted: (root: RemoteRoot<LightClientRoot>) => {
                    lightClientRoot = root;
                },
                // whether its worker died, hung or caught an error nothing handled
                lightClientFailed: (error: Error) => void this.fail(error)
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
        // a root closed before it is recorded (its worker died) is no light client either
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
        this.tellServing();
        return this.startedLightClient;
    }

    /** What the light client root asks of the nodes, answered in this thread. */
    private nodeAccess(): LightClientNodeAccess {
        return {
            requestNode: (method, params) =>
                this.requestNode(method, params).catch((error: unknown) => {
                    throw this.fail(error);
                }),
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
     * Tells the light client root the serving node and the block floor when
     * one of them changed since it was last told. Sent in order with the reads and
     * pushes that follow, so that each sees what this provider held when it
     * sent it.
     */
    private tellServing(): void {
        const started = this.startedLightClient;
        if (!started) return;
        const node = this.servingNode();
        const serving: ServingState = {
            node: node && this.nodeIds.get(node),
            areReadsLeftToNodes: node
                ? this.nodesWithoutEndpoints.has(node)
                : this.isClosed,
            blockFloor: this.highestSeenBlock
        };
        const told = this.toldServing;
        if (
            told?.node === serving.node &&
            told?.areReadsLeftToNodes === serving.areReadsLeftToNodes &&
            told?.blockFloor === serving.blockFloor
        )
            return;
        this.toldServing = serving;
        this.tellLightClient(() =>
            started.root.rpc.lightClient.servingChanged(serving).send()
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
                .subscribed(key, this.nodeIds.get(node)!)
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
     * False when it is out of order: the subscription is opened again. One
     * that does not prove what it carries ends the runtime.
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
            reply = await started.root.rpc.lightClient
                .pushed(key, message, receivedAt)
                .request();
        } catch (error) {
            this.fail(error);
            return true;
        }
        const subscription = this.subscribed.get(key);
        if (reply.status === "accepted") {
            // the block it already holds, pushed again, has no timing
            if (reply.timing) {
                this.pushedStateCounters.acceptedBlocks++;
                this.pushedBlockTimings.push(reply.timing);
                if (this.pushedBlockTimings.length > MAX_PUSHED_BLOCK_TIMINGS)
                    this.pushedBlockTimings.shift();
                this.raiseSeenBlock(reply.timing.number);
            }
            return true;
        }
        this.pushedStateCounters.refusedBlocks++;
        this.logger.warn(
            "RPC node pushed a block out of order; subscribing again",
            {
                contract: subscription?.contract,
                ...(subscription &&
                    LoggerUtils.getRpcNodeMetadata(subscription.node.url)),
                reason: reply.message
            }
        );
        return false;
    }

    private tellLightClient(send: () => void): void {
        try {
            send();
        } catch (error) {
            this.fail(error);
        }
    }

    /** Whether `node` lists the light client endpoints and the watch of keys. */
    private async servesWatch(node: RpcNodeProvider): Promise<boolean> {
        const listed = await this.listedEndpoints(node);
        return listed?.hasSubscriptions === true && listed.hasWatch;
    }

    /**
     * Which light client endpoints `node` lists, asked once for each of its
     * sockets; undefined when its socket ended meanwhile, or when it keeps
     * failing the question and another node is asked instead. Throws the
     * failure once every connected node failed it.
     */
    private async listedEndpoints(
        node: RpcNodeProvider
    ): Promise<ListedEndpoints | undefined> {
        let listing = this.endpointsListed.get(node);
        if (!listing) {
            listing = this.askForEndpoints(node);
            this.endpointsListed.set(node, listing);
        }
        try {
            const listed = await listing;
            // its socket reopened meanwhile: it may be another node now
            return this.endpointsListed.get(node) === listing
                ? listed
                : undefined;
        } catch (error) {
            // passed over, or its socket reopened, meanwhile
            if (this.endpointsListed.get(node) !== listing) return undefined;
            this.nodesFailingMethods.add(node);
            if (!this.connectedUnfailedNode()) throw error;
            this.endpointsListed.delete(node);
            return undefined;
        }
    }

    private async askForEndpoints(
        node: RpcNodeProvider
    ): Promise<ListedEndpoints | undefined> {
        const sent = await this.askForMethods(node);
        if (!sent) {
            this.endpointsListed.delete(node);
            return undefined;
        }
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
        if (!hasEndpoints) {
            this.nodesWithoutEndpoints.add(node);
            this.logger.info(
                "RPC node doesn't support LC endpoints; it answers the chain reads itself",
                LoggerUtils.getRpcNodeMetadata(node.url)
            );
        }
        return {
            hasSubscriptions: hasEndpoints,
            hasWatch: methods.includes(LIGHT_CLIENT_METHODS.watch)
        };
    }

    /**
     * `node`'s answer to `rpc_methods`: without a result from a node without
     * the Substrate RPC, undefined when its socket ended first. An error is
     * asked again after a block time, as {@link forward} does; the one of the
     * last pass is thrown.
     */
    private async askForMethods(
        node: RpcNodeProvider
    ): Promise<{ result?: unknown } | undefined> {
        for (let pass = 1; ; pass++) {
            try {
                return await node.trySendOnCurrentSocket("rpc_methods", []);
            } catch (error) {
                if (isMethodNotServed(error)) return {};
                if (pass === CHAIN_READ_PASSES) throw error;
                this.logger.warn("RPC node failed a request", {
                    method: "rpc_methods",
                    error,
                    ...LoggerUtils.getRpcNodeMetadata(node.url)
                });
                await sleep(Clock.getBlockSpanMs(1));
            }
        }
    }
}
