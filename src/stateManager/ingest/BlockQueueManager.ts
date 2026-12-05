import type StateManager from "../StateManager";
import type AValidationStrategy from "../validationStrategy/AValidationStrategy";
import Clock from "@/Clock";
import { Block } from "@/models";
import { SourceEligibility } from "@/stateManager/membership/MembershipService";
import {
    BlockOrigin,
    getSourcePeers,
    getSignatureSuppliers,
    type QueueBlockOptions,
    type QueuedBlockEntry
} from "@/storage/QueueStorage";
import { BlockValidationResult, TimeConfig } from "@/types";
import {
    Address,
    BlockCalldata,
    ChannelId,
    ForkId,
    Hash,
    Signature,
    Timestamp
} from "@/types/types";
import { DetachedPromises, Logger } from "@/utils";
import { channelKey } from "@/utils/channelKey";
import { errorMessage } from "@/utils/errorMessage";
import { LoggerUtils } from "@/utils/LoggerUtils";
import P2pEventHooksUtils from "@/utils/P2pEventHooksUtils";
import { TimeoutManager } from "@/utils/TimeoutManager";
import type { BlockConfirmationStruct } from "@typechain-types/contracts/V1/types/DataTypes";

export type IngestBlockConfirmationOptions = (
    | (Extract<QueueBlockOptions, { senderAddress: Address }> & {
          onChainTimestamp?: never;
      })
    | (Exclude<QueueBlockOptions, { senderAddress: Address }> & {
          onChainTimestamp?: Timestamp;
      })
) & { validationStrategy?: AValidationStrategy };

export default class BlockQueueManager {
    private readonly timeoutHandles: Map<Hash, ReturnType<typeof setTimeout>> =
        new Map();
    // the queue deadline of each fresh block held for an inbound run
    // (`awaitInboundRun`), apart from the queued copies' timeouts
    private readonly heldDeadlineHandles: Map<
        Hash,
        ReturnType<typeof setTimeout>
    > = new Map();
    private readonly logger: Logger;

    // Fork-recovery gate. A mismatched block may just mean we're late to reduce
    // our own disputed current fork. Reducing takes the StateManager mutex, so
    // it MUST run detached (ingest can be under that mutex via the dispute
    // pipeline re-ingest paths) - awaiting it inline would deadlock. The gate
    // coalesces a junk-fork flood into one in-flight task per fork and suppresses
    // re-scheduling until the kill period end. Both maps are keyed by the fork
    // being reduced and cleared on transition (`onForkTransition`).
    private readonly recoveryScheduledForFork: Set<ForkId> = new Set();
    private readonly recoverySuppressedUntil: Map<ForkId, Timestamp> =
        new Map();

    constructor(
        private readonly stateManager: StateManager,
        private readonly timeConfig: TimeConfig,
        private readonly timeoutManager: TimeoutManager,
        logger: Logger
    ) {
        this.logger = logger.child({ component: "BlockQueueManager" });
    }

