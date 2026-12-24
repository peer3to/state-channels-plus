import AValidationStrategy from "./AValidationStrategy";
import type BlockValidationStrategy from "./BlockValidationStrategy";
import type BlockQueueManager from "../ingest/BlockQueueManager";
import { Block } from "@/models";
import type P2PManager from "@/P2PManager";
import {
    getSourcePeersAndAuthor,
    getSourcePeers
} from "@/storage/QueueStorage";
import { BlockValidationResult, Signature } from "@/types";
import type { BlockRun } from "@/types/blockRun";
import { isCommittedParticipantStatus } from "@/types/flags";
import { Address } from "@/types/types";
import {
    BlockConfirmationStruct,
    MessageBlockStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import { ConflictingHistoriesProofStruct } from "@typechain-types/contracts/V1/types/FraudProofTypes";

export default class SpectatingValidationStrategy extends AValidationStrategy {
    constructor(
        private readonly blockValidationStrategy: BlockValidationStrategy,
        private readonly p2pManager: P2PManager,
        private readonly blockQueueManager: BlockQueueManager
    ) {
        super();
    }
    public get enforcesLiveForkAndOrderingGates(): boolean {
        return true;
    }
    public async interpretFinalValidationResult(
        blockValidationResult: BlockValidationResult
    ): Promise<boolean> {
        return this.blockValidationStrategy.interpretFinalValidationResult(
            blockValidationResult
        );
    }
    // Committed peers delegate provable faults to the live strategy. For observers:
    // No fraud proof possible (junk, outsider author, stray signatures,
    // malformed linkage, missing genesis) -> blacklist the offenders; the
    // spectator aborts only when one of them is a participant or pending
    // participant (`MembershipService.punishOffenders`), so an outsider never makes it abort.
    // Provable fraud by a participant -> abort() and stop following.
    public async authenticateBlockFailed(
        _block: BlockConfirmationStruct
    ): Promise<BlockValidationResult> {
        return BlockValidationResult.DISCONNECT;
    }
    public async wrongChannel(_block: Block): Promise<BlockValidationResult> {
        return BlockValidationResult.DISCONNECT;
    }
    public async channelNotOpened(
        run: BlockRun
    ): Promise<BlockValidationResult> {
        // not ready
        this.blockQueueManager.restoreQueuedEntry(run, this);
        return BlockValidationResult.NOT_READY;
    }
    public async malformedConfirmationSignatures(
        run: BlockRun,
        signatures: Set<Signature>
    ): Promise<BlockValidationResult> {
        return this.removeStraySignatures(run, signatures);
    }

    public async notAllSingersAreParticipants(
        run: BlockRun,
        unexpectedSignatures: Set<Signature>
    ): Promise<BlockValidationResult> {
        const block = run.entry.block;
        if (unexpectedSignatures.has(block.originalSignature)) {
            // The peers that supplied the junk block's signatures are
            // byzantine. Garbage author outside the participant union -
            // nobody to slash and no dispute. Punish the signers of the junk
            // block too and drop it.
            await this.blockQueueManager.disconnectPeersForSignatures(
                run.entry,
                unexpectedSignatures
            );
            return this.punish(
                [...unexpectedSignatures].map((signature) =>
                    block.signatureToAddress(signature)
                ),
                "signed a block outside its participant union"
            );
        }
        // Stray confirmation signatures don't invalidate an otherwise valid block.
        return this.removeStraySignatures(run, unexpectedSignatures);
    }
    public async noNewSignaturesOnExistingBlock(
        _block: Block
    ): Promise<BlockValidationResult> {
        return BlockValidationResult.DUPLICATE;
    }
    public async goodNewSignaturesOnExistingBlock(
        block: Block,
        union: readonly Address[]
    ): Promise<BlockValidationResult> {
        // stored for everyone; only a participant in the union relays
        return this.blockValidationStrategy.goodNewSignaturesOnExistingBlock(
            block,
            union
        );
    }
    public async blockAuthorIsNotParticipant(
        run: BlockRun
    ): Promise<BlockValidationResult> {
        // Non-participant author: authentication passed (they signed with their
        // own key) but they are not in the channel. Drop the block and
        // punish its senders and author.
        return this.punish(
            getSourcePeersAndAuthor(run.entry),
            "sent a block whose author is not a participant"
        );
    }
    public async doubleSignDetected(
        _conflictingBlock: Block,
        _block: Block
    ): Promise<BlockValidationResult> {
        if (isCommittedParticipantStatus(this.p2pManager.stateManager.status))
            return this.blockValidationStrategy.doubleSignDetected(
                _conflictingBlock,
                _block
            );
        // Provable fraud by a channel participant - stop following this channel.
        return this.abortOnFraud();
    }
    public async conflictingHistoriesDetected(
        block: Block,
        historiesProof: ConflictingHistoriesProofStruct,
        slashes: Address[]
    ): Promise<BlockValidationResult> {
        if (isCommittedParticipantStatus(this.p2pManager.stateManager.status))
            return this.blockValidationStrategy.conflictingHistoriesDetected(
                block,
                historiesProof,
                slashes
            );
        // Provable fraud by channel participants - stop following this channel.
        return this.abortOnFraud();
    }
    public async invalidStateTransitionDetected(
        run: BlockRun
    ): Promise<BlockValidationResult> {
        if (isCommittedParticipantStatus(this.p2pManager.stateManager.status))
            return this.blockValidationStrategy.invalidStateTransitionDetected(
                run
            );
        return this.abortOnFraud();
    }
    public async wrongGenesisDetected(
        run: BlockRun
    ): Promise<BlockValidationResult> {
        const block = run.entry.block;
        const stateManager = this.p2pManager.stateManager;
        if (!stateManager.getStateProof(run).getGenesis(block.forkId)) {
            // No genesis snapshot means no fraud proof to build: punish the
            // suppliers and the author.
            return this.punish(
                getSourcePeersAndAuthor(run.entry),
                "sent a block one of a fork without a held genesis"
            );
        }
        // a participant proves it; past genesis on chain nobody can, so the live handling cuts or drops it and a
        // spectator keeps spectating
        if (isCommittedParticipantStatus(stateManager.status))
            return this.blockValidationStrategy.wrongGenesisDetected(run);
        // one chain read decides: a second one could disagree and reach the proof and dispute code
        if (
            await stateManager.diamondStateMachine.isForkPastGenesis(
                await stateManager.stateChannelManagerContract.getStateSnapshot(
                    block.channelId
                ),
                block.forkId
            )
        )
            return this.blockValidationStrategy.handlePastGenesisBlockOne(run);
        return this.abortOnFraud();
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
        return this.abortOnFraud();
    }
    public async conflictingButNotLinkedBlockDetected(
        run: BlockRun
    ): Promise<BlockValidationResult> {
        // Malformed linkage, not a provable fraud proof - punish the senders
        return this.punish(
            getSourcePeers(run.entry),
            "sent a conflicting block that does not link"
        );
    }
    public async blockForkIsDisputed(
        run: BlockRun
    ): Promise<BlockValidationResult> {
        if (isCommittedParticipantStatus(this.p2pManager.stateManager.status))
            return this.blockValidationStrategy.blockForkIsDisputed(run);
        // the entry waits in the paused queue for the reduction or the
        // unfreeze; the dispute event decides the spectator's fate
        this.blockQueueManager.restoreQueuedEntry(run, this);
        return BlockValidationResult.NOT_READY;
    }
    public async blockIsNotNextAndIsInTheFuture(
        run: BlockRun
    ): Promise<BlockValidationResult> {
        // Not ready: put it back and let the queue timeout be the sole sync
        // probe (no arrival-time sync from strategy hooks).
        this.blockQueueManager.restoreQueuedEntry(run, this);
        return BlockValidationResult.NOT_READY;
    }
    public async blockIsNotLinkedAndIsNotFirstBlock(
        run: BlockRun
    ): Promise<BlockValidationResult> {
        // Malformed linkage, not a provable fraud proof - punish the senders
        return this.punish(
            getSourcePeers(run.entry),
            "sent a block that does not link"
        );
    }
    public async objectiveInvalidTimestampDetected(
        run: BlockRun
    ): Promise<BlockValidationResult> {
        if (isCommittedParticipantStatus(this.p2pManager.stateManager.status))
            return this.blockValidationStrategy.objectiveInvalidTimestampDetected(
                run
            );
        return this.abortOnFraud();
    }
    public async latePostDetected(
        run: BlockRun
    ): Promise<BlockValidationResult> {
        if (
            isCommittedParticipantStatus(this.p2pManager.stateManager.status) ||
            this.isSeatedBelow(run)
        )
            return this.blockValidationStrategy.latePostDetected(run);
        // no fraud, and a spectator neither signs nor times out: it follows
        // the block like any other late arrival
        return BlockValidationResult.SUCCESS;
    }
    public async subjectiveInvalidTimestampDetected(
        _block: Block
    ): Promise<BlockValidationResult> {
        // Spectating applies proved history; the live arrival window does not apply.
        return BlockValidationResult.SUCCESS;
    }

    /**
     * Whether the state the block builds on seats this signer: the install
     * of a sync that accepts the block makes this node a participant, which
     * then signs it.
     */
    private isSeatedBelow(run: BlockRun): boolean {
        const { stateManager } = this.p2pManager;
        const { snapshot } = stateManager
            .getStateProof(run)
            .getPrevious(run.entry.block.coordinates);
        return (
            snapshot !== undefined &&
            stateManager.membershipService.includesSigner(
                snapshot.snapshotData.participants as Address[]
            )
        );
    }

    /**
     * The peers that supplied `signatures` are byzantine: punished
     * (`MembershipService.punishOffenders`), resolved from the entry's signature -> source map.
     * The block goes on without the signatures, unless that punishment
     * aborted the spectator: then its validation stops.
     */
    private async removeStraySignatures(
        run: BlockRun,
        signatures: Set<Signature>
    ): Promise<BlockValidationResult> {
        await this.blockQueueManager.disconnectPeersForSignatures(
            run.entry,
            signatures
        );
        if (this.p2pManager.stateManager.abortFlush !== undefined)
            return BlockValidationResult.DISCONNECT;
        run.entry.block.removeConfirmationSignatures(signatures);
        return BlockValidationResult.SUCCESS;
    }

    /** Unprovable misconduct: the offenders are punished (`MembershipService.punishOffenders`) and the block dropped. */
    private async punish(
        offenders: Iterable<Address>,
        reason: string
    ): Promise<BlockValidationResult> {
        await this.p2pManager.stateManager.membershipService.punishOffenders(
            new Set(offenders),
            reason
        );
        return BlockValidationResult.DISCONNECT;
    }

    /** Provable fraud by a participant: a spectator stops following the channel. */
    private abortOnFraud(): BlockValidationResult {
        this.p2pManager.stateManager.abort();
        return BlockValidationResult.DISPUTE;
    }
}
