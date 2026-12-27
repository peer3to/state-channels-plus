import Clock from "@/Clock";
import { StateSnapshot } from "@/models";
import type StateManager from "@/stateManager/StateManager";
import type { ParticipantChanges } from "@/stateProof/types";
import { Status } from "@/types";
import { isCommittedParticipantStatus } from "@/types/flags";
import type { Address, ForkId } from "@/types/types";
import { addressesEqual, DetachedPromises, Logger } from "@/utils";
import { config } from "@/utils/config";
import { errorMessage } from "@/utils/errorMessage";
import {
    isRefusedSubmission,
    tryDecodeCustomError
} from "@/utils/evmErrorHandler";
import type { StateSnapshotStruct } from "@typechain-types/contracts/V1/types/DataTypes";

/**
 * Chain refusals of an exit post: the snapshot has not consumed the inbound
 * head, another post or a later reduction landed first, the fork is
 * disputed (the leave's dispute settles it), or a 0-participant fork was
 * already closed by an earlier post.
 */
const EXIT_POST_REFUSALS = [
    "RaceConditionPendingInboundNotConsumed",
    "RaceConditionBlockHeightTooOld",
    "RaceConditionSnapshotForkMismatch",
    "RaceConditionSnapshotUpdateNotLatestFork",
    "RaceConditionSnapshotUpdateDisputedFork",
    "RaceConditionGenesisTimestampNotAvailable"
] as const;

/** This runtime's exit, from a leave request or from its own exit block. */
export type LeaveChannelState = {
    forkId: ForkId;
    isLeaveRequested: boolean;
    isLeaveTurnTaken: boolean;
    isExitBlockCommitted: boolean;
};

/**
 * Owns this runtime's membership end. A leave offers the leaver's next turn
 * to the application (`onLeaveTurn`) to author its exit. Once the exit block
 * is committed, each finalized block posts the latest state snapshot: any
 * posted snapshot that includes the exit lands it. Every dispute of an
 * exiting signer carries its self-removal (the force-exit flag), and the
 * leave watchdog starts one; a new membership of the runtime clears the
 * flag. A reduction that leaves no participant is posted by the leaver once
 * installed: no member is left to post it, and only that post closes the
 * channel. Once the runtime observes that it is in neither the local state
 * nor the chain's membership it drops to SYNCED.
 * Every drop of a member or pending joiner to SYNCED, whatever caused it
 * (a leave, a removal, a refused or expired join), emits `onLeftChannel`.
 */
export default class LeaveChannelService {
    private readonly logger: Logger;
    private exit?: LeaveChannelState;
    private watchdog?: ReturnType<typeof setTimeout>;
    // one exit post runs at a time; a finalized block during it posts once more
    private isPosting = false;
    private isPostQueued = false;
    // finality lags: the self-removal dispute does not wait for a join
    private isExitForced = false;
    // one membership check runs at a time; at most one more waits behind it
    private checks: Promise<void> = Promise.resolve();
    // the waiting check: its own outcome, a failure included
    private queuedCheck?: Promise<void>;

    constructor(
        private readonly stateManager: StateManager,
        logger: Logger
    ) {
        this.logger = logger.child({ component: "LeaveChannel" });
        const events = stateManager.events;
        const check = () => this.requestCheck();
        events.on("p2pEventHooks", "onBlockFinalized", () =>
            this.postLatestSnapshot()
        );
        events.on("p2pEventHooks", "onSetState", check);
        events.on("p2pEventHooks", "onStatusChanged", (oldStatus, status) =>
            this.onStatusChanged(oldStatus, status)
        );
        events.on("eventHandler", "onStateSnapshotUpdated", (_, snapshot) => {
            const isListed = stateManager.membershipService.includesSigner(
                snapshot.snapshotData.participants as Address[]
            );
            // a snapshot that still lists this signer removed no
            // one: only a pending exit checks it
            if (!this.exit && isListed) return;
            if (!isListed)
                void this.enqueue(() => this.dropIfRemovedWhileAway(snapshot));
            this.requestCheck();
        });
        // no check on `onChannelStorageCleared`: the snapshot event of the same
        // post follows it, and its anchor adoption must see the pending exit
        events.on("eventHandler", "onDisputeReducedResultCommitted", check);
    }

    public get state(): LeaveChannelState | null {
        return this.exit ? { ...this.exit } : null;
    }

    /**
     * Whether `anchor` confirms this runtime's exit: a committed block of the
     * anchor's fork processed the exit (requested, forced or written by the
     * application), and the anchor no longer lists this signer.
     */
    public isExitConfirmedBy(anchor: StateSnapshot): boolean {
        const exit = this.exit;
        return (
            exit !== undefined &&
            exit.isExitBlockCommitted &&
            exit.forkId === anchor.forkID &&
            !this.stateManager.membershipService.includesSigner(
                anchor.snapshotData.participants
            )
        );
    }