    public async ingestBlockConfirmation(
        blockConfirmation: BlockConfirmationStruct,
        options: IngestBlockConfirmationOptions
    ): Promise<boolean> {
        try {
            const strategy =
                options.validationStrategy ||
                this.stateManager.getActiveValidationStrategy(options);

            // Decoded once: the authenticity check and everything after it
            // share this block, its cached hash and its recovered signer.
            const block = Block.tryFromBlockConfirmation(
                blockConfirmation,
                options.origin === BlockOrigin.NETWORK
                    ? undefined
                    : options.onChainTimestamp
            );

            if (!block?.isAuthentic) {
                const validationResult =
                    await strategy.authenticateBlockFailed(blockConfirmation);
                this.logger.warn(
                    "ingestBlockConfirmation - authentication failed",
                    {
                        strategy: strategy.name,
                        validationResult:
                            BlockValidationResult[validationResult],
                        block: LoggerUtils.getBlockConfirmationStructMetadata(
                            blockConfirmation
                        )
                    }
                );
                return strategy.interpretFinalValidationResult(
                    validationResult
                );
            }

            if (!this.isBlockForThisChannel(block)) {
                this.logger.warn("ingestBlockConfirmation - wrong channel", {
                    expectedChannelId: String(this.stateManager.channelId),
                    blockChannelId: String(block.channelId),
                    senderAddress:
                        options.origin === BlockOrigin.NETWORK
                            ? options.senderAddress
                            : undefined,
                    block: LoggerUtils.getBlockMetadata(
                        block,
                        this.stateManager.storage
                    )
                });
                return options.origin !== BlockOrigin.NETWORK;
            }

            if (options.origin === BlockOrigin.NETWORK) {
                const eligibility =
                    await this.stateManager.membershipService.resolveSourceEligibility(
                        options.senderAddress
                    );
                if (eligibility !== SourceEligibility.ELIGIBLE) {
                    if (eligibility === SourceEligibility.ABSENT) {
                        // a failed sync already rejected bad data or counted
                        // the failed request -> no verdict here
                        const synced =
                            await this.stateManager.p2pManager.localRpc.spectateService.syncBlockSource(
                                options.senderAddress,
                                block.channelId,
                                block.forkId,
                                block.height
                            );
                        if (
                            synced &&
                            this.stateManager.membershipService.getCachedSourceEligibility(
                                options.senderAddress
                            ) !== SourceEligibility.ELIGIBLE
                        ) {
                            this.stateManager.p2pManager.disconnectAndBlacklistPeerByEvmAddress(
                                options.senderAddress
                            );
                        }
                    }
                    return true;
                }
            }
            // Storage clones its arguments. Keep service objects out of that boundary.
            const queueOptions: QueueBlockOptions =
                options.origin === BlockOrigin.NETWORK
                    ? {
                          origin: BlockOrigin.NETWORK,
                          senderAddress: options.senderAddress
                      }
                    : { origin: options.origin };
            if (this.isPastBlock(block, strategy)) {
                this.settlePastBlock(
                    this.stateManager.storage.queues.createEntry(
                        block,
                        queueOptions
                    ),
                    strategy
                );
                return true;
            }

            if (
                await this.stateManager.validationService.isDisputedFork(
                    block.forkId,
                    block.channelId
                )
            ) {
                this.clearFork(block.forkId);
                this.logger.verbose(
                    "ingestBlockConfirmation - ignoring unstored block on disputed fork",
                    {
                        block: LoggerUtils.getBlockMetadata(
                            block,
                            this.stateManager.storage
                        )
                    }
                );
                return true;
            }

            if (block.forkId !== this.stateManager.forkId) {
                await this.maybeScheduleForkRecovery(block.channelId);
                this.logger.warn(
                    "ingestBlockConfirmation - block on non-current fork queued",
                    {
                        expectedForkId: String(this.stateManager.forkId),
                        block: LoggerUtils.getBlockMetadata(
                            block,
                            this.stateManager.storage
                        )
                    }
                );
            }

            const hash = this.stateManager.storage.queues.queueBlock(
                block,
                queueOptions
            );
            if (hash === undefined) return true;
            this.scheduleQueueTimeout(hash);
            this.scheduleQueueExecution(block.forkId);

            return true;
        } catch (error) {
            // A throw here is a local fault (e.g. an unavailable chain
            // provider or a failed local-diamond read), not a verdict on
            // the sender: `false` would blacklist an honest gossiper for
            // our own infrastructure failure, and rethrowing would make
            // the RPC layer drop its session. Log it, drop the copy and
            // keep the connection; gossip redundancy redelivers. Only
            // the explicit verdicts above reject the sender.
            this.logger.error(`Error ingesting block confirmation:`, { error });
            return true;
        }
    }

    public onForkTransition(): void {
        this.recoveryScheduledForFork.clear();
        this.recoverySuppressedUntil.clear();
    }

    /** Ingest a block posted as calldata; the chain, not a peer, supplied it. */
    public async ingestPostedBlock(
        blockCalldata: BlockCalldata
    ): Promise<boolean> {
        return this.ingestBlockConfirmation(
            { signedBlock: blockCalldata.signedBlock, signatures: [] },
            {
                origin: BlockOrigin.CALLDATA,
                onChainTimestamp: Number(blockCalldata.onChainTimestamp)
            }
        );
    }

