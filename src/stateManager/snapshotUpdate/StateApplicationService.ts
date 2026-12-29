import type StateManager from "../StateManager";
import Clock from "@/Clock";

import { StateSnapshot } from "@/models";
import {
    type AcceptedBlock,
    type ForkInstall,
    type HeldPoint,
    ReRootOutcome
} from "@/stateProof/StateProofModule";
import { Status, timeoutWaitTime as timeoutWaitTimeSeconds } from "@/types";
import { Address, Bytes, ForkId } from "@/types/types";
import { DetachedPromises, Logger } from "@/utils";
import P2pEventHooksUtils from "@/utils/P2pEventHooksUtils";
import { reportFatal } from "@/utils/reportFatal";
import type { MessageBlockStruct } from "@typechain-types/contracts/V1/types/DataTypes";

/** What adopting an on-chain anchor of the active fork did. */
export enum AnchorAdoption {
    /** the proof follows the anchor: re-rooted, or nothing to do (a genesis, the start or an older anchor) */
    Followed = "followed",
    /** the anchor is ahead of the local tip and confirms this participant's exit: the leave service ends the leave */
    ExitConfirmed = "exitConfirmed",
    /** the anchor cannot be followed and this node is not on chain: the channel was aborted */
    Aborted = "aborted"
}

/** What a detached proof's install makes canonical for the membership replay. */
interface MembershipReplay {
    /** the fork's tip before the install; none for a fork not held */
    previousTip: HeldPoint | undefined;
    /** the blocks the dry run accepted above `previousTip`, ascending */
    accepted: readonly AcceptedBlock[];
    /** the installed final point and tip: the detached proof's */
    finalPoint: HeldPoint;
    tip: HeldPoint;
    /** whether the fork was held before the install or its genesis lists this signer */
    isSignerOnFork: boolean;
}

interface PreparedState {
    previousEncodedState: Bytes;
    participants: Address[];
    isListedOnChain: boolean;
    nextToWrite: Address;
}

/**
 * Installs a fork's state as the session's latest state: starts the fork's
 * proof in the state-proof module, pushes the state into the local VM, swaps
 * the active fork, recomputes the status and schedules the follow-up work.
 * Entered on channel open (`EventHandler`), sync (`SpectateService`) and fork
 * reduction (`ReductionManager`). Also adopts a newer on-chain anchor of the
 * active fork into its proof.
 */
export default class StateApplicationService {
    private readonly logger: Logger;

    constructor(
        private readonly stateManager: StateManager,
        logger: Logger
    ) {
        this.logger = logger.child({ component: "StateApplication" });
    }

    /**
     * Installs `install` as the latest state: its final point (a detached
     * proof's tip). Prepare writes the VM and makes the reads the commit
     * needs (FIND-STATE-2-4BH3Y1); then, with no await in between, the
     * install is checked and committed: the fork's proof starts, the fork
     * swaps and the status is recomputed, so no task sees the new history
     * under the old fork. An install that no longer applies
     * restores the VM and returns false: a held fork that is frozen, a fork
     * deleted at its cleanup boundary, or a
     * detached proof no longer above the one held now
     * (`StateProofModule.isInstallable`). Once committed, a left fork's
     * reduction settles, the chain's disputes for the fork are audited, and
     * a sync install of a successor checks the retained on-chain slashes.
     * The commit publishes the contract events of each block a detached
     * proof's dry run accepted above the previous tip, after the state hook
     * and before the turn notice, as the live path does. Last, each of
     * those blocks is signed and relayed by its own participant union
     * (`BlockCommitService.confirmSyncedBlock`); the dry run did none of
     * these.
     * The caller holds the validation mutex.
     */
    public async installLatestState(install: ForkInstall): Promise<boolean> {
        const sm = this.stateManager;
        const forkId = install.genesis.forkID;
        const prepared = await this.prepare(install.finalState);
        if (!this.isInstallable(install)) {
            await sm.diamondStateMachine.setState(
                prepared.previousEncodedState
            );
            return false;
        }
        const previousForkId = sm.forkId;
        const replay = this.getMembershipReplay(install);
        this.commit(install, prepared, replay);
        if (previousForkId !== forkId)
            sm.reductionManager.settleForkLeft(previousForkId);
        DetachedPromises.observeFatal(
            sm.eventSyncService.auditForkDisputes(sm.channelId, forkId)
        );
        // a sync install of a successor checks the retained slashes as a
        // reduction install does; the check disputes only the latest fork
        // (undisputed on chain)
        if (install.synced && previousForkId !== forkId)
            DetachedPromises.observeFatal(
                sm.eventHandler.disputeIfSlashedParticipant(forkId)
            );
        for (const block of replay?.accepted ?? [])
            await sm.blockCommitService.confirmSyncedBlock(block);
        return true;
    }