    public assertOperationAllowed(operation: string): void {
        if (this.isLeaving)
            throw new Error(
                `${operation} is unavailable while terminal channel leave is pending`
            );
    }

    /** Starts this runtime's leave; `onLeftChannel` reports its end. */
    public leaveChannel(): void {
        if (this.isLeaving) return;
        if (
            !this.exit &&
            !isCommittedParticipantStatus(this.stateManager.status)
        ) {
            // nothing to leave
            this.stateManager.p2pEventHooks.onLeftChannel?.();
            return;
        }
        (this.exit ?? this.startExit()).isLeaveRequested = true;
        this.requestCheck();
    }

    /**
     * Finality lags (the last milestone is full at the chain's block bound,
     * or the proof reached its byte threshold with no final point a post
     * could advance the anchor to): this member leaves and starts its
     * self-removal dispute at once, with no authoring pause. Requested on
     * the side by the proof growth, at every change while it holds: a
     * forced exit runs once per membership, and a new membership after its
     * end forces again. Nothing when this node cannot exit the fork now
     * (not active, not a committed participant).
     */
    public forceExit(forkId: ForkId): void {
        const sm = this.stateManager;
        if (this.isExitForced) return;
        if (
            !sm.isActiveFork(forkId) ||
            !isCommittedParticipantStatus(sm.status)
        )
            return;
        this.logger.warn(
            "Finality lags (milestone block bound or proof bytes with nothing to post): force exit",
            {
                forkId
            }
        );
        (this.exit ?? this.startExit()).isLeaveRequested = true;
        this.isExitForced = true;
        this.armWatchdog(0);
    }

    /** Whether the leaver's turn goes to the application to author its exit. */
    public shouldTakeLeaveTurn(nextToWrite: Address): boolean {
        const exit = this.exit;
        if (
            !exit?.isLeaveRequested ||
            exit.isLeaveTurnTaken ||
            exit.isExitBlockCommitted ||
            !addressesEqual(nextToWrite, this.stateManager.signerAddress)
        )
            return false;
        exit.isLeaveTurnTaken = true;
        return true;
    }

    /**
     * A committed block of `forkId`; the signer's own exit block records its
     * exit on that fork, also an exit requested on an earlier fork.
     */
    public onBlockCommitted(
        participantChanges: ParticipantChanges,
        forkId: ForkId
    ): void {
        // a signer that already left has no exit to start
        if (
            !participantChanges.left.has(this.stateManager.signerAddress) ||
            !isCommittedParticipantStatus(this.stateManager.status)
        )
            return;
        const exit = this.exit ?? this.startExit(forkId);
        exit.forkId = forkId;
        exit.isExitBlockCommitted = true;
    }

    private get isLeaving(): boolean {
        return this.exit?.isLeaveRequested === true;
    }

    private startExit(
        forkId: ForkId = this.stateManager.forkId
    ): LeaveChannelState {
        const sm = this.stateManager;
        const exit: LeaveChannelState = {
            forkId,
            isLeaveRequested: false,
            isLeaveTurnTaken: false,
            isExitBlockCommitted: false
        };
        this.exit = exit;
        // every dispute of this signer now carries its self-removal; a
        // started exit is never retracted, only a new membership clears it
        sm.storage.forceExit.setForceExit(true);
        this.armWatchdog(config.LEAVE_CHANNEL_WATCHDOG_MS);
        return exit;
    }

    /** Queues a membership check, unless one is waiting. */
    private requestCheck(): void {
        if (this.queuedCheck) return;
        this.queuedCheck = this.enqueue(() => {
            this.queuedCheck = undefined;
            return this.checkLeft();
        });
    }

    /**
     * Runs `task` after the queued checks. A failed check is fatal
     * (reported once, here), unless this runtime's own disposal caused it:
     * every later check fails with it unrun, so nothing that waits on a
     * check, such as the watchdog's dispute, runs.
     */
    private enqueue(task: () => Promise<void>): Promise<void> {
        const check = this.checks.then(() =>
            task().catch((error) => {
                throw this.stateManager.toFatal(error);
            })
        );
        this.checks = check;
        DetachedPromises.observe(check, () => undefined);
        return check;
    }

