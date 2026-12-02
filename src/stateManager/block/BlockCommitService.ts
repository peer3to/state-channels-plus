import type { ParticipantChanges } from "./SnapshotAssemblyService";
import type StateManager from "../StateManager";
import type AValidationStrategy from "../validationStrategy/AValidationStrategy";
import DisputeValidationStrategy from "../validationStrategy/DisputeValidationStrategy";
import Clock from "@/Clock";
import { Block, StateSnapshot } from "@/models";
import type { BlockPredecessor } from "@/storage/QueueStorage";
import { Status, timeoutWaitTime } from "@/types";
import { Address, Bytes } from "@/types/types";
import { Logger } from "@/utils";
import { LoggerUtils } from "@/utils/LoggerUtils";
import P2pEventHooksUtils from "@/utils/P2pEventHooksUtils";

import type { MessageBlockStruct } from "@typechain-types/contracts/V1/types/DataTypes";

/**
 * Commits a validated block: persists the snapshot, state and block, signs and
 * gossips it, then fires the follow-up side effects (exit, calldata posting,
 * next participant timeout). Shared by the authoring and ingest paths.
 */
export default class BlockCommitService {
    private readonly logger: Logger;

    constructor(
        private readonly stateManager: StateManager,
        logger: Logger
    ) {
        this.logger = logger.child({ component: "BlockCommit" });
    }

    // ─────────────────────── ACTION HANDLERS ───────────────────────
    public async success(
        block: Block,
        stateSnapshot: StateSnapshot,
        encodedStateMachineState: Bytes,
        successCallback: () => void,
        participantChanges: ParticipantChanges,
        options?: {
            outboundMessageBlock?: MessageBlockStruct;
            strategy?: AValidationStrategy;
            /** the replayed block's predecessor (dispute replay only) */
            predecessor?: BlockPredecessor;
            onBlockCommitted?: () => void;
        }
    ): Promise<void> {
        const sm = this.stateManager;
        const isDisputeReplay =
            options?.strategy instanceof DisputeValidationStrategy;
        // step 1 - potentially change status: SYNCED | PENDING_PARTICIPANT → PARTICIPATING.
        // Never from a dispute replay: its block is on the dispute's chain,
        // not this node's live history.
        if (
            !isDisputeReplay &&
            (sm.status === Status.SYNCED ||
                sm.status === Status.PENDING_PARTICIPANT)
        ) {
            const participants = await sm.diamondStateMachine.getParticipants();
            const isParticipant = participants.includes(sm.signerAddress);
            // a seated pending joiner's join ends on this status change:
            // ChannelJoinService subscribes to onStatusChanged
            if (isParticipant) sm.setStatus(Status.PARTICIPATING);
        }
        // step 2 - the participants before and after the block, while the
        // snapshot before it is the head's (a replay's: its predecessor's)
        const participantsUnion = sm.storage.getParticipantsUnionFromSnapshots(
            options?.predecessor?.snapshot ??
                sm.stateProofModule.previous(block.coordinates).snapshot,
            stateSnapshot
        );

        // step 3 - add my signature if appropriate
        if (
            !isDisputeReplay &&
            (await this.shouldSignBlock(block, participantsUnion))
        ) {
            // Sign the block and add our signature to confirmation signatures
            const signature = await block.sign(sm.signer);
            this.logger.debug("Signing block", {
                block: LoggerUtils.getBlockMetadata(block)
            });
            block.expandSignatures([signature]);
        }

        // step 4 - persist the block with its snapshot and state in one
        // synchronous step: a write of the stored proof deletes every point
        // that is not its own. A replayed block stays in its audit: nothing
        // is stored, the audit takes the point from its strategy.
        // TODO - quick hack - cleaner code later
        if (options?.strategy instanceof DisputeValidationStrategy)
            options.strategy.replayed = {
                block,
                snapshot: stateSnapshot,
                state: encodedStateMachineState
            };
        else {
            sm.storage.stateSnapshots.storeStateSnapshot(stateSnapshot);
            sm.storage.stateMachineStates.storeStateMachineState(
                encodedStateMachineState,
                { hash: stateSnapshot.stateMachineStateHash }
            );
            // the stored proof's tail and head move with the block; a fork
            // left meanwhile has no stored proof
            if (block.forkId === sm.forkId)
                this.appendOrAbort(
                    block,
                    stateSnapshot,
                    encodedStateMachineState
                );
            sm.membershipService.publishOffChainEligibility(participantsUnion);
        }
        // The block is canonical from here: a failure in the remaining side
        // effects must not roll the VM back behind stored state.
        options?.onBlockCommitted?.();
        if (!isDisputeReplay) {
            // counts toward the force-join bound while this signer's join is
            // observed and not seated; the join service ignores it otherwise
            sm.channelJoinService.onBlockCommitted(block.height);
            sm.leaveChannelService.onBlockCommitted(participantChanges);
        }
        P2pEventHooksUtils.maybeNotifyBlockFinalized({
            block,
            participantsUnion,
            p2pEventHooks: sm.p2pEventHooks,
            logger: this.logger
        });

        // step 5 - persist the outbound message blocks if any
        if (options?.outboundMessageBlock) {
            sm.storage.outboundMessages.store(options.outboundMessageBlock);
        }

        // TODO - quick hack - cleaner code later
        if (isDisputeReplay) return;

        // step 6 - gossip after local persistence, so echoed confirmations are
        // recognized as duplicates/signature updates instead of being replayed.
        // Relay only blocks whose participant union contains us: a leaver is
        // still PARTICIPATING until its exit snapshot lands, and a relay of a
        // later block would reach peers that already applied that exit as a
        // copy from a source they no longer admit.
        if (
            sm.status === Status.PARTICIPATING &&
            !isDisputeReplay &&
            sm.membershipService.isSignerInUnion(participantsUnion)
        ) {
            sm.p2pManager.remoteRpc.stateTransitionService
                .onBlockConfirmation(block.blockConfirmationStruct)
                .broadcast();
        }

        // step 9 - success callback
        successCallback();

        // step 10 - notify any event hooks
        const nextToWrite = await sm.diamondStateMachine.getNextToWrite();
        const relevantTimestamp = block.getRelevantTimestamp(nextToWrite);
        P2pEventHooksUtils.notifyTurn({
            nextToWrite,
            nextBlockHeight: block.height + 1,
            relevantTimestamp,
            currentTimestamp: Clock.getTimeInSeconds(),
            timeConfig: sm.timeConfig,
            p2pEventHooks: sm.p2pEventHooks,
            logger: this.logger,
            leaveChannelService: sm.leaveChannelService
        });

        // step 11 - maybe post block on chain
        if (block.author === sm.signerAddress) {
            sm.timeoutManager.scheduleTask(
                () => {
                    sm.calldataPostingService.maybePostBlockOnChain(block.hash);
                },
                sm.timeConfig.agreementTime * 1000,
                `maybePostBlockOnChain - block ${block.height} - fork ${block.forkId}`
            );
        }

        // step 12 - schedule a timeout check for the next participant

        sm.participantTimeoutService.scheduleCheck(
            block.forkId,
            block.height + 1, // Check for the next block that the participant should create
            nextToWrite,
            timeoutWaitTime(sm.timeConfig, block.height + 1) * 1000,
            "participantTimeout(onSuccess)"
        );
        // tryExecuteFromQueue is universally scheduled on mutex release
    }