    public async tryExecuteFromQueue(forkId?: ForkId): Promise<void> {
        const activeForkId = forkId ?? this.stateManager.forkId;
        // A scheduled forkId is not authority - a fork transition may have
        // landed since; the entries drain via the post-transition call.
        if (activeForkId !== this.stateManager.forkId) return;
        const maxHeight =
            this.stateManager.stateProofModule.nextHeight(activeForkId);

        const entries = this.stateManager.storage.queues.tryDequeuePriority(
            activeForkId,
            maxHeight
        );

        if (entries.length === 0) return;

        if (
            await this.stateManager.validationService.isDisputedFork(
                entries[0].block.forkId,
                entries[0].block.channelId
            )
        ) {
            for (const entry of entries) {
                this.cancelQueueTimeout(entry.block.hash);
            }
            this.clearFork(entries[0].block.forkId);
            this.logger.verbose(
                "tryExecuteFromQueue - discarded queued blocks for disputed fork",
                {
                    forkId: entries[0].block.forkId,
                    removedCount: entries.length
                }
            );
            return;
        }

        for (const entry of entries) {
            this.cancelQueueTimeout(entry.block.hash);
            this.scheduleQueuedEntryExecution(entry);
        }
    }

    public clearFork(forkId: ForkId): void {
        const removedHashes =
            this.stateManager.storage.queues.clearFork(forkId);
        for (const hash of removedHashes) {
            this.cancelQueueTimeout(hash);
        }
        this.logger.verbose("Cleared queued blocks for disputed fork", {
            forkId,
            removedCount: removedHashes.length
        });
    }

    public disconnectPeersForSignatures(
        entry: QueuedBlockEntry,
        signatures: Set<Signature>
    ): void {
        const disconnectedPeers = getSignatureSuppliers(entry, signatures);
        for (const peer of disconnectedPeers) {
            this.stateManager.p2pManager.disconnectAndBlacklistPeerByEvmAddress(
                peer
            );
        }
        if (disconnectedPeers.size > 0) {
            this.logger.warn("Disconnected peers for invalid signatures", {
                blockHash: entry.block.hash,
                disconnectedPeers: Array.from(disconnectedPeers)
            });
        }
    }

    public scheduleStoredBlockConfirmationMerge(
        entry: QueuedBlockEntry,
        strategy: AValidationStrategy
    ): void {
        this.timeoutManager.scheduleTask(
            () => this.handleStoredBlockConfirmationMerge(entry, strategy),
            0,
            `BlockQueueManager.handleStoredBlockConfirmationMerge - fork ${entry.block.forkId} - block ${entry.block.height}`
        );
    }

    /**
     * Is this peer already past the block? Either the block is stored, or
     * its height is at or below the local height on its fork and it is the
     * block executed there, or none is held there: the final point moved
     * past it, or a sync moved this peer ahead and it never had that block.
     * Dispute replay judges blocks out of live order, so only a stored block
     * is past for it.
     */
    public isPastBlock(block: Block, strategy: AValidationStrategy): boolean {
        return (
            this.isBlockStored(block) ||
            (strategy.enforcesLiveForkAndOrderingGates &&
                this.isBelowInstalledHistory(block))
        );
    }

    /**
     * Settles a past block (see `isPastBlock`): a stored block merges its
     * confirmation; any other one is dropped with no execution, merge,
     * probe or fraud proof.
     */
    public settlePastBlock(
        entry: QueuedBlockEntry,
        strategy: AValidationStrategy
    ): void {
        if (this.isBlockStored(entry.block)) {
            this.scheduleStoredBlockConfirmationMerge(entry, strategy);
            return;
        }
        this.logger.verbose(
            "Dropping an unstored block at or below the local height",
            {
                block: LoggerUtils.getBlockMetadata(
                    entry.block,
                    this.stateManager.storage
                )
            }
        );
        P2pEventHooksUtils.notifyBlockConfirmationProcessed({
            blockHash: entry.block.hash,
            keepConnection: true,
            p2pEventHooks: this.stateManager.p2pEventHooks
        });
    }