    /**
     * Ends the membership of a peer whose fork the chain settled while it was
     * away: a snapshot update removed this signer, the peer never installed
     * that snapshot, so its local participants are stale and still list it,
     * and the chain no longer lists it either. `checkLeft` cannot see this,
     * because it reads the local participants. Recovering the new fork
     * locally is deferred (FIND-RUNTIME-4-5ZZD5T).
     */
    private async dropIfRemovedWhileAway(
        snapshot: StateSnapshotStruct
    ): Promise<void> {
        const sm = this.stateManager;
        // a pending joiner is not listed until its join lands: its join
        // service ends that membership
        if (
            this.exit ||
            sm.status !== Status.PARTICIPATING ||
            sm.channelJoinService.isJoinInProgress()
        )
            return;
        const hash = StateSnapshot.from(snapshot).hash;
        if (sm.stateProof.getSnapshot(hash)) return;
        if (await sm.membershipService.isSignerOnChain()) return;
        this.logger.warn(
            "Removed by a snapshot this peer never installed: leaving",
            { forkId: sm.forkId, snapshotForkId: snapshot.forkId }
        );
        sm.membershipService.dropMembership();
    }

    /** Ends the membership once it is gone from the local state and the chain. */
    private async checkLeft(): Promise<void> {
        const sm = this.stateManager;
        const membership = sm.membershipService;
        if (!this.exit && !isCommittedParticipantStatus(sm.status)) return;
        // a tracked join ends the membership itself: seated, refused,
        // expired, or dropped by an installed state
        if (sm.channelJoinService.isJoinInProgress()) return;
        const participants = await sm.getParticipantsCurrent();
        if (membership.includesSigner(participants)) {
            const exit = this.exit;
            // a new fork that keeps the signer: an exit block of the
            // replaced fork no longer holds; a started exit leaves there. A
            // drop to SYNCED during the read already ended the exit.
            if (
                !exit ||
                sm.forkId === exit.forkId ||
                !isCommittedParticipantStatus(sm.status)
            )
                return;
            const wasForced = this.isExitForced;
            this.endExit();
            this.startExit().isLeaveRequested = true;
            // the replaced fork's forced exit ignored the new fork's
            // request: the new fork forces again while its finality lags
            if (wasForced) sm.stateProof.recheckGrowth(sm.forkId);
            return;
        }
        if (await membership.isSignerOnChain()) {
            // an installed reduction that left no participant: only its
            // fork post closes the channel, and no member is left to post it
            if (this.exit && participants.length === 0) this.postSnapshot();
            return;
        }
        // onStatusChanged below ends the exit and emits onLeftChannel
        membership.dropMembership();
    }

    /**
     * A member or pending joiner that becomes SYNCED left, whatever ended
     * the membership: its leave, a removal, a refused or expired join. A new
     * membership (a join, or the opening of a channel) does not carry the
     * ended one's self-removal; a state that lists a leaver again without a
     * join is no new membership and keeps it.
     */
    private onStatusChanged(oldStatus: Status, status: Status): void {
        const wasMember = isCommittedParticipantStatus(oldStatus);
        if (wasMember && status === Status.SYNCED) {
            this.endExit();
            this.logger.info("Left the channel");
            this.stateManager.p2pEventHooks.onLeftChannel?.();
        } else if (isNewMembership(oldStatus, status)) {
            this.stateManager.storage.forceExit.setForceExit(false);
        }
        this.requestCheck();
    }

    private postLatestSnapshot(): void {
        if (this.exit?.isExitBlockCommitted) this.postSnapshot();
    }

    private postSnapshot(): void {
        // the block finalized during a post can be the one that lands the
        // exit, and a leaver commits no later block to post again: it posts
        // once more after this post, unless this post landed the exit
        if (this.isPosting) {
            this.isPostQueued = true;
            return;
        }
        this.isPosting = true;
        // scheduled like a block post: the task tracks the post, so disposal
        // bounds its wait. A failure that is no chain or node refusal is
        // fatal: it is rethrown as an unhandled rejection. Not
        // DetachedPromises.observeFatal: that also collects the post, and
        // teardown would then wait on a post still waiting for its receipt,
        // past the disposal bound.
        this.stateManager.timeoutManager.scheduleTask(
            () => {
                const post = this.postExitSnapshot();
                void post.catch((error: unknown) => {
                    throw error;
                });
                return post.catch(() => undefined);
            },
            0,
            "exit snapshot post"
        );
    }

