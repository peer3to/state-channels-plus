import AValidationStrategy, {
    ParticipantSnapshots,
    type SyncedProofConflict
} from "./AValidationStrategy";
import type BlockValidationStrategy from "./BlockValidationStrategy";
import type BlockQueueManager from "../ingest/BlockQueueManager";
import type { SignerAdmission } from "@/agreementManager/SignerAdmissionService";
import { Block } from "@/models";
import type P2PManager from "@/P2PManager";
import Storage from "@/storage";
import {
    getSourcePeersAndAuthor,
    getSourcePeers,
    type QueuedBlockEntry
} from "@/storage/QueueStorage";
import { BlockValidationResult, Signature } from "@/types";
import { isCommittedParticipantStatus } from "@/types/flags";
import type { Address } from "@/types/types";
import { Logger } from "@/utils";
import {
    BlockConfirmationStruct,
    MessageBlockStruct
} from "@typechain-types/contracts/V1/types/DataTypes";

export default class SpectatingValidationStrategy extends AValidationStrategy {
    private readonly logger: Logger;
    constructor(
        private readonly blockValidationStrategy: BlockValidationStrategy,
        private readonly storage: Storage,
        private readonly p2pManager: P2PManager,
        private readonly blockQueueManager: BlockQueueManager,
        logger: Logger
    ) {
        super();
        this.logger = logger.child({ component: "SpectatingValidation" });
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
    // Committed peers delegate provable faults to the live strategy. For observers:
    // Deviations split by whether the fault is provable, not by who caused it.
    // No fraud proof possible (junk, outsider author, wrong channel, stray
    // signatures, malformed linkage, missing genesis) -> drop the sender and keep
    // spectating. Provable fraud by a participant -> abort() and stop following.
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
        // The peers that supplied stray signatures are byzantine — cut them,
        // resolved from the entry's signature -> source map.
        this.blockQueueManager.disconnectPeersForSignatures(entry, foreign);
        if (foreign.has(block.originalSignature)) {
            // Garbage author outside the participant union - not a channel
            // member, so nobody to slash and no dispute. Blacklist the signers
            // of the junk block and drop it; keep spectating.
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
            this.blockQueueManager.awaitInboundRun(entry, this);
            return BlockValidationResult.NOT_READY;
        }
        // Stray confirmation signatures don't invalidate an otherwise valid block.
        // A view-dependent signer is stripped without penalty to its supplier.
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
        // Participants replaying sync still gossip; spectators only persist.
        if (isCommittedParticipantStatus(this.p2pManager.stateManager.status)) {
            return this.blockValidationStrategy.goodNewSignaturesOnExistingBlock(
                block
            );
        }
        this.p2pManager.stateManager.stateProofModule.apply({
            kind: "signatures",
            forkId: block.forkId,
            blockHash: block.hash,
            signatures: block.confirmationSignatures
        });
        return BlockValidationResult.SUCCESS;
    }
    public async blockAuthorIsNotParticipant(
        entry: QueuedBlockEntry
    ): Promise<BlockValidationResult> {
        // Non-participant author: authentication passed (they signed with their
        // own key) but they are not in the channel. Drop + blacklist the sender,
        // keep spectating - this is the DoS vector, never an abort.
        this.p2pManager.disconnectAndBlacklistPeers(
            getSourcePeersAndAuthor(entry)
        );
        return BlockValidationResult.DISCONNECT;
    }
    public async doubleSignDetected(
        _conflictingBlock: Block,
        _block: Block,
        doubleSigners: Set<Address>
    ): Promise<BlockValidationResult> {
        if (isCommittedParticipantStatus(this.p2pManager.stateManager.status))
            return this.blockValidationStrategy.doubleSignDetected(
                _conflictingBlock,
                _block,
                doubleSigners
            );
        // Provable fraud by a channel participant - stop following this channel.
        this.abort();
        return BlockValidationResult.DISPUTE;
    }
    public async syncedProofConflictDetected(
        conflict: SyncedProofConflict
    ): Promise<BlockValidationResult> {
        if (isCommittedParticipantStatus(this.p2pManager.stateManager.status))
            return this.blockValidationStrategy.syncedProofConflictDetected(
                conflict
            );
        // Two signed histories of one fork - stop following this channel.
        this.abort();
        return BlockValidationResult.DISPUTE;
    }
    public async invalidStateTransitionDetected(
        _block: Block
    ): Promise<BlockValidationResult> {
        if (isCommittedParticipantStatus(this.p2pManager.stateManager.status))
            return this.blockValidationStrategy.invalidStateTransitionDetected(
                _block
            );
        this.abort();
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
            // No genesis snapshot means no fraud proof to build - nothing is
            // proven against a participant, so cut the suppliers and the author
            // and keep spectating rather than abort.
            this.p2pManager.disconnectAndBlacklistPeers(
                getSourcePeersAndAuthor(entry)
            );
            return BlockValidationResult.DISCONNECT;
        }
        const stateManager = this.p2pManager.stateManager;
        // a participant proves it; past genesis on chain nobody can, so the live handling cuts or drops it and a
        // spectator keeps spectating
        if (isCommittedParticipantStatus(stateManager.status))
            return this.blockValidationStrategy.wrongGenesisDetected(entry);
        // one chain read decides: a second one could disagree and reach the proof and dispute code
        if (
            await stateManager.diamondStateMachine.isForkPastGenesis(
                await stateManager.stateChannelManagerContract.getStateSnapshot(
                    block.channelId
                ),
                block.forkId
            )
        )
            return this.blockValidationStrategy.handlePastGenesisBlockZero(
                entry
            );
        this.abort();
        return BlockValidationResult.DISPUTE;
    }
    public async forgedInboundMessageBlockDetected(
        _block: Block,
        _messageBlock: MessageBlockStruct
    ): Promise<BlockValidationResult> {
        if (isCommittedParticipantStatus(this.p2pManager.stateManager.status))
            return this.blockValidationStrategy.forgedInboundMessageBlockDetected(
                _block,
                _messageBlock
            );
        this.abort();
        return BlockValidationResult.DISPUTE;
    }
    public async conflictingButNotLinkedBlockDetected(
        entry: QueuedBlockEntry
    ): Promise<BlockValidationResult> {
        // Malformed linkage, not a provable fraud proof - drop the sender
        this.p2pManager.disconnectAndBlacklistPeers(getSourcePeers(entry));
        return BlockValidationResult.DISCONNECT;
    }
    public async blockForkIsDisputed(
        entry: QueuedBlockEntry
    ): Promise<BlockValidationResult> {
        if (isCommittedParticipantStatus(this.p2pManager.stateManager.status))
            return this.blockValidationStrategy.blockForkIsDisputed(entry);
        // Discard the entry without aborting an observer or retrying the fork.
        return BlockValidationResult.NOT_READY;
    }
    public async blockIsNotNextAndIsInTheFuture(
        entry: QueuedBlockEntry
    ): Promise<BlockValidationResult> {
        // Not ready: put it back and let the queue timeout be the sole sync
        // probe (no arrival-time sync from strategy hooks).
        this.blockQueueManager.restoreQueuedEntry(entry, this);
        return BlockValidationResult.NOT_READY;
    }
    public async blockIsNotLinkedAndIsNotFirstBlock(
        entry: QueuedBlockEntry
    ): Promise<BlockValidationResult> {
        // Malformed linkage, not a provable fraud proof - drop the sender
        this.p2pManager.disconnectAndBlacklistPeers(getSourcePeers(entry));
        return BlockValidationResult.DISCONNECT;
    }
    public async objectiveInvalidTimestampDetected(
        _block: Block
    ): Promise<BlockValidationResult> {
        if (isCommittedParticipantStatus(this.p2pManager.stateManager.status))
            return this.blockValidationStrategy.objectiveInvalidTimestampDetected(
                _block
            );
        this.abort();
        return BlockValidationResult.DISPUTE;
    }
    public async subjectiveInvalidTimestampDetected(
        _block: Block
    ): Promise<BlockValidationResult> {
        // Spectating applies proved history; the live arrival window does not apply.
        return BlockValidationResult.SUCCESS;
    }

    private abort() {
        this.p2pManager.stateManager.abort();
    }
}