    /**
     * The ONLY sanctioned way to put a dequeued entry back. Strategy hooks reach
     * this while `onBlockConfirmation` holds the StateManager mutex, so all work
     * here is either synchronous storage mutation or a scheduled task - never an
     * inline timeout (that would re-enter validation on the wrong stack).
     *
     * - If the block became past while it was out of the queue, settle it
     *   (`settlePastBlock`) instead of waiting out the timeout, under the
     *   caller's `strategy` (falling back to the active one).
     * - Otherwise restore + (re)arm the remaining-window timeout; if the window
     *   already elapsed, run the timeout logic as an immediate task.
     */
    public restoreQueuedEntry(
        entry: QueuedBlockEntry,
        strategy?: AValidationStrategy
    ): void {
        const restoreStrategy =
            strategy ??
            this.stateManager.getActiveValidationStrategy(entry.block);
        if (this.isPastBlock(entry.block, restoreStrategy)) {
            this.settlePastBlock(entry, restoreStrategy);
            return;
        }

        this.stateManager.storage.queues.restoreEntry(entry);
        const hash = entry.block.hash;

        if (this.scheduleQueueTimeout(hash)) return;

        // Deadline already crossed while dequeued: evict via a task, not inline.
        this.timeoutManager.scheduleTask(
            () => this.queueTimeout(hash),
            0,
            `BlockQueueManager.queueTimeout (restore past deadline) - ${hash}`
        );
    }

    /**
     * Puts back an entry whose signer admission needs a consumed inbound run
     * this node lacks: it waits until an inbound run arrives
     * (`onInboundRunStored`) rather than retrying at once. A block not
     * stored yet keeps a deadline while it waits: once its agreement window
     * and its queue lifetime have ended it goes back to the queue, which
     * times it out.
     */
    public awaitInboundRun(entry: QueuedBlockEntry): void {
        const isFresh = !this.isBlockStored(entry.block);
        this.stateManager.storage.queues.holdUntilInboundRun(entry);
        if (isFresh) this.scheduleHeldEntryDeadline(entry);
    }

    /**
     * An inbound run arrived: the entries that wait for one run again. A
     * stored block's merge runs; a fresh block goes back to the queue with
     * the rest of its window and drains now.
     */
    public onInboundRunStored(): void {
        for (const entry of this.stateManager.storage.queues.takeEntriesAwaitingInboundRun()) {
            const strategy = this.stateManager.getActiveValidationStrategy(
                entry.block
            );
            const deadline = this.heldDeadlineHandles.get(entry.block.hash);
            if (deadline) {
                this.timeoutManager.cancelTask(deadline);
                this.heldDeadlineHandles.delete(entry.block.hash);
            }
            if (this.isBlockStored(entry.block)) {
                this.scheduleStoredBlockConfirmationMerge(entry, strategy);
                continue;
            }
            this.restoreQueuedEntry(entry, strategy);
            this.scheduleQueueExecution(entry.block.forkId);
        }
    }

    /**
     * Consult the kill-period cache BEFORE scheduling (avoid task-queue pressure
     * under a junk flood), then hand off to the coalescing gate. Awaited from
     * ingest, but only cheap mirror/cache reads - never the reduction itself.
     */
    private async maybeScheduleForkRecovery(
        channelId: ChannelId
    ): Promise<void> {
        const currentForkId = this.stateManager.forkId;
        if (
            !(await this.stateManager.validationService.isDisputedFork(
                currentForkId,
                channelId
            ))
        )
            return;
        const { isExpired, killPeriodEnd } =
            await this.stateManager.reductionManager.isKillPeriodExpiredCached(
                currentForkId
            );
        if (!isExpired) {
            this.recoverySuppressedUntil.set(currentForkId, killPeriodEnd);
            return;
        }
        this.scheduleForkRecovery(currentForkId);
    }

    private scheduleForkRecovery(forkId: ForkId): void {
        if (this.recoveryScheduledForFork.has(forkId)) return; // coalesce
        const suppressedUntil = this.recoverySuppressedUntil.get(forkId);
        if (
            suppressedUntil !== undefined &&
            Clock.getTimeInSeconds() < suppressedUntil
        ) {
            return;
        }
        this.recoveryScheduledForFork.add(forkId);
        this.timeoutManager.scheduleTask(
            () => DetachedPromises.collect(this.runForkRecovery(forkId)),
            0,
            `BlockQueueManager.runForkRecovery - fork ${forkId}`
        );
    }

