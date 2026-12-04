import AValidationStrategy, {
    ParticipantSnapshots,
    type SyncedProofConflict
} from "./AValidationStrategy";
import type BlockQueueManager from "../ingest/BlockQueueManager";
import FraudProofService from "../utils/FraudProofService";
import type { SignerAdmission } from "@/agreementManager/SignerAdmissionService";
import Clock from "@/Clock";
import DisputeManager from "@/disputeManager";
import { Block } from "@/models";
import type P2PManager from "@/P2PManager";
import Storage from "@/storage";
import {
    getSourcePeersAndAuthor,
    getSourcePeers,
    type QueuedBlockEntry
} from "@/storage/QueueStorage";
import { BlockValidationResult, Signature, Status } from "@/types";
import type { Address } from "@/types/types";
import { Logger } from "@/utils";
import { LoggerUtils } from "@/utils/LoggerUtils";
import {
    BlockConfirmationStruct,
    MessageBlockStruct
} from "@typechain-types/contracts/V1/types/DataTypes";

export default class BlockValidationStrategy extends AValidationStrategy {
    readonly fraudProofService: FraudProofService;
    protected readonly logger: Logger;
    constructor(
        private readonly storage: Storage,
        private readonly p2pManager: P2PManager,
        private readonly disputeManager: DisputeManager,
        private readonly blockQueueManager: BlockQueueManager,
        logger: Logger
    ) {
        super();
        this.logger = logger.child({ component: "BlockValidation" });
        this.fraudProofService = new FraudProofService(
            this.storage,
            this.logger
        );
    }
    public get enforcesLiveForkAndOrderingGates(): boolean {
        return true;
    }
    public async interpretFinalValidationResult(
        blockValidationResult: BlockValidationResult
    ): Promise<boolean> {
        switch (blockValidationResult) {
            case BlockValidationResult.SUCCESS:
                // do nothing, do not disconnect
                return true;
            case BlockValidationResult.NOT_READY:
                // do nothing, do not disconnect
                return true;
            case BlockValidationResult.DUPLICATE:
                // do nothing, do not disconnect
                return true;
            case BlockValidationResult.NOT_ENOUGH_TIME:
                // do nothing, do not disconnect
                return true;
            case BlockValidationResult.DISCONNECT:
                // disconnect
                return false;
            case BlockValidationResult.BROADCAST:
                return true;
            case BlockValidationResult.DISPUTE:
                return false;
            default:
                return true;
        }
    }
    public async authenticateBlockFailed(
        _block: BlockConfirmationStruct
    ): Promise<BlockValidationResult> {
        return BlockValidationResult.DISCONNECT;
    }
    public async wrongChannel(_block: Block): Promise<BlockValidationResult> {
        return BlockValidationResult.DISCONNECT;
    }
    public async channelNotOpened(
        entry: QueuedBlockEntry
    ): Promise<BlockValidationResult> {
        // not ready
        this.blockQueueManager.restoreQueuedEntry(entry, this);
        return BlockValidationResult.NOT_READY;
    }
    public async malformedConfirmationSignatures(
        entry: QueuedBlockEntry,
        signatures: Set<Signature>
    ): Promise<BlockValidationResult> {
        this.blockQueueManager.disconnectPeersForSignatures(entry, signatures);
        entry.block.removeConfirmationSignatures(signatures);
        return BlockValidationResult.SUCCESS;
    }

