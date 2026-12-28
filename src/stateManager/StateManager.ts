import {
    BlockCommitService,
    BlockProductionService,
    SnapshotAssemblyService
} from "./block";
import {
    CalldataPostingService,
    ParticipantTimeoutService
} from "./chainFallback";
import DisputeValidationService from "./dispute/DisputeValidationService";
import { BlockIngestService, StoredBlockMergeService } from "./ingest";
import ValidationService from "./ingest/ValidationService";
import {
    ChannelJoinService,
    LeaveChannelService,
    MembershipService
} from "./membership";
import { ReductionManager } from "./reduction";
import {
    SnapshotUpdateService,
    StateApplicationService
} from "./snapshotUpdate";
import AgreementManager from "../agreementManager/AgreementManager";
import EventSyncService from "./eventSync/EventSyncService";
import BlockQueueManager from "./ingest/BlockQueueManager";
import FraudProofService from "./utils/FraudProofService";
import AValidationStrategy from "./validationStrategy/AValidationStrategy";
import BlockValidationStrategy from "./validationStrategy/BlockValidationStrategy";
import CalldataCommittedStrategy from "./validationStrategy/CalldataCommittedStrategy";
import SpectatingValidationStrategy from "./validationStrategy/SpectatingValidationStrategy";
import ADiamondStateMachine from "@/ADiamondStateMachine";
import DisputeManager from "@/disputeManager";
import { EventHandler } from "@/eventHandlers/EventHandler";
import { createBusPublishingHooks, EventBus } from "@/events/EventBus";
import { isRevert } from "@/evm/p2pRuntime/rpcNodes/RpcNodeProvider";
import type HostNonceManager from "@/evm/signer/HostNonceManager";
import P2pEventHooks from "@/P2pEventHooks";
import P2PManager from "@/P2PManager";
import MainRpcService from "@/rpc/network/MainRpcService";
import type {
    CustomRpcConstructor,
    CustomRpcContext
} from "@/rpc/network/registry";
import StateChannelEventListener from "@/StateChannelEventListener";
import { StateProofModule } from "@/stateProof/StateProofModule";
import Storage from "@/storage";
import { Status, TimeConfig } from "@/types";
import type { BlockRun } from "@/types/blockRun";

import { isCommittedParticipantStatus } from "@/types/flags";
import { Address, ChannelId, ForkId, Hash, Timestamp } from "@/types/types";
import {
    DebugProxy,
    Mutex,
    Logger,
    DetachedPromises,
    createEthersResultProxy,
    getChecksumAddress
} from "@/utils";
import type { MutexLockOptions, MutexUnlockOptions } from "@/utils";

import { config, resolveMaxBlockBytes } from "@/utils/config";
import { errorMessage } from "@/utils/errorMessage";
import {
    isRefusedSubmission,
    tryDecodeCustomError
} from "@/utils/evmErrorHandler";
import { LoggerUtils } from "@/utils/LoggerUtils";
import P2pEventHooksUtils from "@/utils/P2pEventHooksUtils";
import { reportFatal } from "@/utils/reportFatal";
import { TimeoutManager } from "@/utils/TimeoutManager";
import { StateChannelManagerInterface } from "@typechain-types";
import { MessageBlockStruct } from "@typechain-types/contracts/V1/types/DataTypes";
import { ZeroHash } from "ethers";

const NULL = ZeroHash;
/** The whole of a percentage. */
const PERCENT = 100;

class StateManager<
    TCustomRpc extends MainRpcService = MainRpcService,
    TCustomRpcOptions = undefined
