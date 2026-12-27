import { SyncVerdict } from "./syncVerdict";
import type { ChainSnapshotAndForkDispute } from "@/agreementManager/AgreementManager";
import Clock from "@/Clock";
import type P2PManager from "@/P2PManager";
import { Status } from "@/types";
import type { Address, ChecksumAddress } from "@/types/types";
import { DetachedPromises, getChecksumAddress } from "@/utils";
import type { Logger } from "@/utils";

type Timer = ReturnType<typeof setTimeout>;

/**
 * This runtime's one initial sync: from observing the channel open until a
 * participant synced it, the status left OPENED, or it failed and aborted
 * the channel. It asks one participant at a time and owns every retry.
 *
 * - A participant that is still syncing itself, or whose proof gives no
 *   verdict, is no failure: the next one is asked, and this one again after
 *   one agreement time.
 * - Once the sync crossed a reduction, only a "still syncing" reply is no
 *   failure: every connected participant is asked once, then the first that
 *   replied so once more, one agreement time after its reply. That final
 *   ask must succeed.
 * - A participant that serves the fork the last reduction replaced, in the
 *   grace period after it, is no failure in any ask: the next one is asked,
 *   and this one again when the grace period ends.
 * - Every other result fails the sync at once, no answer and a lost
 *   connection included.
 * - Without a connected peer at the start, the first one has two agreement
 *   times to connect; otherwise the channel is aborted and nobody is blamed.
 * - Two agreement times after that first connection (or after the start, with
 *   a peer connected before it), nothing new starts. The participant check or
 *   sync that runs then ends first: a verified sync succeeds, anything else
 *   aborts.
 *
 * It runs once: a new connection to a channel takes a new runtime.
 */
class InitialSync {
    private readonly stateManager: P2PManager["stateManager"];
    private readonly logger: Logger;
    private isSettled = false;
    private resolveSettled!: () => void;
    private readonly settled = new Promise<void>((resolve) => {
        this.resolveSettled = resolve;
    });
    // This node observed the channel open: asking is allowed.
    private isStarted = false;
    // Runs from the start until the first peer connection.
    private connectionDeadline?: Timer;
    // Runs from the first peer connection at or after the start, once.
    private syncDeadline?: Timer;
    // The sync deadline passed: no check, sync or retry starts any more.
    private isExpired = false;
    // Connected peers to check and ask at their turn.
    private readonly waiting = new Set<ChecksumAddress>();
    // Participants not to ask when they connect again, each with the timer
    // of its next ask, if it has one.
    private readonly asked = new Map<ChecksumAddress, Timer | undefined>();
    private isAsking = false;
    // The chain's snapshot and its fork's dispute status before the first
    // request: a reduction is crossed relative to it.
    private chainAtStart?: ChainSnapshotAndForkDispute;
    // The first participant that replied "still syncing" after a reduction:
    // its next ask is the final one.
    private firstResponder?: ChecksumAddress;

    constructor(private readonly p2pManager: P2PManager) {
        this.stateManager = p2pManager.stateManager;
        this.logger = this.stateManager.logger.child({
            component: "InitialSync"
        });
        // chain genesis can supply the state before any participant does
        this.stateManager.events.on(
            "p2pEventHooks",
            "onStatusChanged",
            (oldStatus) => {
                if (oldStatus === Status.OPENED && this.isStarted)
                    this.settle();
            }
        );
    }

    /**
     * This node observed the channel open: starts the initial sync, once.
     * With a peer already connected the sync deadline starts now, otherwise
     * the connection deadline. Resolves when
     * the initial sync settles, whatever its outcome; an abort made elsewhere
     * leaves it to the runtime's disposal.
     */
    public start(): Promise<void> {
        if (!this.isSettled && !this.isStarted) {
            this.isStarted = true;
            if (this.p2pManager.getConnectedPeers().size > 0)
                this.startSyncDeadline();
            else this.startConnectionDeadline();
            // peers that connected before the start
            DetachedPromises.collect(this.askNext());
        }
        return this.settled;
    }

