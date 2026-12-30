// @spec-test-coverage-ignore: host-side validation probes
import { recordValidationBoundary } from "./RecordingValidationStrategy";
import ValidationProbeRpcMethods from "./ValidationProbeRpcMethods";
import type { HarnessControlRpcShape } from "../../HarnessControlRpc";
import Clock from "@/Clock";
import MultiRpcProvider from "@/evm/p2pRuntime/rpcNodes/MultiRpcProvider";
import RpcNodeProvider from "@/evm/p2pRuntime/rpcNodes/RpcNodeProvider";
import { Block, StateSnapshot } from "@/models";
import type P2PManager from "@/P2PManager";
import ANetworkRpcService from "@/rpc/network/ANetworkRpcService";
import type AValidationStrategy from "@/stateManager/validationStrategy/AValidationStrategy";
import DisputeValidationStrategy from "@/stateManager/validationStrategy/DisputeValidationStrategy";
import type {
    HeldPoint,
    StateProofModule
} from "@/stateProof/StateProofModule";
import { BlockOrigin, getSourcePeers } from "@/storage/QueueStorage";
import type NetworkTransport from "@/transport/NetworkTransport";
import { BlockValidationResult, Status } from "@/types";
import { type BlockRun, getRunPredecessor } from "@/types/blockRun";
import type {
    Address,
    ChannelId,
    ForkId,
    Hash,
    Timestamp
} from "@/types/types";
import { Codec, Mutex, sleep, Type } from "@/utils";
import { channelKey } from "@/utils/channelKey";
import { errorMessage } from "@/utils/errorMessage";
import { getParticipantsUnion } from "@/utils/participantUtils";
import * as factory from "@test/factory";
import type { DisputeStruct } from "@typechain-types/contracts/V1/types/DisputeTypes";
import type { FraudProofStruct } from "@typechain-types/contracts/V1/types/ProofTypes";
import { ethers, id, Log, type WebSocketProvider } from "ethers";

/** The bound of the wait for logs a catch-up scheduled; the drain is local. */
const CATCH_UP_DRAIN_TIMEOUT_MS = 30_000;

export type ConcurrentCalldataRecoveryProbe = {
    queryCount: number;
    firstFound: boolean;
    secondFound: boolean;
    retryFound: boolean;
};

export type LogReadBeforeSyncProbe = {
    /** The blocks the read waited to be synced to, in order. */
    waitedFor: number[];
    /** The log queries it had made while the first wait was held. */
    queriesAtRelease: number;
    /** The log queries it made in all. */
    queries: number;
};

export type ReductionChallengeProbe = {
    /** Recorded challenge sends - a real one would derail the session. */
    challengeCalls: number;
    /** The verdict: true = do not challenge. Null when the call threw. */
    isValid: boolean | null;
    threw: string | null;
};

export type InboundRunRecoveryProbe = {
    /** Provider getLogs calls the recovery made (0 when storage sufficed). */
    queryCount: number;
    /** Each attempt's `fromBlock`, in attempt order. */
    queriedFromBlocks: (number | null)[];
    /** The event-sync watermark when the call started. */
    cursorAtCall: number | null;
    /** The `toBlock` every attempt queried up to. */
    toBlock: number | null;
    /** InboundMessagesProcessed logs the recovery dispatched. */
    scheduledLogCount: number;
    /** Blocks returned, or null when the gap survived recovery. */
    blockCount: number | null;
    /** Whether the peer held the requested head before the call. */
    heldBefore: boolean;
    heldAfter: boolean;
    /** Set only if the recovery threw - its contract says it never does. */
    threw: string | null;
};

/**
 * How the newest InboundMessagesProcessed log is delivered again: the same
 * log (a second node's stream), the log re-mined in another block after a
 * reorg, or that re-mined log removed by a further reorg.
 */
export type InboundLogRedelivery =
    | "duplicate"
    | "reorged"
    | "removed"
    // the re-mined log, streamed once its block is the completed watermark
    | "reorgedAtWatermark";

/** One log delivered again through the scheduler, and what it caused. */
export type StreamedLogDeliveryProbe = {
    handlerCalls: number;
    logBlockNumber: number;
    /** The completed-block watermark when the log was delivered. */
    watermark: number | null;
};

/**
 * The channel listener after an older select or a clear and a newer select
 * raced over one removal of the live subscriptions.
 */
export type ChannelSelectionRaceProbe = {
    newerChannelKey: string;
    /** The listener's selected key once both calls settled; null when none. */
    listenerChannelKey: string | null;
    eventSyncChannelKey: string;
    /** Per-node subscription counts, as getChannelSubscriptionCounts. */
    originalCounts: (number | null)[];
    olderCounts: (number | null)[];
    newerCounts: (number | null)[];
};

export type BlockCalldataRecoveryProbe = {
    /** Whether the recovery ended with the calldata in local storage. */
    recoveredCalldata: boolean;
    /** Whether the recovery dispatched a calldata log for validation. */
    validationScheduled: boolean;
    /** Provider getLogs calls the recovery made. */
    queryCount: number;
    /** Set only if the recovery threw - its contract says it never does. */
    threw: string | null;
};

export type DisputeStrategyResultMatrix = Record<string, string>;

export type MissingParticipantSnapshotsProbe = {
    earlyAuthorResult: string;
    signatureUnionResult: string;
    proofStored: boolean;
};

export type IsDisputedForkProbe = {
    disputed: boolean;
    onChainQueries: number;
};

export type BlockProbeOptions = {
    strategy?: "active" | "dispute" | "spectating" | "calldata";
    encodedDispute?: string;
    /** Supplier of this copy, recorded in the per-source contribution map. */
    senderAddress?: Address;
};

export type BlockValidationProbeOptions = BlockProbeOptions & {
    /**
     * Drive this one deviation hook instead of validateBlockConfirmation -
     * for branches the pipeline can't reach: an unknown-fork entry is never
     * handed to `validateBlockConfirmation` because
     * `BlockQueueManager.scheduleQueueExecution` and `tryExecuteFromQueue`
     * both return early on a non-current fork, so the missing-genesis branch
     * is only reachable by calling the hook.
     */
    hook?:
        | "blockAuthorIsNotParticipant"
        | "wrongGenesisDetected"
        | "invalidStateTransitionDetected"
        | "objectiveInvalidTimestampDetected"
        | "forgedInboundMessageBlockDetected"
        | "blockForkIsDisputed";
    /**
     * "validate" (default) runs validateBlockConfirmation only; "full" runs
     * the whole onBlockConfirmation pipeline (assembly, hash compare, VM
     * restore) under the same record-only side-effect wrappers.
     */
    pipeline?: "validate" | "full";
};

export type BlockValidationProbe = {
    result: number;
    resultName: string;
    /** Which strategy implementation ran (live, spectating, dispute, ...). */
    strategyName: string;
    disputedForkIds: string[];
    disconnectedAddresses: string[];
    firedHooks: string[];
    restoreQueuedEntryCalled: boolean;
    abortCalled: boolean;
    signerAddress: string;
    fraudProofType: string | null;
    /** Source attribution the entry carried into validation. */
    sourcePeers: string[];
    /** How many times validation asked EventSyncService to recover calldata. */
    calldataRecoveryQueries: number;
    subjectiveWarningCount: number;
};

export type BlockIngestProbe = BlockValidationProbe & {
    /** onBlockConfirmation's return value; null when it threw. */
    keepConnection: boolean | null;
    /** The error onBlockConfirmation threw; null when it returned. */
    threw: string | null;
};

export type DisputeStructIngestProbe = {
    /** onBlockConfirmationStruct's return value; null when it threw. */
    accepted: boolean | null;
    /** The error onBlockConfirmationStruct threw; null when it returned. */
    threw: string | null;
};

/**
 * One in-flight runBlockValidation/runBlockIngest call: the decoded block and
 * its pipeline run, the chosen strategy (`instrumentedStrategy` is the same strategy
 * wrapped to log fired deviation hooks into `recorded`), the side effects the
 * record-only stubs captured, and `restore()` to put the patched live methods
 * back.
 */
