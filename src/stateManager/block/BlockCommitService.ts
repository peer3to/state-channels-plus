import type StateManager from "../StateManager";
import type { AssembledTransition } from "./SnapshotAssemblyService";
import Clock from "@/Clock";
import { Block } from "@/models";
import type {
    AcceptedBlock,
    StateProofModule
} from "@/stateProof/StateProofModule";
import { Status, timeoutWaitTime } from "@/types";
import { Address } from "@/types/types";
import { Logger } from "@/utils";
import { LoggerUtils } from "@/utils/LoggerUtils";
import P2pEventHooksUtils from "@/utils/P2pEventHooksUtils";

/**
 * Commits a validated block: persists the snapshot, state and block, signs and
 * gossips it, then fires the follow-up side effects (exit, calldata posting,
 * next participant timeout). Shared by the authoring and ingest paths. A dry
 * run commits into its detached proof alone, with no live effect.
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
    /**
     * Commits `block`, with its assembled transition, into
     * `options.stateProof` (default the canonical proof).
     */
    public async success(
        block: Block,
        {
            stateSnapshot,
            stateAfterInbound,
            successCallback,
            participantChanges,
            union,
            outboundMessageBlock
        }: AssembledTransition,
        options?: {
            /** a dry run's detached proof */
            stateProof?: StateProofModule;
            onBlockCommitted?: () => void;
        }
    ): Promise<void> {
        const sm = this.stateManager;
        const stateProof = options?.stateProof ?? sm.stateProof;
        const isDryRun = stateProof !== sm.stateProof;
        // step 1 - whether the block seats this node: SYNCED | PENDING_PARTICIPANT → PARTICIPATING.
        // Never from a dispute replay: its block is on the dispute's chain,
        // not this node's live history. The status changes only once the
        // block is committed (step 4).
        const isSeated =
            !isDryRun &&
            (sm.status === Status.SYNCED ||
                sm.status === Status.PENDING_PARTICIPANT) &&
            stateSnapshot.snapshotData.participants.includes(sm.signerAddress);
        // the next writer of the block's resulting state, read once for a
        // live block (the signing rule and the turn below); a dry run reads
        // it only to record the block
        const nextToWrite = isDryRun
            ? undefined
            : await sm.diamondStateMachine.getNextToWrite();
        // step 2 - add my signature if appropriate (a dry run signs
        // nothing): the participant union of the block decides
        if (
            nextToWrite !== undefined &&
            (sm.status === Status.PARTICIPATING || isSeated) &&
            this.shouldSignBlock(block, union, nextToWrite)
        ) {
            // Sign the block and add our signature to confirmation signatures
            const signature = await block.sign(sm.signer);
            this.logger.debug("Signing block", {
                block: LoggerUtils.getBlockMetadata(block)
            });
            block.expandSignatures([signature]);
        }

        // step 3 - append the block to the fork's state proof; ingest has
        // already brought the consumed inbound run into the shared store as
        // far as the chain establishes it. A live block's own exit is
        // recorded first, with no await to the append: the append reports
        // a finality advance, which posts a committed exit
        if (!isDryRun)
            sm.leaveChannelService.onBlockCommitted(
                participantChanges,
                block.forkId
            );
        stateProof.append(block, stateSnapshot, stateAfterInbound);
        // the outbound message block is stored with no await to the append:
        // a post the append started reads it
        if (outboundMessageBlock)
            stateProof.storeOutboundMessageBlock(outboundMessageBlock);
        // a dry run keeps the block and its outbound message block in its
        // detached proof; the live effects below are the canonical proof's
        if (nextToWrite === undefined) {
            // a sync's dry run records the block for its merge; the dry
            // run's state machine holds the block's resulting state
            if (stateProof.isRecordingAccepted())
                stateProof.recordAccepted({
                    block,
                    union,
                    nextToWrite: await sm
                        .getStateMachine({ stateProof })
                        .getNextToWrite(),
                    participantChanges,
                    publishEvents: successCallback
                });
            return;
        }
        // The block is canonical from here: a failure in the remaining side
        // effects (a status hook included) must not roll the VM back behind
        // the proof.
        options?.onBlockCommitted?.();
        // step 4 - a seated pending joiner's join ends on this status
        // change: ChannelJoinService subscribes to onStatusChanged
        // the append checked its growth before the seat: the seat may now
        // post or dispute what the append could not
        if (isSeated) {
            sm.setStatus(Status.PARTICIPATING);
            stateProof.recheckGrowth(block.forkId);
        }
        sm.membershipService.publishOffChainEligibility(union);
        // counts toward the force-join bound while this signer's join is
        // observed and not seated; the join service ignores it otherwise
        sm.channelJoinService.onBlocksCommitted(block.height, block.height);

        // step 5 - gossip after local persistence, so echoed confirmations are
        // recognized as duplicates/signature updates instead of being replayed.
        if (this.shouldRelayBlock(union)) this.relay(block);

        // step 6 - success callback
        successCallback();

        // step 7 - notify any event hooks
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

        // step 8 - maybe post block on chain
        if (block.author === sm.signerAddress) {
            sm.timeoutManager.scheduleTask(
                () =>
                    sm.calldataPostingService.maybePostBlockOnChain(block.hash),
                sm.timeConfig.agreementTime * 1000,
                `maybePostBlockOnChain - block ${block.height} - fork ${block.forkId}`
            );
        }

        // step 9 - schedule a timeout check for the next participant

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
     * Signs and relays a block a sync newly accepted into the canonical
     * proof, by the rules of a committed block: its dry run signed and
     * relayed nothing. The block is judged by its own participant union
     * and next writer (`accepted`, from its dry-run commit), whoever
     * authored it and whatever this node's status is now: a node outside
     * the union signs and relays nothing. A block the canonical proof no
     * longer holds (compacted) is relayed as signed here. The proof
     * reports the finality advance our signature causes. The caller
     * confirms the blocks in order, each once, and holds the validation
     * mutex.
     */
    public async confirmSyncedBlock(accepted: AcceptedBlock): Promise<void> {
        const sm = this.stateManager;
        const union = accepted.union;
        // the canonical copy holds the signatures merged since the dry run
        const block =
            sm.stateProof.getBlock(accepted.block.hash) ?? accepted.block;
        let signed = block;
        if (this.shouldSignBlock(block, union, accepted.nextToWrite)) {
            signed = block
                .authorSignedCopy()
                .expandSignatures([
                    ...block.confirmationSignatures,
                    await block.sign(sm.signer)
                ]);
            sm.stateProof.mergeSignatures(signed);
        }
        if (union.includes(sm.signerAddress))
            this.relay(sm.stateProof.getBlock(block.hash) ?? signed);
    }

    /**
     * Relay only blocks whose participant union contains us: a leaver is
     * still PARTICIPATING until its exit snapshot lands, and a relay of a
     * later block would reach peers that already applied that exit as a
     * copy from a source they no longer admit. A spectator never relays.
     */
    public shouldRelayBlock(union: readonly Address[]): boolean {
        const sm = this.stateManager;
        return (
            sm.status === Status.PARTICIPATING &&
            union.includes(sm.signerAddress)
        );
    }

    public relay(block: Block): void {
        this.stateManager.p2pManager.remoteRpc.stateTransitionService
            .onBlockConfirmation(block.blockConfirmationStruct)
            .broadcast();
    }

    /**
     * The signing rule both commit paths share; the live path also requires
     * this node to take part (participating, or seated by the block).
     * `nextToWrite` is the next writer of the block's resulting state.
     */
    private shouldSignBlock(
        block: Block,
        union: Address[],
        nextToWrite: Address
    ): boolean {
        const sm = this.stateManager;
        // one signature per signer: the author's own signature counts, and
        // a block is never signed twice
        if (block.didSign(sm.signerAddress)) return false;
        if (sm.p2pManager.isBlacklisted(block.author)) return false;
        // Sign only blocks whose previous/resulting participant union contains
        // us (e.g. never after leaving the channel).
        if (!union.includes(sm.signerAddress)) return false;
        // a block posted on-chain is not signed by its next writer
        return (
            block.onChainTimestamp === undefined ||
            nextToWrite !== sm.signerAddress
        );
    }
}