    public async notAllSingersAreParticipants(
        entry: QueuedBlockEntry,
        admission: SignerAdmission,
        _participantSnapshots?: ParticipantSnapshots
    ): Promise<BlockValidationResult> {
        const block = entry.block;
        const { foreign, viewDependent, unresolved } = admission;
        // Punish the offenders: the transports that supplied the stray
        // signatures (byzantine — honest peers strip strays before
        // re-gossiping), resolved from the entry's signature -> source map.
        this.blockQueueManager.disconnectPeersForSignatures(entry, foreign);
        if (foreign.has(block.originalSignature)) {
            // An author outside the union is not a channel member, so there is
            // nobody to slash — no fraud proof/dispute. Blacklist the signers
            // of the garbage block and discard it.
            for (const signature of foreign) {
                this.p2pManager.disconnectAndBlacklistPeerByEvmAddress(
                    block.signatureToAddress(signature)
                );
            }
            return BlockValidationResult.DISCONNECT;
        }
        if (unresolved.size > 0) {
            // admission needs a consumed inbound run this node lacks: wait
            // for it, never reject
            this.blockQueueManager.awaitInboundRun(entry);
            return BlockValidationResult.NOT_READY;
        }
        // The block itself validated; stray confirmation signatures must not
        // delay or invalidate it. A view-dependent signer may be admitted by
        // an honest supplier with another final point: stripped, no penalty.
        block.removeConfirmationSignatures(
            new Set([...foreign, ...viewDependent])
        );
        return BlockValidationResult.SUCCESS;
    }
    public async noNewSignaturesOnExistingBlock(
        _block: Block
    ): Promise<BlockValidationResult> {
        return BlockValidationResult.DUPLICATE;
    }
    public async goodNewSignaturesOnExistingBlock(
        block: Block
    ): Promise<BlockValidationResult> {
        // Pending joiners also receive late confirmations before their join lands.
        // Persist them, but start relaying only after participant promotion,
        // and only for blocks whose participant union contains us: a leaver
        // whose exit is pending persists later growth without relaying it.
        const sm = this.p2pManager.stateManager;
        sm.stateProofModule.apply({
            kind: "signatures",
            forkId: block.forkId,
            blockHash: block.hash,
            signatures: block.confirmationSignatures
        });
        if (
            sm.status !== Status.PARTICIPATING ||
            !sm.membershipService.isSignerInUnion(
                sm.stateProofModule.getParticipantsUnion(
                    block.coordinates,
                    block.stateSnapshotHash
                )
            )
        )
            return BlockValidationResult.SUCCESS;
        this.p2pManager.remoteRpc.stateTransitionService
            .onBlockConfirmation(block.blockConfirmationStruct)
            .broadcast();
        return BlockValidationResult.BROADCAST;
    }
    public async blockAuthorIsNotParticipant(
        entry: QueuedBlockEntry
    ): Promise<BlockValidationResult> {
        this.p2pManager.disconnectAndBlacklistPeers(
            getSourcePeersAndAuthor(entry)
        );
        return BlockValidationResult.DISCONNECT;
    }
    public async doubleSignDetected(
        conflictingBlock: Block,
        block: Block,
        doubleSigners: Set<Address>
    ): Promise<BlockValidationResult> {
        this.logger.warn("Double sign detected", {
            ...LoggerUtils.getSlashSetMetadata([...doubleSigners]),
            blockHeight: block.height
        });
        this.fraudProofService.createDoubleSignProofs(
            conflictingBlock,
            block,
            doubleSigners
        );
        this.disputeManager.requestDispute(block.forkId);
        return BlockValidationResult.DISPUTE;
    }
    public async syncedProofConflictDetected({
        forkId,
        doubleSignedPairs,
        isOwnHistoryKilled,
        finalHistoriesProof
    }: SyncedProofConflict): Promise<BlockValidationResult> {
        const provenPairs = doubleSignedPairs.filter(
            ({ doubleSigners }) => doubleSigners.size > 0
        );
        for (const { held, received, doubleSigners } of provenPairs)
            this.fraudProofService.createDoubleSignProofs(
                held,
                received,
                doubleSigners
            );
        // the supporters of both final histories, also those that no pair
        // shows (virtual voting): one proof slashes them all
        if (finalHistoriesProof)
            this.fraudProofService.createConflictingFinalHistoriesProof(
                finalHistoriesProof
            );
        // no proven signer and the own history stands: nothing to act on
        if (
            provenPairs.length === 0 &&
            !finalHistoriesProof &&
            !isOwnHistoryKilled
        )
            return BlockValidationResult.SUCCESS;
        this.logger.warn("Synced proof conflict: disputing", {
            forkId,
            isOwnHistoryKilled,
            ...LoggerUtils.getSlashSetMetadata([
                ...new Set([
                    ...provenPairs.flatMap(({ doubleSigners }) => [
                        ...doubleSigners
                    ]),
                    ...(finalHistoriesProof?.slashes ?? []).map(
                        (slash) => slash as Address
                    )
                ])
            ])
        });
        // a killed own history whose served side consumed inbound ours
        // skipped has the forced-inbound reason; an upload without any
        // reason is refused by the chain and changes nothing
        this.disputeManager.requestDispute(forkId);
        return BlockValidationResult.DISPUTE;
    }
    public async invalidStateTransitionDetected(
        block: Block
    ): Promise<BlockValidationResult> {
        this.logger.warn("Invalid state transition detected", {
            blockAuthor: block.author,
            blockHeight: block.height
        });
        this.fraudProofService.createInvalidStateTransitionProof(
            block,
            await this.p2pManager.stateManager.stateProofModule.unsafeGetPredecessorOf(
                block
            )
        );
        this.disputeManager.requestDispute(block.forkId);
        return BlockValidationResult.DISPUTE;
    }
    public async wrongGenesisDetected(
        entry: QueuedBlockEntry
    ): Promise<BlockValidationResult> {
        const block = entry.block;
        if (
            !this.storage.stateSnapshots.getGenesisSnapshotByForkId(
                block.forkId
            )
        ) {
            // Defense in depth: the queue's fork gate should keep
            // unknown-fork blocks out of validation entirely. No genesis
            // snapshot means no fraud proof to build and no dispute to raise
            // — cut the suppliers instead.
            const culprits = getSourcePeersAndAuthor(entry);
            this.logger.warn(
                "Missing genesis reached validation despite fork gate - blacklisting sources and author",
                {
                    blockAuthor: block.author,
                    blockForkId: block.forkId,
                    culprits: Array.from(culprits)
                }
            );
            // Cut the transport suppliers AND the signer: the author put its
            // name on a height-0 block for a fork we have no genesis for. This
            // branch is defense-in-depth only (the fork gate should keep
            // unknown-fork blocks out of validation); an honest first block on
            // a not-yet-known fork is queued + timeout-synced, never reaching
            // here - covered by the no-false-positive e2e.
            this.p2pManager.disconnectAndBlacklistPeers(culprits);
            return BlockValidationResult.DISCONNECT;
        }
        // the chain holds the fork past genesis -> it no longer judges block 0, a proof would revert
        const stateManager = this.p2pManager.stateManager;
        if (
            await stateManager.diamondStateMachine.isForkPastGenesis(
                await stateManager.stateChannelManagerContract.getStateSnapshot(
                    block.channelId
                ),
                block.forkId
            )
        )
            return this.handlePastGenesisBlockZero(entry);
        this.logger.warn("Wrong genesis detected", {
            blockAuthor: block.author,
            blockHeight: block.height
        });
        this.fraudProofService.createWrongGenesisProof(block);
        this.disputeManager.requestDispute(block.forkId);
        return BlockValidationResult.DISPUTE;
    }
    /** An unlinked block 0 on a fork the chain holds past genesis: nothing is provable, so cut or drop it. */
    public handlePastGenesisBlockZero(
        entry: QueuedBlockEntry
    ): BlockValidationResult {
        const block = entry.block;
        // another author's block 0 against the stored one -> cut, nothing to prove
        if (
            this.p2pManager.stateManager.stateProofModule.executedBlock(
                block.forkId,
                0
            )
        ) {
            this.p2pManager.disconnectAndBlacklistPeers(
                getSourcePeersAndAuthor(entry)
            );
            return BlockValidationResult.DISCONNECT;
        }
        // our own genesis may be the wrong one (a past-genesis sync cannot check its timestamp) -> drop, no verdict
        this.logger.warn(
            "Unlinked block 0 on a fork the chain holds past genesis - dropped",
            { block: LoggerUtils.getBlockMetadata(block, this.storage) }
        );
        return BlockValidationResult.DUPLICATE;
    }
    public async forgedInboundMessageBlockDetected(
        block: Block,
        messageBlock: MessageBlockStruct
    ): Promise<BlockValidationResult> {
        this.logger.warn("Forged inbound message detected", {
            blockAuthor: block.author,
            blockHeight: block.height
        });
        this.fraudProofService.createForgedInboundMessageBlockProof(
            block,
            messageBlock
        );
        this.disputeManager.requestDispute(block.forkId);
        return BlockValidationResult.DISPUTE;
    }
    public async conflictingButNotLinkedBlockDetected(
        entry: QueuedBlockEntry
    ): Promise<BlockValidationResult> {
        // Malformed linkage, not a provable fraud proof - drop the sender.
        this.p2pManager.disconnectAndBlacklistPeers(getSourcePeers(entry));
        return BlockValidationResult.DISCONNECT;
    }
    public async blockForkIsDisputed(
        entry: QueuedBlockEntry
    ): Promise<BlockValidationResult> {
        const block = entry.block;
        // Suppliers that already acknowledged the dispute knowingly built on
        // a dead fork - disconnect/blacklist them.
        let acknowledgedCount = 0;
        for (const peer of getSourcePeers(entry)) {
            if (
                this.p2pManager.localRpc.isForkDisputedService.didPeerAcknowledgeDisputedFork(
                    peer as string,
                    block.forkId
                )
            ) {
                acknowledgedCount++;
                this.p2pManager.disconnectAndBlacklistPeerByEvmAddress(peer);
            }
        }
        if (
            getSourcePeers(entry).size > 0 &&
            acknowledgedCount === getSourcePeers(entry).size
        ) {
            // Every supplier was byzantine - nothing honest to wait for.
            return BlockValidationResult.DISCONNECT;
        }

        // Discard the entry; disputed forks are cleared, not retried.
        return BlockValidationResult.NOT_READY;
    }
    public async blockIsNotNextAndIsInTheFuture(
        entry: QueuedBlockEntry
    ): Promise<BlockValidationResult> {
        // Not ready: put it back and let the queue timeout be the sole sync
        // probe (no arrival-time sync from strategy hooks - that punished honest
        // peers before the convergence window).
        this.blockQueueManager.restoreQueuedEntry(entry, this);
        return BlockValidationResult.NOT_READY;
    }
    public async blockIsNotLinkedAndIsNotFirstBlock(
        entry: QueuedBlockEntry
    ): Promise<BlockValidationResult> {
        // Malformed linkage, not a provable fraud proof - drop the sender.
        this.p2pManager.disconnectAndBlacklistPeers(getSourcePeers(entry));
        return BlockValidationResult.DISCONNECT;
    }
    public async objectiveInvalidTimestampDetected(
        block: Block
    ): Promise<BlockValidationResult> {
        this.logger.warn("Invalid timestamp detected", {
            blockAuthor: block.author,
            blockHeight: block.height
        });
        this.fraudProofService.createInvalidTimestampProof(
            block,
            this.p2pManager.stateManager.stateProofModule.previous(
                block.coordinates
            )
        );
        this.disputeManager.requestDispute(block.forkId);
        return BlockValidationResult.DISPUTE;
    }
    public async subjectiveInvalidTimestampDetected(
        block: Block
    ): Promise<BlockValidationResult> {
        LoggerUtils.logTimeValidationFailed(this.logger, {
            block,
            nowSeconds: Clock.getTimeInSeconds(),
            validationResult: BlockValidationResult.NOT_ENOUGH_TIME,
            checkType: "subjective",
            allowedSkewSeconds:
                this.p2pManager.stateManager.timeConfig.agreementTime,
            violatedRule: "abs(now - blockTimestamp) <= agreementTime"
        });
        return BlockValidationResult.NOT_ENOUGH_TIME;
    }
}