    /**
     * A peer completed its handshake while the channel is OPENED. The first
     * one after the start starts the sync deadline. Asks it at once when the initial
     * sync started and no other ask runs, and resolves after that ask;
     * otherwise the peer waits for its turn and this resolves now.
     */
    public onPeerConnected(peerAddress: Address): Promise<void> {
        if (!this.isSettled) {
            this.waiting.add(getChecksumAddress(peerAddress));
            if (this.isStarted) this.startSyncDeadline();
        }
        return this.askNext();
    }

    private startConnectionDeadline(): void {
        this.connectionDeadline = this.stateManager.timeoutManager.scheduleTask(
            () => this.fail("no peer connected in time"),
            this.limitMs,
            "InitialSync - connection deadline"
        );
    }

    /** Ends the connection deadline; a later call never restarts or extends the sync deadline. */
    private startSyncDeadline(): void {
        if (this.syncDeadline) return;
        this.cancel(this.connectionDeadline);
        this.syncDeadline = this.stateManager.timeoutManager.scheduleTask(
            () => {
                this.isExpired = true;
                if (!this.isAsking) this.failExpired();
            },
            this.limitMs,
            "InitialSync - deadline"
        );
    }

    /**
     * Asks the next peer, then goes on detached. A read or sync that this
     * runtime's own disposal cuts is no failure; any other failure is fatal.
     */
    private async askNext(): Promise<void> {
        if (!this.isStarted || this.isAsking || this.isSettled) return;
        if (this.isExpired) return;
        const participant = this.takeNext();
        if (!participant) return;
        this.isAsking = true;
        try {
            await this.ask(participant);
        } catch (error) {
            if (this.p2pManager.isDisposed) return;
            // the deadline passed while the ask ran: it aborts too, once
            // this failure surfaced
            if (this.isExpired)
                this.stateManager.timeoutManager.scheduleTask(
                    () => this.failExpired(),
                    0,
                    "InitialSync - deadline after a failed ask"
                );
            throw error;
        } finally {
            this.isAsking = false;
        }
        // the deadline passed while the check or sync ran
        if (this.isExpired) return this.failExpired();
        DetachedPromises.collect(this.askNext());
    }

    /** The next waiting peer; the due final ask only when no other waits. */
    private takeNext(): ChecksumAddress | undefined {
        const first = this.firstResponder;
        for (const peer of this.waiting) {
            if (peer === first) continue;
            this.waiting.delete(peer);
            if (!this.asked.has(peer)) return peer;
        }
        return first && this.waiting.delete(first) && !this.asked.has(first)
            ? first
            : undefined;
    }

    private async ask(participant: ChecksumAddress): Promise<void> {
        const isFinalAsk = participant === this.firstResponder;
        // read once, before the first request: an adoption during a sync
        // can move the chain's snapshot past the reduction it crosses
        this.chainAtStart ??=
            await this.stateManager.agreementManager.readChainSnapshotAndOwnForkDispute();
        if (this.isSettled || this.isExpired) return;
        const isAvailable = await this.isAvailableParticipant(participant);
        if (this.isSettled || this.isExpired) return;
        if (!isAvailable) {
            // before the final ask, it is asked if it connects again
            if (isFinalAsk)
                this.fail(`${participant} is gone at its final ask`);
            return;
        }
        const result =
            await this.p2pManager.localRpc.spectateService.requestSync(
                participant,
                this.stateManager.channelId
            );
        const endedAtMs = Date.now();
        const { verdict } = result;
        if (verdict === SyncVerdict.Verified) return this.settle();
        if (this.isSettled || this.isExpired) return;
        if (result.verdict === SyncVerdict.OutdatedFork)
            // the wall time at which the chain time reaches the grace end
            return this.askAgainAt(
                participant,
                (result.graceEnd - Clock.getClockAdjustmentSeconds()) * 1000
            );

        const isStillSyncing = verdict === SyncVerdict.ResponderSyncing;
        if (
            !isFinalAsk &&
            (isStillSyncing || verdict === SyncVerdict.Abstained)
        ) {
            const isPostReduction =
                this.firstResponder !== undefined ||
                (await this.hasCrossedReduction(this.chainAtStart));
            if (this.isSettled || this.isExpired) return;
            if (!isPostReduction)
                return this.askAgainAt(
                    participant,
                    endedAtMs + this.agreementTimeMs
                );
            if (isStillSyncing)
                return this.continuePostReductionPass(participant, endedAtMs);
        }
        this.fail(`the sync from ${participant} ended as ${verdict}`);
    }