    /**
     * One exit post. A chain refusal (e.g. an inbound message the snapshot
     * has not consumed), or the node's refusal of the transaction at
     * submission (e.g. the sender cannot pay its fee), lands nothing and is
     * logged: the next finalized block, or the one queued during this post,
     * posts again; the post of a state that leaves no participant (the last
     * member's exit block, or an installed reduction that left none), refused
     * by the node with nothing queued, runs the check again one block later.
     * Any other failure rejects.
     */
    private async postExitSnapshot(): Promise<void> {
        const sm = this.stateManager;
        let posted: StateSnapshot | undefined;
        // refused at submission from a state with no participant: no member
        // finalizes a block to post again
        let isLeftWithoutPoster = false;
        try {
            posted = await sm.snapshotUpdateService.postStateSnapshotWait(
                sm.forkId
            );
        } catch (error) {
            if (isRefusedSubmission(error)) {
                // read while this post still counts as running: a trigger
                // meanwhile queues its follow-up
                isLeftWithoutPoster =
                    (await sm.getParticipantsCurrent()).length === 0;
                this.logger.info(
                    "The node refused the exit snapshot post at submission",
                    { error: errorMessage(error) }
                );
            } else {
                const refusal = tryDecodeCustomError(error)?.name;
                if (!EXIT_POST_REFUSALS.some((name) => name === refusal))
                    throw error;
                this.logger.info("The chain refused the exit snapshot post", {
                    refusal
                });
            }
        } finally {
            this.isPosting = false;
        }
        // only a post that landed or a recognized refusal (chain or node) gets
        // its follow-up: one queued during this post, or one this post joined
        // that was prepared before the latest final point (a growth post in
        // flight)
        if (!this.isPostQueued && !this.isBehindFinalPoint(posted)) {
            // the check posts it again on the next block
            if (isLeftWithoutPoster)
                sm.timeoutManager.scheduleTask(
                    () => this.requestCheck(),
                    Clock.getBlockSpanMs(1),
                    "exit snapshot post resend"
                );
            return;
        }
        this.isPostQueued = false;
        // a posted snapshot that drops this signer landed the exit
        const hasExitLanded =
            posted !== undefined &&
            !sm.membershipService.includesSigner(
                posted.snapshotData.participants as Address[]
            );
        if (hasExitLanded) return;
        // one follow-up per queued trigger: an exit block posts again; a
        // reduction that left no participant posts from the check
        if (this.exit?.isExitBlockCommitted) this.postSnapshot();
        else this.requestCheck();
    }

    /** Whether `posted` is older than the active fork's final point. */
    private isBehindFinalPoint(posted: StateSnapshot | undefined): boolean {
        const sm = this.stateManager;
        const finalPoint = sm.stateProof.getFinalPoint(sm.forkId);
        return (
            posted !== undefined &&
            finalPoint !== undefined &&
            posted.isLower(finalPoint.snapshot)
        );
    }

    /**
     * A member disputes its own removal. A pending join waits another
     * watchdog (it lands, or its expiry ends it), unless the exit was forced:
     * a lagging finality is disputed at once. A fork that takes no dispute
     * of ours any more ends the attempt quietly unless its reduction would miss
     * our view: the reduction or the exit snapshot continues the leave. An upload of ours in flight is not an
     * accepted dispute: the dispute manager waits for it and uploads again
     * unless it landed.
     */
    private async onWatchdog(): Promise<void> {
        this.watchdog = undefined;
        const exit = this.exit;
        if (!exit) return;
        const sm = this.stateManager;
        // a join in progress lands (forced in if needed) or ends first
        if (!this.isExitForced && sm.channelJoinService.isJoinInProgress())
            return this.armWatchdog(config.LEAVE_CHANNEL_WATCHDOG_MS);
        // the chain can hold the exit before this runtime observed it: the
        // check ends a settled exit, a restarted one has its own watchdog. A
        // failed check is fatal: no dispute follows it
        this.requestCheck();
        await this.queuedCheck;
        if (this.exit !== exit) return;
        this.logger.info("Starting the leave's self-removal dispute", {
            forkId: exit.forkId
        });
        await sm.disputeManager.dispute(exit.forkId);
    }

    private armWatchdog(delayMs: number): void {
        this.cancelWatchdog();
        this.watchdog = this.stateManager.timeoutManager.scheduleTask(
            () => DetachedPromises.observeFatal(this.onWatchdog()),
            delayMs,
            "channel leave watchdog"
        );
    }

    private cancelWatchdog(): void {
        if (!this.watchdog) return;
        this.stateManager.timeoutManager.cancelTask(this.watchdog);
        this.watchdog = undefined;
    }

    private endExit(): void {
        if (!this.exit) return;
        this.cancelWatchdog();
        this.exit = undefined;
        this.isExitForced = false;
    }
}

/** A join (a pending joiner) or a channel opening starts a new membership; SYNCED to a member without a join does not. */
function isNewMembership(oldStatus: Status, status: Status): boolean {
    if (isCommittedParticipantStatus(oldStatus)) return false;
    if (status === Status.PENDING_PARTICIPANT) return true;
    return status === Status.PARTICIPATING && oldStatus !== Status.SYNCED;
}