    private async runForkRecovery(forkId: ForkId): Promise<void> {
        try {
            // Re-check at RUN time, not just schedule time: a transition may have
            // landed, or the fork may no longer be disputed.
            if (forkId !== this.stateManager.forkId) return;
            if (
                !(await this.stateManager.validationService.isDisputedFork(
                    forkId,
                    this.stateManager.channelId
                ))
            ) {
                return;
            }
            const { isExpired, killPeriodEnd } =
                await this.stateManager.reductionManager.isKillPeriodExpiredCached(
                    forkId
                );
            if (!isExpired) {
                this.recoverySuppressedUntil.set(forkId, killPeriodEnd);
                return;
            }
            // Idempotent single-flight: on success `setGenesisState` transitions
            // the fork and the post-transition drain picks up queued blocks.
            await this.stateManager.reductionManager.tryReduce(forkId);
        } catch (error) {
            this.logger.error("runForkRecovery - local reduction failed", {
                forkId: String(forkId),
                error: errorMessage(error)
            });
            throw error;
        } finally {
            this.recoveryScheduledForFork.delete(forkId);
        }
    }

    private async queueTimeout(blockHash: Hash): Promise<void> {
        this.timeoutHandles.delete(blockHash);
        // Dequeue first: the timeout owns the entry it sees - no race with
        // other tasks. Copies arriving from here on pool into a fresh entry
        // that converges on its own.
        const entry = this.stateManager.storage.queues.removeBlock(blockHash);
        if (!entry) return;

        if (
            await this.stateManager.validationService.isDisputedFork(
                entry.block.forkId,
                entry.block.channelId
            )
        ) {
            this.clearFork(entry.block.forkId);
            return;
        }

        const strategy = this.stateManager.getActiveValidationStrategy(
            entry.block
        );
        if (this.isPastBlock(entry.block, strategy)) {
            this.settlePastBlock(entry, strategy);
            return;
        }

        if (entry.block.forkId !== this.stateManager.forkId) {
            if (
                await this.stateManager.validationService.isKnownStaleFork(
                    entry.block.forkId
                )
            ) {
                // A known-past fork (disputed, or one we hold a genesis snapshot
                // for): we are ahead, and a sync request would blacklist honest
                // stragglers. Drop silently.
                this.logger.verbose(
                    "queueTimeout - dropping entry from a known stale fork",
                    {
                        expectedForkId: String(this.stateManager.forkId),
                        block: LoggerUtils.getBlockMetadata(
                            entry.block,
                            this.stateManager.storage
                        )
                    }
                );
                return;
            }
            // Unknown fork (not disputed, no local genesis for it): ask the
            // senders to prove it once; a sync rejected for invalid evidence
            // punishes them (one that meets a dispute window the chain has not
            // reduced waits for that reduction first), and so does a proven
            // lineage that does not carry the block. This is
            // separate expiry recovery after source admission at ingress.
            this.logger.verbose(
                "queueTimeout - unknown fork, requesting sync from suppliers",
                {
                    expectedForkId: String(this.stateManager.forkId),
                    block: LoggerUtils.getBlockMetadata(
                        entry.block,
                        this.stateManager.storage
                    )
                }
            );
            this.probeSources(entry);
            return;
        }

        const nextHeight = this.stateManager.stateProofModule.nextHeight(
            entry.block.forkId
        );

        if (entry.block.height <= nextHeight) {
            this.scheduleQueuedEntryExecution(entry);
            return;
        }

        // Still in the future after the agreement window: discard (already
        // dequeued) and ask the suppliers to prove it. An honest supplier's
        // lineage carries the block and syncs us up; one that does not
        // supplied junk and is excluded. A block posted as calldata can
        // always be re-read from the chain if it turns out to be needed.
        this.probeSources(entry);
    }

    private disconnectEntrySources(entry: QueuedBlockEntry): void {
        this.stateManager.p2pManager.disconnectAndBlacklistPeers(
            getSourcePeers(entry)
        );
    }

    /**
     * (Re)schedule the queue timeout for the REMAINDER of the entry's fixed
     * lifetime (`firstSeenAt + agreementTime`) - duplicate copies and
     * restores must not extend it. Returns whether a timeout was scheduled;
     * on false any pre-existing handle is left untouched, so a near-deadline
     * duplicate can't strand the entry by cancelling its only timeout.
     */
    private scheduleQueueTimeout(blockHash: Hash): boolean {
        const entry =
            this.stateManager.storage.queues.getQueuedEntry(blockHash);
        if (!entry) return false;

        const remainingSeconds = this.getRemainingWindowSeconds(entry);

        if (remainingSeconds <= 0) return false;

        if (this.timeoutHandles.has(blockHash)) {
            this.cancelQueueTimeout(blockHash);
        }

        const timeout = this.timeoutManager.scheduleTask(
            () => this.queueTimeout(blockHash),
            remainingSeconds * 1000,
            `BlockQueueManager.queueTimeout - fork ${entry.block.forkId} - block ${entry.block.height}`
        );
        this.timeoutHandles.set(blockHash, timeout);
        return true;
    }

