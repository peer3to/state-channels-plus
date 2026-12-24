import Clock from "@/Clock";
import { StateSnapshot } from "@/models";
import type { PreparedJoinChannelConfirmation } from "@/rpc/network/services";
import { JoinCollectionError } from "@/rpc/network/services/joinChannel/JoinCollectionError";
import type StateManager from "@/stateManager/StateManager";
import type { JoinRecord, JoinUpdate } from "@/storage/ForceJoinStorage";
import { Status, timeoutWaitTime } from "@/types";
import { isCommittedParticipantStatus } from "@/types/flags";
import type { BlockHeight, ForkId, Hash } from "@/types/types";
import { Codec, DetachedPromises, Logger, Type } from "@/utils";
import { CHAIN_BLOCK_TIME_MS } from "@/utils/chainBlockTime";
import { errorMessage } from "@/utils/errorMessage";
import {
    type CustomEvmError,
    isProvenSubmissionFailure,
    replayMinedCall,
    tryDecodeCustomError
} from "@/utils/evmErrorHandler";
import { LoggerUtils } from "@/utils/LoggerUtils";
import type {
    BalanceStruct,
    JoinChannelConfirmationStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import type { ContractTransactionResponse } from "ethers";

/** The recheck delay of a join the chain lists but whose inbound batch is not handled yet: four blocks. */
const JOIN_READ_RECHECK_DELAY_MS = 4 * CHAIN_BLOCK_TIME_MS;

/**
 * A join or top-up submission the chain proved failed (see
 * `isProvenSubmissionFailure`). `hasReplayPassed`: it was mined and reverted
 * with no data, and its replay on the latest state passes, so the reason is
 * unknown (another submission raced it) and the same submission can go again.
 */
type SubmissionRefusal = {
    error: unknown;
    custom: CustomEvmError | null;
    hasReplayPassed: boolean;
};

/** One join or top-up submission. "uncertain": it may still land. */
type SubmissionOutcome = "submitted" | "uncertain" | SubmissionRefusal;

/**
 * Owns this runtime's join and top-ups; the join record lives in
 * `storage.forceJoin`. A submitted join is pending until
 * the chain's pending set lists it and its inbound batch is handled; a join whose authorization expires first ends.
 * An observed join that peers do not include within N turns (counted in
 * committed blocks, bounded by a deadline) is forced in by a dispute. The
 * join ends once the status leaves PENDING_PARTICIPANT; a join that ends
 * without a seat (refused, expired) leaves the runtime SYNCED, which the
 * leave service reports as `onLeftChannel`.
 */
export default class ChannelJoinService {
    private readonly logger: Logger;
    private joining?: Promise<boolean>;
    private toppingUp?: Promise<boolean>;
    // the authorization expiry before the join is observed, the force-join deadline after
    private timer?: ReturnType<typeof setTimeout>;
    // the recheck of a join the chain lists but whose inbound batch is not
    // handled yet: apart from `timer`, so it never replaces the authorization
    // expiry or the force-join deadline
    private readRecheckTimer?: ReturnType<typeof setTimeout>;
    // the time bound of a join whose inbound event was lost: apart from
    // `timer`, so it never replaces the authorization expiry
    private joinBoundTimer?: ReturnType<typeof setTimeout>;
    // one join check runs at a time; at most one more waits behind it
    private checks: Promise<void> = Promise.resolve();
    private isCheckQueued = false;
    // a running check refreshes the chain membership and reads again itself:
    // the checks its refresh requests are dropped
    private isRefreshing = false;

    constructor(
        private readonly stateManager: StateManager,
        logger: Logger
    ) {
        this.logger = logger.child({ component: "ChannelJoin" });
        const events = stateManager.events;
        const check = () => this.requestCheck();
        events.on("p2pEventHooks", "onStatusChanged", (_, status) => {
            if (status !== Status.PENDING_PARTICIPANT) this.endJoin();
        });
        events.on("p2pEventHooks", "onSetState", check);
        events.on("eventHandler", "onInboundMessagesProcessed", check);
        events.on("eventHandler", "onStateSnapshotUpdated", check);
    }

    /**
     * Submits a prepared join; a call while one runs gets the same promise.
     * A refusal that a fresh confirmation can win (the threshold set widened,
     * or the channel's on-chain snapshot moved to a stored one) is collected
     * again with the same balance and submitted again; a mined refusal whose
     * replay passes is submitted again as it is. Each retry counts toward the
     * channel's maximum participant count of retries; any other refusal, or
     * one past that cap, is final. A refusal for a full channel
     * aborts the runtime: this route makes no full-channel read first.
     */
    public joinChannel(
        confirmation: JoinChannelConfirmationStruct,
        expectedSnapshotHash: Hash,
        expectedForkId: ForkId
    ): Promise<boolean> {
        return this.shareJoin(() =>
            this.runJoin(
                { confirmation, expectedSnapshotHash, expectedForkId },
                false
            )
        );
    }

    /**
     * Collects a join confirmation for `balance` and submits it like
     * `joinChannel`. A channel already full is neither collected for nor
     * submitted to. A full channel, found here or refused by the chain,
     * aborts the runtime, or leaves it SYNCED with `shouldSpectateWhenFull`.
     * A first confirmation the network does not give (`JoinCollectionError`)
     * aborts the runtime with nothing submitted; any other failure rejects.
     * A call while a join runs gets that join's promise.
     */
    public collectAndJoinChannel(
        balance: BalanceStruct,
        shouldSpectateWhenFull: boolean
    ): Promise<boolean> {
        return this.shareJoin(async () => {
            if (await this.isChannelFull()) {
                this.onChannelFull(shouldSpectateWhenFull);
                return false;
            }
            const prepared = await this.collectConfirmation(balance);
            if (!prepared) {
                // nothing was submitted, so the caller stays uncommitted
                this.stateManager.abort();
                return false;
            }
            return this.runJoin(prepared, shouldSpectateWhenFull);
        });
    }

    /**
     * Collects a top-up confirmation for `balance` and submits it like
     * `topUpBalance`. A confirmation the network does not give
     * (`JoinCollectionError`) fails the top-up with nothing submitted and
     * keeps the participation; any other failure rejects.
     */
    public async collectAndTopUp(balance: BalanceStruct): Promise<boolean> {
        const prepared = await this.collectConfirmation(balance);
        if (!prepared) return false;
        return this.topUpBalance(
            prepared.confirmation,
            prepared.expectedSnapshotHash,
            prepared.expectedForkId
        );
    }

    /** Submits a prepared top-up, retried like a join; a failed top-up keeps the participation. */
    public topUpBalance(
        confirmation: JoinChannelConfirmationStruct,
        expectedSnapshotHash: Hash,
        expectedForkId: ForkId
    ): Promise<boolean> {
        return (this.toppingUp ??= this.runTopUp({
            confirmation,
            expectedSnapshotHash,
            expectedForkId
        }).finally(() => {
            this.toppingUp = undefined;
        }));
    }

    /** Whether this runtime tracks a submitted join that is neither seated nor ended. */
    public isJoinInProgress(): boolean {
        return this.stateManager.storage.forceJoin.getJoin() !== undefined;
    }

    /**
     * The committed blocks `fromHeight` to `toHeight`, none of which seats
     * this pending joiner, count toward the force-join bound: the bound is
     * kept by height, so a range costs one update.
     */
    public onBlocksCommitted(
        fromHeight: BlockHeight,
        toHeight: BlockHeight
    ): void {
        const join = this.stateManager.storage.forceJoin.getJoin();
        // A fast table authors N turns before its writers even observe the
        // join: count only blocks committed once this Clock is agreementTime
        // past observing it.
        if (
            fromHeight > toHeight ||
            join?.countingStartsAt === undefined ||
            Clock.getTimeInSeconds() < join.countingStartsAt
        )
            return;
        if (
            this.updateActiveJoin(join, {
                countingFromHeight: join.countingFromHeight ?? fromHeight,
                latestCountedHeight: toHeight
            })
        )
            this.requestCheck();
    }

    /** A join call while one runs gets the running join's promise. */
    private shareJoin(run: () => Promise<boolean>): Promise<boolean> {
        return (this.joining ??= run().finally(() => {
            this.joining = undefined;
        }));
    }

    private async runJoin(
        prepared: PreparedJoinChannelConfirmation,
        shouldSpectateWhenFull: boolean
    ): Promise<boolean> {
        const sm = this.stateManager;
        if (sm.status !== Status.SYNCED)
            throw new Error(
                `joinChannel requires SYNCED status, got ${Status[sm.status]}`
            );
        const first = await this.withHeldPin(prepared);
        // the runtime left the state it joins from meanwhile
        if (sm.status !== Status.SYNCED) return false;
        if (!first || first === "behindChain")
            return this.endUnsubmittedJoin(first === "behindChain");
        let attempt = first;
        let outcome = await this.submitJoin(attempt);
        // each round retries a refusal that a fresh confirmation can win.
        // The cap is the channel's maximum participant count: each threshold
        // refusal means another member landed, and a full channel refuses a
        // join finally.
        for (
            let retries = 0;
            typeof outcome === "object" &&
            retries < sm.storage.queues.maxChannelParticipants;
            retries++
        ) {
            // one logical join: the refused attempt's expiry and checks retire
            // before the retry is decided and while the fresh confirmation is
            // collected, so nothing ends the join or reports it in between; a
            // check already past a read stops at its next isActive check
            const refused = this.markJoinRetrying();
            if (
                !outcome.hasReplayPassed &&
                !(await this.shouldRetryWithFreshConfirmation(
                    attempt,
                    outcome,
                    true
                ))
            )
                break;
            // a refusal whose replay passes is submitted again as it is,
            // while its pin is held
            const fresh = await this.withHeldPin(
                outcome.hasReplayPassed
                    ? attempt
                    : await this.prepareConfirmationAgain(attempt.confirmation)
            );
            // the join ended meanwhile: no further funded submission
            if (!refused || !this.isCurrent(refused)) return false;
            if (!fresh || fresh === "behindChain")
                return this.endUnsubmittedJoin(fresh === "behindChain");
            attempt = fresh;
            outcome = await this.submitJoin(attempt);
        }
        if (typeof outcome === "object")
            this.onJoinRefused(outcome, shouldSpectateWhenFull);
        return outcome === "submitted";
    }

    /**
     * `prepared` when this node holds its pinned on-chain snapshot, else a
     * fresh confirmation whose pin it holds: while a confirmation is
     * collected the chain can replace the pin by another snapshot this node
     * holds, which prunes the pin. Undefined when a confirmation cannot be
     * collected; "behindChain" when this node holds neither the pin nor the
     * chain's current snapshot, when the confirmation is not this signer's
     * for this channel, or past the channel's maximum participant count of fresh
     * collections.
     */
    private async withHeldPin(
        prepared: PreparedJoinChannelConfirmation | undefined
    ): Promise<PreparedJoinChannelConfirmation | "behindChain" | undefined> {
        const { channelId, membershipService, storage } = this.stateManager;
        let held = prepared;
        for (
            let collections = 0;
            held && !this.isPinHeld(held);
            collections++
        ) {
            const join = Codec.decode(
                String(held.confirmation.signedJoinChannel.encodedJoinChannel),
                Type.JoinChannel
            );
            const isReplaced =
                join.channelId === channelId &&
                membershipService.includesSigner([join.participant]) &&
                collections < storage.queues.maxChannelParticipants &&
                (await this.hasSnapshotMovedToStoredOne(
                    held.expectedSnapshotHash
                ));
            // the pinned snapshot can arrive during the read
            if (this.isPinHeld(held)) return held;
            if (!isReplaced) {
                this.logger.warn(
                    "joinChannel - the pinned on-chain snapshot is not held",
                    { pinnedHash: held.expectedSnapshotHash }
                );
                return "behindChain";
            }
            held = await this.collectConfirmation(join.balance);
        }
        return held;
    }

    /**
     * Ends a join with no further submission. A node behind the chain cannot
     * join on its stale view: the runtime aborts, as a spectator does for an
     * anchor ahead of it. A confirmation that cannot be collected is no
     * abort.
     */
    private endUnsubmittedJoin(isBehindChain: boolean): false {
        const sm = this.stateManager;
        sm.setStatus(Status.SYNCED);
        if (isBehindChain) sm.abort();
        return false;
    }

    private isPinHeld(prepared: PreparedJoinChannelConfirmation): boolean {
        return (
            this.stateManager.stateProof.getSnapshot(
                prepared.expectedSnapshotHash
            ) !== undefined
        );
    }

    private async runTopUp(
        prepared: PreparedJoinChannelConfirmation
    ): Promise<boolean> {
        const sm = this.stateManager;
        if (!isCommittedParticipantStatus(sm.status))
            throw new Error(
                `topUpBalance requires PARTICIPATING or PENDING_PARTICIPANT status, got ${Status[sm.status]}`
            );
        let attempt = prepared;
        // read before the submission: a snapshot move prunes the pinned one
        let wasPinHeld = this.isPinHeld(attempt);
        let outcome = await this.submitTopUp(attempt);
        for (
            let retries = 0;
            typeof outcome === "object" &&
            retries < sm.storage.queues.maxChannelParticipants &&
            (outcome.hasReplayPassed ||
                (await this.shouldRetryWithFreshConfirmation(
                    attempt,
                    outcome,
                    wasPinHeld
                )));
            retries++
        ) {
            const fresh = outcome.hasReplayPassed
                ? attempt
                : await this.prepareConfirmationAgain(attempt.confirmation);
            if (!fresh) return false;
            attempt = fresh;
            wasPinHeld = this.isPinHeld(attempt);
            outcome = await this.submitTopUp(attempt);
        }
        if (typeof outcome === "object")
            this.logger.warn("topUpBalance failed", {
                error: errorMessage(outcome.error)
            });
        return outcome === "submitted";
    }

    /** One join submission; the runtime is pending from it until the join ends. */
    private async submitJoin({
        confirmation,
        expectedSnapshotHash,
        expectedForkId
    }: PreparedJoinChannelConfirmation): Promise<SubmissionOutcome> {
        const sm = this.stateManager;
        const { deadlineTimestamp } = Codec.decode(
            String(confirmation.signedJoinChannel.encodedJoinChannel),
            Type.JoinChannel
        );
        const join = sm.storage.forceJoin.startJoin(
            sm.stateProof.getNextBlockHeight(sm.forkId) - 1,
            Number(deadlineTimestamp)
        );
        sm.setStatus(Status.PENDING_PARTICIPANT);
        this.armUntilJoinExpiry(join);
        this.logger.info("Submitting the join", {
            submissionHeight: join.submissionHeight
        });
        let tx: ContractTransactionResponse | undefined;
        try {
            tx = await sm.stateChannelManagerContract.joinChannel(
                confirmation,
                expectedSnapshotHash,
                expectedForkId
            );
            await tx.wait();
            return "submitted";
        } catch (error) {
            const outcome = await this.readOutcome(error, tx);
            if (
                typeof outcome === "object" &&
                outcome.custom?.name ===
                    "ErrorJoinChannelParticipantAlreadyExists" &&
                this.isCurrent(join)
            ) {
                this.logger.warn(
                    "joinChannel - participant already exists; keeping the pending join"
                );
                return "submitted";
            }
            if (outcome !== "uncertain") return outcome;
            if (await sm.membershipService.isSignerOnChain()) {
                this.logger.warn(
                    "joinChannel - submission outcome uncertain but the chain lists the signer"
                );
                return "submitted";
            }
            this.logger.warn(
                "joinChannel - submission outcome uncertain; keeping the pending join",
                { error: errorMessage(error) }
            );
            return "uncertain";
        }
    }

    private async submitTopUp({
        confirmation,
        expectedSnapshotHash,
        expectedForkId
    }: PreparedJoinChannelConfirmation): Promise<SubmissionOutcome> {
        let tx: ContractTransactionResponse | undefined;
        try {
            tx =
                await this.stateManager.stateChannelManagerContract.topUpBalance(
                    confirmation,
                    expectedSnapshotHash,
                    expectedForkId
                );
            await tx.wait();
            return "submitted";
        } catch (error) {
            return this.readOutcome(error, tx);
        }
    }

    /**
     * A failed join or top-up. One mined after another join landed reverts with
     * no revert data: a replay at the latest block names the refusal, or
     * passes. Nothing is sent here; the caller's retry loop decides. Any
     * other failure is "uncertain": the submission may still land.
     */
    private async readOutcome(
        error: unknown,
        tx: ContractTransactionResponse | undefined
    ): Promise<SubmissionRefusal | "uncertain"> {
        const decoded = tryDecodeCustomError(error);
        // Replay only a mined failure; an unmined one may still land.
        if (!isProvenSubmissionFailure(error, decoded)) return "uncertain";
        if (decoded || !tx)
            return { error, custom: decoded, hasReplayPassed: false };
        try {
            await replayMinedCall(tx);
        } catch (replayError) {
            return {
                error,
                custom: tryDecodeCustomError(replayError),
                hasReplayPassed: false
            };
        }
        this.logger.info(
            "The mined submission reverted without data but its replay passes; it is submitted again"
        );
        return { error, custom: null, hasReplayPassed: true };
    }

    /**
     * A final join refusal leaves the runtime SYNCED (it left); a race or
     * authorization revert also aborts it, and a full channel is handled by
     * `onChannelFull`.
     */
    private onJoinRefused(
        { error, custom }: SubmissionRefusal,
        shouldSpectateWhenFull: boolean
    ): void {
        const sm = this.stateManager;
        // ends the join (status subscription); LeaveChannelService emits
        // onLeftChannel, before the abort's onAbort below
        sm.setStatus(Status.SYNCED);
        switch (custom?.name) {
            case "ErrorTooManyParticipants":
                this.onChannelFull(shouldSpectateWhenFull);
                return;
            case "RaceConditionJoinChannelExpired":
            case "RaceConditionSnapshotForkMismatch":
            case "RaceConditionJoinChannelSnapshotMismatch":
            case "RaceConditionJoinChannelForkDisputed":
            case "ErrorJoinChannelInvalidSignature":
            case "ErrorJoinChannelConfirmationNotThresholdSigned":
                this.logger.warn(
                    `joinChannel - race condition: ${custom.name}`,
                    {
                        customError:
                            LoggerUtils.getCustomEvmErrorMetadata(custom)
                    }
                );
                sm.abort();
                return;
        }
        this.logger.warn("joinChannel - tx failed, reverting to SYNCED", {
            error: errorMessage(error)
        });
    }

    /** Whether the chain's seated and pending participants already fill the channel. */
    private async isChannelFull(): Promise<boolean> {
        return (
            (
                await this.stateManager.membershipService.getOnChainParticipantUnion()
            ).length >= this.stateManager.storage.queues.maxChannelParticipants
        );
    }

    /** A full channel ends the join: the runtime aborts, or stays SYNCED spectating with `shouldSpectateWhenFull`. */
    private onChannelFull(shouldSpectateWhenFull: boolean): void {
        if (shouldSpectateWhenFull) {
            this.logger.warn("joinChannel - the channel is full; spectating");
            return;
        }
        this.logger.warn("joinChannel - the channel is full; aborting");
        this.stateManager.abort();
    }

    /**
     * Whether a refusal is a race that a fresh confirmation can win: another
     * join landed first and widened the threshold set past the confirmation's
     * signers, or the channel's on-chain snapshot moved from a pin held at the
     * submission to a stored one.
     */
    private async shouldRetryWithFreshConfirmation(
        prepared: PreparedJoinChannelConfirmation,
        { custom }: SubmissionRefusal,
        wasPinHeld: boolean
    ): Promise<boolean> {
        // a full channel is final, even when the snapshot moved after the refusal
        if (custom?.name === "ErrorTooManyParticipants") return false;
        if (custom?.name === "ErrorJoinChannelConfirmationNotThresholdSigned") {
            this.logger.info(
                "The threshold set changed before the submission landed; a fresh confirmation is submitted again"
            );
            return true;
        }
        return (
            wasPinHeld &&
            this.hasSnapshotMovedToStoredOne(prepared.expectedSnapshotHash)
        );
    }

    /**
     * Whether the channel's on-chain snapshot moved from `pinnedHash` to
     * another one this runtime stores: a submission with that pin loses the
     * snapshot-update race, and a fresh confirmation can be collected. The
     * move itself can prune the pinned one.
     */
    private async hasSnapshotMovedToStoredOne(
        pinnedHash: Hash
    ): Promise<boolean> {
        const sm = this.stateManager;
        const current = StateSnapshot.from(
            await sm.stateChannelManagerContract.getStateSnapshot(sm.channelId)
        );
        const hasMoved =
            current.hash !== pinnedHash &&
            sm.stateProof.getSnapshot(current.hash) !== undefined;
        if (hasMoved)
            this.logger.info(
                "The channel snapshot moved from the pinned one to a stored one; a fresh confirmation is collected",
                { pinnedHash, currentHash: current.hash }
            );
        return hasMoved;
    }

    /**
     * A fresh confirmation for the same join or top-up as `confirmation` (its
     * balance), pinned to the channel's current snapshot; undefined when it
     * cannot be collected.
     */
    private async prepareConfirmationAgain(
        confirmation: JoinChannelConfirmationStruct
    ): Promise<PreparedJoinChannelConfirmation | undefined> {
        const { balance } = Codec.decode(
            String(confirmation.signedJoinChannel.encodedJoinChannel),
            Type.JoinChannel
        );
        return this.collectConfirmation(balance);
    }

    /**
     * A confirmation for `balance`; undefined when the network does not give
     * one (`JoinCollectionError`). Any other failure rejects.
     */
    private async collectConfirmation(
        balance: BalanceStruct
    ): Promise<PreparedJoinChannelConfirmation | undefined> {
        try {
            return await this.stateManager.p2pManager.localRpc.joinChannelService.prepareJoinChannelConfirmation(
                balance
            );
        } catch (error) {
            if (!(error instanceof JoinCollectionError)) throw error;
            this.logger.warn(
                "The join confirmation could not be collected; nothing is submitted",
                { failures: error.failures }
            );
            return undefined;
        }
    }

    private requestCheck(): void {
        if (this.isCheckQueued || this.isRefreshing) return;
        this.isCheckQueued = true;
        // a failed check is fatal (reported once, here), unless this
        // runtime's own disposal caused it: every later check fails with it
        // unrun, so no force-join dispute follows it
        const check = this.checks.then(() => {
            this.isCheckQueued = false;
            return this.checkJoin().catch((error) => {
                throw this.stateManager.toFatal(error);
            });
        });
        this.checks = check;
        DetachedPromises.observe(check, () => undefined);
    }

    /**
     * Moves the join on: observed once the chain's pending set lists it and its inbound batch is handled,
     * ended once its authorization expired unlanded, forced in once its
     * block bound or deadline passed.
     */
    private async checkJoin(): Promise<void> {
        const join = this.stateManager.storage.forceJoin.getJoin();
        // a retry being collected is one logical join with the refused attempt
        if (!join || join.isRetrying) return;
        if (join.countingStartsAt === undefined)
            return this.checkJoinLanded(join);
        // after its own force-join dispute (which can carry a self-removal)
        // the join is settled by its seat or by the chain dropping it; one
        // whose dispute came too late waits the same way for the successor
        // fork, where it is due at once
        if (
            join.isDisputeStarted ||
            join.missedForkId === this.stateManager.forkId
        )
            return this.checkJoinDropped(join);
        const trigger = await this.getForceJoinTrigger(join);
        if (trigger) await this.startForceJoinDispute(join, trigger);
    }

    /**
     * An observed join that both the installed local state and the chain
     * omit was dropped unseated (e.g. its force-join dispute also removed
     * the signer): the drop to SYNCED ends it and the leave service reports
     * it.
     */
    private async checkJoinDropped(join: JoinRecord): Promise<void> {
        const membership = this.stateManager.membershipService;
        if (await membership.isSignerInLocalState()) return;
        if (await membership.isSignerOnChain()) return;
        if (!this.isActive(join)) return;
        this.logger.info("The chain dropped the observed join");
        membership.dropMembership();
    }

    private async checkJoinLanded(join: JoinRecord): Promise<void> {
        const sm = this.stateManager;
        if (await sm.membershipService.isSignerPendingInHandledInbound())
            return this.onJoinObserved(join);
        // a timer that fires early (or a check run before the deadline)
        // waits for the deadline again rather than ending the check
        if (Clock.getTimeInSeconds() <= join.authorizationDeadline)
            return this.armUntilJoinExpiry(join);
        const { timestamp } = await Clock.getBlockchainTime();
        if (timestamp <= join.authorizationDeadline)
            return this.armUntilJoinExpiry(join);
        // listed on chain: the last handled inbound event shows the join next
        // the read answered false: the inbound event this peer did not
        // handle may be lost, so recover it from the chain at once
        if (await sm.membershipService.isSignerOnChain())
            return this.checkJoinWithLostEvent(join, timestamp);
        if (!this.isActive(join)) return;
        this.logger.info(
            "The join authorization expired before the join landed"
        );
        // the drop to SYNCED ends the join here (status subscription) and
        // makes LeaveChannelService emit onLeftChannel
        sm.membershipService.dropMembership();
    }

    /**
     * The chain lists the signer but the read says the join is not
     * observed: the inbound event this peer misses may never come. Runs the
     * chain membership sync, which recovers the lost inbound block, and reads
     * again. A join still not observed is read again later, and observed at
     * the time bound: the chain lists the signer, so no node holds the event.
     */
    private async checkJoinWithLostEvent(
        join: JoinRecord,
        chainTime: number
    ): Promise<void> {
        const membership = this.stateManager.membershipService;
        // the refresh hands the chain's snapshot to the event handler, whose
        // event requests a check: this one reads again below. A queued one
        // would refresh again at once, with no delay between the two
        this.isRefreshing = true;
        try {
            await membership.refreshOnChainEligibility();
        } finally {
            this.isRefreshing = false;
        }
        if (!this.isActive(join)) return;
        const isPending = await membership.isSignerPendingInHandledInbound();
        if (isPending) return this.onJoinObserved(join);
        return this.observeAtBoundOrWait(join, chainTime);
    }

    /**
     * The join is not observed while the chain lists the signer: observed at
     * the time bound, else the bound and the read recheck are armed.
     */
    private async observeAtBoundOrWait(
        join: JoinRecord,
        chainTime: number
    ): Promise<void> {
        // the bound is the force-join deadline duration after the authorization deadline
        const boundTime =
            join.authorizationDeadline +
            (await this.getForceJoinDeadlineSeconds(join));
        if (!this.isActive(join)) return;
        if (chainTime >= boundTime) {
            this.logger.info(
                "The join event was not delivered by the time bound; the join is observed as the chain lists the signer"
            );
            return this.onJoinObserved(join);
        }
        this.armJoinBound(Math.max(boundTime - chainTime, 1));
        this.armReadRecheck(join);
    }

    /**
     * Both force-join bounds start once the join is on chain, never at
     * submission: before it, the peers that must include the join cannot
     * have seen it either. Blocks count from agreementTime later; the
     * deadline is armed now.
     */
    private async onJoinObserved(join: JoinRecord): Promise<void> {
        const sm = this.stateManager;
        const countingStartsAt =
            Clock.getTimeInSeconds() + sm.timeConfig.agreementTime;
        if (!this.updateActiveJoin(join, { countingStartsAt })) return;
        this.cancelJoinBound();
        await this.armUntilForceJoinDeadline(join);
    }

    /** What makes the force-join dispute due: its deadline or its block bound; undefined while neither passed. */
    private async getForceJoinTrigger(
        join: JoinRecord
    ): Promise<string | undefined> {
        if (join.isForceJoinDeadlinePassed) return "deadline";
        const { countingFromHeight, latestCountedHeight } = join;
        if (
            countingFromHeight === undefined ||
            latestCountedHeight === undefined ||
            latestCountedHeight <
                countingFromHeight + (await this.getForceJoinTurns())
        )
            return undefined;
        return `block ${latestCountedHeight}`;
    }

    /**
     * Forces the join in with our dispute. An evidence period found closed
     * before the attempt defers it another deadline. The dispute manager
     * retries a recognized race and ends an attempt that no rule explains
     * fatally. An attempt it ended without an accepted dispute came too late
     * for the fork: a join still pending stays due and is forced in as soon
     * as the successor fork is installed without its seat.
     */
    private async startForceJoinDispute(
        join: JoinRecord,
        trigger: string
    ): Promise<void> {
        const sm = this.stateManager;
        const forkId = sm.forkId;
        const isSignerOnChain = await sm.membershipService.isSignerOnChain();
        // an observed join the chain no longer lists was dropped unseated:
        // the drop to SYNCED ends it, and the leave service reports it
        if (!this.isActive(join)) return;
        if (!isSignerOnChain) {
            this.logger.info("The chain dropped the observed join", {
                forkId,
                trigger
            });
            return sm.membershipService.dropMembership();
        }
        const disputeWindowCreationTimestamp = Number(
            await sm.stateChannelManagerContract.getDisputeWindowCreationTimestamp(
                sm.channelId,
                forkId
            )
        );
        if (
            disputeWindowCreationTimestamp !== 0 &&
            (await Clock.getBlockchainTime()).timestamp >=
                disputeWindowCreationTimestamp + sm.timeConfig.evidenceTime
        ) {
            this.logger.info(
                "Force join dispute deferred: dispute evidence window expired",
                { forkId, trigger, disputeWindowCreationTimestamp }
            );
            return this.armUntilForceJoinDeadline(join);
        }
        // due until a dispute lands or is deferred: a fork change or blocks
        // committed meanwhile do not take the trigger back
        if (!this.updateActiveJoin(join, { isForceJoinDeadlinePassed: true }))
            return;
        this.cancelTimer();
        this.logger.info(
            "Force join dispute triggered: the join was not included in time",
            { forkId, trigger }
        );
        await sm.disputeManager.dispute(forkId, { isForceJoin: true });
        if (await sm.disputeManager.hasAcceptedDispute(forkId)) {
            this.updateActiveJoin(join, { isDisputeStarted: true });
            return;
        }
        if (!this.isActive(join)) return;
        if (
            (await sm.membershipService.isSignerOnChain()) &&
            sm.isActiveFork(forkId) &&
            this.updateActiveJoin(join, { missedForkId: forkId })
        )
            this.logger.warn(
                "Force join dispute missed the evidence period; the join is forced in on the successor fork",
                { forkId, trigger, disputeWindowCreationTimestamp }
            );
        this.requestCheck();
    }

    /**
     * Checks the join again after `JOIN_READ_RECHECK_DELAY_MS`: the
     * chain lists the signer, the read does not show the join yet.
     */
    private armReadRecheck(join: JoinRecord): void {
        if (!this.isActive(join)) return;
        this.cancelReadRecheck();
        this.readRecheckTimer = this.stateManager.timeoutManager.scheduleTask(
            () => {
                this.readRecheckTimer = undefined;
                this.requestCheck();
            },
            JOIN_READ_RECHECK_DELAY_MS,
            "join read recheck"
        );
    }

    /** The chain admits the join only in a block not past its authorization deadline. */
    private armUntilJoinExpiry(join: JoinRecord): void {
        if (!this.isActive(join)) return;
        const seconds = Math.max(
            join.authorizationDeadline + 1 - Clock.getTimeInSeconds(),
            1
        );
        this.armTimer(seconds * 1000, "join authorization expiry", () =>
            this.requestCheck()
        );
    }

    /**
     * The block bound needs blocks; a table whose writers author none would
     * hold the join forever. The deadline gives the join the same N turns,
     * each the full window a writer gets before it can be timed out, so an
     * honest table that is merely slow still includes the join first. The
     * block bound starts again with it: blocks counted before a deferred
     * attempt do not cut its wait short.
     */
    private async armUntilForceJoinDeadline(join: JoinRecord): Promise<void> {
        const seconds = await this.getForceJoinDeadlineSeconds(join);
        const isUpdated = this.updateActiveJoin(join, {
            isForceJoinDeadlinePassed: false,
            countingFromHeight: undefined,
            latestCountedHeight: undefined
        });
        if (!isUpdated) return;
        this.armTimer(seconds * 1000, "force join deadline", () => {
            if (
                this.updateActiveJoin(join, {
                    isForceJoinDeadlinePassed: true
                })
            )
                this.requestCheck();
        });
    }

    /** The force-join deadline's duration: N turns, each the full window a writer gets. */
    private async getForceJoinDeadlineSeconds(
        join: JoinRecord
    ): Promise<number> {
        return (
            (await this.getForceJoinTurns()) *
            timeoutWaitTime(
                this.stateManager.timeConfig,
                join.submissionHeight + 1
            )
        );
    }

    /** N: one turn for each participant and one more. */
    private async getForceJoinTurns(): Promise<number> {
        return (
            (await this.stateManager.diamondStateMachine.getParticipants())
                .length + 1
        );
    }

    private armTimer(delayMs: number, name: string, onFire: () => void): void {
        this.cancelLifecycleTimer();
        this.timer = this.stateManager.timeoutManager.scheduleTask(
            () => {
                this.timer = undefined;
                onFire();
            },
            delayMs,
            name
        );
    }

    /** Cancels the join's timers: its expiry or deadline, a pending read recheck and its time bound. */
    private cancelTimer(): void {
        this.cancelLifecycleTimer();
        this.cancelReadRecheck();
        this.cancelJoinBound();
    }

    /** Arms the time bound check after `seconds`, unless one is armed. */
    private armJoinBound(seconds: number): void {
        if (this.joinBoundTimer) return;
        this.joinBoundTimer = this.stateManager.timeoutManager.scheduleTask(
            () => {
                this.joinBoundTimer = undefined;
                this.requestCheck();
            },
            seconds * 1000,
            "join time bound"
        );
    }

    private cancelJoinBound(): void {
        if (!this.joinBoundTimer) return;
        this.stateManager.timeoutManager.cancelTask(this.joinBoundTimer);
        this.joinBoundTimer = undefined;
    }

    private cancelLifecycleTimer(): void {
        if (!this.timer) return;
        this.stateManager.timeoutManager.cancelTask(this.timer);
        this.timer = undefined;
    }

    private cancelReadRecheck(): void {
        if (!this.readRecheckTimer) return;
        this.stateManager.timeoutManager.cancelTask(this.readRecheckTimer);
        this.readRecheckTimer = undefined;
    }

    /**
     * Sets `isRetrying` on the refused join and cancels its timer: its checks
     * stop until the retry submits a new join or the join ends.
     */
    private markJoinRetrying(): JoinRecord | undefined {
        const forceJoin = this.stateManager.storage.forceJoin;
        const refused = forceJoin.getJoin();
        if (refused) forceJoin.updateJoin(refused.id, { isRetrying: true });
        this.cancelTimer();
        return refused;
    }

    private isCurrent(join: JoinRecord): boolean {
        return this.stateManager.storage.forceJoin.getJoin()?.id === join.id;
    }

    /**
     * Whether `join` is still the active submission: current and not
     * retrying. Every check re-reads this after its awaited reads, before it
     * drops the membership, records an observation or arms a timer.
     */
    private isActive(join: JoinRecord): boolean {
        const current = this.stateManager.storage.forceJoin.getJoin();
        return current?.id === join.id && !current.isRetrying;
    }

    private updateActiveJoin(join: JoinRecord, update: JoinUpdate): boolean {
        return (
            this.isActive(join) &&
            this.stateManager.storage.forceJoin.updateJoin(join.id, update)
        );
    }

    private endJoin(): void {
        this.cancelTimer();
        this.stateManager.storage.forceJoin.clear();
    }
}
