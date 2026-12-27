import AValidationStrategy from "./AValidationStrategy";
import type BlockQueueManager from "../ingest/BlockQueueManager";
import FraudProofService from "../utils/FraudProofService";
import Clock from "@/Clock";
import DisputeManager from "@/disputeManager";
import { Block } from "@/models";
import type P2PManager from "@/P2PManager";
import type ParticipantTimeoutService from "@/stateManager/chainFallback/ParticipantTimeoutService";
import {
    getSourcePeersAndAuthor,
    getSourcePeers
} from "@/storage/QueueStorage";
import { BlockValidationResult, Signature } from "@/types";
import type { BlockRun } from "@/types/blockRun";
import { Address } from "@/types/types";
import { Logger } from "@/utils";
import { LoggerUtils } from "@/utils/LoggerUtils";
import {
    BlockConfirmationStruct,
    MessageBlockStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import { ConflictingHistoriesProofStruct } from "@typechain-types/contracts/V1/types/FraudProofTypes";

export default class BlockValidationStrategy extends AValidationStrategy {
    protected readonly logger: Logger;
    constructor(
        private readonly p2pManager: P2PManager,
        private readonly disputeManager: DisputeManager,
        private readonly blockQueueManager: BlockQueueManager,
        private readonly fraudProofService: FraudProofService,
        private readonly participantTimeoutService: ParticipantTimeoutService,
        logger: Logger
    ) {
        super();
        this.logger = logger.child({ component: "BlockValidation" });
    }
    public get enforcesLiveForkAndOrderingGates(): boolean {
        return true;
    }
    /** Only a cut sender or a disputed block ends the connection. */
    public async interpretFinalValidationResult(
        blockValidationResult: BlockValidationResult
    ): Promise<boolean> {
        return (
            blockValidationResult !== BlockValidationResult.DISCONNECT &&
            blockValidationResult !== BlockValidationResult.DISPUTE
        );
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
        await this.blockQueueManager.disconnectPeersForSignatures(
            run.entry,
            signatures
        );
        run.entry.block.removeConfirmationSignatures(signatures);
        return BlockValidationResult.SUCCESS;
    }

    public async notAllSingersAreParticipants(
        run: BlockRun,
        unexpectedSignatures: Set<Signature>
    ): Promise<BlockValidationResult> {
        const block = run.entry.block;
        // Punish the offenders: the transports that supplied the stray
        // signatures (byzantine — honest peers strip strays before
        // re-gossiping), resolved from the entry's signature -> source map.
        await this.blockQueueManager.disconnectPeersForSignatures(
            run.entry,
            unexpectedSignatures
        );
        if (unexpectedSignatures.has(block.originalSignature)) {
            // An author outside the union is not a channel member, so there is
            // nobody to slash — no fraud proof/dispute. Blacklist the signers
            // of the garbage block and discard it.
            for (const signature of unexpectedSignatures) {
                this.p2pManager.disconnectAndBlacklistPeerByEvmAddress(
                    block.signatureToAddress(signature)
                );
            }
            return BlockValidationResult.DISCONNECT;
        }
        // The block itself validated; stray confirmation signatures must not
        // delay or invalidate it.
        block.removeConfirmationSignatures(unexpectedSignatures);
        return BlockValidationResult.SUCCESS;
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
        // Pending joiners also receive late confirmations before their join lands.
        // Persist them; the relay rule of a committed block decides the rest.
        const sm = this.p2pManager.stateManager;
        // another merge may have added the same signatures meanwhile:
        // nothing new is relayed
        if (!sm.stateProof.mergeSignatures(block))
            return this.noNewSignaturesOnExistingBlock(block);
        if (!sm.blockCommitService.shouldRelayBlock(union))
            return BlockValidationResult.SUCCESS;
        sm.blockCommitService.relay(block);
        return BlockValidationResult.BROADCAST;
    }
    public async blockAuthorIsNotParticipant(
        run: BlockRun
    ): Promise<BlockValidationResult> {
        this.p2pManager.disconnectAndBlacklistPeers(
            getSourcePeersAndAuthor(run.entry)
        );
        return BlockValidationResult.DISCONNECT;
    }
    public async doubleSignDetected(
        conflictingBlock: Block,
        block: Block
    ): Promise<BlockValidationResult> {
        this.logger.warn("Double sign detected", {
            participant: block.signerAddress,
            blockHeight: block.height
        });
        this.fraudProofService.createDoubleSignProof(conflictingBlock, block);
        this.disputeManager.requestDispute(block.forkId);
        return BlockValidationResult.DISPUTE;
    }
    public async conflictingHistoriesDetected(
        block: Block,
        historiesProof: ConflictingHistoriesProofStruct,
        slashes: Address[]
    ): Promise<BlockValidationResult> {
        // provable fraud: the proof and our dispute together; as with a
        // double sign, DISPUTE disconnects the peers that sent the block
        this.logger.warn("Conflicting histories signed", {
            blockHeight: block.height,
            slashes
        });
        this.fraudProofService.createConflictingHistoriesProof(
            historiesProof,
            slashes
        );
        this.disputeManager.requestDispute(block.forkId);
        return BlockValidationResult.DISPUTE;
    }
    public async invalidStateTransitionDetected(
        run: BlockRun
    ): Promise<BlockValidationResult> {
        const block = run.entry.block;
        const stateProof = this.p2pManager.stateManager.getStateProof(run);
        const predecessor = stateProof.getReplayPredecessor(block);
        // pruning dropped the predecessor's state: the offense is no longer
        // provable, so the block is ignored
        if (!predecessor) {
            this.logger.warn(
                "Invalid state transition not provable: the predecessor state is pruned",
                {
                    block: LoggerUtils.getBlockMetadata(block, stateProof)
                }
            );
            return BlockValidationResult.DUPLICATE;
        }
        this.logger.warn("Invalid state transition detected", {
            blockAuthor: block.author,
            blockHeight: block.height
        });
        this.fraudProofService.createInvalidStateTransitionProof(
            block,
            predecessor
        );
        this.disputeManager.requestDispute(block.forkId);
        return BlockValidationResult.DISPUTE;
    }
    public async wrongGenesisDetected(
        run: BlockRun
    ): Promise<BlockValidationResult> {
        const block = run.entry.block;
        const genesis = this.p2pManager.stateManager
            .getStateProof(run)
            .getGenesis(block.forkId);
        if (!genesis) {
            // Defense in depth: the queue's fork gate should keep
            // unknown-fork blocks out of validation entirely. No genesis
            // snapshot means no fraud proof to build and no dispute to raise
            // — cut the suppliers instead.
            const culprits = getSourcePeersAndAuthor(run.entry);
            this.logger.warn(
                "Missing genesis reached validation despite fork gate - blacklisting sources and author",
                {
                    blockAuthor: block.author,
                    blockForkId: block.forkId,
                    culprits: Array.from(culprits)
                }
            );
            // Cut the transport suppliers AND the signer: the author put its
            // name on a block one for a fork we have no genesis for. This
            // branch is defense-in-depth only (the fork gate should keep
            // unknown-fork blocks out of validation); an honest first block on
            // a not-yet-known fork is queued + timeout-synced, never reaching
            // here - covered by the no-false-positive e2e.
            this.p2pManager.disconnectAndBlacklistPeers(culprits);
            return BlockValidationResult.DISCONNECT;
        }
        // the chain holds the fork past genesis -> it no longer judges block one, a proof would revert
        const stateManager = this.p2pManager.stateManager;
        if (
            await stateManager.diamondStateMachine.isForkPastGenesis(
                await stateManager.stateChannelManagerContract.getStateSnapshot(
                    block.channelId
                ),
                block.forkId
            )
        )
            return this.handlePastGenesisBlockOne(run);
        this.logger.warn("Wrong genesis detected", {
            blockAuthor: block.author,
            blockHeight: block.height
        });
        this.fraudProofService.createWrongGenesisProof(block, genesis);
        this.disputeManager.requestDispute(block.forkId);
        return BlockValidationResult.DISPUTE;
    }
    /** A block one not linked to block zero on a fork the chain holds past genesis: nothing is provable, so cut or drop it. */
    public handlePastGenesisBlockOne(run: BlockRun): BlockValidationResult {
        const block = run.entry.block;
        const stateProof = this.p2pManager.stateManager.getStateProof(run);
        // another author's block one against the stored one -> cut, nothing to prove
        if (stateProof.getBlock(block.forkId, 1)) {
            this.p2pManager.disconnectAndBlacklistPeers(
                getSourcePeersAndAuthor(run.entry)
            );
            return BlockValidationResult.DISCONNECT;
        }
        // our own genesis may be the wrong one (a past-genesis sync cannot check its timestamp) -> drop, no verdict
        this.logger.warn(
            "Block one not linked to block zero on a fork the chain holds past genesis - dropped",
            {
                block: LoggerUtils.getBlockMetadata(block, stateProof)
            }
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
        run: BlockRun
    ): Promise<BlockValidationResult> {
        // Malformed linkage, not a provable fraud proof - drop the sender.
        this.p2pManager.disconnectAndBlacklistPeers(getSourcePeers(run.entry));
        return BlockValidationResult.DISCONNECT;
    }
    public async blockForkIsDisputed(
        run: BlockRun
    ): Promise<BlockValidationResult> {
        // the entry was queued before this node saw the dispute, so no
        // source is at fault: it waits in the paused queue for the
        // reduction or the unfreeze
        this.blockQueueManager.restoreQueuedEntry(run, this);
        return BlockValidationResult.NOT_READY;
    }
    public async blockIsNotNextAndIsInTheFuture(
        run: BlockRun
    ): Promise<BlockValidationResult> {
        // Not ready: put it back and let the queue timeout be the sole sync
        // probe (no arrival-time sync from strategy hooks - that punished honest
        // peers before the convergence window).
        this.blockQueueManager.restoreQueuedEntry(run, this);
        return BlockValidationResult.NOT_READY;
    }
    public async blockIsNotLinkedAndIsNotFirstBlock(
        run: BlockRun
    ): Promise<BlockValidationResult> {
        // Malformed linkage, not a provable fraud proof - drop the sender.
        this.p2pManager.disconnectAndBlacklistPeers(getSourcePeers(run.entry));
        return BlockValidationResult.DISCONNECT;
    }
    public async objectiveInvalidTimestampDetected(
        run: BlockRun
    ): Promise<BlockValidationResult> {
        const block = run.entry.block;
        this.logger.warn("Invalid timestamp detected", {
            blockAuthor: block.author,
            blockHeight: block.height
        });
        this.fraudProofService.createInvalidTimestampProof(
            block,
            this.p2pManager.stateManager
                .getStateProof(run)
                .getPrevious(block.coordinates).block
        );
        this.disputeManager.requestDispute(block.forkId);
        return BlockValidationResult.DISPUTE;
    }
    public async latePostDetected(
        run: BlockRun
    ): Promise<BlockValidationResult> {
        // rejected unsigned; the senders of the block are not at fault
        this.participantTimeoutService.forceTimeout(run.entry.block);
        return BlockValidationResult.NOT_ENOUGH_TIME;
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