    /** Seconds left of the entry's fixed lifetime (`firstSeenAt + agreementTime`). */
    private getRemainingWindowSeconds(entry: QueuedBlockEntry): number {
        return (
            this.timeConfig.agreementTime -
            (Clock.getTimeInSeconds() - entry.firstSeenAt)
        );
    }

    /**
     * Arms the deadline of a fresh block held for an inbound run
     * (`awaitInboundRun`), once per hold: when no run arrives first, it
     * leaves the hold and goes back to the queue, past its deadline, so the
     * queue timeout handles it. The deadline is the first second of the
     * floored clock at which the block fails the agreement-window check
     * (`abs(now - timestamp) <= agreementTime`) and its queue lifetime is
     * over: released earlier, it would pass that check, be held again and
     * be released again at once.
     */
    private scheduleHeldEntryDeadline(entry: QueuedBlockEntry): void {
        const hash = entry.block.hash;
        if (this.heldDeadlineHandles.has(hash)) return;
        const { agreementTime } = this.timeConfig;
        const deadline = Math.max(
            entry.block.timestamp + agreementTime + 1,
            entry.firstSeenAt + agreementTime
        );
        // Wall milliseconds until the floored clock reads `deadline`.
        const delayMs =
            (deadline - Clock.getTimeInSeconds()) * 1000 - (Date.now() % 1000);
        // Already past: the block passed the agreement-window check on its
        // on-chain timestamp (it stays in time), or its window ended while it
        // was judged. A release would only judge it again; it waits for the
        // inbound run.
        if (delayMs <= 0) return;
        this.heldDeadlineHandles.set(
            hash,
            this.timeoutManager.scheduleTask(
                () => this.releaseHeldEntry(hash),
                delayMs,
                `BlockQueueManager.releaseHeldEntry - fork ${entry.block.forkId} - block ${entry.block.height}`
            )
        );
    }

    /** The held fresh block's window ended: it goes back to the queue, which times it out. */
    private releaseHeldEntry(blockHash: Hash): void {
        this.heldDeadlineHandles.delete(blockHash);
        const entry =
            this.stateManager.storage.queues.takeEntryAwaitingInboundRun(
                blockHash
            );
        if (entry) this.restoreQueuedEntry(entry);
    }

    private scheduleQueueExecution(forkId: ForkId): void {
        if (forkId !== this.stateManager.forkId) return;
        this.timeoutManager.scheduleTask(
            () => this.tryExecuteFromQueue(forkId),
            0,
            `BlockQueueManager.tryExecuteFromQueue - fork ${forkId}`
        );
    }

    private scheduleQueuedEntryExecution(entry: QueuedBlockEntry): void {
        this.timeoutManager.scheduleTask(
            () => this.executeQueuedEntry(entry),
            0,
            `BlockQueueManager.executeQueuedEntry - fork ${entry.block.forkId} - block ${entry.block.height}`
        );
    }

    private async handleStoredBlockConfirmationMerge(
        entry: QueuedBlockEntry,
        strategy: AValidationStrategy
    ): Promise<void> {
        const validationResult =
            await this.stateManager.storedBlockMergeService.tryMergeStoredBlockConfirmation(
                entry,
                strategy
            );
        if (validationResult === undefined) return;

        const shouldKeepConnection =
            await strategy.interpretFinalValidationResult(validationResult);

        if (!shouldKeepConnection) {
            this.disconnectEntrySources(entry);
        }
        P2pEventHooksUtils.notifyBlockConfirmationProcessed({
            blockHash: entry.block.hash,
            keepConnection: shouldKeepConnection,
            p2pEventHooks: this.stateManager.p2pEventHooks
        });
    }

