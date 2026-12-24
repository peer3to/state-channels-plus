import type StateManager from "../StateManager";
import type AValidationStrategy from "../validationStrategy/AValidationStrategy";
import Clock from "@/Clock";
import { Block } from "@/models";
import { SourceEligibility } from "@/stateManager/membership/MembershipService";
import { BlockPosition } from "@/stateProof/StateProofModule";
import {
    BlockOrigin,
    getSourcePeers,
    getSignatureSuppliers,
    withoutSources,
    type QueueBlockOptions,
    type QueuedBlockEntry
} from "@/storage/QueueStorage";
import { BlockValidationResult, Status, TimeConfig } from "@/types";
import type { BlockRun } from "@/types/blockRun";
import {
    Address,
    Bytes,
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
import { ZeroHash } from "ethers";

export type IngestBlockConfirmationOptions =
    | (Extract<QueueBlockOptions, { senderAddress: Address }> & {
          onChainTimestamp?: never;
      })
    | (Exclude<QueueBlockOptions, { senderAddress: Address }> & {
          onChainTimestamp?: Timestamp;
      });

/** How many freezes of the current fork ended so far. */
type FreezeEndCount = number;

/** A queued entry's armed timeout and the fork of its block. */
type QueueTimeout = {
    forkId: ForkId;
    handle: ReturnType<typeof setTimeout>;
};

export default class BlockQueueManager {
    private readonly timeoutHandles: Map<Hash, QueueTimeout> = new Map();
    /**
     * The queued entries that wait with no timeout, by fork: the fork is
     * disputed (frozen), or this node has not installed the channel's
     * opening yet. Nothing of a paused fork drains; the next drain that
     * finds the current fork undisputed resumes it, and the first installed
     * fork resumes what the opening held (`resume`).
     */
    private readonly pausedEntries: Map<ForkId, Set<Hash>> = new Map();
    /**
     * Counts the ends of a freeze of the current fork
     * (`restartAfterFreeze`): a queue timeout whose chain read spanned a
     * whole freeze sees it changed.
     */
    private endedFreezes: FreezeEndCount = 0;
    /**
     * The expired entries that wait, queued and untimed, for the end of the
     * running round of syncs (`probeSources`); undefined while none runs.
     */
    private waitingForProbe?: Set<Hash>;
    private readonly logger: Logger;

    // Fork-recovery gate. A mismatched block may just mean we're late to reduce
    // our own disputed current fork. Reducing takes the StateManager mutex, so
    // it MUST run detached (ingest can be under that mutex via the dispute
    // pipeline re-ingest paths) - awaiting it inline would deadlock. The gate
    // coalesces a junk-fork flood into one in-flight task per fork; the
    // kill-period cache keeps it from scheduling before the kill period end.
    // The set is keyed by the fork being reduced and cleared on transition
    // (`onForkTransition`).
    private readonly recoveryScheduledForFork: Set<ForkId> = new Set();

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
                this.stateManager.getActiveValidationStrategy(options);

            // before any work on a network copy: its size alone can stall
            // this node
            if (options.origin === BlockOrigin.NETWORK) {
                const sizeViolation =
                    this.stateManager.stateProof.findSizeViolation(
                        blockConfirmation?.signedBlock?.encodedBlock as Bytes
                    );
                if (sizeViolation) {
                    this.logger.warn(
                        "ingestBlockConfirmation - block too large",
                        {
                            sizeViolation,
                            senderAddress: options.senderAddress
                        }
                    );
                    await this.stateManager.membershipService.punishOffenders(
                        new Set([options.senderAddress]),
                        `sent a block of ${sizeViolation}`
                    );
                    return true;
                }
            }

            // Decoded once: the authenticity check and everything after it
            // share this block, its cached hash and its recovered signer.
            // A network copy counts against its sender's allowance (its
            // author signature included) before any signature is recovered
            const block =
                options.origin === BlockOrigin.NETWORK
                    ? Block.tryFromBlockConfirmation(
                          blockConfirmation,
                          undefined,
                          this.stateManager.storage.queues
                              .maxChannelParticipants - 1
                      )
                    : Block.tryFromBlockConfirmation(
                          blockConfirmation,
                          options.onChainTimestamp
                      );

            // no slot left for a new height: the last milestone stays full at
            // the chain's block bound and its dispute was requested. The
            // block is not inspected further, and it is not the sender's
            // fault; a late signature on a held block still merges. A block
            // on a fork this node left is judged by the old-fork check
            // below instead. A posted block, and any block of the frozen
            // current fork, goes on: the queue keeps it, and the pipeline's
            // own bound check never runs it past the bound
            if (
                block &&
                options.origin !== BlockOrigin.CALLDATA &&
                !this.isFrozenCurrentFork(block.forkId) &&
                !this.stateManager.validationService.isKnownStaleForkLocally(
                    block.forkId
                ) &&
                this.stateManager.stateProof.isAtMilestoneBound(block.forkId) &&
                block.height >=
                    this.stateManager.stateProof.getNextBlockHeight(
                        block.forkId
                    )
            ) {
                this.logger.info(
                    "ingestBlockConfirmation - block not taken: the last milestone is at its block bound",
                    { forkId: block.forkId, height: block.height }
                );
                return true;
            }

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
                const keepConnection =
                    await strategy.interpretFinalValidationResult(
                        validationResult
                    );
                if (keepConnection || options.origin !== BlockOrigin.NETWORK)
                    return keepConnection;
                // a network sender is judged here: a spectator aborts when
                // it is a participant or pending participant
                await this.stateManager.membershipService.punishOffenders(
                    new Set([options.senderAddress]),
                    "sent an unauthentic block"
                );
                return true;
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
                        this.stateManager.stateProof
                    )
                });
                if (options.origin === BlockOrigin.NETWORK)
                    await this.stateManager.membershipService.punishOffenders(
                        new Set([options.senderAddress]),
                        "sent a block of another channel"
                    );
                return true;
            }

            const isNetworkCopy = options.origin === BlockOrigin.NETWORK;
            // a network copy on a fork this node left: no sync, its sender
            // is judged at this arrival
            if (
                isNetworkCopy &&
                this.stateManager.validationService.isKnownStaleForkLocally(
                    block.forkId
                )
            ) {
                await this.settleOldForkArrival(block, options.senderAddress);
                return true;
            }
            // while the opening is pending no membership refresh runs: the
            // chain's snapshot of an unopened channel is empty and would
            // read as its close. The block waits for the opening or its
            // deadline (`rejectPendingOpening`)
            const membership = this.stateManager.membershipService;
            const eligibility = !isNetworkCopy
                ? undefined
                : this.isOpeningPending()
                  ? membership.getCachedSourceEligibility(options.senderAddress)
                  : await membership.resolveSourceEligibility(
                        options.senderAddress
                    );
            // the membership refresh can abort a spectator behind the chain:
            // no further intake
            if (this.stateManager.abortFlush !== undefined) return true;
            if (eligibility === SourceEligibility.SLASHED) return true;
            // Storage clones its arguments. Keep service objects out of that boundary.
            const queueOptions: QueueBlockOptions = isNetworkCopy
                ? {
                      origin: BlockOrigin.NETWORK,
                      senderAddress: options.senderAddress
                  }
                : { origin: options.origin };
            if (this.isSettledAsPast(block, queueOptions, strategy))
                return true;
            // a posted block of a fork this node left, or a network copy
            // whose fork it left during the refresh above: the copy arrived
            // before the change, so its sender is not judged
            if (
                this.stateManager.validationService.isKnownStaleForkLocally(
                    block.forkId
                )
            ) {
                this.logOldForkDrop(block, "this node left the fork");
                return true;
            }
            // an absent sender of a block this node does not hold owes its
            // proof: the sync judges it. Proven -> a block the sync stored
            // merges, its sender judged against the block's union there; a
            // block still to be processed needs a sender that is a
            // participant (else it is blacklisted; a spectator does not
            // abort, so an outsider cannot abort it), then normal
            // validation continues, also on the frozen current fork, whose
            // queue holds the admitted block paused. While the opening is
            // pending no sync runs (see above)
            if (
                isNetworkCopy &&
                eligibility === SourceEligibility.ABSENT &&
                !this.isOpeningPending()
            ) {
                // judged before the sync, which can delete the fork
                const wasUnfamiliar = this.isUnfamiliarFork(block.forkId);
                const provenForkId = await this.getProvenFork(
                    options.senderAddress,
                    block
                );
                if (
                    (await this.judgeProvenSources(
                        block,
                        [options.senderAddress],
                        [provenForkId],
                        wasUnfamiliar
                    )) === undefined
                )
                    return true;
                if (this.isSettledAsPast(block, queueOptions, strategy))
                    return true;
                if (
                    this.stateManager.membershipService.getCachedSourceEligibility(
                        options.senderAddress
                    ) !== SourceEligibility.ELIGIBLE
                )
                    return false;
            }

            if (block.forkId !== this.stateManager.forkId) {
                // while the opening is pending no fork is installed, so
                // there is none to recover; and with no await from the
                // arrival to the queue, the opening deadline's
                // `rejectPendingOpening` sees every block that arrived
                if (!this.isOpeningPending())
                    await this.maybeScheduleForkRecovery(block.channelId);
                this.logger.warn(
                    "ingestBlockConfirmation - block on non-current fork queued",
                    {
                        expectedForkId: String(this.stateManager.forkId),
                        block: LoggerUtils.getBlockMetadata(
                            block,
                            this.stateManager.stateProof
                        )
                    }
                );
            }

            const hash = this.stateManager.storage.queues.queueBlock(
                block,
                queueOptions
            );
            if (hash === undefined) return true;
            // an entry waits untimed from its arrival while the opening is
            // pending (the opening's install or its deadline decides it) and
            // while its fork is frozen (the unfreeze or the reduction does).
            // A dispute only the chain knows yet is found by the drain or
            // the timeout, which pause the entry
            if (
                this.isOpeningPending() ||
                this.isFrozenCurrentFork(block.forkId)
            ) {
                this.pause(block.forkId, hash);
                return true;
            }
            this.scheduleQueueTimeout(hash);
            this.scheduleQueueExecution(block.forkId);

            return true;
        } catch (error) {
            // Malformed input is judged above: a throw is our own failure,
            // never a verdict on the sender
            throw this.stateManager.toFatal(error);
        }
    }

    /**
     * The active fork moves past `previousForkId` (its reduction): its
     * queue, also one paused by its dispute, is cleared.
     */
    public onForkTransition(previousForkId: ForkId): void {
        this.recoveryScheduledForFork.clear();
        this.clearFork(previousForkId);
        // only the opening holds another fork's entries: an installed fork
        // ends that wait, of whatever fork they are
        this.resumeAll();
    }

    /**
     * An opening attempt ended without an opening: this node gave up its
     * channel, so the queue is dropped with no verdict on the senders. The
     * queue therefore never holds blocks of two channels. With a fork
     * installed, nothing waits for an opening.
     */
    public onOpeningAttemptEnded(): void {
        if (this.stateManager.forkId === ZeroHash) this.clearAll();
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

    /** Punishes the sources that supplied `signatures` (`MembershipService.punishOffenders`). */
    public async disconnectPeersForSignatures(
        entry: QueuedBlockEntry,
        signatures: Set<Signature>
    ): Promise<void> {
        const disconnectedPeers = getSignatureSuppliers(entry, signatures);
        if (disconnectedPeers.size === 0) return;
        this.logger.warn("Disconnected peers for invalid signatures", {
            blockHash: entry.block.hash,
            disconnectedPeers: Array.from(disconnectedPeers)
        });
        await this.stateManager.membershipService.punishOffenders(
            disconnectedPeers,
            "supplied invalid signatures"
        );
    }

    /**
     * Is this peer already past the block? Either the block is stored, or
     * its height is at or below the local height on its fork with no block
     * stored there: a sync moved this peer ahead and it never had that
     * block.
     */
    public isPastBlock(block: Block): boolean {
        const position = this.stateManager.stateProof.locateBlock(block);
        return (
            position === BlockPosition.Retained ||
            position === BlockPosition.Pruned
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
                    this.stateManager.stateProof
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
     * Puts back a dequeued entry that validation could not run now (the
     * other ways back are `keepAtBound`, `isHeldWhileFrozen` and the queue's own pause and
     * timeout paths). Strategy hooks reach
     * this while `onBlockConfirmation` holds the StateManager mutex, so all work
     * here is either synchronous storage mutation or a scheduled task - never an
     * inline timeout (that would re-enter validation on the wrong stack).
     *
     * - If the block became past while it was out of the queue, settle it
     *   (`settlePastBlock`) instead of waiting out the timeout, under the
     *   caller's `strategy`.
     * - An entry of a paused fork goes back with no timeout (`pause`).
     * - Otherwise restore + (re)arm the remaining-window timeout; if the window
     *   already elapsed, run the timeout logic as an immediate task.
     * - A detached run's entry is dropped: a block its run cannot process
     *   now fails the run, it is never scheduled for later. Only the entry
     *   goes back to storage, never the run's runtime references.
     */
    public restoreQueuedEntry(
        run: BlockRun,
        strategy: AValidationStrategy
    ): void {
        if (run.stateProof) return;
        const { entry } = run;
        if (this.isPastBlock(entry.block)) {
            this.settlePastBlock(entry, strategy);
            return;
        }

        if (this.pausedEntries.has(entry.block.forkId)) {
            this.holdPaused(entry);
            return;
        }
        this.stateManager.storage.queues.restoreEntry(entry);
        const hash = entry.block.hash;
        if (this.scheduleQueueTimeout(hash)) return;

        // Deadline already crossed while dequeued: evict via a task, not inline.
        this.scheduleFatalTask(
            () => this.queueTimeout(hash),
            `BlockQueueManager.queueTimeout (restore past deadline) - ${hash}`
        );
    }

    /**
     * Keeps a dequeued `entry` of a fork at its milestone bound, a posted
     * block included: nothing runs on the fork, which waits for its bound
     * dispute. A paused fork holds it; otherwise it goes back with no
     * new timeout, and a drain once the bound is gone runs it.
     */
    public keepAtBound(entry: QueuedBlockEntry): void {
        if (this.pausedEntries.has(entry.block.forkId)) {
            this.holdPaused(entry);
            return;
        }
        this.stateManager.storage.queues.restoreEntry(entry);
    }

    /**
     * Whether `entry` (a retained block's confirmation) waits for the end
     * of a freeze: a frozen proof takes no signature, so the entry waits in
     * the current fork's paused queue and merges after the unfreeze.
     */
    public isHeldWhileFrozen(entry: QueuedBlockEntry): boolean {
        const { forkId } = entry.block;
        if (
            forkId !== this.stateManager.forkId ||
            !this.stateManager.stateProof.isFrozen(forkId)
        )
            return false;
        this.holdPaused(entry);
        return true;
    }

    /**
     * The final point of `forkId` moved up: its compaction can free the
     * milestone bound, so the entries kept there (`keepAtBound`) drain.
     */
    public onFinalityAdvanced(forkId: ForkId): void {
        if (!this.stateManager.stateProof.isAtMilestoneBound(forkId))
            this.scheduleQueueExecution(forkId);
    }

    /**
     * Drops a queued entry on a fork this node left
     * (`ValidationService.isKnownStaleForkLocally`), with no sync. Its
     * sources sent it before this node left the fork, so none is punished,
     * however late the entry is processed.
     */
    public isSettledAsOldEntry(entry: QueuedBlockEntry): boolean {
        if (
            !this.stateManager.validationService.isKnownStaleForkLocally(
                entry.block.forkId
            )
        )
            return false;
        this.logOldForkDrop(entry.block, "sent before this node left the fork");
        return true;
    }

    /**
     * Whether the opening of the selected channel can still land: a live
     * attempt negotiates or observes it, the channel is not seen open and no
     * fork is installed. Every block that arrives now waits in the queue.
     */
    public isOpeningAttemptPending(): boolean {
        const sm = this.stateManager;
        return (
            sm.forkId === ZeroHash &&
            sm.status === Status.NOT_OPENED &&
            sm.p2pManager.localRpc.openChannelNegotiationService.hasLiveAttempt(
                sm.channelId
            )
        );
    }

    /**
     * The channel's opening never landed by its deadline: every queued
     * block, held or still timed, came from a peer that sent blocks of a
     * channel that does not exist. Blacklist those senders and drop the
     * entries.
     */
    public rejectPendingOpening(): void {
        if (!this.isOpeningPending()) return;
        const queues = this.stateManager.storage.queues;
        const hashes = new Set(this.timeoutHandles.keys());
        for (const held of this.pausedEntries.values())
            for (const hash of held) hashes.add(hash);
        const senders = new Set<Address>();
        for (const hash of hashes) {
            const entry = queues.getQueuedEntry(hash);
            if (!entry) continue;
            for (const peer of getSourcePeers(entry)) senders.add(peer);
        }
        this.clearAll();
        if (senders.size > 0)
            this.stateManager.p2pManager.disconnectAndBlacklistPeers(senders);
    }

    /**
     * The freeze of `forkId` ended (our dispute marker dropped): every
     * entry still waiting, timed or held, gets a full agreement time once
     * the drain finds the fork undisputed (`resume`), so frozen time never
     * counts against an entry.
     */
    public restartAfterFreeze(forkId: ForkId): void {
        if (forkId !== this.stateManager.forkId) return;
        this.endedFreezes += 1;
        this.pause(forkId);
        this.scheduleQueueExecution(forkId);
    }

    /**
     * Schedules a drain of `forkId`'s queue, while it is the current fork.
     * A drain of a paused fork that is no longer disputed resumes it.
     */
    public scheduleQueueExecution(forkId: ForkId): void {
        if (forkId !== this.stateManager.forkId) return;
        this.scheduleFatalTask(
            () => this.tryExecuteFromQueue(forkId),
            `BlockQueueManager.tryExecuteFromQueue - fork ${forkId}`
        );
    }

    /**
     * Drains the next height of the current fork. A disputed fork is
     * paused instead: its dequeued entries go back with no timeout and
     * nothing runs against its frozen view. At the milestone bound no
     * block runs either: the entries wait (`keepAtBound`), except past
     * ones, whose signatures can advance finality and free the bound.
     */
    private async tryExecuteFromQueue(forkId: ForkId): Promise<void> {
        // A scheduled forkId is not authority - a fork transition may have
        // landed since; the entries drain via the post-transition call.
        if (forkId !== this.stateManager.forkId) return;
        const entries = this.stateManager.storage.queues.tryDequeuePriority(
            forkId,
            this.stateManager.stateProof.getNextBlockHeight(forkId)
        );

        if (entries.length === 0 && !this.pausedEntries.has(forkId)) return;

        const isDisputed =
            await this.stateManager.validationService.isDisputedFork(
                forkId,
                this.stateManager.channelId
            );
        // a transition during the read cleared the fork's queue
        if (forkId !== this.stateManager.forkId) return;
        if (isDisputed) {
            this.pause(forkId);
            for (const entry of entries) this.holdPaused(entry);
            return;
        }
        if (this.pausedEntries.has(forkId)) {
            this.resume(forkId);
            // the dequeued ones get the full agreement time `resume` gives
            for (const entry of entries)
                entry.firstSeenAt = Clock.getTimeInSeconds();
        }

        if (this.stateManager.stateProof.isAtMilestoneBound(forkId)) {
            this.stateManager.stateProof.requestBoundDispute(forkId);
            this.settlePastAtBound(forkId, entries);
            return;
        }

        for (const entry of entries) {
            this.cancelQueueTimeout(entry.block.hash);
            this.scheduleQueuedEntryExecution(entry);
        }
    }

    /**
     * Settles every queued past entry of a fork at its milestone bound,
     * from the dequeued `entries` of the lowest height up. The others go
     * back once all heights are read, so none of them hides a past entry
     * above it.
     */
    private settlePastAtBound(
        forkId: ForkId,
        entries: QueuedBlockEntry[]
    ): void {
        const nextHeight =
            this.stateManager.stateProof.getNextBlockHeight(forkId);
        const kept: QueuedBlockEntry[] = [];
        while (entries.length > 0) {
            for (const entry of entries) {
                const strategy = this.stateManager.getActiveValidationStrategy(
                    entry.block
                );
                if (!this.isPastBlock(entry.block)) {
                    kept.push(entry);
                    continue;
                }
                this.cancelQueueTimeout(entry.block.hash);
                this.settlePastBlock(entry, strategy);
            }
            entries = this.stateManager.storage.queues.tryDequeuePriority(
                forkId,
                nextHeight
            );
        }
        for (const entry of kept) this.keepAtBound(entry);
    }

    /**
     * Consult the kill-period cache BEFORE scheduling (avoid task-queue pressure
     * under a junk flood), then hand off to the coalescing gate. Awaited from
     * ingest, but only cheap reads (cache, or the light client's proven
     * chain state) - never the reduction itself.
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
        const { isExpired } =
            await this.stateManager.reductionManager.isKillPeriodExpiredCached(
                currentForkId
            );
        if (isExpired) this.scheduleForkRecovery(currentForkId);
    }

    private scheduleForkRecovery(forkId: ForkId): void {
        if (this.recoveryScheduledForFork.has(forkId)) return; // coalesce
        this.recoveryScheduledForFork.add(forkId);
        this.timeoutManager.scheduleTask(
            () => DetachedPromises.collect(this.runForkRecovery(forkId)),
            0,
            `BlockQueueManager.runForkRecovery - fork ${forkId}`
        );
    }

    private async runForkRecovery(forkId: ForkId): Promise<void> {
        try {
            // scheduled for a disputed fork past its kill period: the
            // reduction checks the current fork and the chain's dispute
            // itself, and the period does not reopen. Idempotent
            // single-flight: on success `setGenesisState` transitions the
            // fork and the post-transition drain picks up queued blocks.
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

    /** `silentSources` proved nothing in the round the entry waited for: they are not asked again. */
    private async queueTimeout(
        blockHash: Hash,
        silentSources: ReadonlySet<Address> = new Set()
    ): Promise<void> {
        this.timeoutHandles.delete(blockHash);
        // Dequeue first: the timeout owns the entry it sees - no race with
        // other tasks. Copies arriving from here on pool into a fresh entry
        // that converges on its own.
        const entry = this.stateManager.storage.queues.removeBlock(blockHash);
        if (!entry) return;

        // only the current fork's dispute pauses its entries: an unfamiliar
        // fork is proven by its senders below. A freeze that began during
        // the chain read holds the entry too (`pause` no longer sees it).
        // A reduction during the read cleared the fork's queue: the
        // old-fork check below drops the entry
        const validation = this.stateManager.validationService;
        const endedFreezesBefore = this.endedFreezes;
        if (
            entry.block.forkId === this.stateManager.forkId &&
            ((await validation.isDisputedFork(
                entry.block.forkId,
                entry.block.channelId
            )) ||
                validation.isDisputedLocally(entry.block.forkId)) &&
            entry.block.forkId === this.stateManager.forkId
        ) {
            this.holdPaused(entry);
            return;
        }
        // a whole freeze began and ended during the chain read: as for
        // every entry still waiting at its end, the entry gets a full
        // agreement time
        if (
            this.endedFreezes !== endedFreezesBefore &&
            entry.block.forkId === this.stateManager.forkId
        ) {
            this.restartTimeout(entry);
            return;
        }
        // a fork this node left, also during the chain read above: no sync
        if (this.isSettledAsOldEntry(entry)) return;

        const strategy = this.stateManager.getActiveValidationStrategy(
            entry.block
        );
        if (this.isPastBlock(entry.block)) {
            this.settlePastBlock(entry, strategy);
            return;
        }

        // this node has not installed the channel's opening: an initial
        // participant waits for its opening event, so no sync judges the
        // block yet. The first installed fork resumes the entry
        // (`onForkTransition`); an ordinary attempt that ends without one
        // drops it (`onOpeningAttemptEnded`), a targeted one leaves it here
        if (this.isOpeningPending()) {
            this.holdPaused(entry);
            return;
        }

        if (entry.block.forkId !== this.stateManager.forkId) {
            // Unfamiliar fork (not current, not one this node left): ask
            // the senders to prove it once (`probeSources`).
            // This is separate expiry recovery after source admission
            // at ingress.
            this.logger.verbose(
                "queueTimeout - unknown fork, requesting sync from suppliers",
                {
                    expectedForkId: String(this.stateManager.forkId),
                    block: LoggerUtils.getBlockMetadata(
                        entry.block,
                        this.stateManager.stateProof
                    )
                }
            );
            this.probeSources(withoutSources(entry, silentSources));
            return;
        }

        if (
            entry.block.height <=
            this.stateManager.stateProof.getNextBlockHeight(entry.block.forkId)
        ) {
            this.scheduleQueuedEntryExecution(entry);
            return;
        }

        // at the milestone bound the fork waits for its bound dispute: the
        // entry stays queued with a new agreement time
        if (
            this.stateManager.stateProof.isAtMilestoneBound(entry.block.forkId)
        ) {
            this.restartTimeout(entry);
            return;
        }

        // Still in the future after the agreement window: ask the suppliers
        // to prove it, or drop it (already dequeued). An honest supplier's
        // lineage carries the block and syncs us up; one that does not
        // supplied junk and is excluded. A block posted as calldata can
        // always be re-read from the chain if it turns out to be needed.
        this.probeSources(withoutSources(entry, silentSources));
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

        const now = Clock.getTimeInSeconds();
        const remainingSeconds =
            this.timeConfig.agreementTime - (now - entry.firstSeenAt);

        if (remainingSeconds <= 0) return false;

        if (this.timeoutHandles.has(blockHash)) {
            this.cancelQueueTimeout(blockHash);
        }

        const handle = this.scheduleFatalTask(
            () => this.queueTimeout(blockHash),
            `BlockQueueManager.queueTimeout - fork ${entry.block.forkId} - block ${entry.block.height}`,
            remainingSeconds * 1000
        );
        this.timeoutHandles.set(blockHash, {
            forkId: entry.block.forkId,
            handle
        });
        return true;
    }

    /** Puts a dequeued `entry` back into its paused fork (`pause`). */
    private holdPaused(entry: QueuedBlockEntry): void {
        this.stateManager.storage.queues.restoreEntry(entry);
        this.pause(entry.block.forkId, entry.block.hash);
    }

    /**
     * Pauses `forkId`'s queue: every timeout of its entries stops, none
     * waits for a round of syncs any more, and `held` (a queued entry of the fork) waits with them, untimed, until
     * `resume`.
     */
    private pause(forkId: ForkId, held?: Hash): void {
        const hashes = held === undefined ? [] : [held];
        for (const [hash, timeout] of [...this.timeoutHandles]) {
            if (timeout.forkId !== forkId) continue;
            this.cancelQueueTimeout(hash);
            hashes.push(hash);
        }
        // the ones that wait for a round of syncs too
        for (const hash of [...(this.waitingForProbe ?? [])]) {
            const waiting =
                this.stateManager.storage.queues.getQueuedEntry(hash);
            if (waiting?.block.forkId !== forkId) continue;
            this.waitingForProbe!.delete(hash);
            hashes.push(hash);
        }
        // a fork with no entry has nothing to hold
        if (hashes.length === 0) return;
        let paused = this.pausedEntries.get(forkId);
        if (!paused) {
            paused = new Set();
            this.pausedEntries.set(forkId, paused);
            this.logger.verbose("Queue paused", { forkId });
        }
        for (const hash of hashes) paused.add(hash);
    }

    /**
     * Resumes a paused `forkId`: each entry still waiting gets a full
     * agreement time from now (time spent paused does not count) before
     * its timeout requests a proof.
     */
    private resume(forkId: ForkId): void {
        const paused = this.pausedEntries.get(forkId);
        if (!paused) return;
        this.pausedEntries.delete(forkId);
        for (const hash of paused) {
            const entry = this.stateManager.storage.queues.removeBlock(hash);
            if (entry) this.restartTimeout(entry);
        }
        this.logger.verbose("Queue resumed", {
            forkId,
            entryCount: paused.size
        });
    }

    private resumeAll(): void {
        for (const forkId of [...this.pausedEntries.keys()])
            this.resume(forkId);
    }

    /** Removes the whole queue, paused or not, with its timeouts. */
    private clearAll(): void {
        for (const hash of [...this.timeoutHandles.keys()])
            this.cancelQueueTimeout(hash);
        this.pausedEntries.clear();
        this.stateManager.storage.queues.clear();
    }

    /** Puts a dequeued `entry` back with a full agreement time from now. */
    private restartTimeout(entry: QueuedBlockEntry): void {
        this.stateManager.storage.queues.restoreEntry({
            ...entry,
            firstSeenAt: Clock.getTimeInSeconds()
        });
        this.scheduleQueueTimeout(entry.block.hash);
    }

    /** Removes `forkId`'s queue, paused or not, with its timeouts. */
    private clearFork(forkId: ForkId): void {
        this.pausedEntries.delete(forkId);
        const removedHashes =
            this.stateManager.storage.queues.clearFork(forkId);
        for (const hash of removedHashes) this.cancelQueueTimeout(hash);
        if (removedHashes.length > 0)
            this.logger.verbose("Cleared queued blocks of a left fork", {
                forkId,
                removedCount: removedHashes.length
            });
    }

    /**
     * Whether this node waits for the opening of its selected channel: no
     * fork is installed, and it is OPENED (the initial sync decides) or
     * NOT_OPENED with a live opening attempt of the
     * channel (its deadline decides, `isOpeningAttemptPending`).
     */
    private isOpeningPending(): boolean {
        const { forkId, status } = this.stateManager;
        return (
            (forkId === ZeroHash && status === Status.OPENED) ||
            this.isOpeningAttemptPending()
        );
    }

    /** Whether `forkId` is the current fork and this node knows its dispute: its queue waits paused. */
    private isFrozenCurrentFork(forkId: ForkId): boolean {
        return (
            forkId === this.stateManager.forkId &&
            this.stateManager.validationService.isDisputedLocally(forkId)
        );
    }

    private scheduleQueuedEntryExecution(entry: QueuedBlockEntry): void {
        this.scheduleFatalTask(
            () => this.executeQueuedEntry(entry),
            `BlockQueueManager.executeQueuedEntry - fork ${entry.block.forkId} - block ${entry.block.height}`
        );
    }

    private scheduleStoredBlockConfirmationMerge(
        entry: QueuedBlockEntry,
        strategy: AValidationStrategy
    ): void {
        this.scheduleFatalTask(
            () => this.handleStoredBlockConfirmationMerge(entry, strategy),
            `BlockQueueManager.handleStoredBlockConfirmationMerge - fork ${entry.block.forkId} - block ${entry.block.height}`
        );
    }

    /**
     * Runs `work` as a task. An internal error in it is fatal: no further
     * drain, merge or timeout follows it. A failure this runtime's own
     * disposal causes is only logged.
     */
    private scheduleFatalTask(
        work: () => Promise<void>,
        name: string,
        delayMs = 0
    ): ReturnType<typeof setTimeout> {
        return this.timeoutManager.scheduleTask(
            () =>
                work().catch((error) => {
                    throw this.stateManager.toFatal(error);
                }),
            delayMs,
            name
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

        // the strategy already punished the sources at fault: a verdict
        // never blacklists every source of the entry
        const shouldKeepConnection =
            await strategy.interpretFinalValidationResult(validationResult);
        P2pEventHooksUtils.notifyBlockConfirmationProcessed({
            blockHash: entry.block.hash,
            keepConnection: shouldKeepConnection,
            p2pEventHooks: this.stateManager.p2pEventHooks
        });
    }

    private async executeQueuedEntry(entry: QueuedBlockEntry): Promise<void> {
        if (this.isBlockStored(entry.block)) {
            await this.handleStoredBlockConfirmationMerge(
                entry,
                this.stateManager.getActiveValidationStrategy(entry.block)
            );
        } else {
            // The pipeline handles a fork that moved out from under this entry (as a
            // side effect: it restores the entry for a timeout sync, or drops it if
            // we've moved past it) - see `onBlockConfirmation`. A `false` here is a
            // genuine validation failure on the current fork.
            const shouldKeepConnection =
                await this.stateManager.blockIngestService.onBlockConfirmation({
                    entry
                });
            if (!shouldKeepConnection) {
                this.logger.warn(
                    "tryExecuteFromQueue - queued block failed canonical validation",
                    {
                        block: LoggerUtils.getBlockMetadata(
                            entry.block,
                            this.stateManager.stateProof
                        ),
                        sourcePeers: Array.from(getSourcePeers(entry))
                    }
                );
            }
        }
        // a drain takes one height: whatever verdict this entry got, the
        // next queued height drains now, not at its queue timeout. A throw
        // above propagates and starts no further drain
        this.scheduleQueueExecution(entry.block.forkId);
    }

    private cancelQueueTimeout(blockHash: Hash): void {
        const timeout = this.timeoutHandles.get(blockHash);
        if (!timeout) return;

        this.timeoutManager.cancelTask(timeout.handle);
        this.timeoutHandles.delete(blockHash);
    }

    /**
     * Ask every attributed source to prove the block's lineage, once each,
     * and not an author that did not send it: a peer stores a block before
     * it sends it, so an honest source can always prove it, while an old
     * block replayed to us would make its honest author cut us for asking.
     * `getProvenFork` syncs from each source, and each source is judged by
     * the fork its own sync proved (`judgeProvenSources`). The entry has
     * one execution owner: once every sync has ended, it runs its normal
     * validation once more with only what the provers of its fork
     * supplied, or it is dropped. A stored block merges its sources'
     * copies only after their relay is admitted
     * (`ValidationService.admitRelays`).
     * One round runs at a time, because one sync usually brings every other
     * waiting block too: an entry that expires during a round goes back to
     * the queue and is checked again at its end (`recheckWaitingEntries`).
     * The round is detached work: a failure rejects unhandled, which is
     * fatal.
     */
    private probeSources(entry: QueuedBlockEntry): void {
        const sources = getSourcePeers(entry);
        if (sources.size === 0) return;
        if (this.waitingForProbe) {
            this.stateManager.storage.queues.restoreEntry(entry);
            this.waitingForProbe.add(entry.block.hash);
            return;
        }
        this.waitingForProbe = new Set();
        DetachedPromises.collect(this.runProbe(entry, [...sources]));
    }

    /** One round: syncs from every source of `entry`, judges them, then checks the entries that waited. */
    private async runProbe(
        entry: QueuedBlockEntry,
        sources: readonly Address[]
    ): Promise<void> {
        const { block } = entry;
        // judged before the syncs, which can delete the fork
        const wasUnfamiliar = this.isUnfamiliarFork(block.forkId);
        const provenForks = await Promise.all(
            sources.map((source) => this.getProvenFork(source, block))
        );
        // the syncs can have closed or aborted the channel: the queue ends
        // with it
        if (!this.stateManager.validationService.isChannelEngaged()) {
            this.waitingForProbe = undefined;
            return;
        }
        const excluded = await this.judgeProvenSources(
            block,
            sources,
            provenForks,
            wasUnfamiliar
        );
        if (excluded !== undefined)
            this.scheduleQueuedEntryExecution(withoutSources(entry, excluded));
        this.recheckWaitingEntries(
            new Set(sources.filter((_, i) => provenForks[i] === undefined))
        );
    }

    /**
     * Ends the round: the entries that waited expire again, in their order,
     * so what the round's syncs brought settles or runs them before any new
     * sync. A source that proved nothing in the round (`silentSources`)
     * gave its answer for all of them: one silence costs it one strike, and
     * its other blocks do not hold up the blocks of honest sources.
     */
    private recheckWaitingEntries(silentSources: ReadonlySet<Address>): void {
        const waiting = this.waitingForProbe ?? [];
        this.waitingForProbe = undefined;
        this.scheduleFatalTask(async () => {
            // one that got a new timeout meanwhile keeps it
            for (const hash of waiting)
                if (!this.timeoutHandles.has(hash))
                    await this.queueTimeout(hash, silentSources);
        }, "BlockQueueManager.recheckWaitingEntries");
    }

    /**
     * Judges each source of `block` by the fork its own sync proved latest
     * (`provenForks`, by source; undefined when the sync did not verify),
     * not by the fork this node is on once every sync has ended. A source
     * that proved the block's fork is never punished. A source that proved
     * another fork sent the block before this node left that fork, when
     * the fork was current before the syncs: no verdict; on a fork
     * unfamiliar before the syncs (`wasUnfamiliar`), it failed to prove the
     * fork it announced as the latest at its height, also when its own
     * proof deleted that fork: it is punished
     * (`MembershipService.punishOffenders`). The block runs on when a
     * source proved its fork and that fork is still current: the result is
     * the sources it runs without. Undefined when it is dropped.
     */
    private async judgeProvenSources(
        block: Block,
        sources: readonly Address[],
        provenForks: readonly (ForkId | undefined)[],
        wasUnfamiliar: boolean
    ): Promise<ReadonlySet<Address> | undefined> {
        const otherForkProvers = new Set<Address>();
        const excluded = new Set<Address>();
        sources.forEach((source, index) => {
            const provenForkId = provenForks[index];
            if (provenForkId === block.forkId) return;
            excluded.add(source);
            if (provenForkId !== undefined) otherForkProvers.add(source);
        });
        // the sources are unique: one not excluded proved the block's fork
        const hasBlockForkProver = excluded.size < sources.length;
        const isRunning =
            hasBlockForkProver && block.forkId === this.stateManager.forkId;
        if (hasBlockForkProver && !isRunning)
            this.logOldForkDrop(
                block,
                "this node left the fork after its sync"
            );
        if (!hasBlockForkProver && otherForkProvers.size > 0)
            this.logOldForkDrop(
                block,
                wasUnfamiliar
                    ? "its fork was not proven the latest"
                    : "sent before this node left the fork"
            );
        if (wasUnfamiliar && otherForkProvers.size > 0)
            await this.stateManager.membershipService.punishOffenders(
                otherForkProvers,
                "did not prove the fork of the block it sent"
            );
        return isRunning ? excluded : undefined;
    }

    /**
     * "Prove the block you sent": a sync of the latest fork from `source`,
     * at the block's height or above when the block is on that fork. The
     * fork the source's checked proof proved latest (also when this node
     * did not install it), or undefined when nothing was proven. A proven
     * fork other than the block's makes the block an old-fork block. The
     * sync judges the source itself.
     */
    private async getProvenFork(
        source: Address,
        block: Block
    ): Promise<ForkId | undefined> {
        const result =
            await this.stateManager.p2pManager.localRpc.spectateService.requestSync(
                source,
                block.channelId,
                block.forkId,
                block.height
            );
        return result.provenForkId;
    }

    private isBlockForThisChannel(block: Block): boolean {
        return (
            channelKey(block.channelId) ===
            channelKey(this.stateManager.channelId)
        );
    }

    /** Settles `block` when this node is past it (`isPastBlock`). */
    private isSettledAsPast(
        block: Block,
        queueOptions: QueueBlockOptions,
        strategy: AValidationStrategy
    ): boolean {
        if (!this.isPastBlock(block)) return false;
        this.settlePastBlock(
            this.stateManager.storage.queues.createEntry(block, queueOptions),
            strategy
        );
        return true;
    }

    /**
     * A network copy that arrives on a fork this node left: dropped with no
     * sync. Within the grace period at its arrival (`isInGracePeriod`) the
     * block may have been in flight at the fork change, and its sender is
     * not punished; after it, the sender is (`MembershipService.punishOffenders`). Judged at
     * this arrival, so a late processing never turns it into a violation.
     */
    private async settleOldForkArrival(
        block: Block,
        sender: Address
    ): Promise<void> {
        if (this.isInGracePeriod()) {
            this.logOldForkDrop(block, "arrived within the grace period");
            return;
        }
        this.logOldForkDrop(block, "arrived after the grace period");
        await this.stateManager.membershipService.punishOffenders(
            new Set([sender]),
            "sent an old-fork block after the grace period"
        );
    }

    /**
     * The old-fork grace period, one agreement time from the latest fork's
     * genesis timestamp. It needs block zero in the canonical proof: an
     * authenticated genesis timestamp, as an anchor past genesis prunes
     * block zero. Pruning block zero ends it, even with time left.
     */
    private isInGracePeriod(): boolean {
        const sm = this.stateManager;
        const genesis = sm.stateProof.getGenesis(sm.forkId);
        return (
            genesis !== undefined &&
            sm.stateProof.getBlock(sm.forkId, 0) !== undefined &&
            Clock.getTimeInSeconds() <=
                genesis.timestamp + this.timeConfig.agreementTime
        );
    }

    private logOldForkDrop(block: Block, reason: string): void {
        this.logger.verbose(
            "Dropping a block on a fork that is not the latest",
            {
                forkId: String(this.stateManager.forkId),
                reason,
                block: LoggerUtils.getBlockMetadata(
                    block,
                    this.stateManager.stateProof
                )
            }
        );
    }

    /**
     * Whether `forkId` is neither the current fork nor one this node left:
     * only a sync from its senders can prove it.
     */
    private isUnfamiliarFork(forkId: ForkId): boolean {
        return (
            forkId !== this.stateManager.forkId &&
            !this.stateManager.validationService.isKnownStaleForkLocally(forkId)
        );
    }

    private isBlockStored(block: Block): boolean {
        return this.stateManager.stateProof.getBlock(block.hash) !== undefined;
    }
}