    /**
     * Installs a reduction genesis with the same prepare and commit; it
     * always applies. The chain's disputes for the reduced fork are then
     * audited and the retained on-chain slashes are checked against its
     * participants. The caller holds the validation mutex.
     */
    public async installReductionGenesis(
        install: ForkInstall,
        outboundMessageBlock?: MessageBlockStruct
    ): Promise<void> {
        const sm = this.stateManager;
        const forkId = install.genesis.forkID;
        this.logger.info("Setting reduction genesis state", {
            forkId,
            genesisTimestamp: install.genesis.timestamp,
            participant: install.genesis.snapshotData.participants
        });
        const prepared = await this.prepare(install.finalState);
        // with no await to the commit: a post the install starts reads it
        if (outboundMessageBlock)
            sm.storage.outboundMessages.store(outboundMessageBlock);
        this.commit(install, prepared);
        DetachedPromises.observeFatal(
            sm.eventSyncService.auditForkDisputes(sm.channelId, forkId)
        );
        DetachedPromises.observeFatal(
            sm.eventHandler.disputeIfSlashedParticipant(forkId)
        );
    }

    /**
     * Adopts a newer on-chain anchor of the active fork into its proof, which
     * re-roots and prunes. An anchor the proof cannot follow (ahead of the
     * local tip, or in conflict with the retained history) is fatal while
     * the chain still lists this signer as a participant or pending
     * participant: a required signer always knows the state it signed, so
     * this breaks an invariant. Otherwise the channel aborts. Exception: an
     * anchor ahead of the tip that confirms this participant's exit, which a
     * held block processed: the leave completes.
     */
    public async adoptAnchor(anchor: StateSnapshot): Promise<AnchorAdoption> {
        const sm = this.stateManager;
        const forkId = anchor.forkID;
        // a genesis, the anchor the proof starts at or an older one is
        // Ignored
        const outcome = sm.stateProof.reRoot(anchor);
        if (
            outcome !== ReRootOutcome.Ahead &&
            outcome !== ReRootOutcome.Conflict
        )
            return AnchorAdoption.Followed;
        if (
            sm.status === Status.PARTICIPATING &&
            outcome === ReRootOutcome.Ahead &&
            sm.leaveChannelService.isExitConfirmedBy(anchor)
        ) {
            this.logger.info(
                "The on-chain anchor ahead of the local tip confirms this node's exit",
                { forkId, anchorHeight: anchor.blockHeight }
            );
            return AnchorAdoption.ExitConfirmed;
        }
        if (await sm.membershipService.isSignerOnChain())
            throw reportFatal(
                new Error(
                    `StateApplication - the on-chain anchor ${anchor.hash} at ${anchor.blockHeight} is ${outcome} for a participant or pending participant of fork ${forkId}`
                )
            );
        this.logger.warn("The on-chain anchor cannot be followed; aborting", {
            forkId,
            anchorHeight: anchor.blockHeight,
            outcome
        });
        sm.p2pManager.disconnectAll();
        sm.abort();
        return AnchorAdoption.Aborted;
    }

    /**
     * Prepare: the canonical VM write and the derived VM and chain reads.
     * A failed read restores the previous VM state and throws.
     */
    private async prepare(encodedState: Bytes): Promise<PreparedState> {
        const sm = this.stateManager;
        const previousEncodedState = await sm.diamondStateMachine.getState();
        // Update local EVM/state machine
        await sm.diamondStateMachine.setState(encodedState);
        try {
            const participants = await sm.diamondStateMachine.getParticipants();
            const isListedOnChain =
                await this.isSignerListedOnChain(participants);
            return {
                previousEncodedState,
                participants,
                isListedOnChain,
                nextToWrite: await sm.diamondStateMachine.getNextToWrite()
            };
        } catch (error) {
            await sm.diamondStateMachine.setState(previousEncodedState);
            throw error;
        }
    }

    /**
     * Whether the chain still lists this signer as a participant or a pending
     * participant. Read only when the installed state no longer lists it, so
     * a state that keeps the signer costs no chain read.
     */
    private async isSignerListedOnChain(
        participants: Address[]
    ): Promise<boolean> {
        const sm = this.stateManager;
        if (participants.includes(sm.signerAddress)) return true;
        return sm.membershipService.isSignerOnChain();
    }