    /**
     * Whether the peer is connected and a participant or pending participant
     * on chain, and still connected after the read.
     */
    private async isAvailableParticipant(
        peerAddress: ChecksumAddress
    ): Promise<boolean> {
        const { profileManager } = this.p2pManager;
        if (!profileManager.getTransportByEvmAddress(peerAddress)) return false;
        // read the chain: it excludes slashed peers, and a stale answer
        // would let the peer's own slash recovery cut the initial sync
        // it depends on
        const isParticipant =
            await this.stateManager.stateChannelManagerContract.canParticipateInDisputes(
                this.stateManager.channelId,
                peerAddress
            );
        if (!isParticipant)
            this.logger.debug(
                `Skipping sync with peer ${peerAddress} - not a participant`
            );
        // its connection can close or be replaced during the read
        return (
            isParticipant &&
            Boolean(profileManager.getTransportByEvmAddress(peerAddress))
        );
    }

    /**
     * Whether the initial sync crossed a reduction since `chainAtStart`: the
     * snapshot's fork was disputed then, or now the chain's snapshot is on
     * another fork (only a reduction makes one) or its fork is disputed.
     */
    private async hasCrossedReduction(
        chainAtStart: ChainSnapshotAndForkDispute
    ): Promise<boolean> {
        if (chainAtStart.isForkDisputed) return true;
        const now =
            await this.stateManager.agreementManager.readChainSnapshotAndOwnForkDispute();
        return (
            now.isForkDisputed ||
            now.snapshot.forkID !== chainAtStart.snapshot.forkID
        );
    }

    private askAgainAt(participant: ChecksumAddress, atMs: number): void {
        const nextAsk = this.stateManager.timeoutManager.scheduleTask(
            () => {
                this.asked.delete(participant);
                this.waiting.add(participant);
                DetachedPromises.collect(this.askNext());
            },
            Math.max(atMs - Date.now(), 0),
            "InitialSync - ask a participant again"
        );
        this.asked.set(participant, nextAsk);
    }

    /**
     * `participant` replied "still syncing" after a reduction. The first such
     * reply starts the pass over every connected peer, in place of the
     * ordinary retries; its sender gets the final ask.
     */
    private continuePostReductionPass(
        participant: ChecksumAddress,
        endedAtMs: number
    ): void {
        if (this.firstResponder) {
            this.asked.set(participant, undefined);
            return;
        }
        this.firstResponder = participant;
        this.cancelNextAsks();
        // a peer that was no participant at its handshake can be one now
        for (const peer of this.p2pManager.getConnectedPeers())
            this.waiting.add(getChecksumAddress(peer));
        this.askAgainAt(participant, endedAtMs + this.agreementTimeMs);
    }

    private failExpired(): void {
        this.fail("no success within its window");
    }

    private fail(reason: string): void {
        if (this.isSettled) return;
        this.logger.warn("The initial sync failed; aborting", { reason });
        this.stateManager.abort();
        this.settle();
    }

    private settle(): void {
        if (this.isSettled) return;
        this.isSettled = true;
        this.cancel(this.connectionDeadline);
        this.cancel(this.syncDeadline);
        this.cancelNextAsks();
        this.waiting.clear();
        this.resolveSettled();
    }

    private cancelNextAsks(): void {
        for (const timer of this.asked.values()) this.cancel(timer);
        this.asked.clear();
    }

    private cancel(timer?: Timer): void {
        if (timer) this.stateManager.timeoutManager.cancelTask(timer);
    }

    /** The time to connect, and then the time to sync. */
    private get limitMs(): number {
        return this.agreementTimeMs * 2;
    }

    private get agreementTimeMs(): number {
        return this.stateManager.timeConfig.agreementTime * 1000;
    }
}

export default InitialSync;