> {
    diamondStateMachine: ADiamondStateMachine;
    p2pEventHooks: P2pEventHooks;
    /**
     * The peer's real-chain signer: the owner of its nonce, and the one point
     * that sees every transaction the runtime sends. The concrete type is a
     * rule, not an accident — the runtime constructs a `StateManager` with
     * exactly one signer type, and holders reach the nonce owner and its gas
     * usage through this field.
     */
    signer: HostNonceManager;
    signerAddress: Address;
    agreementManager: AgreementManager;
    stateChannelEventListener: StateChannelEventListener;
    disputeManager: DisputeManager;
    stateChannelManagerContract: StateChannelManagerInterface;
    p2pManager: P2PManager<TCustomRpc>;
    timeConfig: TimeConfig;
    private _channelId: ChannelId = NULL;
    mutex: Mutex;
    self = config.DEBUG_STATE_MANAGER ? DebugProxy.createProxy(this) : this;
    isDisposed: boolean = false;
    validationService: ValidationService;
    disputeValidationService: DisputeValidationService;
    storage: Storage;
    fraudProofService: FraudProofService;
    private latestForkId: ForkId = NULL;
    blockValidationStrategy: BlockValidationStrategy;
    spectatingValidationStrategy: SpectatingValidationStrategy;
    calldataCommittedStrategy: CalldataCommittedStrategy;
    eventHandler: EventHandler;
    private _status: Status = Status.NOT_OPENED;
    timeoutManager: TimeoutManager;
    logger: Logger;
    readonly eventSyncService: EventSyncService;
    blockQueueManager: BlockQueueManager;
    readonly reductionManager: ReductionManager;
    readonly snapshotUpdateService: SnapshotUpdateService;
    /** Realm subscription surface: p2p hooks, contract events, handler events. */
    readonly events: EventBus = new EventBus((kind, eventName, error) =>
        this.logger?.error("Event bus listener failed", {
            kind,
            eventName,
            error: errorMessage(error)
        })
    );
    private appP2pEventHooks: P2pEventHooks;
    readonly stateApplicationService: StateApplicationService;
    readonly snapshotAssemblyService: SnapshotAssemblyService;
    readonly blockCommitService: BlockCommitService;
    readonly blockProductionService: BlockProductionService;
    readonly blockIngestService: BlockIngestService;
    readonly storedBlockMergeService: StoredBlockMergeService;
    readonly participantTimeoutService: ParticipantTimeoutService;
    readonly calldataPostingService: CalldataPostingService;
    readonly membershipService: MembershipService;
    readonly channelJoinService: ChannelJoinService;
    readonly leaveChannelService: LeaveChannelService;
    /** The owner of each fork's state proof, kept in its own proof store. */
    readonly stateProof: StateProofModule;
    /** An abort's flush of every reachable realm's logs, which disposal waits for. */
    private _abortFlush?: Promise<void>;
    /** The abort flush's deadline; the disposal's last flush ends at it too. */
    private _abortFlushDeadlineMs?: number;

    constructor(
        signer: HostNonceManager,
        signerAddress: Address,
        stateChannelManagerContract: StateChannelManagerInterface,
        diamondStateMachine: ADiamondStateMachine,
        /** a separate deployment the dry run of a sync's tail runs on */
        private readonly dryRunStateMachine: ADiamondStateMachine,
        timeConfig: TimeConfig,
        /** the chain's bound on a milestone's blocks (`getMaxMilestoneBlocks`) */
        maxMilestoneBlocks: number,
        /** the chain's cap on an encoded dispute (`getMaxEncodedDisputeBytes`) */
        maxEncodedDisputeBytes: number,
        p2pEventHooks: P2pEventHooks,
        storage: Storage,
        logger: Logger,
        private readonly disposeRuntime: () => Promise<void>,
        localContext: CustomRpcContext,
        customRpc?: CustomRpcConstructor<TCustomRpc, TCustomRpcOptions>,
        customRpcOptions?: TCustomRpcOptions
    ) {
        this.signer = signer;
        this.signerAddress = signerAddress;
        this.diamondStateMachine = diamondStateMachine;
        // Stable publishing proxy: every hook call anywhere in the runtime
        // publishes on `events` first, then forwards to the current app hooks.
        // Components capture this one object; setP2pEventHooks swaps only the
        // app target behind it.
        this.appP2pEventHooks = p2pEventHooks;
        this.p2pEventHooks = createBusPublishingHooks(
            this.events,
            () => this.appP2pEventHooks
        );
        this.timeConfig = timeConfig;
        this.stateChannelManagerContract = createEthersResultProxy(
            stateChannelManagerContract
        ) as StateChannelManagerInterface;
        this.storage = storage;

        this.logger = logger.child({ component: "StateManager" });
        this.mutex = new Mutex(
            this.logger.child({ component: "StateManager:Mutex" })
        );
        this.stateProof = new StateProofModule(
            storage,
            {
                snapshotPostProofBytes: config.SNAPSHOT_POST_PROOF_BYTES,
                syncProofBytes:
                    (config.SNAPSHOT_POST_PROOF_BYTES *
                        (PERCENT + config.SYNC_PROOF_BYTES_TOLERANCE_PERCENT)) /
                    PERCENT,
                maxMilestoneBlocks,
                maxBlockBytes: resolveMaxBlockBytes(
                    config.MAX_BLOCK_BYTES,
                    maxEncodedDisputeBytes
                )
            },
            // the proof growth's side actions: normal processing never
            // waits; their owners are constructed below
            {
                postSnapshot: (forkId) =>
                    this.isActiveFork(forkId) &&
                    isCommittedParticipantStatus(this.status)
                        ? this.postGrowthSnapshot(forkId)
                        : undefined,
                forceExit: (forkId) =>
                    this.leaveChannelService.forceExit(forkId),
                finalityAdvanced: (forkId) => {
                    P2pEventHooksUtils.notifyBlockFinalized({
                        p2pEventHooks: this.p2pEventHooks,
                        logger: this.logger
                    });
                    this.blockQueueManager.onFinalityAdvanced(forkId);
                }
            },
            () => this.channelId
        );
        this.timeoutManager = new TimeoutManager(logger);

        this.eventHandler = new EventHandler(
            this.storage,
            this.self,
            this.p2pEventHooks,
            this.diamondStateMachine,
            logger
        );
        this.eventSyncService = new EventSyncService(
            this.channelId,
            this.stateChannelManagerContract,
            this.eventHandler,
            this.storage,
            this.timeConfig,
            (forkId) => this.reductionManager.isDeletedReducedFork(forkId),
            logger
        );
        this.stateChannelEventListener = new StateChannelEventListener(
            this.stateChannelManagerContract,
            this.eventSyncService,
            logger
        );
        this.agreementManager = new AgreementManager(
            this.storage,
            this.eventSyncService,
            this.logger,
            () => this.channelId,
            this.stateChannelManagerContract,
            this.stateProof
        );
        this.disputeManager = new DisputeManager(
            this.self,
            maxEncodedDisputeBytes,
            logger
        );
        this.membershipService = new MembershipService(this.self, this.logger);
        this.p2pManager = new P2PManager<TCustomRpc>(
            this.self,
            signer,
            localContext,
            customRpc,
            customRpcOptions
        );
        this.blockQueueManager = new BlockQueueManager(
            this.self,
            this.timeConfig,
            this.timeoutManager,
            this.logger
        );
        this.reductionManager = new ReductionManager(this.self, this.logger);
        this.snapshotUpdateService = new SnapshotUpdateService(
            this.self,
            this.logger
        );
        this.stateApplicationService = new StateApplicationService(
            this.self,
            this.logger
        );
        this.snapshotAssemblyService = new SnapshotAssemblyService(
            this.self,
            this.logger
        );
        this.blockCommitService = new BlockCommitService(
            this.self,
            this.logger
        );
        this.blockProductionService = new BlockProductionService(
            this.self,
            this.logger
        );
        this.blockIngestService = new BlockIngestService(
            this.self,
            this.logger
        );
        this.storedBlockMergeService = new StoredBlockMergeService(
            this.self,
            this.logger
        );
        this.participantTimeoutService = new ParticipantTimeoutService(
            this.self,
            this.logger
        );
        this.calldataPostingService = new CalldataPostingService(
            this.self,
            this.logger
        );
        this.channelJoinService = new ChannelJoinService(
            this.self,
            this.logger
        );
        this.leaveChannelService = new LeaveChannelService(
            this.self,
            this.logger
        );
        this.fraudProofService = new FraudProofService(
            this.storage,
            this.logger,
            this.stateChannelManagerContract
        );
        this.validationService = new ValidationService(this.self, this.logger);
        this.disputeValidationService = new DisputeValidationService(this.self);
        this.blockValidationStrategy = new BlockValidationStrategy(
            this.p2pManager,
            this.disputeManager,
            this.blockQueueManager,
            this.fraudProofService,
            this.participantTimeoutService,
            this.logger
        );
        this.spectatingValidationStrategy = new SpectatingValidationStrategy(
            this.blockValidationStrategy,
            this.p2pManager,
            this.blockQueueManager
        );
        this.calldataCommittedStrategy = new CalldataCommittedStrategy(
            this.participantTimeoutService,
            this.blockValidationStrategy
        );
    }
    /**
     * General abort: give up participation in the current channel and tear down
     * the owning root and its children. Used by any component/service that needs to stop
     * participating (slashed/removed by dispute resolution, unrecoverable sync
     * failure, race-condition join). We tear down the event listener so we no
     * longer track state — drop to OPENED (channel exists on-chain, not synced)
     * rather than SYNCED or NOT_OPENED.
     */
    public abort() {
        // after the cut an abort would upload a second abort log and flush
        // through a logger the disposal releases
        if (this.isDisposed) return;
        this.logger.warn("Aborting channel participation", {
            channelId: this.channelId,
            status: Status[this.status]
        });
        // Disposal ends the workers, and with them the logs of why it aborted:
        // every reachable realm uploads its logs first, within their bound. The
        // flush starts now, before an onAbort hook can dispose anything;
        // disposal waits for it before the children are disposed.
        this._abortFlushDeadlineMs = Date.now() + config.CRASH_LOG_FLUSH_MS;
        this._abortFlush = this.logger.flushLogs(this._abortFlushDeadlineMs);
        this.p2pEventHooks.onAbort?.();
        this.setStatus(Status.OPENED);
        // The disposal is not detached domain work: the root settles what
        // is in flight when it disposes, but its own failure must surface.
        DetachedPromises.observe(this.disposeRuntime(), (error) => {
            throw error;
        });
    }

    /**
     * Reports the failure of this runtime's own background work as fatal,
     * unless its disposal ended that work; returns it to throw.
     */
    public toFatal(error: unknown): unknown {
        return this.isDisposed ? error : reportFatal(error);
    }

    /**
     * A spectator that cannot follow the channel aborts; a committed
     * participant keeps its own recovery.
     */
    public abortSpectator(reason: string): void {
        if (
            isCommittedParticipantStatus(this.status) ||
            this._abortFlush !== undefined
        )
            return;
        this.logger.warn("A spectator aborts", { reason });
        this.abort();
    }

    public isActiveFork(forkId: ForkId): boolean {
        return this.forkId === forkId;
    }

    /**
     * Whether this node left the fork: it reduced past it (deleted at its
     * cleanup boundary), or still holds it while another fork is active.
     */
    public isLeftFork(forkId: ForkId): boolean {
        return (
            this.reductionManager.isDeletedReducedFork(forkId) ||
            (!this.isActiveFork(forkId) && this.stateProof.holdsFork(forkId))
        );
    }

    public setP2pEventHooks(p2pEventHooks: P2pEventHooks) {
        this.appP2pEventHooks = p2pEventHooks;
    }

    /** Current SDK lifecycle status. */
    public get status(): Status {
        return this._status;
    }

    public setStatus(status: Status) {
        const oldStatus = this._status;
        if (oldStatus === status) {
            return;
        }
        this.logger.debug("Status changed", {
            oldStatus: LoggerUtils.enumToString(Status, oldStatus),
            newStatus: LoggerUtils.enumToString(Status, status)
        });
        this._status = status;
        this.p2pEventHooks.onStatusChanged?.(oldStatus, status);
    }
    /**
     * Refreshes the status from on-chain `isChannelOpen(channelId)`.
     *
     * Intended for the early lifecycle where we know the channelId (e.g. after
     * `connectToChannel`) but we haven't synced/appplied the genesis snapshot yet.
     */
    public async refreshOpenedStatusFromChain(): Promise<Status> {
        if (!this.channelId || this.channelId === NULL) {
            this.setStatus(Status.NOT_OPENED);
            return this.status;
        }

        const [isOpen] = await this.stateChannelManagerContract.isChannelOpen(
            this.channelId
        );
        if (!isOpen) {
            this.setStatus(Status.NOT_OPENED);
            return this.status;
        }
        // Only move to OPENED if we haven't already synced/applied state.
        if (this.status === Status.NOT_OPENED) this.setStatus(Status.OPENED);
        return this.status;
    }
    public get channelId(): ChannelId {
        return this._channelId;
    }

    public get abortFlush(): Promise<void> | undefined {
        return this._abortFlush;
    }

    public get abortFlushDeadlineMs(): number | undefined {
        return this._abortFlushDeadlineMs;
    }

    public async setChannelId(channelId: ChannelId): Promise<void> {
        this.logger.verbose("Setting channel ID", { channelId });
        this.membershipService.resetChannel();
        this._channelId = channelId;
        this.logger.updateSharedContext({ channelId: String(channelId) });
        this.eventSyncService.setChannelId(channelId);
        // a disposed runtime subscribes nothing
        if (this.isDisposed) return;
        await this.stateChannelEventListener.setChannelId(channelId);
    }

    public async clearChannelId(): Promise<void> {
        this.logger.verbose("Clearing channel ID");
        this.membershipService.resetChannel();
        this._channelId = NULL;
        this.logger.updateSharedContext({ channelId: String(NULL) });
        this.eventSyncService.setChannelId(NULL);
        await this.stateChannelEventListener.clearChannelId();
    }

    public get checksumSignerAddress(): string {
        return getChecksumAddress(String(this.signerAddress));
    }
    public getParticipantsCurrent(): Promise<Address[]> {
        return this.diamondStateMachine.getParticipants();
    }
    public get forkId(): ForkId {
        return this.latestForkId;
    }
    public set forkId(forkId: ForkId) {
        const changed = this.latestForkId !== forkId;
        if (changed) {
            // Queue recovery gates are tied to the active fork, and the
            // previous fork's queue ends here (its reduction). Reduction
            // operations and their kill-period observations remain fork-scoped.
            this.blockQueueManager.onForkTransition(this.latestForkId);
        }
        this.latestForkId = forkId;
    }

    public async onInboundMessage(
        messageBlock: MessageBlockStruct,
        messageBlockHash: Hash
    ) {
        this.storage.inboundMessages.store(messageBlock, {
            hash: messageBlockHash
        });
    }

    /**
     * Runs `fn` under the validation mutex: block validation and every
     * other operation that must not interleave with it. Not re-entrant: work
     * already under it never calls this again.
     */
    public async withMutex<T>(
        fn: () => T | Promise<T>,
        options?: MutexLockOptions,
        unlockOptions?: MutexUnlockOptions
    ): Promise<T> {
        await this.mutex.lock(options);
        try {
            return await fn();
        } finally {
            this.mutex.unlock(unlockOptions);
        }
    }

    /**
     * `committed` is the copy under judgment: a participant judges one that
     * carries an on-chain timestamp with the calldata strategy (the
     * participant strategy plus the chain-only deviations).
     */
    public getActiveValidationStrategy(committed?: {
        onChainTimestamp?: Timestamp;
    }): AValidationStrategy {
        if (!isCommittedParticipantStatus(this.status))
            return this.spectatingValidationStrategy;
        return committed?.onChainTimestamp !== undefined
            ? this.calldataCommittedStrategy
            : this.blockValidationStrategy;
    }

    /** The state proof a run is on: a detached run's proof, else the canonical one. */
    public getStateProof(run: BlockRun): StateProofModule {
        return run.stateProof ?? this.stateProof;
    }

    /**
     * The state machine the run is on: a detached run (a sync's dry run, a
     * dispute replay) never touches the live one the app reads.
     */
    public getStateMachine(
        run: Pick<BlockRun, "stateProof">
    ): ADiamondStateMachine {
        return run.stateProof
            ? this.dryRunStateMachine
            : this.diamondStateMachine;
    }

    /**
     * The proof growth's post. Posting is idempotent: another peer's post of
     * the same or a later snapshot can go first. A chain refusal is only
     * logged: the post that won emits its snapshot event, whose handler
     * checks it. A refusal at submission is only logged too: the next growth
     * check posts again. Any other failure (an execution failure, a node or
     * internal error) rejects.
     */
    private async postGrowthSnapshot(forkId: ForkId): Promise<void> {
        try {
            await this.snapshotUpdateService.postStateSnapshotWait(forkId);
        } catch (error) {
            if (isRefusedSubmission(error)) {
                this.logger.info(
                    "The node refused the snapshot post at submission",
                    { forkId, error: errorMessage(error) }
                );
                return;
            }
            if (!isRevert(error)) throw error;
            this.logger.info("The chain refused the snapshot post", {
                forkId,
                refusal: tryDecodeCustomError(error)?.name
            });
        }
    }
}
export default StateManager;