    /**
     * Whether `install` still applies now; synchronous, so the commit
     * follows it. A sync install never runs on a channel that closed or
     * aborted meanwhile.
     */
    private isInstallable(install: ForkInstall): boolean {
        const sm = this.stateManager;
        const forkId = install.genesis.forkID;
        return (
            !(install.synced && !sm.validationService.isChannelEngaged()) &&
            !(
                sm.stateProof.isFrozen(forkId) && sm.stateProof.hasProof(forkId)
            ) &&
            !sm.reductionManager.isDeletedReducedFork(forkId) &&
            sm.stateProof.isInstallable(install)
        );
    }

    /**
     * What a detached proof's install makes canonical: the blocks its dry
     * run accepted (`recordAccepted`) above `previousTip`, the fork's held
     * tip (every one on a fork not held), and its final point and tip.
     * None for any other install: it starts at its final point.
     */
    private getMembershipReplay(
        install: ForkInstall
    ): MembershipReplay | undefined {
        const synced = install.synced;
        if (!synced || !("detached" in synced)) return undefined;
        const forkId = install.genesis.forkID;
        const detached = synced.detached;
        const previousTip = this.stateManager.stateProof.getTip(forkId);
        const accepted = detached
            .getAcceptedBlocks()
            .filter(
                ({ block }) =>
                    !previousTip || block.height > previousTip.block.height
            );
        return {
            previousTip,
            accepted,
            finalPoint: detached.getFinalPoint(forkId)!,
            tip: detached.getTip(forkId)!,
            isSignerOnFork:
                previousTip !== undefined ||
                install.genesis.snapshotData.participants.includes(
                    this.stateManager.signerAddress
                )
        };
    }

    /**
     * Commit: synchronous mutations only. The membership replay runs
     * before the installed fork's proof starts: the proof reports its
     * finality advance, which posts a committed exit, so the exit is
     * recorded first, as on the live path. A left fork keeps its frozen
     * proof until its reduction is final on chain. `replay`: what a
     * detached proof's install makes canonical; other installs have none.
     */
    private commit(
        install: ForkInstall,
        prepared: PreparedState,
        replay?: MembershipReplay
    ): void {
        const sm = this.stateManager;
        const forkId = install.genesis.forkID;
        // the fork is active before its proof settles: a growth trigger the
        // install fires (a force exit) is for the active fork
        sm.forkId = forkId;
        if (replay) this.replayMembership(forkId, replay);
        // a frozen fork keeps its new proof frozen
        sm.stateProof.installFork(install);
        // the tip: the installed point, or a detached proof's tip
        const latest = sm.stateProof.getTip(forkId)!.snapshot;
        sm.membershipService.publishOffChainEligibility(
            latest.snapshotData.participants
        );
        this.applyParticipationStatus(
            prepared.participants,
            prepared.isListedOnChain
        );
        // the install checked its growth before the status changed: a seat
        // it grants may now post or dispute what the install could not
        sm.stateProof.recheckGrowth(forkId);
        this.scheduleFollowUps(
            forkId,
            prepared.nextToWrite,
            latest.timestamp,
            replay?.accepted
        );
        sm.p2pManager.localRpc.disputeAgreementService.onForkInstalled();
    }

    /**
     * Replays this signer's membership changes of the blocks the install
     * makes canonical, in order, as live processing does. The heights above
     * the previous tip (a fork not held before: above the installed final
     * point) through the installed tip count toward a pending join's
     * force-join bound (`ChannelJoinService.onBlocksCommitted`), also the
     * final heights a proof jumped over; repeated heights add nothing. An
     * accepted block that adds a spectator or pending joiner seats it, final
     * or not and without waiting for its signatures, which ends its join:
     * the count stops below it. With no such block, an installed final point
     * that lists it seated it at the replay base (a genesis or jumped final
     * heights): it participates before the first replayed block. A block
     * that removes a participant
     * commits its exit (`LeaveChannelService.onBlockCommitted`): the leave
     * continues, also when the tip no longer lists it. A joiner that was not
     * seated has no exit to commit. The final blocks a proof jumped over are
     * not replayed: a participant the installed tip no longer lists left in
     * one of them or in a replayed block, and its exit is committed the same
     * way, on a fork held before the install or whose genesis lists it (a
     * fork that never listed it has no exit). Runs before the installed tip
     * sets the status and before the turn is notified.
     */
    private replayMembership(
        forkId: ForkId,
        {
            previousTip,
            accepted,
            finalPoint,
            tip,
            isSignerOnFork
        }: MembershipReplay
    ): void {
        const sm = this.stateManager;
        const signer = sm.signerAddress;
        const isSeatable =
            sm.status === Status.SYNCED ||
            sm.status === Status.PENDING_PARTICIPANT;
        const seat = isSeatable
            ? accepted.find(({ participantChanges }) =>
                  participantChanges.joined.has(signer)
              )
            : undefined;
        if (
            isSeatable &&
            !seat &&
            finalPoint.snapshot.snapshotData.participants.includes(signer)
        )
            sm.setStatus(Status.PARTICIPATING);
        sm.channelJoinService.onBlocksCommitted(
            (previousTip?.block.height ?? finalPoint.block.height) + 1,
            seat ? seat.block.height - 1 : tip.block.height
        );
        for (const { block, participantChanges } of accepted) {
            if (block === seat?.block) sm.setStatus(Status.PARTICIPATING);
            if (sm.status === Status.PARTICIPATING)
                sm.leaveChannelService.onBlockCommitted(
                    participantChanges,
                    forkId
                );
        }
        if (
            isSignerOnFork &&
            sm.status === Status.PARTICIPATING &&
            !tip.snapshot.snapshotData.participants.includes(signer)
        )
            sm.leaveChannelService.onBlockCommitted(
                { left: new Set([signer]), joined: new Set() },
                forkId
            );
    }