type RecordedValidationRun = {
    block: Block;
    blockRun: BlockRun;
    strategy: AValidationStrategy;
    instrumentedStrategy: AValidationStrategy;
    recorded: {
        disputedForkIds: string[];
        disconnectedAddresses: string[];
        firedHooks: string[];
        restoreQueuedEntryCalled: boolean;
        abortCalled: boolean;
        calldataRecoveryQueries: number;
        subjectiveWarningCount: number;
        lastHookResult: BlockValidationResult | undefined;
        // fraud proofs this run stored, deduplicated re-stores included
        storedFraudProofs: FraudProofStruct[];
    };
    restore: () => void;
};
export class ValidationProbeService extends ANetworkRpcService<
    ValidationProbeRpcMethods,
    P2PManager<HarnessControlRpcShape>
> {
    /**
     * Serializes runBlockValidation/runBlockIngest's record-only
     * patch/restore region. The
     * patch replaces shared live methods (dispute, disconnect, restore), so two
     * overlapping probes would restore each other's replacements.
     */
    private readonly blockValidationProbeMutex = new Mutex();
    /** Releases of the watermark holds taken through holdEventWatermark; the index is the hold's id. */
    private readonly watermarkReleases: (() => void)[] = [];

    constructor(p2pManager: P2PManager<HarnessControlRpcShape>) {
        super(
            p2pManager.rpcRouter,
            p2pManager.stateManager.logger.child({
                component: "HarnessValidationProbeService"
            })
        );
    }
    get sm() {
        return this.p2pManager.stateManager;
    }

    /**
     * Single owner of dispute-strategy construction for the stub probes, so
     * constructor inputs can't drift between them. The probes replay a block
     * as the last milestone's block at index 0 from the chain's anchor (a
     * replay that establishes faults).
     */
    public createDisputeValidationStrategy(
        dispute: DisputeStruct
    ): DisputeValidationStrategy {
        return new DisputeValidationStrategy(
            this.sm,
            this.sm.disputeValidationService["disputeFraudProofService"],
            dispute,
            0,
            true
        );
    }

    /**
     * The detached proof a dispute replay runs `block` on: installed at the
     * replay predecessor, as `DisputeReplay` installs its start.
     */
    public createReplayProof(block?: Block): StateProofModule {
        const stateProof = this.sm.stateProof;
        const predecessor = this.getReplayPredecessor(block);
        const replay = stateProof.detached();
        replay.installFork({
            genesis: stateProof.getGenesis(predecessor.block.forkId)!,
            finalState: predecessor.state,
            synced: { point: predecessor.snapshot, block: predecessor.block }
        });
        return replay;
    }

    /**
     * What dispute replay judges `block` from: the retained block before it
     * (block zero below block one), that block's snapshot and its state. Without `block`, or for a block whose predecessor this
     * peer does not hold, the peer's latest stored point.
     */
    private getReplayPredecessor(block?: Block): HeldPoint {
        const stateProof = this.sm.stateProof;
        const held = block && stateProof.getPrevious(block.coordinates);
        if (held?.block && held.snapshot) {
            const state = stateProof.getFullState(
                held.snapshot.stateMachineStateHash
            );
            if (state !== undefined)
                return { block: held.block, snapshot: held.snapshot, state };
        }
        const tip = stateProof.getTip(this.sm.forkId);
        if (!tip || held?.snapshot)
            throw new Error(
                `getReplayPredecessor: no stored state to judge the block at height ${block?.height} from`
            );
        return tip;
    }

    /**
     * Run `isDisputedFork` while counting the chain contract's queries, so a
     * test can prove whether the chain decided. `markLocallyDisputed`
     * records the local marker first, as disputing the fork would.
     */
    public async probeIsDisputedFork(
        forkId: ForkId,
        markLocallyDisputed: boolean
    ): Promise<IsDisputedForkProbe> {
        if (markLocallyDisputed) {
            this.sm.storage.disputes.storeDisputedFork(forkId, true);
        }
        const chain = this.sm.stateChannelManagerContract;
        const original = chain.isForkDisputed;
        let onChainQueries = 0;
        chain.isForkDisputed = ((...args: Parameters<typeof original>) => {
            onChainQueries += 1;
            return original(...args);
        }) as typeof chain.isForkDisputed;
        try {
            const disputed = await this.sm.validationService.isDisputedFork(
                forkId,
                this.sm.channelId
            );
            return { disputed, onChainQueries };
        } finally {
            chain.isForkDisputed = original;
        }
    }

    /**
     * Store on-chain calldata for a block at a chosen timestamp - the state a
     * real `postBlockCalldata` + recovery leaves behind, without needing the
     * chain to mine at that exact second.
     */
    public stageBlockCalldata(
        encodedSignedBlock: string,
        onChainTimestamp: Timestamp
    ): void {
        this.sm.storage.blockCalldata.storeBlockCalldata({
            signedBlock: Codec.decode(encodedSignedBlock, Type.SignedBlock),
            onChainTimestamp
        });
    }

    /**
     * Broadcast a block's calldata post the way the chain-fallback path does.
     * Returns at once with its transaction hash: the caller waits for it on
     * its own provider, outside this RPC's deadline.
     */
    public async postBlockCalldataOnChain(
        encodedSignedBlock: string
    ): Promise<{ transactionHash: string }> {
        const tx = await this.sm.stateChannelManagerContract.postBlockCalldata(
            Codec.decode(encodedSignedBlock, Type.SignedBlock),
            Clock.getTimeInSeconds() + 1000
        );
        return { transactionHash: tx.hash };
    }

    /**
     * Wait until every contract event this peer scheduled has settled. Answers
     * `true`, so the caller awaits the drain.
     */
    public async drainScheduledEvents(): Promise<boolean> {
        await this.sm.eventSyncService.waitForScheduled(
            CATCH_UP_DRAIN_TIMEOUT_MS
        );
        return true;
    }

    /**
     * Deliver the channel's newest InboundMessagesProcessed log again through
     * the real scheduler. Record-only: the handler records each call instead
     * of applying a second copy to the live session.
     */
    public async probeInboundLogRedelivery(
        redelivery: InboundLogRedelivery
    ): Promise<StreamedLogDeliveryProbe> {
        const sm = this.sm;
        if (redelivery === "reorgedAtWatermark")
            await sm.eventSyncService.waitForScheduled(
                CATCH_UP_DRAIN_TIMEOUT_MS
            );
        const contract = sm.stateChannelManagerContract;
        const logs = await contract.queryFilter(
            contract.filters.InboundMessagesProcessed(sm.channelId)
        );
        const log = logs.at(-1);
        if (!log) throw new Error("Expected an InboundMessagesProcessed log");
        const delivered =
            redelivery === "duplicate"
                ? log
                : new Log(
                      {
                          transactionHash: log.transactionHash,
                          blockHash: id(`reorged:${log.blockHash}`),
                          blockNumber: log.blockNumber,
                          removed: redelivery === "removed",
                          address: log.address,
                          data: log.data,
                          topics: log.topics,
                          index: log.index,
                          transactionIndex: log.transactionIndex
                      },
                      log.provider
                  );
        const eventHandler = sm.eventHandler;
        const original = eventHandler.onInboundMessagesProcessed;
        let handlerCalls = 0;
        eventHandler.onInboundMessagesProcessed = async () => {
            handlerCalls += 1;
        };
        const watermark =
            sm.storage.eventSync.getLatestProcessedBlock(sm.channelId) ?? null;
        try {
            if (redelivery === "reorgedAtWatermark")
                await sm.eventSyncService.scheduleStreamedLog(
                    delivered,
                    sm.channelId
                );
            else await sm.eventSyncService.scheduleLog(delivered, sm.channelId);
            return {
                handlerCalls,
                logBlockNumber: log.blockNumber,
                watermark
            };
        } finally {
            eventHandler.onInboundMessagesProcessed = original;
        }
    }

    /**
     * Run the reconnect catch-up from this peer's first RPC node and wait for
     * the logs it scheduled. Answers whether the read succeeded; dispatches
     * are observed through the peer's forwarded event-handler spies.
     */
    public async runCatchUpFromFirstNode(): Promise<boolean> {
        const sm = this.sm;
        const provider = sm.stateChannelManagerContract.runner?.provider;
        if (!(provider instanceof MultiRpcProvider))
            throw new Error("Expected the runtime RPC node provider");
        const resumeFrom = await sm.eventSyncService.catchUpLogs(
            provider.nodes[0],
            sm.channelId,
            0
        );
        await sm.eventSyncService.waitForScheduled(CATCH_UP_DRAIN_TIMEOUT_MS);
        return resumeFrom === undefined;
    }

    /**
     * Hold the provider's `untilSyncedTo`, run a read of the channel's logs
     * (the reconnect catch-up, or the recovery of an inbound run nobody has)
     * and release the hold. Answers the blocks the read waited for and how
     * many log queries it had made at the release and at its end.
     */
    public async probeLogReadBeforeSync(
        read: "catchUp" | "recovery"
    ): Promise<LogReadBeforeSyncProbe> {
        const sm = this.sm;
        const provider = sm.stateChannelManagerContract.runner?.provider;
        if (!(provider instanceof MultiRpcProvider))
            throw new Error("Expected the runtime RPC node provider");
        const genesis = sm.stateProof.getGenesis(sm.forkId);
        if (!genesis) throw new Error("Expected a genesis snapshot");
        const reader = read === "catchUp" ? provider.nodes[0] : provider;
        const { getLogs } = reader;
        const { untilSyncedTo } = provider;
        const waitedFor: number[] = [];
        let queries = 0;
        let release!: () => void;
        const released = new Promise<void>((resolve) => (release = resolve));
        reader.getLogs = (filter) => {
            queries++;
            return getLogs.call(reader, filter);
        };
        try {
            const waiting = new Promise<void>((resolve) => {
                provider.untilSyncedTo = (blockNumber) => {
                    waitedFor.push(blockNumber);
                    resolve();
                    return released;
                };
            });
            const running: Promise<unknown> =
                read === "catchUp"
                    ? sm.eventSyncService.catchUpLogs(reader, sm.channelId, 0)
                    : sm.eventSyncService.loadSynchronizedInboundRun(
                          id("an inbound message block nobody has"),
                          genesis.latestInboundMessageBlockHash,
                          genesis.timestamp
                      );
            // a read that does not wait ends by itself
            await Promise.race([waiting, running]);
            // a query sent beside the wait is sent in this turn
            await sleep(0);
            const queriesAtRelease = queries;
            release();
            await running;
            return { waitedFor, queriesAtRelease, queries };
        } finally {
            release();
            reader.getLogs = getLogs;
            provider.untilSyncedTo = untilSyncedTo;
        }
    }

    /**
     * Run one reconnect catch-up for this peer's channel through a separate
     * RPC node at `nodeUrl`, from `resumeFrom` when given, up to at least
     * `targetHead` when given, and wait for the logs it scheduled. Answers
     * the block to resume from, or null once caught up.
     */
    public async runCatchUpThroughNode(
        nodeUrl: string,
        resumeFrom?: number,
        targetHead?: number
    ): Promise<number | null> {
        const sm = this.sm;
        const node = new RpcNodeProvider(nodeUrl, sm.logger);
        try {
            if (await node.firstAttempt)
                throw new Error("Expected the catch-up node to connect");
            const nextResumeFrom = await sm.eventSyncService.catchUpLogs(
                node,
                sm.channelId,
                0,
                resumeFrom,
                targetHead
            );
            await sm.eventSyncService.waitForScheduled(
                CATCH_UP_DRAIN_TIMEOUT_MS
            );
            return nextResumeFrom ?? null;
        } finally {
            node.destroy();
        }
    }

    /**
     * Hold the channel's completed-block watermark the way a reconnect
     * catch-up does, at `fromBlock` while no watermark exists, and answer
     * the hold's id for releaseEventWatermark.
     */
    public holdEventWatermark(fromBlock = 0): number {
        const sm = this.sm;
        this.watermarkReleases.push(
            sm.eventSyncService.holdWatermark(sm.channelId, fromBlock)
        );
        return this.watermarkReleases.length - 1;
    }

    /** Run the release of hold `holdId`, and answer the watermark afterwards. */
    public releaseEventWatermark(holdId: number): number | null {
        const release = this.watermarkReleases[holdId];
        if (!release) throw new Error(`No watermark hold ${holdId}`);
        release();
        return this.getEventWatermark();
    }

    /** The channel's completed-block watermark, or null before one exists. */
    public getEventWatermark(): number | null {
        return (
            this.sm.storage.eventSync.getLatestProcessedBlock(
                this.sm.channelId
            ) ?? null
        );
    }

    /**
     * Listeners of the channel's subscription filter on each RPC node's open
     * socket, in node order; null for a node with no open socket.
     */
    public async getChannelSubscriptionCounts(
        channelId: ChannelId = this.sm.channelId
    ): Promise<(number | null)[]> {
        const sm = this.sm;
        const provider = sm.stateChannelManagerContract.runner?.provider;
        if (!(provider instanceof MultiRpcProvider))
            throw new Error("Expected the runtime RPC node provider");
        const filter = sm.eventSyncService.getSubscriptionFilter(channelId);
        return Promise.all(
            provider.nodes.map((node) => {
                let socket: WebSocketProvider | undefined;
                node.watchSockets((open) => {
                    socket = open;
                })();
                return socket ? socket.listenerCount(filter) : null;
            })
        );
    }

    /** Clear the channel's event listener, as a failed open attempt does. */
    public async clearChannelListener(): Promise<boolean> {
        await this.sm.stateChannelEventListener.clearChannelId();
        return true;
    }

    /** Select the channel on the event listener again. */
    public async restoreChannelListener(): Promise<boolean> {
        await this.sm.stateChannelEventListener.setChannelId(this.sm.channelId);
        return true;
    }

    /** Select another channel on the event listener. */
    public async selectChannelListener(channelId: ChannelId): Promise<boolean> {
        await this.sm.stateChannelEventListener.setChannelId(channelId);
        return true;
    }

    /** Dispose the event listener, as the runtime's disposal does. */
    public async disposeChannelListener(): Promise<boolean> {
        await this.sm.stateChannelEventListener.dispose();
        return true;
    }

    /**
     * Start a select of a new channel, or a clear, on the listener of the
     * selected channel, then at once a select of another new channel. The
     * first call unsubscribes the live sockets, so the second finds nothing
     * left to remove and resumes first. Selects the original channel again
     * afterwards.
     */
    public async probeChannelSelectionRace(
        first: "select" | "clear"
    ): Promise<ChannelSelectionRaceProbe> {
        const sm = this.sm;
        const listener = sm.stateChannelEventListener;
        const original = sm.channelId;
        const older = ethers.hexlify(ethers.randomBytes(32));
        const newer = ethers.hexlify(ethers.randomBytes(32));
        try {
            const firstCall =
                first === "select"
                    ? listener.setChannelId(older)
                    : listener.clearChannelId();
            const newerCall = listener.setChannelId(newer);
            await Promise.all([firstCall, newerCall]);
            // private internals: the selected key and the sync service's channel
            const listenerChannelKey = (
                listener as unknown as { currentChannelKey?: string }
            ).currentChannelKey;
            const eventSyncChannelId = (
                sm.eventSyncService as unknown as { channelId: ChannelId }
            ).channelId;
            return {
                newerChannelKey: channelKey(newer),
                listenerChannelKey: listenerChannelKey ?? null,
                eventSyncChannelKey: channelKey(eventSyncChannelId),
                originalCounts: await this.getChannelSubscriptionCounts(),
                olderCounts: await this.getChannelSubscriptionCounts(older),
                newerCounts: await this.getChannelSubscriptionCounts(newer)
            };
        } finally {
            await listener.setChannelId(original);
        }
    }

    /**
     * Deliver the channel's ChannelOpened log again the way a lagging RPC
     * node's stream would, once every scheduled log has completed. Record-only:
     * the handler records a call instead of opening the channel twice.
     */
    public async probeStreamedLogBelowWatermark(): Promise<StreamedLogDeliveryProbe> {
        const sm = this.sm;
        await sm.eventSyncService.waitForScheduled(CATCH_UP_DRAIN_TIMEOUT_MS);
        const contract = sm.stateChannelManagerContract;
        const logs = await contract.queryFilter(
            contract.filters.ChannelOpened(sm.channelId)
        );
        const log = logs.at(-1);
        if (!log) throw new Error("Expected the channel's opening log");
        const watermark =
            sm.storage.eventSync.getLatestProcessedBlock(sm.channelId) ?? null;
        const eventHandler = sm.eventHandler;
        const original = eventHandler.onChannelOpened;
        let handlerCalls = 0;
        eventHandler.onChannelOpened = async () => {
            handlerCalls += 1;
        };
        try {
            await sm.eventSyncService.scheduleStreamedLog(log, sm.channelId);
            return { handlerCalls, logBlockNumber: log.blockNumber, watermark };
        } finally {
            eventHandler.onChannelOpened = original;
        }
    }

    /**
     * Run the real `loadSynchronizedInboundRun` for `upperBlockHash`, bounded
     * below by this peer's fork-genesis inbound head, recording the chain
     * queries it makes (count and each query's span) and how many logs it
     * dispatched.
     */
    public async probeInboundRunRecovery(
        upperBlockHash: Hash
    ): Promise<InboundRunRecoveryProbe> {
        const sm = this.sm;
        const genesis = sm.stateProof.getGenesis(sm.forkId);
        if (!genesis) throw new Error("Expected a genesis snapshot");
        const held = () =>
            Boolean(sm.storage.inboundMessages.getMessageBlock(upperBlockHash));
        const heldBefore = held();
        const cursorAtCall =
            sm.storage.eventSync.getLatestProcessedBlock(sm.channelId) ?? null;

        this.p2pManager.localRpc.stub.countChainLogQueries();
        // count-and-forward: the driver's dispatch count is what proves an
        // already-applied log is not re-dispatched
        const eventSyncService = sm.eventSyncService;
        const originalScheduleLog =
            eventSyncService.scheduleLog.bind(eventSyncService);
        let scheduledLogCount = 0;
        eventSyncService.scheduleLog = ((log, scheduledChannelId) => {
            const parsed = sm.stateChannelManagerContract.interface.parseLog({
                topics: log.topics,
                data: log.data
            });
            if (parsed?.name === "InboundMessagesProcessed") {
                scheduledLogCount += 1;
            }
            return originalScheduleLog(log, scheduledChannelId);
        }) as typeof eventSyncService.scheduleLog;

        try {
            const run = await sm.eventSyncService.loadSynchronizedInboundRun(
                upperBlockHash,
                genesis.latestInboundMessageBlockHash,
                genesis.timestamp
            );
            return {
                ...this.p2pManager.localRpc.stub.describeChainLogQueries(),
                cursorAtCall,
                scheduledLogCount,
                blockCount: run ? run.length : null,
                heldBefore,
                heldAfter: held(),
                threw: null
            };
        } catch (error) {
            return {
                ...this.p2pManager.localRpc.stub.describeChainLogQueries(),
                cursorAtCall,
                scheduledLogCount,
                blockCount: null,
                heldBefore,
                heldAfter: held(),
                threw: error instanceof Error ? error.message : String(error)
            };
        } finally {
            eventSyncService.scheduleLog = originalScheduleLog;
            this.p2pManager.localRpc.stub.restoreChainLogQueries();
        }
    }

    /**
     * Lose a subscribed `BlockCalldataPosted` delivery for one of this peer's
     * own blocks, then run the real calldata recovery for that block.
     */
    public async probeBlockCalldataRecovery(): Promise<BlockCalldataRecoveryProbe> {
        const sm = this.sm;
        const forkId = sm.forkId;
        const block = await this.findOwnBlockWithoutPostedCalldata(forkId);

        this.p2pManager.localRpc.stub.holdCalldataPostedEvents();
        this.p2pManager.localRpc.stub.countChainLogQueries();

        try {
            await this.postBlockCalldataOnChain(
                Codec.encode(block.signedBlock, Type.SignedBlock) as string
            );
            // premise - the subscribed delivery really was lost
            await this.p2pManager.localRpc.stub.waitForHeldCalldataPostedEvent();
            const recovery =
                await sm.eventSyncService.tryRecoverBlockCalldataAndScheduleValidation(
                    forkId,
                    block.height,
                    block.author
                );
            return {
                recoveredCalldata: recovery.blockCalldata !== undefined,
                validationScheduled: recovery.validationScheduled,
                queryCount:
                    this.p2pManager.localRpc.stub.chainLogQueries.length,
                threw: null
            };
        } catch (error) {
            return {
                recoveredCalldata: false,
                validationScheduled: false,
                queryCount:
                    this.p2pManager.localRpc.stub.chainLogQueries.length,
                threw: error instanceof Error ? error.message : String(error)
            };
        } finally {
            this.p2pManager.localRpc.stub.restoreChainLogQueries();
            this.p2pManager.localRpc.stub.restoreCalldataPostedEvents();
        }
    }

    /**
     * The newest block this peer authored whose on-chain calldata slot is
     * still free - only its author may post it, and only once.
     */
    private async findOwnBlockWithoutPostedCalldata(forkId: ForkId) {
        // the blocks held now, before the chain reads below
        const blocks = this.sm.stateProof.getSignedBlocks(forkId).reverse();
        if (blocks.length === 0)
            throw new Error("Expected a block on the current fork");
        for (const block of blocks) {
            if (block.author !== this.sm.signerAddress) continue;
            const commitment =
                await this.sm.stateChannelManagerContract.getBlockCallDataCommitment(
                    this.sm.channelId,
                    forkId,
                    block.height,
                    block.author
                );
            if (!commitment.found) return block;
        }
        throw new Error("Expected an own block with a free calldata slot");
    }

    /**
     * Run the real `validateDisputeReductionAndChallenge` against a claimed
     * `reducedForkId`, recording the challenge send instead of making it - a
     * real challenge transaction would derail the session.
     */
    public async probeDisputeReductionChallenge(
        reducedForkId: ForkId
    ): Promise<ReductionChallengeProbe> {
        const contract = this.sm.stateChannelManagerContract;
        const original = contract.challengeDisputeReduction;
        let challengeCalls = 0;
        contract.challengeDisputeReduction =
            this.p2pManager.localRpc.stub.asRecordingContractMethod(
                original,
                async () => {
                    challengeCalls += 1;
                    return { wait: async () => null };
                }
            );
        try {
            const isValid = await this.sm.eventHandler[
                "validateDisputeReductionAndChallenge"
            ](this.sm.forkId, reducedForkId);
            return { challengeCalls, isValid, threw: null };
        } catch (error) {
            return {
                challengeCalls,
                isValid: null,
                threw: error instanceof Error ? error.message : String(error)
            };
        } finally {
            contract.challengeDisputeReduction = original;
        }
    }

    public async probeConcurrentCalldataRecovery(): Promise<ConcurrentCalldataRecoveryProbe> {
        const contract = this.sm.stateChannelManagerContract;
        const original = contract.getBlockCallDataCommitment;
        let queryCount = 0;
        let release: (() => void) | undefined;
        const held = new Promise<void>((resolve) => {
            release = resolve;
        });
        contract.getBlockCallDataCommitment = (async (...parameters) => {
            queryCount += 1;
            await held;
            return original(...parameters);
        }) as typeof contract.getBlockCallDataCommitment;
        try {
            const first =
                this.sm.eventSyncService.tryRecoverBlockCalldataAndScheduleValidation(
                    id("recovery-fork"),
                    1,
                    this.sm.signerAddress
                );
            const second =
                this.sm.eventSyncService.tryRecoverBlockCalldataAndScheduleValidation(
                    id("recovery-fork"),
                    1,
                    this.sm.signerAddress
                );
            release?.();
            const [firstResult, secondResult] = await Promise.all([
                first,
                second
            ]);
            const retryResult =
                await this.sm.eventSyncService.tryRecoverBlockCalldataAndScheduleValidation(
                    id("recovery-fork"),
                    1,
                    this.sm.signerAddress
                );
            return {
                queryCount,
                firstFound: firstResult.blockCalldata !== undefined,
                secondFound: secondResult.blockCalldata !== undefined,
                retryFound: retryResult.blockCalldata !== undefined
            };
        } finally {
            contract.getBlockCallDataCommitment = original;
        }
    }

    public async probeDisputeStrategyResultMatrix(): Promise<DisputeStrategyResultMatrix> {
        const { dispute } = await this.p2pManager.localRpc.dispute.buildDispute(
            this.sm.forkId
        );
        const strategy = this.createDisputeValidationStrategy(dispute);
        const matrix: DisputeStrategyResultMatrix = {};
        for (const result of [
            BlockValidationResult.SUCCESS,
            BlockValidationResult.NOT_READY,
            BlockValidationResult.DISCONNECT,
            BlockValidationResult.DISPUTE,
            BlockValidationResult.BROADCAST,
            BlockValidationResult.NOT_ENOUGH_TIME,
            BlockValidationResult.DUPLICATE
        ]) {
            const name = BlockValidationResult[result];
            try {
                matrix[name] = String(
                    await strategy.interpretFinalValidationResult(result)
                );
            } catch {
                matrix[name] = "throw";
            }
        }
        return matrix;
    }

    /**
     * Commit the retained block one again as a dispute replay does, on a
     * detached proof installed at block zero: this peer's source cache and
     * proof before and after, and whether the detached proof took the block.
     */
    public probeReplayCommitCache(source: Address) {
        const sm = this.sm;
        return sm.withMutex(
            async () => {
                // block one, the first produced block (block zero is the genesis)
                const block = sm.stateProof.getBlock(sm.forkId, 1);
                const snapshot =
                    block && sm.stateProof.getSnapshot(block.stateSnapshotHash);
                const encodedState =
                    snapshot &&
                    sm.stateProof.getFullState(snapshot.stateMachineStateHash);
                if (!block || !snapshot || encodedState === undefined)
                    throw new Error("Expected historical block one");
                const before =
                    sm.membershipService.getCachedSourceEligibility(source);
                const heightBefore = sm.stateProof.getNextBlockHeight(
                    sm.forkId
                );
                const stateProof = this.createReplayProof(block);
                await sm.blockCommitService.success(
                    block,
                    {
                        stateSnapshot: snapshot,
                        stateAfterInbound: encodedState,
                        successCallback: () => {},
                        participantChanges: {
                            joined: new Set(),
                            left: new Set()
                        },
                        union: sm.stateProof.getParticipantsUnion(
                            block.coordinates,
                            block.stateSnapshotHash
                        )
                    },
                    { stateProof }
                );
                return {
                    before,
                    after: sm.membershipService.getCachedSourceEligibility(
                        source
                    ),
                    heightBefore,
                    heightAfter: sm.stateProof.getNextBlockHeight(sm.forkId),
                    historicalParticipants: snapshot.snapshotData.participants,
                    committed: stateProof.getBlock(block.hash) !== undefined
                };
            },
            { taskName: "probeReplayCommitCache" }
        );
    }

    public async commitPreparedSnapshot(
        encodedBlockConfirmation: string,
        encodedSnapshot: string,
        encodedState: string
    ) {
        const sm = this.sm;
        return sm.withMutex(
            async () => {
                const block = Block.fromBlockConfirmation(
                    Codec.decode(
                        encodedBlockConfirmation,
                        Type.BlockConfirmation
                    )
                );
                const snapshot = StateSnapshot.from(
                    Codec.decode(encodedSnapshot, Type.StateSnapshot)
                );
                const previous =
                    sm.snapshotAssemblyService.getPreviousStateSnapshotOrThrow(
                        block.coordinates
                    );
                const joined = new Set(
                    snapshot.snapshotData.participants.filter(
                        (address) =>
                            !previous.snapshotData.participants.includes(
                                address
                            )
                    )
                );
                const left = new Set(
                    previous.snapshotData.participants.filter(
                        (address) =>
                            !snapshot.snapshotData.participants.includes(
                                address
                            )
                    )
                );
                await sm.diamondStateMachine.setState(encodedState);
                let callbackCalled = false;
                await sm.blockCommitService.success(block, {
                    stateSnapshot: snapshot,
                    stateAfterInbound: encodedState,
                    successCallback: () => {
                        callbackCalled = true;
                    },
                    participantChanges: { joined, left },
                    union: getParticipantsUnion(previous, snapshot)
                });
                const stored = sm.stateProof.getBlock(block.hash)!;
                return {
                    callbackCalled,
                    status: sm.status,
                    height: stored.height,
                    hash: stored.hash,
                    snapshotHash: sm.stateProof.getSnapshot(snapshot.hash)
                        ?.hash,
                    encodedState: String(
                        await sm.diamondStateMachine.getState()
                    ),
                    signedBySelf:
                        stored.confirmationSignatures.size > 0 &&
                        [...stored.confirmationSignatures].some(
                            (signature) =>
                                stored.signatureToAddress(signature) ===
                                sm.signerAddress
                        ),
                    eligibility:
                        sm.membershipService.getCachedSourceEligibility(
                            sm.signerAddress
                        )
                };
            },
            { taskName: "commitPreparedSnapshot" }
        );
    }

    public async normalizeConfirmationCopies(
        copies: { encodedBlockConfirmation: string; source?: Address }[],
        strategyName: "live" | "spectating" | "dispute" | "calldata"
    ) {
        const sm = this.sm;
        const decoded = copies.map((copy) => ({
            block: Block.fromBlockConfirmation(
                Codec.decode(
                    copy.encodedBlockConfirmation,
                    Type.BlockConfirmation
                )
            ),
            source: copy.source
        }));
        if (!decoded.length) throw new Error("Expected a confirmation copy");
        let entry: BlockRun["entry"];
        if (decoded[0].source) {
            for (const copy of decoded) {
                if (!copy.source)
                    throw new Error("Cannot mix sourced and proof copies");
                sm.storage.queues.queueBlock(copy.block, {
                    origin: BlockOrigin.NETWORK,
                    senderAddress: copy.source
                });
            }
            entry = sm.storage.queues.removeBlock(decoded[0].block.hash)!;
        } else
            entry = sm.storage.queues.createEntry(decoded[0].block, {
                origin: BlockOrigin.PROOF
            });

        let strategy: AValidationStrategy = sm.blockValidationStrategy;
        if (strategyName === "spectating")
            strategy = sm.spectatingValidationStrategy;
        if (strategyName === "calldata")
            strategy = sm.calldataCommittedStrategy;
        if (strategyName === "dispute") {
            const { dispute } =
                await this.p2pManager.localRpc.dispute.buildDispute(sm.forkId);
            strategy = this.createDisputeValidationStrategy(dispute);
        }
        let result: string;
        try {
            result =
                BlockValidationResult[
                    await sm.withMutex(
                        () =>
                            sm.validationService.normalizeConfirmationSignatures(
                                { entry },
                                strategy
                            ),
                        { taskName: "normalizeConfirmationCopies" }
                    )
                ];
        } catch (error) {
            result = `throw: ${error instanceof Error ? error.message : String(error)}`;
        }
        return {
            result,
            signatures: [...entry.block.confirmationSignatures].map(String),
            sources: [...entry.sourcesToSignatures].map(([source, values]) => ({
                source,
                charged: values.size,
                blacklisted: sm.p2pManager.isBlacklisted(source)
            })),
            authorBlacklisted: sm.p2pManager.isBlacklisted(entry.block.author)
        };
    }

    public async probeMissingParticipantSnapshots(): Promise<MissingParticipantSnapshotsProbe> {
        const { dispute } = await this.p2pManager.localRpc.dispute.buildDispute(
            this.sm.forkId
        );
        const latestBlock = this.sm.stateProof.getTip(this.sm.forkId)?.block;
        if (!latestBlock) throw new Error("Expected a latest block");
        const block = await Block.fromBlockStruct(
            {
                ...latestBlock.blockStruct,
                stateSnapshotHash: id("missing-participant-snapshot")
            },
            this.sm.signer
        );
        const entry = this.sm.storage.queues.createEntry(block, {
            origin: BlockOrigin.PROOF
        });

        const run: BlockRun = {
            entry,
            stateProof: this.createReplayProof(block)
        };
        const { earlyAuthorResult, signatureUnionResult } =
            await this.sm.withMutex(
                async () => {
                    const strategy =
                        this.createDisputeValidationStrategy(dispute);
                    return {
                        earlyAuthorResult:
                            await strategy.blockAuthorIsNotParticipant(run),
                        signatureUnionResult:
                            await strategy.notAllSingersAreParticipants(
                                run,
                                new Set([block.originalSignature])
                            )
                    };
                },
                { taskName: "probeMissingParticipantSnapshots" }
            );
        return {
            earlyAuthorResult: BlockValidationResult[earlyAuthorResult],
            signatureUnionResult: BlockValidationResult[signatureUnionResult],
            proofStored:
                this.sm.storage.disputeFraudProofs.getDisputeFraudProofForDispute(
                    dispute
                ) !== undefined
        };
    }

    /**
     * White-box: the commit step's sign/no-sign policy
     * (`BlockCommitService.shouldSignBlock`, private) for the block of the
     * confirmation and its participants union, with the next writer of this
     * peer's live state, next to this peer's status.
     */
    public async probeShouldSignBlock(
        encodedBlockConfirmation: string,
        union: Address[]
    ): Promise<{ status: Status; signed: boolean }> {
        const block = Block.fromBlockConfirmation(
            Codec.decode(encodedBlockConfirmation, Type.BlockConfirmation)
        );
        return {
            status: this.sm.status,
            signed: this.sm.blockCommitService["shouldSignBlock"](
                block,
                union,
                await this.sm.diamondStateMachine.getNextToWrite()
            )
        };
    }

    /**
     * White-box: run `tryMergeStoredBlockConfirmation` against the entry built
     * from the confirmation, under the peer's live, spectating, calldata, or a
     * fabricated dispute strategy. Returns the merge result and the persisted
     * signature set for the block's hash.
     */
    public async runStoredBlockMerge(
        encodedBlockConfirmation: string,
        options?: {
            strategy?: "active" | "dispute" | "spectating" | "calldata";
        }
    ): Promise<{
        result: number | null;
        persistedSignatures: string[] | null;
    }> {
        const sm = this.sm;
        const blockConfirmation = Codec.decode(
            encodedBlockConfirmation,
            Type.BlockConfirmation
        );
        const block = Block.fromBlockConfirmation(blockConfirmation);
        const entry = sm.storage.queues.createEntry(block, {
            origin: BlockOrigin.PROOF
        });

        let strategy: AValidationStrategy;
        switch (options?.strategy) {
            case "dispute":
                strategy = this.createDisputeValidationStrategy(
                    factory.dispute()
                );
                break;
            case "spectating":
                strategy = sm.spectatingValidationStrategy;
                break;
            case "calldata":
                strategy = sm.calldataCommittedStrategy;
                break;
            default:
                strategy = sm.blockValidationStrategy;
        }
        const result =
            await sm.storedBlockMergeService.tryMergeStoredBlockConfirmation(
                entry,
                strategy
            );
        const persisted = sm.stateProof.getBlock(block.hash);
        return {
            result: result === undefined ? null : Number(result),
            persistedSignatures: persisted
                ? Array.from(persisted.confirmationSignatures).map(String)
                : null
        };
    }

    public async runBlockValidation(
        encodedBlockConfirmation: string,
        options?: BlockValidationProbeOptions
    ): Promise<BlockValidationProbe> {
        await this.blockValidationProbeMutex.lock({
            taskName: "stub-run-block-validation"
        });
        try {
            const run = await this.startRecordedValidation(
                encodedBlockConfirmation,
                options
            );
            try {
                const hook = options?.hook;
                const result = await this.sm.withMutex(
                    async () => {
                        if (hook === "forgedInboundMessageBlockDetected")
                            // This hook consumes an already classified message block; the observer only aborts.
                            return run.instrumentedStrategy.forgedInboundMessageBlockDetected(
                                run.block,
                                factory.messageBlock()
                            );
                        if (hook)
                            return run.instrumentedStrategy[hook](run.blockRun);
                        // the ingest pipeline positions a detached run's
                        // state machine before it validates the block
                        const predecessor = getRunPredecessor(run.blockRun);
                        if (predecessor)
                            await this.sm
                                .getStateMachine(run.blockRun)
                                .setState(predecessor.state);
                        return this.sm.validationService.validateBlockConfirmation(
                            run.blockRun,
                            run.instrumentedStrategy
                        );
                    },
                    { taskName: "stub-run-block-validation" }
                );
                return this.buildValidationProbe(run, result);
            } finally {
                run.restore();
            }
        } finally {
            this.blockValidationProbeMutex.unlock();
        }
    }

    public async detectForgedInboundMessageBlock(
        encodedBlockConfirmation: string
    ): Promise<{ encodedForgedInboundMessageBlock: string } | null> {
        const block = Block.fromBlockConfirmation(
            Codec.decode(encodedBlockConfirmation, Type.BlockConfirmation)
        );
        const forged =
            await this.sm.validationService.detectForgedInboundMessageBlock(
                block
            );
        if (!forged) return null;
        return {
            encodedForgedInboundMessageBlock: Codec.encode(
                forged,
                Type.MessageBlock
            ) as string
        };
    }

    /**
     * White-box: run the whole onBlockConfirmation pipeline (assembly, hash
     * compare, VM restore) under the same record-only side-effect wrappers as
     * `runBlockValidation`. `result` is the last deviation-hook verdict, or
     * SUCCESS when none fired.
     */
    public async runBlockIngest(
        encodedBlockConfirmation: string,
        options?: BlockProbeOptions
    ): Promise<BlockIngestProbe> {
        await this.blockValidationProbeMutex.lock({
            taskName: "stub-run-block-ingest"
        });
        try {
            const run = await this.startRecordedValidation(
                encodedBlockConfirmation,
                options
            );
            try {
                let keepConnection: boolean | null = null;
                let threw: string | null = null;
                try {
                    keepConnection =
                        await this.sm.blockIngestService.onBlockConfirmation(
                            run.blockRun,
                            { validationStrategy: run.instrumentedStrategy }
                        );
                } catch (error) {
                    threw = errorMessage(error);
                }
                const result =
                    run.recorded.lastHookResult ??
                    BlockValidationResult.SUCCESS;
                return {
                    ...this.buildValidationProbe(run, result),
                    keepConnection,
                    threw
                };
            } finally {
                run.restore();
            }
        } finally {
            this.blockValidationProbeMutex.unlock();
        }
    }

    /**
     * Replay one confirmation as the dispute audit does: the struct caller
     * `onBlockConfirmationStruct` with a real DisputeValidationStrategy for
     * `dispute` at last-milestone block index 0, on a detached proof at its replay predecessor. The strategy's side effect (a
     * stored dispute fraud proof) stays real.
     */
    public async runBlockConfirmationStructUnderDispute(
        encodedBlockConfirmation: string,
        encodedDispute: string
    ): Promise<DisputeStructIngestProbe> {
        const blockConfirmation = Codec.decode(
            encodedBlockConfirmation,
            Type.BlockConfirmation
        );
        const block = Block.tryFromBlockConfirmation(blockConfirmation);
        const strategy = this.createDisputeValidationStrategy(
            Codec.decode(encodedDispute, Type.Dispute)
        );
        const stateProof = this.createReplayProof(block ?? undefined);
        try {
            return {
                accepted:
                    await this.sm.blockIngestService.onBlockConfirmationStruct(
                        blockConfirmation,
                        { validationStrategy: strategy, stateProof }
                    ),
                threw: null
            };
        } catch (error) {
            return { accepted: null, threw: errorMessage(error) };
        }
    }

    /**
     * Decode the confirmation, build the same entry the gossip pipeline
     * builds, pick the strategy, and swap the destructive side effects
     * (dispute, disconnect, queue restore) for recorders. The caller drives
     * validation against `blockRun`/`instrumentedStrategy`, reads what happened
     * off `recorded`, and MUST call `restore()` when done.
     */
    private async startRecordedValidation(
        encodedBlockConfirmation: string,
        options: BlockProbeOptions | undefined
    ): Promise<RecordedValidationRun> {
        const sm = this.sm;
        const blockConfirmation = Codec.decode(
            encodedBlockConfirmation,
            Type.BlockConfirmation
        );
        const block = Block.fromBlockConfirmation(blockConfirmation);
        // Sourced probes spend network allowances; replay has an explicit origin.
        const entry = options?.senderAddress
            ? sm.storage.queues.createEntry(block, {
                  origin: BlockOrigin.NETWORK,
                  senderAddress: options.senderAddress
              })
            : sm.storage.queues.createEntry(block, {
                  origin: BlockOrigin.PROOF
              });
        // default: the live block strategy (PARTICIPATING). "dispute" builds a
        // real DisputeValidationStrategy - as dispute auditing does - so the
        // dispute-only branches (skip future/disputed gates, setState, the
        // isLinked !prevBlock edge) are drivable here. the dispute struct is
        // only referenced when a deviation stores fraud-proof evidence; the
        // paths driven here don't, so a placeholder dispute is faithful.
        // dispute replay runs the block on a detached proof at its predecessor
        const isDisputeReplay = options?.strategy === "dispute";
        const blockRun: BlockRun = isDisputeReplay
            ? { entry, stateProof: this.createReplayProof(block) }
            : { entry };
        const strategy = isDisputeReplay
            ? this.createDisputeValidationStrategy(
                  options.encodedDispute
                      ? Codec.decode(options.encodedDispute, Type.Dispute)
                      : factory.dispute()
              )
            : options?.strategy === "spectating"
              ? sm.spectatingValidationStrategy
              : options?.strategy === "calldata"
                ? sm.calldataCommittedStrategy
                : sm.getActiveValidationStrategy();

        const recorded: RecordedValidationRun["recorded"] = {
            disputedForkIds: [],
            disconnectedAddresses: [],
            firedHooks: [],
            restoreQueuedEntryCalled: false,
            abortCalled: false,
            calldataRecoveryQueries: 0,
            subjectiveWarningCount: 0,
            lastHookResult: undefined,
            storedFraudProofs: []
        };

        const fraudProofs = sm.storage.fraudProofs;
        const originalStoreFraudProof =
            fraudProofs.storeFraudProof.bind(fraudProofs);
        fraudProofs.storeFraudProof = (fraudProof) => {
            recorded.storedFraudProofs.push(fraudProof);
            return originalStoreFraudProof(fraudProof);
        };

        const logStore = sm.logger["logStore"];
        const originalStoreLog = logStore.store.bind(logStore);
        logStore.store = (entry) => {
            if (
                entry.level === "warn" &&
                entry.meta.some((meta) => meta?.checkType === "subjective")
            )
                recorded.subjectiveWarningCount += 1;
            originalStoreLog(entry);
        };

        // record-only: a real dispute posts on-chain against the crafted block,
        // a real disconnect cuts a live transport, a real restore re-arms a
        // queue timeout -> all would derail the session. Fraud-proof creation
        // stays real so the hook is identifiable by the persisted proof type.
        const disputeManager = sm.disputeManager;
        const originalDispute = disputeManager?.dispute.bind(disputeManager);
        if (disputeManager) {
            disputeManager.dispute = async (forkId: ForkId) => {
                recorded.disputedForkIds.push(String(forkId));
            };
        }
        const p2pManager = this.p2pManager;
        const originalDisconnect =
            p2pManager.disconnectAndBlacklistPeerByEvmAddress.bind(p2pManager);
        p2pManager.disconnectAndBlacklistPeerByEvmAddress = ((
            address: Address
        ) => {
            recorded.disconnectedAddresses.push(String(address));
        }) as typeof p2pManager.disconnectAndBlacklistPeerByEvmAddress;
        const originalRestore = sm.blockQueueManager.restoreQueuedEntry.bind(
            sm.blockQueueManager
        );
        sm.blockQueueManager.restoreQueuedEntry = (_entry) => {
            recorded.restoreQueuedEntryCalled = true;
        };
        const originalAbort = sm.abort.bind(sm);
        sm.abort = () => {
            recorded.abortCalled = true;
            return originalAbort();
        };
        // count-and-forward: recovery must stay real, the count only proves
        // validation reached the on-chain lookup
        const eventSyncService = sm.eventSyncService;
        const originalRecover =
            eventSyncService.tryRecoverBlockCalldataAndScheduleValidation.bind(
                eventSyncService
            );
        eventSyncService.tryRecoverBlockCalldataAndScheduleValidation = ((
            ...args: Parameters<typeof originalRecover>
        ) => {
            recorded.calldataRecoveryQueries += 1;
            return originalRecover(...args);
        }) as typeof eventSyncService.tryRecoverBlockCalldataAndScheduleValidation;

        // record which deviation hook the strategy fired, so a test can pin its
        // named guard
        const instrumentedStrategy = new Proxy(strategy, {
            get(target, prop) {
                const value = Reflect.get(target, prop);
                if (typeof value !== "function") return value;
                return (...args: unknown[]) =>
                    Promise.resolve(
                        (value as (...a: unknown[]) => unknown).apply(
                            target,
                            args
                        )
                    ).then((resolved) => {
                        if (
                            typeof prop === "string" &&
                            typeof resolved === "number" &&
                            BlockValidationResult[resolved] !== undefined
                        ) {
                            recorded.firedHooks.push(prop);
                            recorded.lastHookResult =
                                resolved as BlockValidationResult;
                        }
                        return resolved;
                    });
            }
        });

        return {
            block,
            blockRun,
            strategy,
            instrumentedStrategy,
            recorded,
            restore: () => {
                logStore.store = originalStoreLog;
                fraudProofs.storeFraudProof = originalStoreFraudProof;
                if (disputeManager && originalDispute) {
                    disputeManager.dispute = originalDispute;
                }
                p2pManager.disconnectAndBlacklistPeerByEvmAddress =
                    originalDisconnect;
                sm.blockQueueManager.restoreQueuedEntry = originalRestore;
                sm.abort = originalAbort;
                eventSyncService.tryRecoverBlockCalldataAndScheduleValidation =
                    originalRecover;
            }
        };
    }

    private buildValidationProbe(
        run: RecordedValidationRun,
        result: BlockValidationResult
    ): BlockValidationProbe {
        // only a proof this run stored counts, not one already held for the signer
        const fraudProof = run.recorded.storedFraudProofs
            .filter((proof) =>
                (proof.slashes as Address[]).includes(run.block.signerAddress)
            )
            .at(-1);
        return {
            result,
            resultName: BlockValidationResult[result] ?? `UNKNOWN(${result})`,
            strategyName: run.strategy.name,
            disputedForkIds: run.recorded.disputedForkIds,
            disconnectedAddresses: run.recorded.disconnectedAddresses,
            firedHooks: run.recorded.firedHooks,
            restoreQueuedEntryCalled: run.recorded.restoreQueuedEntryCalled,
            abortCalled: run.recorded.abortCalled,
            signerAddress: String(run.block.signerAddress),
            fraudProofType: fraudProof ? String(fraudProof.proofType) : null,
            sourcePeers: [...getSourcePeers(run.blockRun.entry)].map(String),
            calldataRecoveryQueries: run.recorded.calldataRecoveryQueries,
            subjectiveWarningCount: run.recorded.subjectiveWarningCount
        };
    }

    private async runAuthorGate(
        author: Address,
        stateSnapshotHash: Hash,
        coordinates?: { forkId: ForkId; height: number }
    ): Promise<string> {
        const head = this.sm.stateProof.getTip(this.sm.forkId)?.block;
        if (!head) throw new Error("Expected a latest block");

        const blockStruct = {
            ...factory.blockStructWithTransactionHeader(head.blockStruct, {
                participant: author,
                transactionCnt: coordinates?.height ?? head.height + 1,
                forkId: coordinates?.forkId ?? this.sm.forkId
            }),
            previousBlockHash: head.hash,
            stateSnapshotHash
        };
        const block = await Block.fromBlockStruct(blockStruct, this.sm.signer);

        const { strategy, result } = recordValidationBoundary(
            this.sm.blockValidationStrategy
        );
        const entry = this.sm.storage.queues.createEntry(block, {
            origin: BlockOrigin.PROOF
        });

        await this.sm.withMutex(
            () =>
                this.sm.validationService.validateBlockConfirmation(
                    { entry },
                    strategy
                ),
            { taskName: "runAuthorGate" }
        );

        // the staged blocks always target the live, open channel - stopping
        // this early means the staging broke, not that the gate decided
        if (["wrongChannel", "channelNotOpened"].includes(result.reached)) {
            throw new Error(
                `author-gate probe stopped at ${result.reached}, before the gate`
            );
        }
        return result.reached;
    }

    /** The head block's own resulting snapshot - the anchor the gate binds against. */
    private previousSnapshot(): StateSnapshot {
        const tip = this.sm.stateProof.getTip(this.sm.forkId);
        if (!tip) throw new Error("Expected a latest block");
        return tip.snapshot;
    }

    /**
     * Hold a snapshot listing `participants` at the given coordinates,
     * through the proof module (its kept reduction state: the only public
     * entry that holds a snapshot apart from a proof). It carries the tip's
     * state, so the state it keeps is a real one.
     */
    private storeSnapshotAt(
        participants: Address[],
        height: number,
        forkId: ForkId = this.sm.forkId
    ): Hash {
        const tip = this.sm.stateProof.getTip(this.sm.forkId);
        if (!tip) throw new Error("Expected a latest block");
        const snapshot = factory.stateSnapshot({
            forkId,
            blockHeight: height,
            timestamp: 0,
            snapshotData: factory.snapshotData({
                participants,
                stateMachineStateHash: ethers.keccak256(tip.state)
            })
        });
        this.sm.stateProof.keepReductionState(snapshot, tip.state);
        return snapshot.hash;
    }

    private nextHeight(): number {
        const head = this.sm.stateProof.getTip(this.sm.forkId)?.block;
        if (!head) throw new Error("Expected a latest block");
        return head.height + 1;
    }

    private randomAddress(): Address {
        return ethers.Wallet.createRandom().address as Address;
    }

    /** Coordinates with no locally-anchored previous snapshot. */
    private unanchoredCoordinates() {
        return {
            forkId: id("probeAuthorGate-unknown-fork") as ForkId,
            height: 1
        };
    }

    /** Author already listed in the previous snapshot. */
    public async probeAuthorGatePreviousSnapshotMember(): Promise<string> {
        const previous = this.previousSnapshot();
        const member = previous.snapshotData.participants[0] as Address;
        const head = this.sm.stateProof.getTip(this.sm.forkId)!.block;
        return this.runAuthorGate(member, head.stateSnapshotHash);
    }

    /** Author only in a resulting snapshot bound to the block's own coordinates. */
    public async probeAuthorGateMatchingResultingSnapshot(): Promise<string> {
        const outsider = this.randomAddress();
        const snapshotHash = this.storeSnapshotAt(
            [outsider],
            this.nextHeight()
        );
        return this.runAuthorGate(outsider, snapshotHash);
    }

    /** Author only in a resulting snapshot from a different height. */
    public async probeAuthorGateStaleHeightSnapshot(): Promise<string> {
        const outsider = this.randomAddress();
        const snapshotHash = this.storeSnapshotAt(
            [outsider],
            this.nextHeight() + 100
        );
        return this.runAuthorGate(outsider, snapshotHash);
    }

    /** Author only in a resulting snapshot from a different fork, same height. */
    public async probeAuthorGateWrongForkSnapshot(): Promise<string> {
        const outsider = this.randomAddress();
        const snapshotHash = this.storeSnapshotAt(
            [outsider],
            this.nextHeight(),
            id("probeAuthorGate-wrong-fork") as ForkId
        );
        return this.runAuthorGate(outsider, snapshotHash);
    }

    /** Resulting snapshot matches the coordinates but omits the author. */
    public async probeAuthorGateMatchingSnapshotExcludingAuthor(): Promise<string> {
        const outsider = this.randomAddress();
        const snapshotHash = this.storeSnapshotAt(
            [this.randomAddress()],
            this.nextHeight()
        );
        return this.runAuthorGate(outsider, snapshotHash);
    }

    /** Declared resulting snapshot absent from storage; author is in the previous one. */
    public async probeAuthorGateMissingSnapshotPreviousMember(): Promise<string> {
        const member = this.previousSnapshot().snapshotData
            .participants[0] as Address;
        return this.runAuthorGate(
            member,
            id("probeAuthorGate-unstored-result") as Hash
        );
    }

    /** Declared resulting snapshot absent from storage; author is an outsider. */
    public async probeAuthorGateMissingSnapshotOutsider(): Promise<string> {
        return this.runAuthorGate(
            this.randomAddress(),
            id("probeAuthorGate-unstored-result") as Hash
        );
    }

    /** No local anchor; author is a current on-chain participant. */
    public async probeAuthorGateNoAnchorCurrentParticipant(): Promise<string> {
        const member = this.previousSnapshot().snapshotData
            .participants[0] as Address;
        return this.runAuthorGate(
            member,
            ethers.ZeroHash as Hash,
            this.unanchoredCoordinates()
        );
    }

    /** No local anchor; author is a pending (not-yet-current) on-chain participant. */
    public async probeAuthorGateNoAnchorPendingParticipant(
        pendingParticipant: Address
    ): Promise<string> {
        return this.runAuthorGate(
            pendingParticipant,
            ethers.ZeroHash as Hash,
            this.unanchoredCoordinates()
        );
    }

    /** No local anchor; author is unrelated to the channel. */
    public async probeAuthorGateNoAnchorUnknownAddress(): Promise<string> {
        return this.runAuthorGate(
            this.randomAddress(),
            ethers.ZeroHash as Hash,
            this.unanchoredCoordinates()
        );
    }

    /**
     * Holds another fork through the proof module's install (its genesis and
     * proof: the module stores a fork's genesis with its proof), then asks
     * whether that non-current fork is known stale. The other fork's genesis
     * carries the active tip's snapshot data (a genesis fork id is the hash
     * of its snapshot data) and its state.
     */
    public probeKnownStaleHeldFork(): {
        isProofHeld: boolean;
        isGenesisHeld: boolean;
        isStale: boolean;
    } {
        const { stateProof, forkId: activeForkId, validationService } = this.sm;
        const tip = stateProof.getTip(activeForkId);
        if (!tip) throw new Error("Expected a latest block");
        const genesis = StateSnapshot.from({
            forkId: tip.snapshot.snapshotDataHash,
            blockHeight: 0,
            timestamp: tip.snapshot.timestamp,
            snapshotData: tip.snapshot.snapshotData
        });
        const forkId = genesis.forkID;
        stateProof.installFork({ genesis, finalState: tip.state });
        return {
            isProofHeld: stateProof.hasProof(forkId),
            isGenesisHeld: stateProof.getGenesis(forkId) !== undefined,
            isStale: validationService.isKnownStaleForkLocally(forkId)
        };
    }

    public createRPCMethods(
        transport: NetworkTransport
    ): ValidationProbeRpcMethods {
        return new ValidationProbeRpcMethods(transport, this);
    }
}
