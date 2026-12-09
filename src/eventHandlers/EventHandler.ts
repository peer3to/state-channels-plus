import ADiamondStateMachine from "@/ADiamondStateMachine";
import { Block, StateSnapshot } from "@/models";
import P2pEventHooks from "@/P2pEventHooks";
import { deriveGenesisState } from "@/rpc/network/services/openChannelNegotiation/OpenChannelNegotiationHelpers";
import type StateManager from "@/stateManager";
import type { ReductionGenesis } from "@/stateManager/reduction";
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
import {
    abortableSleep,
    Codec,
    DetachedPromises,
    getDoublingDelayMs,
    hash,
    Logger,
    Type
} from "@/utils";
import {
    CHAIN_READ_RECHECK_MAX_DELAY_MS,
    ChainReadFailedError,
    readChain,
    TIMEOUT_RECHECK_DELAY_MS
} from "@/utils/chainRead";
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
import { keccak256, TransactionResponse, ZeroHash } from "ethers";

/** A chain block number. */
export type BlockNumber = number;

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
        openingData: Bytes,
        coordinate: EventCoordinate
    ): Promise<void> {
        this.logger.debug("Channel opened", {
            channelId,
            forkId: stateSnapshot.forkId
        });

        // the chain holds only the signed genesis hash, the authority for it
        const snapshotData = stateSnapshot.snapshotData;
        // anyone can open a selected channel ID -> only a listed participant
        // aborts; any other runtime installs nothing
        const participant = this.stateManager.membershipService.includesSigner(
            snapshotData.participants as Address[]
        );
        // a participant installs the genesis it derived and signed; any other
        // runtime, or one that no longer holds it, rebuilds it from the open
        const encodedSignedGenesisState = participant
            ? this.stateManager.p2pManager.localRpc.openChannelNegotiationService.encodedSignedGenesisState(
                  channelId
              )
            : undefined;
        let encodedState: string | undefined;
        let reason: string | undefined;
        try {
            // undefined -> the hook reverts: no genesis derives from the signed terms
            encodedState =
                encodedSignedGenesisState ??
                (await this.rebuildGenesisState(
                    channelId,
                    stateSnapshot,
                    openingData
                ));
            if (!encodedState) reason = "hook reverted";
            else if (
                keccak256(encodedState) !== snapshotData.stateMachineStateHash
            )
                reason = "hash mismatch";
        } catch (error) {
            // a failed log is never re-dispatched -> a participant cannot follow
            if (!participant) throw error;
            reason = `genesis unavailable: ${errorMessage(error)}`;
        }
        if (reason !== undefined || !encodedState) {
            this.logger[participant ? "error" : "warn"](
                "Opened genesis cannot be installed",
                {
                    channelId,
                    forkId: String(stateSnapshot.forkId),
                    reason,
                    participant,
                    snapshotData:
                        LoggerUtils.getSnapshotDataMetadata(snapshotData)
                }
            );
            if (!participant) return;
            this.stateManager.abort();
            throw new Error(`Opened genesis rejected: ${reason}`);
        }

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
        // this handler finishes state updates, the runtime publishes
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
        // Membership publishes only a snapshot the chain still holds: a
        // later update supersedes this event (a read at the head answers
        // with it), and membership then keeps the later one.
        // A snapshot without participants closes the channel and the chain
        // deletes its snapshot then: nothing is left to compare it with.
        const isClosing = stateSnapshot.snapshotData.participants.length === 0;
        if (!isClosing) {
            const held = await this.readAtHeadReaching(
                coordinate.blockNumber,
                async (blockTag) =>
                    StateSnapshot.from(
                        await this.stateManager.stateChannelManagerContract.getStateSnapshot(
                            channelId,
                            { blockTag }
                        )
                    )
            );
            if (!held) return;
            if (held.hash !== StateSnapshot.from(stateSnapshot).hash) {
                this.logger.debug(
                    "Ignoring a state snapshot the chain no longer holds",
                    { channelId, heldSnapshotHash: held.hash }
                );
                return;
            }
        }

        this.stateManager.membershipService.publishOnChainSnapshot(
            stateSnapshot
        );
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
            disputeHash,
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
        this.stateManager.p2pManager.disconnectAndBlacklistPeerByEvmAddress(
            participant
        );
        const latestFork = this.stateManager.forkId;
        const isDisputed =
            await this.stateManager.validationService.isForkDisputedOnChain(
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

        // Event synchronization remains pending while reduction validation and
        // any companion dispute-event recovery settle.
        await this.processDisputeReducedResultCommitted(
            channelId,
            forkId,
            reducedForkId,
            reducer
        );
    }

    async onChannelStorageCleared(
        channelId: ChannelId,
        firstPrunedInboundMessageBlockHash: Hash,
        coordinate: EventCoordinate
    ): Promise<void> {
        this.stateManager.membershipService.resetEligibility();
    }

    async onDisputeKilled(
        channelId: ChannelId,
        forkId: ForkId,
        disputer: Address,
        disputeHash: Hash,
        blockTimestamp: Timestamp
    ): Promise<void> {
        // The cached comparison may have been against the killed dispute; the
        // next audit of this fork compares again.
        this.stateManager.disputeManager.clearCache(forkId);
        this.stateManager.membershipService.observeOnChainSlash(disputer);

        // Log dispute killed event
        // Note: The kill reason is logged earlier when validation fails in onDisputeCommitted
        this.logger.warn("💀 Dispute killed on-chain", {
            forkId,
            disputer: disputer,
            disputeHash: disputeHash,
            channelId
        });

        // disconnect disputer
        this.stateManager.p2pManager.disconnectAndBlacklistPeerByEvmAddress(
            disputer
        );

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

        // A delivered join event publishes eligibility before later gossip.
        this.stateManager.membershipService.observeInboundMembership(
            messageBlock
        );
    }

    /**
     * The genesis the consumer facet's pure hook derives, on a local copy of
     * its code, from the open's genesis JOIN block and its opening data. The
     * block is read by the hash the chain's snapshot names, so local storage
     * that missed it only costs a recovery from the chain's logs.
     */
    private async rebuildGenesisState(
        channelId: ChannelId,
        stateSnapshot: StateSnapshotStruct,
        openingData: Bytes
    ): Promise<string | undefined> {
        const genesisRun =
            await this.stateManager.eventSyncService.loadSynchronizedInboundRun(
                stateSnapshot.snapshotData
                    .latestInboundMessageBlockHash as Hash,
                ZeroHash,
                Number(stateSnapshot.timestamp),
                channelId
            );
        if (!genesisRun) throw new Error("genesis join block unavailable");
        const joins = genesisRun.flatMap((block) =>
            block.messages.map((message) =>
                Codec.decode(message.data, Type.JoinChannel)
            )
        );
        return deriveGenesisState(
            this.diamondStateMachine.localGenesisHook,
            joins,
            openingData
        );
    }

    /**
     * An event of `blockNumber` that changes the pending set was handled in
     * order by the event pipeline. The pending-set pin moves only through this:
     * a direct call of a handler (the spectator's snapshot fetch at the head)
     * does not.
     */
    public observePendingSetChangedAt(blockNumber: BlockNumber): void {
        this.stateManager.membershipService.observePendingSetChangedAt(
            blockNumber
        );
    }

    private async processStateSnapshotUpdated(
        channelId: ChannelId,
        stateSnapshot: StateSnapshotStruct
    ): Promise<void> {
        // TODO - gate this TS handler by ascending (blockNumber, logIndex): snapshot events are handled in delivery order, and the chain's held snapshot decides

        const updatedSnapshot = StateSnapshot.from(stateSnapshot);
        const knownSnapshot =
            this.storage.stateSnapshots.getStateSnapshotByHash(
                updatedSnapshot.hash
            );
        if (!knownSnapshot) {
            const status = this.stateManager.status;
            if (status === Status.SYNCED) {
                // TODO: call stateManager.abort() here; it drops to OPENED and disposes,
                // but no resync path exists yet.

                this.logger.warn(
                    "onStateSnapshotUpdated - unknown snapshot while SYNCED, should abort + resync",
                    { channelId, hash: updatedSnapshot.hash }
                );
                return;
            }
            if (isCommittedParticipantStatus(status)) {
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
                const converged =
                    this.storage.stateSnapshots.getStateSnapshotByHash(
                        updatedSnapshot.hash
                    );
                if (!converged) {
                    this.logger.error(
                        "onStateSnapshotUpdated - unknown snapshot while participant/pending, fatal",
                        {
                            channelId,
                            status,
                            hash: updatedSnapshot.hash
                        }
                    );
                    throw new Error(
                        `onStateSnapshotUpdated: unknown snapshot ${updatedSnapshot.hash} while status=${status}`
                    );
                }
            }
        }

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
        disputeHash: Hash,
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

        const disputeMeta = LoggerUtils.getDisputeMetadata(
            dispute,
            disputeHash
        );
        const formattedHash = LoggerUtils.formatHash(disputeHash);
        this.logger.info(`✅ Dispute received: ${formattedHash}`, {
            dispute: disputeMeta,
            isFinal: isFinal,
            disputeConfirmation,
            windowCreationTimestamp,
            auditingDataPosted: disputeAuditingData ? true : false
        });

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
                const latestStateMachineState =
                    this.storage.stateMachineStates.getStateMachineState(
                        latestSnapshot.stateMachineStateHash as Hash
                    );
                if (!latestStateMachineState) {
                    throw new Error(
                        `StateMachineState not available for latest snapshot hash: ${latestSnapshot.stateMachineStateHash}`
                    );
                }

                const outputSnapshotData =
                    await this.diamondStateMachine.localDisputeExecutor.computeDisputeOutputSnapshotData.staticCall(
                        dispute.input,
                        latestSnapshot.toStruct(),
                        latestStateMachineState,
                        inboundMessageBlocks
                    );
                const disputeOutputState =
                    await this.diamondStateMachine.localDisputeExecutor.computeDisputeOutputState.staticCall(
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
            : this.stateManager.agreementManager
                  .buildStateProof(
                      forkId,
                      this.storage.blocks.getLatestBlockHeight(forkId)
                  )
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
                    `Dispute audit failed without fraud proof: ${disputeHash}`
                );
            }

            this.logger.warn(
                `❌ Dispute auditing failed - killing dispute ${formattedHash}`,
                {
                    killReason,
                    ...LoggerUtils.getDisputeDeadlineMetadata(deadlines)
                }
            );

            // Our own evidence goes in at once: the kill and our dispute, which
            // counts the killed submitter's slash, land in one multicall. A peer
            // that already disputed this fork only kills, at once and
            // concurrently with its own upload. Slashes its own dispute misses
            // are applied in the next fork.
            if (this.storage.disputes.didIDispute(forkId))
                await this.stateManager.disputeManager.killDispute(
                    dispute,
                    disputeHash
                );
            else
                await this.stateManager.disputeManager.dispute(forkId, {
                    kill: dispute,
                    killHash: disputeHash,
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
     * `read` pinned to `blockNumber`, or undefined when the handler is
     * disposed first. Logs arrive from every RPC node but a read goes to one,
     * so the node is waited for until it reaches the block.
     */
    public async readAtBlock<T>(
        blockNumber: BlockNumber,
        read: (blockTag: BlockNumber) => Promise<T>
    ): Promise<T | undefined> {
        if (!(await this.readAtBlockHeadWait(blockNumber))) return undefined;
        return read(blockNumber);
    }

    /**
     * `read` pinned to the chain's head, once the head reaches `blockNumber`,
     * or undefined when the handler is disposed first. Logs arrive from every
     * RPC node but a read goes to one, so a node behind the event is waited
     * for, never trusted. A read that gets no answer (a `ChainReadFailedError`:
     * the head read, the head wait or `read` itself) is no verdict: the wait
     * and the read run again after a doubling delay, until the node answers
     * or the handler is disposed. The event stays unfinished meanwhile, so
     * the block's watermark holds. A revert is an answer and throws.
     */
    private async readAtHeadReaching<T>(
        blockNumber: BlockNumber,
        read: (blockTag: BlockNumber) => Promise<T>
    ): Promise<T | undefined> {
        const eventSyncService = this.stateManager.eventSyncService;
        for (let failedReads = 0; ; failedReads++) {
            try {
                for (;;) {
                    const reached = await this.readAtBlockHeadWait(blockNumber);
                    if (!reached) return undefined;
                    const result = await eventSyncService.readAtHead(
                        (blockTag) => readChain(() => read(blockTag)),
                        blockNumber
                    );
                    if (result.blockNumber >= blockNumber) return result.value;
                }
            } catch (error) {
                if (!(error instanceof ChainReadFailedError)) throw error;
                const delayMs = getDoublingDelayMs(
                    TIMEOUT_RECHECK_DELAY_MS,
                    CHAIN_READ_RECHECK_MAX_DELAY_MS,
                    failedReads
                );
                // one warning per wait, not one per attempt
                this.logger[failedReads === 0 ? "warn" : "debug"](
                    "A chain read of the event got no answer; reading again",
                    { blockNumber, delayMs, error: errorMessage(error) }
                );
                await abortableSleep(delayMs, this.disposal.signal);
                if (this.disposal.signal.aborted) return undefined;
            }
        }
    }

    private async readAtBlockHeadWait(
        blockNumber: BlockNumber
    ): Promise<boolean> {
        while (
            !(await this.stateManager.eventSyncService.waitForChainHead(
                blockNumber,
                this.stateManager.timeConfig.agreementTime * 1000,
                this.disposal.signal
            ))
        ) {
            if (this.disposal.signal.aborted) return false;
        }
        return true;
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
     * trusted. A window that exists at such a read is acted on at once.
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
        const window = await this.readAtHeadReaching(
            coordinate.blockNumber,
            (blockTag) =>
                contract.isKillPeriodExpired(channelId, forkId, { blockTag })
        );
        if (window === undefined) return undefined;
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
            stateChannelManagerContract:
                this.stateManager.stateChannelManagerContract,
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