    private async executeQueuedEntry(entry: QueuedBlockEntry): Promise<void> {
        try {
            if (this.isBlockStored(entry.block)) {
                await this.handleStoredBlockConfirmationMerge(
                    entry,
                    this.stateManager.getActiveValidationStrategy(entry.block)
                );
                return;
            }

            // The pipeline handles a fork that moved out from under this entry (as a
            // side effect: it restores the entry for a timeout sync, or drops it if
            // we've moved past it) - see `onBlockConfirmation`. A `false` here is a
            // genuine validation failure on the current fork.
            const shouldKeepConnection =
                await this.stateManager.blockIngestService.onBlockConfirmation(
                    entry
                );

            if (!shouldKeepConnection) {
                this.logger.warn(
                    "tryExecuteFromQueue - queued block failed canonical validation",
                    {
                        block: LoggerUtils.getBlockMetadata(
                            entry.block,
                            this.stateManager.storage
                        ),
                        sourcePeers: Array.from(getSourcePeers(entry))
                    }
                );
            }
        } finally {
            // a drain takes one height: whatever this entry did, the next
            // queued height drains now, not at its queue timeout
            this.scheduleQueueExecution(entry.block.forkId);
        }
    }

    private cancelQueueTimeout(blockHash: Hash): void {
        const timeout = this.timeoutHandles.get(blockHash);
        if (!timeout) return;

        this.timeoutManager.cancelTask(timeout);
        this.timeoutHandles.delete(blockHash);
    }

    /**
     * Ask every attributed source to prove the block's lineage, once each,
     * and not an author that did not send it: a peer stores a block before
     * it sends it, so an honest source can always prove it, while an old
     * block replayed to us would make its honest author cut us for asking.
     * A probe whose payload fails validation excludes the peer inside
     * `syncBlockSource`; a failed request, or a source still in its own
     * initial sync, is the sync's counted close; one that meets a dispute
     * window the chain has not reduced waits inside `syncBlockSource` for
     * that reduction and is judged after it. A
     * probe that succeeds without that lineage carrying the block proves the
     * peer supplied junk: it is excluded here. Probes are detached work.
     */
    private probeSources(entry: QueuedBlockEntry): void {
        for (const peer of getSourcePeers(entry)) {
            DetachedPromises.collect(this.probeSource(peer, entry));
        }
    }

    private async probeSource(
        peer: Address,
        entry: QueuedBlockEntry
    ): Promise<void> {
        const block = entry.block;
        // Sync waits for an in-flight request and proves this target before
        // returning success; an invalid proof excludes the peer, a failed
        // request is a counted close, an unreduced dispute window is waited
        // out first.
        const synced =
            await this.stateManager.p2pManager.localRpc.spectateService.syncBlockSource(
                peer,
                block.channelId,
                block.forkId,
                block.height
            );
        if (!synced) return;
        if (!this.isBlockUnbackedByLineage(block)) return;
        this.logger.verbose(
            "queueTimeout - source proved a lineage that does not carry the block, excluding",
            {
                peer: String(peer),
                block: LoggerUtils.getBlockMetadata(
                    block,
                    this.stateManager.storage
                )
            }
        );
        this.stateManager.p2pManager.disconnectAndBlacklistPeers([peer]);
    }

    /**
     * A successful probe lands on the responder's latest fork, the only one
     * it proves, and replays that lineage's unfinalized blocks through the
     * ingest, whose execution is deferred. A block the lineage carries above
     * the installed history is therefore stored or queued for execution by
     * the replay; one that is neither is junk. A block on any other fork, or
     * at a free height below the installed history, is inconclusive and its
     * source is kept.
     */
    private isBlockUnbackedByLineage(block: Block): boolean {
        if (this.isBlockStored(block)) return false;
        if (this.stateManager.storage.queues.getQueuedEntry(block.hash)) {
            return false;
        }
        // a free height below the installed history: a compact proof does
        // not store the blocks under its final point, so it is inconclusive
        if (this.isBelowInstalledHistory(block)) return false;
        return block.forkId === this.stateManager.forkId;
    }

    /** A height below the next one, where no block or exactly `block` is held as executed. */
    private isBelowInstalledHistory(block: Block): boolean {
        const { stateProofModule } = this.stateManager;
        if (block.height >= stateProofModule.nextHeight(block.forkId))
            return false;
        const executed = stateProofModule.executedBlock(
            block.forkId,
            block.height
        );
        return !executed || executed.hash === block.hash;
    }

    private isBlockForThisChannel(block: Block): boolean {
        return (
            channelKey(block.channelId) ===
            channelKey(this.stateManager.channelId)
        );
    }

    private isBlockStored(block: Block): boolean {
        return (
            this.stateManager.stateProofModule.signableBlock(
                block.forkId,
                block.hash
            ) !== undefined
        );
    }
}