    /**
     * Status reflects the chain. A state that lists the signer makes it a
     * participant; a state that no longer lists it makes it `SYNCED` only
     * once the chain no longer lists it either. A locally reduced fork can
     * drop the signer before the transaction recording that reduction and
     * posting its snapshot is mined; the chain's snapshot event then makes
     * the transition. A pending joiner whose join can still land stays
     * pending, so its own-join observation still starts the force-join
     * bounds; the join service ends a join whose authorization expired.
     */
    private applyParticipationStatus(
        participants: Address[],
        isListedOnChain: boolean
    ): void {
        const sm = this.stateManager;
        const isParticipant = participants.includes(sm.signerAddress);
        if (isParticipant) {
            // a reduction genesis can seat a pending joiner: its join ends on
            // this status change (ChannelJoinService subscribes to
            // onStatusChanged)
            sm.setStatus(Status.PARTICIPATING);
        } else if (sm.channelJoinService.isJoinInProgress()) {
            // the join service ends a join that does not land
            this.logger.info(
                "Installed state does not list this signer; its join is in progress, keeping PENDING_PARTICIPANT"
            );
        } else if (!isListedOnChain) {
            // LeaveChannelService reports this drop as onLeftChannel
            sm.setStatus(Status.SYNCED);
        } else {
            this.logger.info(
                "Installed state no longer lists this signer; keeping the status until the chain drops it",
                { status: sm.status }
            );
        }
    }

    /**
     * `accepted`: the newly canonical blocks of a detached proof; their
     * contract events are published after the state hook and before the
     * turn notice, so the application sees them before its next turn.
     */
    private scheduleFollowUps(
        forkId: ForkId,
        nextToWrite: Address,
        normalizedGenesisTimestamp: number,
        accepted: readonly AcceptedBlock[] = []
    ): void {
        const sm = this.stateManager;
        const nextTransactionCnt = sm.stateProof.getNextBlockHeight(forkId);

        const timeAdjustment =
            normalizedGenesisTimestamp - Clock.getTimeInSeconds();
        const turnTime = sm.timeConfig.p2pTime;
        const timeoutWaitTime =
            timeoutWaitTimeSeconds(sm.timeConfig, nextTransactionCnt) +
            timeAdjustment;
        this.logger.info(
            `setLatestState - schedule timeoutNext in (${timeoutWaitTime}s)`,
            {
                nextToWrite,
                turnTime,
                timeAdjustment,
                timeoutWaitTime,
                genesisTimestamp: normalizedGenesisTimestamp
            }
        );
        sm.participantTimeoutService.scheduleCheck(
            forkId,
            nextTransactionCnt,
            nextToWrite,
            timeoutWaitTime * 1000,
            "participantTimeout(setState)"
        );

        sm.blockQueueManager.scheduleQueueExecution(sm.forkId);

        sm.p2pEventHooks.onSetState?.(forkId);
        for (const { publishEvents } of accepted) publishEvents();
        P2pEventHooksUtils.notifyTurn({
            nextToWrite,
            nextBlockHeight: nextTransactionCnt,
            relevantTimestamp: normalizedGenesisTimestamp,
            currentTimestamp: Clock.getTimeInSeconds(),
            timeConfig: sm.timeConfig,
            p2pEventHooks: sm.p2pEventHooks,
            logger: this.logger,
            leaveChannelService: sm.leaveChannelService
        });
    }
}
