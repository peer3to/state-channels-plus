import ADiamondStateMachine from "@/ADiamondStateMachine";
import { Block, StateSnapshot } from "@/models";
import P2pEventHooks from "@/P2pEventHooks";
import type StateManager from "@/stateManager";
import type { ReductionGenesis } from "@/stateManager/reduction";
import { ReRootVerdict } from "@/stateProof/types";
import Storage from "@/storage";
import { Status } from "@/types";
import { isCommittedParticipantStatus } from "@/types/flags";
import {
    ChannelId,
    Timestamp,
    Address,
    Hash,
    ForkId,
    Bytes
} from "@/types/types";
import { Codec, DetachedPromises, hash, Logger, Type } from "@/utils";
import { errorMessage } from "@/utils/errorMessage";
import { tryHandleEvmError } from "@/utils/evmErrorHandler";
import { LoggerUtils } from "@/utils/LoggerUtils";
import P2pEventHooksUtils from "@/utils/P2pEventHooksUtils";
import {
    MessageBlockStruct,
    SignedBlockStruct,
    StateSnapshotStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import {
    DisputeAuditingDataStruct,
    DisputeConfirmationStruct
} from "@typechain-types/contracts/V1/types/DisputeTypes";
import { TransactionResponse } from "ethers";

export type EventCoordinate = {
    blockNumber: number;
    logIndex: number;
};

/**
 * A log index after every log of its block: a chain read pinned at a block
 * holds all of that block's logs, so it orders as that block's last log.
 */
export const END_OF_BLOCK_LOG_INDEX = Number.MAX_SAFE_INTEGER;

export class EventHandler {
    private logger: Logger;
    private disputeHandlingPromises = new Map<Hash, Promise<void>>();
    // aborted by `dispose`: ends the window reads' chain-head waits
    private readonly disposal = new AbortController();

    constructor(
        private storage: Storage,
        private stateManager: StateManager,
        private p2pEventHooks: P2pEventHooks,
        private diamondStateMachine: ADiamondStateMachine,
        logger: Logger
    ) {
        this.logger = logger.child({ component: "EventHandler" });
    }

    /** End every window read's wait for the chain head (timer and block listener). */
    public dispose(): void {
        this.disposal.abort();
    }

    async onChannelOpened(
        channelId: ChannelId,
        stateSnapshot: StateSnapshotStruct,
        encodedState: Bytes,
        coordinate: EventCoordinate
    ): Promise<void> {
        this.logger.debug("Channel opened", {
            channelId,
            forkId: stateSnapshot.forkId
        });

        await this.diamondStateMachine.localDiamondContract.onChannelOpened(
            channelId,
            stateSnapshot,
            encodedState,
            coordinate.blockNumber,
            coordinate.logIndex
        );

        await this.stateManager.withMutex(
            () =>
                this.stateManager.stateApplicationService.unsafeSetGenesisState(
                    stateSnapshot.snapshotData,
                    encodedState,
                    stateSnapshot.forkId,
                    Number(stateSnapshot.timestamp)
                ),
            { taskName: "onChannelOpened.setGenesisState" }
        );

        this.stateManager.membershipService.publishOnChainSnapshot(
            stateSnapshot
        );

        // This remains the single ethers-backed channel-event intake. After
        // this handler finishes mirror/state updates, the runtime publishes
        // the completed invocation on its typed event bus. Protocol services
        // subscribe there instead of owning duplicate provider listeners,
        // replay rules, ordering, and cleanup.
    }

    async onStateSnapshotUpdated(
        channelId: ChannelId,
        stateSnapshot: StateSnapshotStruct,
        coordinate: EventCoordinate
    ): Promise<void> {
        if (String(this.stateManager.channelId) !== String(channelId)) {
            this.logger.debug(
                "Ignoring state snapshot for a channel that is no longer selected",
                { channelId }
            );
            return;
        }
        // the fork this node follows and its status when the anchor arrives,
        // read before the first await: another log of the same transaction
        // (its storage clear) can end a removed member's membership while
        // the mirror applies the snapshot, and a sync, a reduction or a
        // removal can change them before the verdict below is acted on
        const forkIdAtAnchor = this.stateManager.forkId;
        const statusAtAnchor = this.stateManager.status;
        const localDiamond = this.diamondStateMachine.localDiamondContract;
        await localDiamond.onStateSnapshotUpdated(
            channelId,
            stateSnapshot,
            coordinate.blockNumber,
            coordinate.logIndex
        );
        // The mirror drops a snapshot older than one it already applied (a
        // pinned read that resolves after a later event); membership then
        // keeps the newer one too.
        const mirrored = StateSnapshot.from(
            await localDiamond.getStateSnapshot(channelId)
        );
        if (mirrored.hash !== StateSnapshot.from(stateSnapshot).hash) {
            this.logger.debug(
                "Ignoring a state snapshot older than the mirrored one",
                { channelId, mirroredSnapshotHash: mirrored.hash }
            );
            return;
        }

        this.stateManager.membershipService.publishOnChainSnapshot(
            stateSnapshot
        );
        // the anchor moved: the stored proof of its fork is rooted there. Not
        // awaited: the re-root waits for queued proof writes, which can wait
        // for event recovery.
        void this.stateManager.stateProofModule
            .apply({ kind: "anchor", anchor: mirrored })
            .then((verdict) =>
                this.onReRootVerdict(
                    channelId,
                    stateSnapshot,
                    verdict,
                    forkIdAtAnchor,
                    statusAtAnchor
                )
            )
            .catch((error) => {
                // the continuation is not awaited: its fatal error aborts
                // the runtime here, never as an unhandled rejection
                this.logger.error(
                    "onStateSnapshotUpdated - anchor handling failed, aborting",
                    { channelId, error: errorMessage(error) }
                );
                this.stateManager.abort();
            });
        // a fork the anchor left keeps no audit result
        this.stateManager.stateProofModule.releaseLeftForks(mirrored);
        await this.processStateSnapshotUpdated(channelId, stateSnapshot);
    }

    async onBlockCalldataPosted(
        channelId: ChannelId,
        commitmentHash: Hash,
        sender: Address,
        signedBlock: SignedBlockStruct,
        timestamp: Timestamp
    ): Promise<void> {
        this.logger.verbose("Block calldata posted on-chain", {
            channelId,
            commitmentHash,
            sender,
            signedBlock: LoggerUtils.getBlockMetadata(
                Block.fromSignedBlock(signedBlock)
            )
        });
        // Recovery schedules this handler without awaiting validation; keep
        // this store before the first await so its immediate re-read is valid.
        this.storage.blockCalldata.storeBlockCalldata({
            signedBlock,
            onChainTimestamp: timestamp
        });
        await this.diamondStateMachine.localDiamondContract.onBlockCalldataPosted(
            channelId,
            commitmentHash,
            sender,
            signedBlock,
            timestamp
        );
        this.p2pEventHooks.onPostedCalldata?.();

        await this.stateManager.blockQueueManager.ingestPostedBlock({
            signedBlock,
            onChainTimestamp: timestamp
        });
    }

    async onDisputeCommitted(
        channelId: ChannelId,
        disputeConfirmation: DisputeConfirmationStruct,
        disputeCreationTimestamp: Timestamp,
        isFinal: boolean,
        windowCreationTimestamp: Timestamp,
        coordinate: EventCoordinate,
        disputeAuditingData?: DisputeAuditingDataStruct
    ): Promise<void> {
        const disputeHash = hash(
            disputeConfirmation.signedDispute.encodedDispute
        );
        const inFlight = this.disputeHandlingPromises.get(disputeHash);
        if (inFlight) return inFlight;

        const handling = this.handleDisputeCommitted(
            channelId,
            disputeConfirmation,
            disputeCreationTimestamp,
            isFinal,
            windowCreationTimestamp,
            coordinate,
            disputeAuditingData
        ).finally(() => {
            if (this.disputeHandlingPromises.get(disputeHash) === handling) {
                this.disputeHandlingPromises.delete(disputeHash);
            }
        });
        this.disputeHandlingPromises.set(disputeHash, handling);
        return handling;
    }

    async onChainSlashed(
        channelId: ChannelId,
        participant: Address,
        timestamp: Timestamp
    ): Promise<void> {
        this.stateManager.membershipService.observeOnChainSlash(participant);
        await this.diamondStateMachine.localDiamondContract.onOnChainSlashAdded(
            channelId,
            participant,
            timestamp
        );
        this.stateManager.p2pManager.disconnectAndBlacklistPeerByEvmAddress(
            participant
        );
        const latestFork = this.stateManager.forkId;
        let isDisputed =
            await this.diamondStateMachine.localDiamondContract.isForkDisputed(
                channelId,
                latestFork
            );
        if (!isDisputed)
            isDisputed =
                await this.stateManager.stateChannelManagerContract.isForkDisputed(
                    channelId,
                    latestFork
                );
        const participants = await this.diamondStateMachine.getParticipants();
        if (!isDisputed && participants.includes(participant.toString())) {
            await this.stateManager.disputeManager.dispute(latestFork);
        }
    }

    async onDisputeReducedResultCommitted(
        channelId: ChannelId,
        forkId: ForkId,
        reducedForkId: ForkId,
        reductionTimestamp: Timestamp,
        reducer: Address,
        coordinate: EventCoordinate
    ): Promise<void> {
        // The fork's dispute window is over; its evidence comparison with it.
        this.stateManager.disputeManager.clearCache(forkId);
        // sync LocalDiamond state
        await this.diamondStateMachine.localDiamondContract.onDisputeReducedResultCommitted(
            channelId,
            forkId,
            reducedForkId,
            reductionTimestamp,
            reducer,
            coordinate.blockNumber,
            coordinate.logIndex
        );

        // Event synchronization remains pending while reduction validation and
        // any companion dispute-event recovery settle.
        await this.processDisputeReducedResultCommitted(
            channelId,
            forkId,
            reducedForkId,
            reducer
        );
    }

    async onWithdrawalsUpdated(
        channelId: ChannelId,
        totalWithdrawals: any,
        coordinate: EventCoordinate
    ): Promise<void> {
        await this.diamondStateMachine.localDiamondContract.onWithdrawalsUpdated(
            channelId,
            totalWithdrawals,
            coordinate.blockNumber,
            coordinate.logIndex
        );
    }

    async onChannelStorageCleared(
        channelId: ChannelId,
        firstPrunedInboundMessageBlockHash: Hash,
        coordinate: EventCoordinate
    ): Promise<void> {
        await this.diamondStateMachine.localDiamondContract.onChannelStorageCleared(
            channelId,
            firstPrunedInboundMessageBlockHash,
            coordinate.blockNumber,
            coordinate.logIndex
        );
        this.stateManager.membershipService.resetEligibility();
    }

    /**
     * A kill slashes through `ChainSlashed`, emitted before this event for
     * each address it slashes (the disputer, or a final-history kill's
     * double signers): `onChainSlashed` already recorded, observed and
     * blacklisted them. This handler only removes the dispute.
     */
    async onDisputeKilled(
        channelId: ChannelId,
        forkId: ForkId,
        disputer: Address,
        disputeHash: Hash
    ): Promise<void> {
        // The cached comparison may have been against the killed dispute; the
        // next audit of this fork compares again.
        this.stateManager.disputeManager.clearCache(forkId);
        await this.diamondStateMachine.localDiamondContract.onDisputeKilled(
            channelId,
            forkId,
            disputer,
            disputeHash
        );

        // Log dispute killed event
        // Note: The kill reason is logged earlier when validation fails in onDisputeCommitted
        this.logger.warn("💀 Dispute killed on-chain", {
            forkId,
            disputer: disputer,
            disputeHash: disputeHash,
            channelId
        });

        const commitments =
            await this.stateManager.stateChannelManagerContract.getWindowCommitments(
                channelId,
                forkId
            );
        if (commitments.length !== 0) return;

        //isDisputeWindowRelevant?
        const isRelevant = this.stateManager.forkId === forkId;
        if (!isRelevant) return;

        // All honest peers can observe the kill and attempt to replace the
        // dispute. Only the first upload wins.
        await this.stateManager.disputeManager.dispute(forkId);
    }

    async onInboundMessagesProcessed(
        channelId: ChannelId,
        messageBlock: MessageBlockStruct
    ): Promise<void> {
        const messageBlockHash = hash(
            Codec.encode(messageBlock, Type.MessageBlock)
        );
        await this.stateManager.onInboundMessage(
            messageBlock,
            messageBlockHash
        );
        await this.diamondStateMachine.localDiamondContract.onInboundMessagesProcessed(
            channelId,
            messageBlock
        );

        // A delivered join event publishes eligibility before later gossip.
        this.stateManager.membershipService.observeInboundMembership(
            messageBlock
        );
    }

    /**
     * Acts on the re-root to a new on-chain anchor (`StateProofModule.apply`):
     * an anchor that is not on this node's history is an unknown snapshot
     * (`onUnknownSnapshot`); an anchor above its head starts a sync to it;
     * an undecided re-root waits for the next chain event.
     */
    private async onReRootVerdict(
        channelId: ChannelId,
        stateSnapshot: StateSnapshotStruct,
        verdict: ReRootVerdict,
        forkIdAtAnchor: ForkId,
        statusAtAnchor: Status
    ): Promise<void> {
        const anchor = StateSnapshot.from(stateSnapshot);
        switch (verdict) {
            case ReRootVerdict.Conflict:
                await this.onUnknownSnapshot(
                    channelId,
                    stateSnapshot,
                    forkIdAtAnchor,
                    statusAtAnchor
                );
                return;
            case ReRootVerdict.Behind:
                await this.stateManager.p2pManager.localRpc.spectateService.syncToSnapshot(
                    channelId,
                    anchor
                );
                return;
            case ReRootVerdict.Undecided:
                this.logger.debug(
                    "onStateSnapshotUpdated - re-root undecided, the next chain event re-roots again",
                    { channelId, hash: anchor.hash }
                );
                return;
        }
    }

    /**
     * A chain snapshot that is not on this node's history. The node's role is
     * its status when the snapshot arrived (`statusAtAnchor`). A spectator
     * (`SYNCED`) aborts the channel when the snapshot is on the fork it
     * followed when the snapshot arrived and still follows; a participant or
     * a pending joiner stops with a fatal error, unless the snapshot removed
     * it.
     */
    private async onUnknownSnapshot(
        channelId: ChannelId,
        stateSnapshot: StateSnapshotStruct,
        forkIdAtAnchor: ForkId,
        statusAtAnchor: Status
    ): Promise<void> {
        const updatedSnapshot = StateSnapshot.from(stateSnapshot);
        const { stateProofModule } = this.stateManager;
        // a participant the snapshot removed can turn SYNCED during the
        // re-root: it keeps the participant's handling
        if (statusAtAnchor === Status.SYNCED) {
            // another fork's snapshot is a fork change, not a conflict with
            // this spectator's history: an older fork lies behind it, and a
            // newer one is followed by its reduction or a sync. A fork change
            // since the snapshot arrived makes the verdict stale.
            if (
                updatedSnapshot.forkID !== forkIdAtAnchor ||
                updatedSnapshot.forkID !== this.stateManager.forkId
            ) {
                this.logger.debug(
                    "onStateSnapshotUpdated - another fork's snapshot while SYNCED, no abort",
                    { channelId, hash: updatedSnapshot.hash }
                );
                return;
            }
            this.logger.warn(
                "onStateSnapshotUpdated - unknown snapshot of the own fork while SYNCED, aborting",
                { channelId, hash: updatedSnapshot.hash }
            );
            this.stateManager.abort();
            return;
        }
        if (isCommittedParticipantStatus(statusAtAnchor)) {
            const snapshotParticipants = stateSnapshot.snapshotData
                .participants as Address[];
            const signerRemoved =
                !this.stateManager.membershipService.includesSigner(
                    snapshotParticipants
                );
            // a removal (a leave, a slash, an eviction): the leave service
            // observes it and reports onLeftChannel. A pending joiner is
            // never listed: its join service ends the join (seated,
            // refused, expired, or dropped by the chain).
            if (signerRemoved) return;
            const currentForkId = this.stateManager.forkId;
            if (updatedSnapshot.forkID !== currentForkId) {
                // Chain events carry no cross-event ordering. Join the
                // fork's one reduction operation before deciding the
                // announced snapshot is unknown.
                await this.stateManager.reductionManager.tryReduce(
                    currentForkId
                );
            }
            // the re-root found it off this fork's history; another fork's
            // snapshot is unknown unless the reduction made it known
            if (
                updatedSnapshot.forkID === currentForkId ||
                !stateProofModule.knowsPoint(updatedSnapshot)
            ) {
                this.logger.error(
                    "onStateSnapshotUpdated - unknown snapshot while participant/pending, fatal",
                    {
                        channelId,
                        status: statusAtAnchor,
                        hash: updatedSnapshot.hash
                    }
                );
                throw new Error(
                    `onStateSnapshotUpdated: unknown snapshot ${updatedSnapshot.hash} while status=${statusAtAnchor}`
                );
            }
        }
    }

    private async processStateSnapshotUpdated(
        channelId: ChannelId,
        stateSnapshot: StateSnapshotStruct
    ): Promise<void> {
        // TODO - gate this TS handler by ascending (blockNumber, logIndex); the local-EVM mirror already does

        // a snapshot not on this node's history is left to the re-root
        // verdict (onReRootVerdict): no leave or close is read from it
        if (
            !this.stateManager.stateProofModule.knowsPoint(
                StateSnapshot.from(stateSnapshot)
            )
        )
            return;

        const snapshotParticipants = stateSnapshot.snapshotData
            .participants as Address[];
        const status = this.stateManager.status;

        const snapshotHasSigner =
            this.stateManager.membershipService.includesSigner(
                snapshotParticipants
            );

        // Detect when we've fully left the channel: the chain drops a seat or
        // a landed pending join after the local state already dropped it.
        const membership = this.stateManager.membershipService;
        if (
            isCommittedParticipantStatus(status) &&
            !snapshotHasSigner &&
            !(await membership.isSignerInLocalState()) &&
            !(await membership.isSignerPendingOnChain(channelId)) &&
            !this.stateManager.channelJoinService.isJoinInProgress()
        ) {
            this.logger.info(
                "onStateSnapshotUpdated - signer left channel, transitioning to SYNCED",
                { channelId, status: LoggerUtils.enumToString(Status, status) }
            );
            // LeaveChannelService reports this drop as onLeftChannel
            membership.dropMembership();
        }

        // Check if channel should be closed (0 participants remaining)
        if (stateSnapshot.snapshotData.participants.length === 0) {
            this.logger.info(
                "Channel has 0 participants remaining, closing channel",
                {
                    channelId
                }
            );
            await this.handleChannelClose(channelId);
        }
    }

    private async handleChannelClose(channelId: ChannelId): Promise<void> {
        this.logger.info("Handling channel close", { channelId });

        this.stateManager.setStatus(Status.NOT_OPENED);

        // Disconnect from all peers in this channel
        this.stateManager.p2pManager.disconnectAll();

        // Trigger channelclosed hook?
        this.p2pEventHooks.onCloseChannel?.(channelId);
    }

    private async handleDisputeCommitted(
        channelId: ChannelId,
        disputeConfirmation: DisputeConfirmationStruct,
        disputeCreationTimestamp: Timestamp,
        isFinal: boolean,
        windowCreationTimestamp: Timestamp,
        coordinate: EventCoordinate,
        disputeAuditingData?: DisputeAuditingDataStruct
    ): Promise<void> {
        const dispute = Codec.decode(
            disputeConfirmation.signedDispute.encodedDispute,
            Type.Dispute
        );
        const forkId = dispute.input.forkId;

        const disputeMeta = LoggerUtils.getDisputeMetadata(dispute);
        const formattedHash = LoggerUtils.formatHash(disputeMeta.disputeHash);
        this.logger.info(`✅ Dispute received: ${formattedHash}`, {
            dispute: disputeMeta,
            isFinal: isFinal,
            disputeConfirmation,
            windowCreationTimestamp,
            auditingDataPosted: disputeAuditingData ? true : false
        });

        // sync LocalDiamond state
        await this.diamondStateMachine.localDiamondContract.onDisputeCommitted(
            channelId,
            dispute,
            disputeCreationTimestamp,
            isFinal,
            windowCreationTimestamp
        );

        const window = await this.getRelevantWindow(
            channelId,
            forkId,
            isFinal,
            coordinate
        );
        if (!window) return;
        const { isExpired, killPeriodEnd } = window;

        this.stateManager.blockQueueManager.clearFork(forkId);

        const isFirstOccurrence =
            this.stateManager.p2pManager.localRpc.isForkDisputedService.requestDisputeAcknowledgment(
                channelId,
                forkId
            );

        if (isFirstOccurrence) {
            this.p2pEventHooks.onDisputeStarted?.(
                this.stateManager.timeConfig.evidenceTime * 3
            );
        }

        if (isFinal) {
            this.storage.disputes.storeDisputeConfirmation(disputeConfirmation);
            let genesis: ReductionGenesis;
            try {
                const latestSnapshot =
                    this.stateManager.agreementManager.getLatestSnapshotFromStateProof(
                        dispute.input.stateProof,
                        forkId
                    );
                // read with the snapshot: the final point may pass it meanwhile
                // (an open tail block's state is replayed: only the final
                // point and head states are held)
                const latestStateMachineState =
                    await this.stateManager.stateProofModule.readState(
                        latestSnapshot
                    );
                const inboundMessageBlocks =
                    disputeAuditingData?.inboundMessageBlocks ??
                    (await this.stateManager.eventSyncService.loadSynchronizedInboundRun(
                        dispute.input.latestInboundMessageBlockHash as Hash,
                        latestSnapshot.latestInboundMessageBlockHash,
                        latestSnapshot.timestamp,
                        channelId
                    ));
                if (!inboundMessageBlocks) {
                    // cannot read the final dispute's inbound run yet. the
                    // confirmation is already stored, so the ordinary reduce
                    // path picks the window up with this dispute in it and
                    // derives the same result
                    this.logger.warn(
                        "Final dispute genesis deferred: inbound run unavailable",
                        { channelId, forkId, dispute: disputeMeta }
                    );
                    this.stateManager.reductionManager.schedule(
                        forkId,
                        Number(disputeCreationTimestamp) +
                            this.stateManager.timeConfig.chainFallbackTime,
                        true
                    );
                    return;
                }
                if (!latestStateMachineState) {
                    throw new Error(
                        `StateMachineState not available for latest snapshot hash: ${latestSnapshot.stateMachineStateHash}`
                    );
                }

                const outputSnapshotData =
                    await this.diamondStateMachine.localDiamondContract.computeDisputeOutputSnapshotData.staticCall(
                        dispute.input,
                        latestSnapshot.toStruct(),
                        latestStateMachineState,
                        inboundMessageBlocks
                    );
                const disputeOutputState =
                    await this.diamondStateMachine.localDiamondContract.computeDisputeOutputState.staticCall(
                        dispute.input,
                        latestSnapshot.toStruct(),
                        latestStateMachineState,
                        inboundMessageBlocks
                    );
                genesis = {
                    genesisSnapshot: {
                        forkId: dispute.outputSnapshotDataHash,
                        blockHeight: 0,
                        // A threshold-final upload backdates the evidence timestamp,
                        // so its kill period ends at this event's creation timestamp.
                        timestamp: Number(disputeCreationTimestamp),
                        snapshotData: outputSnapshotData
                    },
                    encodedState:
                        disputeOutputState.encodedModifiedState as Bytes,
                    outboundMessageBlock:
                        disputeOutputState.outboundMessageBlock.messages
                            .length > 0
                            ? disputeOutputState.outboundMessageBlock
                            : undefined
                };
            } catch (error) {
                const status = this.stateManager.status;
                if (!isCommittedParticipantStatus(status)) {
                    this.logger.warn(
                        "Unable to prepare final dispute genesis as a non-participant; aborting",
                        { channelId, forkId, status, error }
                    );
                    this.stateManager.abort();
                    return;
                }
                this.logger.error("Final dispute genesis preparation failed", {
                    forkId,
                    status,
                    error
                });
                throw error;
            }
            await this.stateManager.reductionManager.completeWithGenesis(
                forkId,
                dispute.outputSnapshotDataHash as ForkId,
                genesis
            );
            return;
        }

        // only participants and pending participants audit: data
        // availability is guaranteed to them alone
        if (!isCommittedParticipantStatus(this.stateManager.status)) {
            await this.persistDisputeAndNotify(
                channelId,
                forkId,
                disputeConfirmation
            );
            this.stateManager.reductionManager.schedule(
                forkId,
                Number(killPeriodEnd)
            );
            return;
        }
        // The window read above decides this current-time race.
        if (isExpired) {
            // The kill period is over, so this dispute can no longer be
            // challenged. Preserve all available data and reduce from it.
            this.logger.warn(
                "onDisputeCommited: Kill period EXPIRED! Unconditionally persisting the dispute!",
                { dispute: disputeMeta }
            );
            // Audit it anyway: the replay persists the blocks, snapshots
            // and states the reduction reads. Its verdict can no longer kill.
            const isValid =
                await this.stateManager.disputeValidationService.validateDispute(
                    dispute,
                    disputeAuditingData
                );
            if (!isValid)
                this.logger.warn(
                    "Expired dispute is invalid, but can no longer be killed",
                    { dispute: disputeMeta }
                );
            await this.persistDisputeAndNotify(
                channelId,
                forkId,
                disputeConfirmation
            );
            this.stateManager.reductionManager.schedule(
                forkId,
                Number(killPeriodEnd)
            );
            return;
        }

        // not final - validate dispute and challenge if invalid. The kill
        // period end is the one read before the audit; later evidence only
        // extends it.
        const deadlines = {
            killPeriodEnd: Number(killPeriodEnd),
            evidencePeriodEnd:
                Number(windowCreationTimestamp) +
                this.stateManager.timeConfig.evidenceTime
        };
        this.logger.info(
            `Dispute audit start ${formattedHash}`,
            LoggerUtils.getDisputeDeadlineMetadata(deadlines)
        );
        // our dispute's proof builds while the audit runs: the kill or the
        // evidence comparison after the verdict reuses it; a failed build
        // resolves undefined and the dispute builds its own
        const latestStateProof = this.storage.disputes.didIDispute(forkId)
            ? undefined
            : this.stateManager.stateProofModule
                  .buildStateProof(forkId)
                  .catch(() => undefined);
        const isValid =
            await this.stateManager.disputeValidationService.validateDispute(
                dispute,
                disputeAuditingData
            );

        if (!isValid) {
            const disputeFraudProof =
                this.storage.disputeFraudProofs.getDisputeFraudProofForDispute(
                    dispute
                );
            const killReason = disputeFraudProof
                ? LoggerUtils.getDisputeFraudProofMeta(disputeFraudProof)
                : undefined;

            if (!disputeFraudProof) {
                this.logger.error(
                    "Dispute audit returned false without a stored fraud proof",
                    { channelId, forkId, dispute: disputeMeta }
                );
                throw new Error(
                    `Dispute audit failed without fraud proof: ${disputeMeta.disputeHash}`
                );
            }

            this.logger.warn(
                `❌ Dispute auditing failed - killing dispute ${formattedHash}`,
                {
                    killReason,
                    ...LoggerUtils.getDisputeDeadlineMetadata(deadlines)
                }
            );

            // Our own evidence goes in at once: the kill and our dispute land in
            // one multicall (or the kill first, alone, when both do not fit one
            // transaction). Our dispute lists none of the kill's slashes. A peer
            // that already disputed this fork only kills, at once and
            // concurrently with its own upload. Slashes its own dispute misses
            // are applied in the next fork.
            if (this.storage.disputes.didIDispute(forkId))
                await this.stateManager.disputeManager.killDispute(dispute);
            else
                await this.stateManager.disputeManager.dispute(forkId, {
                    kill: dispute,
                    latestStateProof
                });
            return;
        }

        this.logger.info(
            `✅ Dispute auditing successful ${formattedHash}`,
            LoggerUtils.getDisputeDeadlineMetadata(deadlines)
        );
        await this.persistDisputeAndNotify(
            channelId,
            forkId,
            disputeConfirmation
        );

        const canConstructMoreEvidence =
            await this.stateManager.disputeManager.shouldAddOwnEvidence(
                forkId,
                dispute,
                latestStateProof
            );
        if (canConstructMoreEvidence) {
            this.logger.info(
                `More evidence can be constructed for dispute ${formattedHash}, disputing...`
            );
            // Do not return after this call. `dispute` is a no-op when this
            // node already committed in the current window, so there may be
            // no later DisputeCommitted event to schedule reduction. Fall
            // through and schedule from the commitment handled here. If this
            // call uploads a fresh commitment, its event can reschedule the
            // reduction with the later window end.
            await this.stateManager.disputeManager.dispute(forkId, {
                latestStateProof
            });
        }

        this.stateManager.reductionManager.schedule(
            forkId,
            Number(killPeriodEnd)
        );
    }

    /**
     * The on-chain window of a relevant dispute, or undefined for one that is
     * not. A dispute is relevant on the current fork, or when final and it
     * completes an operation after its locally computed candidate changed the
     * current fork: late non-final events must not restart validation or
     * evidence construction for the resolved fork. The fork's first dispute
     * upload opens its window. The chain deletes the windows only when it
     * closes the channel, or on a snapshot update that clears storage and
     * whose fork has no window, so a dispute without its window was settled
     * while its event waited to be handled. Logs arrive from every RPC node
     * but the read goes to one: a missing window counts only at a read at or
     * after the event's block, so a node behind it is waited for, never
     * trusted. A window that exists is acted on at once.
     */
    private async getRelevantWindow(
        channelId: ChannelId,
        forkId: ForkId,
        isFinal: boolean,
        coordinate: EventCoordinate
    ) {
        const isTracked =
            this.stateManager.forkId === forkId ||
            (isFinal &&
                this.stateManager.reductionManager.hasOperation(forkId));
        if (!isTracked) return undefined;
        const contract = this.stateManager.stateChannelManagerContract;
        const latest = await contract.isKillPeriodExpired(channelId, forkId);
        if (latest.windowExists) return latest;
        const eventSyncService = this.stateManager.eventSyncService;
        const readWindow = () =>
            eventSyncService.readAtHead((blockTag) =>
                contract.isKillPeriodExpired(channelId, forkId, { blockTag })
            );
        let read = await readWindow();
        while (read.blockNumber < coordinate.blockNumber) {
            await eventSyncService.waitForChainHead(
                coordinate.blockNumber,
                this.stateManager.timeConfig.agreementTime * 1000,
                this.disposal.signal
            );
            if (this.disposal.signal.aborted) return undefined;
            read = await readWindow();
        }
        const window = read.value;
        if (window.windowExists) return window;
        this.logger.warn(
            "Ignoring a dispute whose window the chain already cleared",
            { channelId, forkId }
        );
        return undefined;
    }

    private async persistDisputeAndNotify(
        channelId: ChannelId,
        forkId: ForkId,
        disputeConfirmation: DisputeConfirmationStruct
    ): Promise<void> {
        this.storage.disputes.storeDisputeConfirmation(disputeConfirmation);
        await P2pEventHooksUtils.notifyDisputeUpdate({
            channelId,
            forkId,
            storage: this.storage,
            p2pEventHooks: this.p2pEventHooks,
            diamondStateMachine: this.diamondStateMachine,
            logger: this.logger
        });
    }

    private async processDisputeReducedResultCommitted(
        channelId: ChannelId,
        forkId: ForkId,
        reducedForkId: ForkId,
        reducer: Address
    ): Promise<void> {
        // if it's not part of the fork choice rule, ignore it - it's spam
        const isRelevant =
            this.stateManager.forkId === forkId ||
            this.stateManager.reductionManager.hasOperation(forkId);
        if (!isRelevant) {
            return;
        }

        // isFinal?
        if (
            await this.stateManager.stateChannelManagerContract.isReduceChallengePeriodExpired(
                channelId,
                forkId
            )
        ) {
            // If final, set fork and start building on it
            await this.stateManager.reductionManager.tryReduce(forkId);
            return;
        }

        // Not final - validate the reduction
        let isValid: boolean;
        try {
            isValid = await this.validateDisputeReductionAndChallenge(
                forkId,
                reducedForkId
            );
        } catch (error) {
            const status = this.stateManager.status;
            if (!isCommittedParticipantStatus(status)) {
                this.logger.warn(
                    "Unable to validate dispute reduction as a non-participant; aborting",
                    { channelId, forkId, reducedForkId, status, error }
                );
                this.stateManager.abort();
                return;
            }
            this.logger.error(
                "Fatal error while validating dispute reduction",
                { channelId, forkId, reducedForkId, status, error }
            );
            throw error;
        }

        if (!isValid) {
            // Already challenged -> just discconect
            // Disconnect the reducer who performed the incorrect reduction
            this.stateManager.p2pManager.disconnectAndBlacklistPeerByEvmAddress(
                reducer
            );
            return;
        }

        // Reduction is valid and correct - set fork and start building on it
        await this.stateManager.reductionManager.tryReduce(forkId);
    }

    private async validateDisputeReductionAndChallenge(
        forkId: ForkId,
        reducedForkId: ForkId
    ): Promise<boolean> {
        const disputes =
            await this.stateManager.reductionManager.getSyncedForkDisputes(
                forkId
            );
        if (!disputes) {
            // the window's disputes are on-chain but not locally readable yet,
            // so we are in no position to challenge it. `true` follows the
            // chain instead, the same path a peer takes for a reduction it
            // agrees with
            this.logger.warn(
                "Dispute reduction not challenged: dispute window unavailable",
                { forkId, reducedForkId }
            );
            return true;
        }
        if (disputes.length === 0) {
            // The commitments for this fork are no longer available locally:
            // the reduction was already consumed (finalized and applied) or
            // pruned as stale after local dispute state moved on. Calling the
            // Solidity reducer with an empty set reverts
            // (ErrorNoDisputesProvided) — treat the event as already
            // processed instead. The final case was handled by the
            // challenge-period check before validation.
            this.logger.info(
                "Dispute reduction event without locally available disputes; treating as consumed",
                { forkId, reducedForkId }
            );
            return true;
        }

        const computation =
            await this.stateManager.reductionManager.computeReduction(
                forkId,
                disputes
            );
        if (!computation) {
            // we cannot rebuild the run this reduction consumed -> we are in no
            // position to challenge it. `true` follows the chain instead, the
            // same path a peer takes for a reduction it agrees with
            this.logger.warn(
                "Dispute reduction not challenged: reduce data unavailable",
                { forkId, reducedForkId }
            );
            return true;
        }
        const { reduceData } = computation;
        const latestSnapshot = reduceData.latestStateSnapshot;
        const isValid = computation.reducedForkId == reducedForkId;
        if (!isValid) {
            // while we have the context, use it, instead of returning false and having to generate it again
            let txResponse: TransactionResponse | undefined;
            const txPromise = this.stateManager.stateChannelManagerContract
                .challengeDisputeReduction(
                    disputes,
                    latestSnapshot,
                    reduceData.encodedStateMachineState,
                    reduceData.inboundMessageBlocks
                )
                .then(async (tx: TransactionResponse) => {
                    txResponse = tx;
                    await tx.wait();
                })
                .catch(async (error: any) => {
                    const success = await tryHandleEvmError(error, {
                        tx: txResponse,
                        forkId,
                        logger: this.logger,
                        signer: this.stateManager.signer,
                        handlers: {
                            ErrorCantParticipateInDispute: () => {
                                this.logger.warn(
                                    "challengeDisputeReduction: signer cannot participate in dispute",
                                    { forkId }
                                );
                            },
                            ErrorDisputeChallengePeriodExpired: () => {
                                this.logger.error(
                                    "challengeDisputeReduction: challenge period expired",
                                    { forkId }
                                );
                                throw new Error(
                                    `challengeDisputeReduction: challenge period expired for forkId=${forkId}`
                                );
                            },
                            ErrorDisputeCommitmentNotAvailable: () => {
                                this.logger.error(
                                    "challengeDisputeReduction: dispute commitment no longer available",
                                    { forkId }
                                );
                                throw new Error(
                                    `challengeDisputeReduction: dispute commitment not available for forkId=${forkId}`
                                );
                            }
                        }
                    });
                    if (!success) {
                        this.logger.error(
                            "Unhandled error in challengeDisputeReduction",
                            {
                                forkId,
                                error: errorMessage(error)
                            }
                        );
                        // Do NOT rethrow — ancestor is the ethers listener with no catch.
                    }
                });
            DetachedPromises.collect(txPromise);
            return false;
        }
        return true;
    }
}
