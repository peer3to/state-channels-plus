import ADiamondStateMachine from "@/ADiamondStateMachine";
import Clock from "@/Clock";
import { Block, StateSnapshot } from "@/models";
import P2pEventHooks from "@/P2pEventHooks";
import type StateManager from "@/stateManager";
import type { ReductionGenesis } from "@/stateManager/reduction";
import { AnchorAdoption } from "@/stateManager/snapshotUpdate/StateApplicationService";
import type { HeldPoint } from "@/stateProof/StateProofModule";
import Storage from "@/storage";
import { Status } from "@/types";
import { isCommittedParticipantStatus } from "@/types/flags";
import {
    ChannelId,
    Timestamp,
    Address,
    Hash,
    ForkId,
    Bytes,
    ChecksumAddress
} from "@/types/types";
import { Codec, DetachedPromises, hash, Logger, Type } from "@/utils";
import { channelKey, type ChannelKey } from "@/utils/channelKey";
import { errorMessage } from "@/utils/errorMessage";
import { tryHandleEvmError } from "@/utils/evmErrorHandler";
import { LoggerUtils } from "@/utils/LoggerUtils";
import P2pEventHooksUtils from "@/utils/P2pEventHooksUtils";
import { reportFatal } from "@/utils/reportFatal";
import {
    MessageBlockStruct,
    SignedBlockStruct,
    StateSnapshotStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import {
    DisputeAuditingDataStruct,
    DisputeConfirmationStruct,
    DisputeStruct
} from "@typechain-types/contracts/V1/types/DisputeTypes";
import { keccak256, TransactionResponse, ZeroHash } from "ethers";

/** A chain block number. */
export type BlockNumber = number;

export type EventCoordinate = {
    blockNumber: number;
    logIndex: number;
};

export class EventHandler {
    private logger: Logger;
    // by dispute hash and whether the dispute is final
    private disputeHandlingPromises = new Map<string, Promise<void>>();
    // the channel whose opening event this node handled
    private openedChannel?: ChannelKey;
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
        openingData: Bytes
    ): Promise<void> {
        this.logger.debug("Channel opened", {
            channelId,
            forkId: stateSnapshot.forkId
        });

        const membership = this.stateManager.membershipService;
        const genesis = StateSnapshot.from(stateSnapshot);
        const isInitialParticipant = membership.includesSigner(
            genesis.snapshotData.participants
        );
        const openedChannel = channelKey(channelId);
        const isRepeated = this.openedChannel === openedChannel;
        this.openedChannel = openedChannel;
        const isInstalled = await this.stateManager.withMutex(
            async () => {
                // a sync came first: the installed history is never
                // replaced with the genesis. An initial participant synced
                // before its first opening event can be past it already; a
                // repeated event is a delivery failure
                if (this.stateManager.forkId !== ZeroHash) {
                    if (isRepeated && isInitialParticipant)
                        throw reportFatal(
                            new Error(
                                `onChannelOpened: a repeated opening of channel ${channelId} reached this initial participant`
                            )
                        );
                    return false;
                }
                // a newer snapshot published or seen before the opening:
                // the genesis never overwrites it
                if (
                    isInitialParticipant &&
                    membership.hasSnapshotNewerThan(genesis)
                )
                    throw reportFatal(
                        new Error(
                            `onChannelOpened: a newer snapshot of channel ${channelId} was published before this initial participant saw the opening`
                        )
                    );
                const finalState = await this.rebuildGenesisState(
                    channelId,
                    genesis,
                    openingData
                );
                if (finalState === undefined) {
                    // it signed the hash only after deriving the same one
                    if (isInitialParticipant)
                        throw reportFatal(
                            new Error(
                                `onChannelOpened: the genesis of channel ${channelId} does not derive from its opening on this initial participant`
                            )
                        );
                    // another pair can open a chosen channel ID with any hash
                    this.logger.warn(
                        "The opened genesis does not derive from its opening",
                        { channelId, forkId: stateSnapshot.forkId }
                    );
                    return false;
                }
                return this.stateManager.stateApplicationService.installLatestState(
                    { genesis, finalState }
                );
            },
            { taskName: "onChannelOpened.setGenesisState" }
        );
        if (!isInstalled) {
            this.logger.info("The channel-open event installed no genesis", {
                channelId,
                forkId: stateSnapshot.forkId
            });
            return;
        }

        // a newer snapshot handled while the genesis was installed keeps
        // its eligibility
        if (membership.isOlderThanPublished(genesis)) return;
        membership.publishOnChainSnapshot(stateSnapshot);

        // This remains the single ethers-backed channel-event intake. After
        // this handler finishes state updates, the runtime publishes
        // the completed invocation on its typed event bus. Protocol services
        // subscribe there instead of owning duplicate provider listeners,
        // replay rules, ordering, and cleanup.
    }

    /**
     * The one entry for a chain snapshot: the live event, a replayed one, the
     * sync's verified chain view and the membership refresh. The newer of
     * this snapshot and the chain's latest one on the same fork is handled;
     * on another fork (a read lagging behind a successor, or a stale event)
     * this one, which `handleSnapshot` skips when it is older than the
     * published one, so a repeat is a no-op. A chain that deleted its
     * snapshot closed the channel: its closing event handles that.
     */
    async onStateSnapshotUpdated(
        channelId: ChannelId,
        stateSnapshot: StateSnapshotStruct
    ): Promise<void> {
        if (String(this.stateManager.channelId) !== String(channelId)) {
            this.logger.debug(
                "Ignoring state snapshot for a channel that is no longer selected",
                { channelId }
            );
            return;
        }
        // A snapshot without participants closes the channel and the chain
        // deletes its snapshot then: nothing is left to compare it with.
        if (stateSnapshot.snapshotData.participants.length === 0)
            return this.handleSnapshot(channelId, stateSnapshot);
        const chain =
            await this.stateManager.agreementManager.readChainSnapshot();
        if (chain.snapshotData.participants.length === 0) return;
        const isChainNewer = StateSnapshot.from(stateSnapshot).isLower(chain);
        await this.handleSnapshot(
            channelId,
            isChainNewer ? chain.toStruct() : stateSnapshot
        );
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
        // a final dispute can have the bytes of an ordinary one in the window
        const handlingKey = `${hash(
            disputeConfirmation.signedDispute.encodedDispute
        )}:${isFinal}`;
        const inFlight = this.disputeHandlingPromises.get(handlingKey);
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
            if (this.disputeHandlingPromises.get(handlingKey) === handling) {
                this.disputeHandlingPromises.delete(handlingKey);
            }
        });
        this.disputeHandlingPromises.set(handlingKey, handling);
        return handling;
    }

    async onChainSlashed(participant: Address): Promise<void> {
        this.stateManager.membershipService.observeOnChainSlash(participant);
        this.stateManager.p2pManager.disconnectAndBlacklistPeerByEvmAddress(
            participant
        );
        this.stateManager.p2pManager.localRpc.disputeAgreementService.onMembersChanged();
        await this.disputeIfSlashedParticipant(this.stateManager.forkId, [
            participant
        ]);
    }

    /**
     * Disputes the active fork `forkId` when it is undisputed on chain and a
     * slashed address is one of its participants. `slashed` defaults to the
     * chain's retained slash list, read only for a committed participant:
     * right after a reduction or a committed participant's sync installed
     * `forkId`, a retained slash record starts the next dispute at once, with
     * no new slash event. `dispute()` admits only a committed participant on
     * the active fork.
     */
    async disputeIfSlashedParticipant(
        forkId: ForkId,
        slashed?: readonly Address[]
    ): Promise<void> {
        if (!isCommittedParticipantStatus(this.stateManager.status)) return;
        const { channelId } = this.stateManager;
        slashed ??=
            await this.stateManager.stateChannelManagerContract.getOnChainSlashedParticipants(
                channelId
            );
        if (slashed.length === 0) return;
        const isDisputed =
            await this.stateManager.validationService.isForkDisputedOnChain(
                channelId,
                forkId
            );
        if (isDisputed) return;
        const participants = await this.stateManager.getParticipantsCurrent();
        if (slashed.some((address) => participants.includes(String(address))))
            await this.stateManager.disputeManager.dispute(forkId);
    }

    async onDisputeReducedResultCommitted(
        channelId: ChannelId,
        forkId: ForkId,
        reducedForkId: ForkId,
        reducer: Address,
        coordinate: EventCoordinate
    ): Promise<void> {
        // The fork's dispute window is over; its built dispute with it.
        this.stateManager.disputeManager.clearCache(forkId);

        // Event synchronization remains pending while reduction validation and
        // any companion dispute-event recovery settle.
        await this.processDisputeReducedResultCommitted(
            channelId,
            forkId,
            reducedForkId,
            reducer,
            coordinate
        );
    }

    /** Returns the slashes the chain kept (`MembershipService.onStorageCleared`). */
    async onChannelStorageCleared(
        channelId: ChannelId
    ): Promise<readonly ChecksumAddress[]> {
        return this.stateManager.membershipService.onStorageCleared(channelId);
    }

    async onDisputeKilled(
        channelId: ChannelId,
        forkId: ForkId,
        disputer: Address,
        disputeHash: Hash
    ): Promise<void> {
        // A kill can change our dispute's inputs; the next construction of
        // this fork builds again.
        this.stateManager.disputeManager.clearCache(forkId);

        // A kill is no slash: only ChainSlashed events slash. The kill reason
        // is logged earlier when validation fails in onDisputeCommitted.
        this.logger.warn("💀 Dispute killed on-chain", {
            forkId,
            disputer: disputer,
            disputeHash: disputeHash,
            channelId
        });
        // the merge of a slash waits for the audit or the kill of each dispute
        this.stateManager.p2pManager.localRpc.disputeAgreementService.onWindowChanged(
            forkId,
            false
        );

        const commitments =
            await this.stateManager.eventSyncService.readSurvivingCommitments(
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
        this.stateManager.p2pManager.localRpc.disputeAgreementService.onMembersChanged();
    }

    /**
     * The genesis state the consumer facet's hook derives from the opening's
     * JOIN block and its opening data, when it has the hash the chain
     * recorded; `undefined` otherwise. The JOIN block is recovered from the
     * chain's logs when this node missed it.
     */
    private async rebuildGenesisState(
        channelId: ChannelId,
        genesis: StateSnapshot,
        openingData: Bytes
    ): Promise<Bytes | undefined> {
        const joinRun =
            await this.stateManager.eventSyncService.loadSynchronizedInboundRun(
                genesis.latestInboundMessageBlockHash,
                ZeroHash,
                genesis.timestamp,
                channelId
            );
        if (!joinRun)
            throw new Error(
                `rebuildGenesisState: the JOIN block of channel ${channelId} is unavailable`
            );
        const joins = joinRun.flatMap((block) =>
            block.messages.map((message) =>
                Codec.decode(message.data, Type.JoinChannel)
            )
        );
        const encodedState = await this.diamondStateMachine.deriveGenesisState(
            joins,
            openingData
        );
        return encodedState !== undefined &&
            keccak256(encodedState) ===
                String(genesis.snapshotData.stateMachineStateHash)
            ? encodedState
            : undefined;
    }

    /**
     * Handles a snapshot the chain holds unless it is older than the one
     * already published (`isOlderThanPublished`): the newer one was handled
     * already, and an older one never overwrites its membership or anchor.
     */
    private async handleSnapshot(
        channelId: ChannelId,
        stateSnapshot: StateSnapshotStruct
    ): Promise<void> {
        const membership = this.stateManager.membershipService;
        if (membership.isOlderThanPublished(StateSnapshot.from(stateSnapshot)))
            return;
        membership.publishOnChainSnapshot(stateSnapshot);
        this.stateManager.p2pManager.localRpc.disputeAgreementService.onMembersChanged();
        await this.processStateSnapshotUpdated(channelId, stateSnapshot);
    }

    private async processStateSnapshotUpdated(
        channelId: ChannelId,
        stateSnapshot: StateSnapshotStruct
    ): Promise<void> {
        const updatedSnapshot = StateSnapshot.from(stateSnapshot);
        const isClosing = stateSnapshot.snapshotData.participants.length === 0;
        if (
            !isClosing &&
            this.stateManager.isActiveFork(updatedSnapshot.forkID)
        ) {
            // the active fork's anchor advanced: its proof re-roots, also
            // when the anchor's block was pruned here
            const adoption =
                await this.stateManager.stateApplicationService.adoptAnchor(
                    updatedSnapshot
                );
            // the channel is aborted, or the leave service reports
            // onLeftChannel for the confirmed exit
            if (adoption !== AnchorAdoption.Followed) return;
        } else if (
            !this.stateManager.isActiveFork(updatedSnapshot.forkID) ||
            !this.isSnapshotHeld(updatedSnapshot.hash)
        ) {
            // retained data alone accepts no snapshot of a fork this node
            // left: the transition decides
            const status = this.stateManager.status;
            if (status === Status.SYNCED) {
                // the chain posted a state the peers did not supply, also a
                // closing one: the spectator cannot follow the channel. It
                // waits neither for blocks nor for a reduction
                if (!(await this.isSnapshotOnLeftFork(updatedSnapshot))) {
                    this.stateManager.p2pManager.disconnectAll();
                    this.stateManager.abortSpectator(
                        `the on-chain snapshot ${updatedSnapshot.hash} is unknown`
                    );
                    return;
                }
            } else if (isCommittedParticipantStatus(status)) {
                // a removal (a leave, a slash, an eviction): the leave service
                // observes it and reports onLeftChannel. A pending joiner is
                // never listed: while the chain's pending set still lists it,
                // the snapshot is checked; else its join service ends the join
                // (seated, refused, expired, or dropped by the chain).
                if (await this.isSignerRemoved(stateSnapshot, status)) return;
                if (!(await this.isSnapshotFollowed(updatedSnapshot))) {
                    this.logger.error(
                        "onStateSnapshotUpdated - unknown snapshot while participant/pending, fatal",
                        {
                            channelId,
                            status,
                            hash: updatedSnapshot.hash
                        }
                    );
                    throw reportFatal(
                        new Error(
                            `onStateSnapshotUpdated: unknown snapshot ${updatedSnapshot.hash} while status=${status}`
                        )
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
        if (isClosing) {
            this.logger.info(
                "Channel has 0 participants remaining, closing channel",
                {
                    channelId
                }
            );
            await this.handleChannelClose(channelId);
        }
    }

    /**
     * Whether the snapshot removed this committed participant: it does not
     * list the signer, which is seated, or pending and no longer in the
     * chain's pending set.
     */
    private async isSignerRemoved(
        stateSnapshot: StateSnapshotStruct,
        status: Status
    ): Promise<boolean> {
        const membership = this.stateManager.membershipService;
        if (
            membership.includesSigner(
                stateSnapshot.snapshotData.participants as Address[]
            )
        )
            return false;
        return (
            status === Status.PARTICIPATING ||
            !(await membership.isSignerPendingOnChain())
        );
    }

    /** Whether the state proof holds a snapshot. */
    private isSnapshotHeld(hash: Hash): boolean {
        return !!this.stateManager.stateProof.getSnapshot(hash);
    }

    /**
     * Whether a participant or pending participant follows an on-chain
     * snapshot it did not hold: the snapshot is a historical anchor of a fork
     * it left, or it holds the snapshot after the current fork's reduction.
     */
    private async isSnapshotFollowed(
        snapshot: StateSnapshot
    ): Promise<boolean> {
        const currentForkId = this.stateManager.forkId;
        if (await this.isSnapshotOnLeftFork(snapshot)) return true;
        // Chain events carry no cross-event ordering. Join the fork's one
        // reduction operation before deciding the snapshot is unknown.
        if (snapshot.forkID !== currentForkId)
            await this.stateManager.reductionManager.tryReduce(currentForkId);
        return (
            (this.stateManager.isActiveFork(snapshot.forkID) &&
                this.isSnapshotHeld(snapshot.hash)) ||
            (await this.isSnapshotOnLeftFork(snapshot))
        );
    }

    /**
     * Whether the snapshot is a historical anchor of a fork this node left
     * or reduced past (deleted at its cleanup boundary, or still held: its
     * proof or its reduction inputs). The chain keeps such an anchor until
     * the successor posts, and the fork is disputed on chain while it
     * holds it: no snapshot lands on a disputed fork. One read at the head
     * gives both facts: a head that still holds the snapshot shows whether
     * its fork is disputed; a head that holds another snapshot shows this
     * one superseded, and the successor's own event judges that one (the
     * successor's post may have cleared the fork's window). Retained data
     * alone accepts no snapshot: a snapshot the chain holds on an
     * undisputed fork this node left, or a closing one (its post deletes the
     * windows), is a new update on a superseded fork, which contradicts the
     * transition.
     */
    private async isSnapshotOnLeftFork(
        snapshot: StateSnapshot
    ): Promise<boolean> {
        const forkId = snapshot.forkID;
        const isClosing = snapshot.snapshotData.participants.length === 0;
        if (!this.stateManager.isLeftFork(forkId) || isClosing) return false;
        const { snapshot: heldSnapshot, isForkDisputed } =
            await this.stateManager.agreementManager.readChainSnapshotAndOwnForkDispute();
        return heldSnapshot.hash !== snapshot.hash || isForkDisputed;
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

        const window = await this.getRelevantWindow(
            channelId,
            forkId,
            isFinal,
            coordinate
        );
        const reducedForkId = dispute.outputSnapshotDataHash as ForkId;
        // the event of the reduced result installed the fork first
        if (isFinal && this.stateManager.isActiveFork(reducedForkId))
            return this.postFinalSnapshot(reducedForkId);
        if (!window) return;
        // before the audit: nobody waits for signatures once a window is open
        this.stateManager.p2pManager.localRpc.disputeAgreementService.onWindowChanged(
            forkId as ForkId,
            isFinal
        );
        if (
            !this.stateManager.isActiveFork(forkId) &&
            this.stateManager.reductionManager.isDeletedReducedFork(forkId)
        )
            return;
        const { killPeriodEnd } = window;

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
            // a member that is not required (seated only off chain) or was
            // disconnected can lack the last blocks: the proof itself carries
            // them. Before the store: a reduction reads both at once
            const replayed =
                await this.stateManager.disputeValidationService.replayMissingLatestState(
                    dispute,
                    disputeAuditingData
                );
            // the reduction can settle the fork during the replay
            if (this.stateManager.isActiveFork(reducedForkId))
                return this.postFinalSnapshot(reducedForkId);
            if (this.stateManager.reductionManager.isDeletedReducedFork(forkId))
                return;
            this.storage.disputes.storeDisputeConfirmation(disputeConfirmation);
            const genesis = await this.prepareFinalDisputeGenesis(
                channelId,
                dispute,
                disputeCreationTimestamp,
                disputeAuditingData,
                replayed
            );
            if (!genesis) {
                this.failOnMissingReductionData(
                    `the final dispute ${disputeMeta.disputeHash} of fork ${forkId}: its latest state or inbound run is not held`
                );
                return;
            }
            await this.stateManager.reductionManager.completeWithGenesis(
                forkId,
                reducedForkId,
                genesis
            );
            await this.postFinalSnapshot(reducedForkId);
            return;
        }

        // only participants and pending participants audit: data
        // availability is guaranteed to them alone. A spectator aborts on an
        // active dispute; a reduced window is followed through
        // its reduction.
        if (!isCommittedParticipantStatus(this.stateManager.status)) {
            const [disputeWindow] =
                await this.stateManager.stateChannelManagerContract.getDisputeWindows(
                    channelId,
                    [forkId]
                );
            this.stateManager.validationService.isAbortedOnWindow(
                forkId,
                disputeWindow
            );
            return;
        }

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
        const isValid = await this.stateManager.disputeValidationService.audit(
            dispute,
            disputeAuditingData
        );
        if (isValid === undefined) return;

        if (isValid) {
            this.logger.info(
                `✅ Dispute auditing successful ${formattedHash}`,
                LoggerUtils.getDisputeDeadlineMetadata(deadlines)
            );
        } else {
            const disputeFraudProof =
                this.storage.disputeFraudProofs.getDisputeFraudProofForDispute(
                    dispute
                );
            // a final dispute settled the fork meanwhile: it moved the window's
            // times the audit reads, and a kill has no effect any more
            if (
                await this.stateManager.stateChannelManagerContract.isReduceChallengePeriodExpired(
                    channelId,
                    forkId
                )
            ) {
                this.storage.disputeFraudProofs.deleteFraudProof(dispute);
                return;
            }
            if (!disputeFraudProof) {
                throw new Error(
                    `Dispute audit failed without fraud proof: ${disputeMeta.disputeHash}`
                );
            }
            this.logger.warn(
                `❌ Dispute auditing failed - killing dispute ${formattedHash}`,
                {
                    killReason:
                        LoggerUtils.getDisputeFraudProofMeta(disputeFraudProof),
                    ...LoggerUtils.getDisputeDeadlineMetadata(deadlines)
                }
            );
            await this.stateManager.disputeManager.dispute(forkId, {
                kill: {
                    dispute,
                    auditingData: disputeAuditingData,
                    evidencePeriodEnd: deadlines.evidencePeriodEnd
                }
            });
        }

        // a dispute the chain killed, or whose window it settled, is not
        // kept; an invalid one that outlived its kill period is
        const disputeCommitments =
            await this.stateManager.eventSyncService.readSurvivingCommitments(
                channelId,
                forkId
            );
        if (
            disputeCommitments.includes(
                hash(disputeConfirmation.signedDispute.encodedDispute)
            )
        ) {
            this.persistDisputeAndNotify(
                channelId,
                forkId,
                disputeConfirmation,
                disputeCommitments
            );
            // the merge waits for the audits of the window's disputes
            this.stateManager.p2pManager.localRpc.disputeAgreementService.onWindowChanged(
                forkId as ForkId,
                false
            );
            await this.stateManager.disputeManager.dispute(forkId, {
                standing: dispute,
                evidencePeriodEnd: deadlines.evidencePeriodEnd
            });
            this.stateManager.reductionManager.schedule(
                forkId,
                Number(killPeriodEnd)
            );
        }
    }

    /**
     * The final dispute recorded the reduced fork on chain. Its snapshot,
     * which pays the leavers, is still to post: by the first participant,
     * and by the others when the chain has none two blocks later. A lone
     * leaver posts its own exit.
     */
    private async postFinalSnapshot(reducedForkId: ForkId): Promise<void> {
        const { reductionManager, timeoutManager, signerAddress } =
            this.stateManager;
        const [first] = await this.stateManager.getParticipantsCurrent();
        if (first === undefined) return;
        const post = () => reductionManager.adoptActiveFork(reducedForkId);
        if (String(first) === signerAddress) post();
        else
            timeoutManager.scheduleTask(
                post,
                Clock.getBlockSpanMs(2),
                `final dispute snapshot - fork ${reducedForkId}`
            );
    }

    /**
     * The genesis a threshold-final dispute settles its window with, or
     * undefined when this node lacks its inbound run or its latest snapshot
     * and state, which are held, posted or `replayed`. Keeps the latest state for the window's reduction in
     * the same step as the confirmation store before it: an ordinary attempt
     * that reads the window holds it.
     */
    private async prepareFinalDisputeGenesis(
        channelId: ChannelId,
        dispute: DisputeStruct,
        disputeCreationTimestamp: Timestamp,
        disputeAuditingData: DisputeAuditingDataStruct | undefined,
        replayed: HeldPoint | undefined
    ): Promise<ReductionGenesis | undefined> {
        const forkId = dispute.input.forkId as ForkId;
        // posted auditing data carries the final point's state, which is the
        // latest one when the dispute has no unfinalized tail
        const postedState =
            disputeAuditingData?.latestFinalizedStateStateMachineState;
        const latestSnapshot =
            replayed?.snapshot ??
            this.stateManager.agreementManager.getLatestSnapshotFromStateProof(
                dispute.input.stateProof,
                forkId,
                disputeAuditingData?.latestStateSnapshot
            );
        // neither held, posted nor replayed: the role decides (failOnMissingReductionData)
        if (!latestSnapshot) return undefined;
        const latestStateMachineState =
            replayed?.state ??
            (postedState &&
            keccak256(postedState) === latestSnapshot.stateMachineStateHash
                ? (postedState as Bytes)
                : this.stateManager.stateProof.getFullState(
                      latestSnapshot.stateMachineStateHash as Hash
                  ));
        if (latestStateMachineState)
            this.stateManager.stateProof.keepReductionState(
                latestSnapshot,
                latestStateMachineState
            );
        const inboundMessageBlocks =
            disputeAuditingData?.inboundMessageBlocks ??
            (await this.stateManager.eventSyncService.loadSynchronizedInboundRun(
                dispute.input.latestInboundMessageBlockHash as Hash,
                latestSnapshot.latestInboundMessageBlockHash,
                latestSnapshot.timestamp,
                channelId
            ));
        if (!inboundMessageBlocks || !latestStateMachineState) return undefined;

        const executor = this.diamondStateMachine.localDisputeExecutor;
        const outputSnapshotData =
            await executor.computeDisputeOutputSnapshotData.staticCall(
                dispute.input,
                latestSnapshot.toStruct(),
                latestStateMachineState,
                inboundMessageBlocks
            );
        const disputeOutputState =
            await executor.computeDisputeOutputState.staticCall(
                dispute.input,
                latestSnapshot.toStruct(),
                latestStateMachineState,
                inboundMessageBlocks
            );
        return {
            genesisSnapshot: {
                forkId: dispute.outputSnapshotDataHash,
                blockHeight: 0,
                // A threshold-final upload backdates the evidence timestamp,
                // so its kill period ends at this event's creation timestamp.
                timestamp: Number(disputeCreationTimestamp),
                snapshotData: outputSnapshotData
            },
            encodedState: disputeOutputState.encodedModifiedState as Bytes,
            outboundMessageBlock:
                disputeOutputState.outboundMessageBlock.messages.length > 0
                    ? disputeOutputState.outboundMessageBlock
                    : undefined
        };
    }

    /**
     * Data a reduction needs is not held. A spectator aborts. A participant
     * or pending participant must hold it (its view ranks, or it audited or
     * can replay the winner): an invariant failure, fatal also where a catch on the way up
     * would log and drop it.
     */
    private failOnMissingReductionData(reason: string): void {
        if (!isCommittedParticipantStatus(this.stateManager.status)) {
            this.stateManager.abortSpectator(reason);
            return;
        }
        throw reportFatal(new Error(reason));
    }

    /**
     * Waits until the chain's head reaches `blockNumber`; false when the
     * handler is disposed first. Logs arrive from every RPC node but a read
     * goes to one, so a node behind an event is waited for, never trusted.
     */
    private async isHeadReached(blockNumber: BlockNumber): Promise<boolean> {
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
        if (!(await this.isHeadReached(coordinate.blockNumber)))
            return undefined;
        const window =
            await this.stateManager.stateChannelManagerContract.isKillPeriodExpired(
                channelId,
                forkId
            );
        if (window.windowExists) return window;
        this.logger.warn(
            "Ignoring a dispute whose window the chain already cleared",
            { channelId, forkId }
        );
        return undefined;
    }

    /** Keeps a standing dispute and reports the window's surviving `disputeCommitments`. */
    private persistDisputeAndNotify(
        channelId: ChannelId,
        forkId: ForkId,
        disputeConfirmation: DisputeConfirmationStruct,
        disputeCommitments: Hash[]
    ): void {
        // a fork deleted at its cleanup boundary keeps nothing
        if (
            !this.stateManager.isActiveFork(forkId) &&
            this.stateManager.reductionManager.isDeletedReducedFork(forkId)
        )
            return;
        this.storage.disputes.storeDisputeConfirmation(disputeConfirmation);
        P2pEventHooksUtils.notifyDisputeUpdate({
            channelId,
            forkId,
            disputeCommitments,
            storage: this.storage,
            p2pEventHooks: this.p2pEventHooks,
            logger: this.logger
        });
    }

    private async processDisputeReducedResultCommitted(
        channelId: ChannelId,
        forkId: ForkId,
        reducedForkId: ForkId,
        reducer: Address,
        coordinate: EventCoordinate
    ): Promise<void> {
        const reductionManager = this.stateManager.reductionManager;
        // the reduction's finality at `latest`, once the head holds the event
        if (!(await this.isHeadReached(coordinate.blockNumber))) return;
        const isFinal =
            await this.stateManager.stateChannelManagerContract.isReduceChallengePeriodExpired(
                channelId,
                forkId
            );

        if (isFinal) {
            // If final, set fork and start building on it. A fork that is
            // not current joins its reduction's operation, if it has one
            await reductionManager.tryReduce(forkId);
            // the reduction is final on chain: the fork's cleanup boundary,
            // also for a fork this node does not hold yet, so a sync that
            // read the window before the reduction keeps no inputs for it
            reductionManager.deleteReducedFork(forkId);
            return;
        }
        if (this.stateManager.forkId !== forkId) {
            // a successor's snapshot already cleared the window: the chain
            // is past the fork, its cleanup boundary, also when this node
            // completed the fork's reduction locally
            const { windowExists } =
                await this.stateManager.stateChannelManagerContract.isKillPeriodExpired(
                    channelId,
                    forkId
                );
            if (!windowExists) {
                reductionManager.deleteReducedFork(forkId);
                return;
            }
            if (!reductionManager.hasOperation(forkId)) return;
        }

        // Not final - validate the reduction
        const isValid = await this.validateDisputeReductionAndChallenge(
            forkId,
            reducedForkId
        );
        if (!isValid) {
            // Already challenged -> just discconect
            // Disconnect the reducer who performed the incorrect reduction
            this.stateManager.p2pManager.disconnectAndBlacklistPeerByEvmAddress(
                reducer
            );
            return;
        }

        // Reduction is valid and correct - set fork and start building on it
        await reductionManager.tryReduce(forkId);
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
                    let ineligible: Error | undefined;
                    const success = await tryHandleEvmError(error, {
                        tx: txResponse,
                        forkId,
                        logger: this.logger,
                        signer: this.stateManager.signer,
                        handlers: {
                            ErrorCantParticipateInDispute: (customError) => {
                                this.logger.warn(
                                    "challengeDisputeReduction: signer cannot participate in dispute",
                                    { forkId }
                                );
                                ineligible = customError;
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
                    // the same membership decision as a refused dispute
                    if (ineligible)
                        await this.stateManager.disputeManager.endIneligible(
                            ineligible
                        );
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