    /**
     * Appends the executed `block` to the stored proof. The stored proof
     * holds the only copy of it, so a refused block is not committed: this
     * node cannot follow the channel without it, it stops, and the caller
     * restores the state machine.
     */
    private appendOrAbort(
        block: Block,
        snapshot: StateSnapshot,
        encodedState: Bytes
    ): void {
        const sm = this.stateManager;
        if (sm.stateProofModule.appendBlock(block, { snapshot, encodedState }))
            return;
        this.logger.error("Executed block refused by the stored proof", {
            block: LoggerUtils.getBlockMetadata(block),
            nextHeight: sm.stateProofModule.nextHeight(block.forkId)
        });
        sm.abort();
        throw new Error(
            `Executed block ${block.hash} at height ${block.height} does not extend the stored proof`
        );
    }

    private async shouldSignBlock(
        block: Block,
        participantsUnion: Address[]
    ): Promise<boolean> {
        const sm = this.stateManager;
        // Never counter-sign on a fork we are disputing: the signature would
        // postdate our dispute and make it stale.
        if (sm.storage.disputes.didIDispute(block.forkId)) return false;
        if (sm.p2pManager.isBlacklisted(block.author)) return false;
        if (sm.status !== Status.PARTICIPATING) return false;
        // Sign only blocks whose previous/resulting participant union contains
        // us (e.g. never after leaving the channel).
        if (!sm.membershipService.isSignerInUnion(participantsUnion)) {
            return false;
        }
        // Check if the block is posted on-chain and I am the next to write
        if (block.onChainTimestamp !== undefined) {
            const nextToWrite = await sm.diamondStateMachine.getNextToWrite();
            if (nextToWrite === sm.signerAddress) {
                return false;
            }
        }

        return true;
    }
}
