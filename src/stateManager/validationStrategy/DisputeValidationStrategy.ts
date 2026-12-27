import AValidationStrategy from "./AValidationStrategy";
import type DisputeFraudProofService from "../dispute/DisputeFraudProofService";
import { Block, StateSnapshot } from "@/models";
import type StateManager from "@/stateManager/StateManager";
import { BlockValidationResult, Hash, Signature } from "@/types";
import { type BlockRun, getRunPredecessor } from "@/types/blockRun";
import { Address } from "@/types/types";
import {
    BlockConfirmationStruct,
    MessageBlockStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import { DisputeStruct } from "@typechain-types/contracts/V1/types/DisputeTypes";
import { ConflictingHistoriesProofStruct } from "@typechain-types/contracts/V1/types/FraudProofTypes";

export default class DisputeValidationStrategy extends AValidationStrategy {
    /**
     * `stateManager.stateProof` is this node's proof: the held snapshots a
     * replayed block is judged by.
     */
    constructor(
        private readonly stateManager: StateManager,
        private readonly disputeFraudProofService: DisputeFraudProofService,
        private readonly dispute: DisputeStruct,
        /** the replayed block's position in the dispute's last milestone */
        private readonly blockIndex: number,
        /**
         * Only a replay from the chain's anchor establishes a fault: a lower
         * tier's failure falls through to the next tier, so it builds no proof.
         */
        private readonly doesEstablishFault: boolean
    ) {
        super();
    }

    // Dispute replay audits a fixed proof out of live order on the disputed
    // fork, so it enforces neither live gate and skips the disputed-fork lookup.
    public get enforcesLiveForkAndOrderingGates(): boolean {
        return false;
    }

    public async interpretFinalValidationResult(
        blockValidationResult: BlockValidationResult
    ): Promise<boolean> {
        switch (blockValidationResult) {
            case BlockValidationResult.SUCCESS:
            case BlockValidationResult.DUPLICATE:
                // do nothing, do not disconnect
                return true;
            case BlockValidationResult.DISPUTE:
                return false;
            default:
                throw new Error(
                    `${BlockValidationResult[blockValidationResult] ?? "Unknown BlockValidationResult"} result in DisputeValidationStrategy`
                );
        }
    }
    public async authenticateBlockFailed(
        _block: BlockConfirmationStruct
    ): Promise<BlockValidationResult> {
        // the canonical structure check of the last milestone already passed
        return BlockValidationResult.SUCCESS;
    }
    public async wrongChannel(_block: Block): Promise<BlockValidationResult> {
        throw new Error(
            "DisputeValidationStrategy - wrongChannel should not be called"
        );
    }
    public async channelNotOpened(
        _run: BlockRun
    ): Promise<BlockValidationResult> {
        throw new Error(
            "DisputeValidationStrategy - channelNotOpened should not be called"
        );
    }
    public async malformedConfirmationSignatures(
        run: BlockRun,
        signatures: Set<Signature>
    ): Promise<BlockValidationResult> {
        run.entry.block.removeConfirmationSignatures(signatures);
        return BlockValidationResult.SUCCESS;
    }

    public async notAllSingersAreParticipants(
        run: BlockRun,
        unexpectedSignatures: Set<Signature>,
        resultingSnapshot?: StateSnapshot
    ): Promise<BlockValidationResult> {
        const block = run.entry.block;
        if (unexpectedSignatures.has(block.originalSignature)) {
            // The outsider author can't be slashed, but the dispute submitter
            // (a union member) packaged this block into the stateProof — kill
            // the dispute with evidence against the submitter. No transport
            // punishment: these blocks are replayed from a proof, not gossiped.
            // The ingest pipeline always passes the snapshot it executed.
            if (!resultingSnapshot)
                throw new Error(
                    "DisputeValidationStrategy - notAllSingersAreParticipants needs the executed participant snapshots"
                );
            return this.allege(() =>
                this.disputeFraudProofService.createDisputeBlockAuthorNotParticipant(
                    this.dispute,
                    getRunPredecessor(run)!,
                    resultingSnapshot,
                    this.blockIndex
                )
            );
        }
        // Stray confirmation signatures don't invalidate the replayed block.
        block.removeConfirmationSignatures(unexpectedSignatures);
        return BlockValidationResult.SUCCESS;
    }
    public async noNewSignaturesOnExistingBlock(
        _block: Block
    ): Promise<BlockValidationResult> {
        return BlockValidationResult.DUPLICATE;
    }
    public async goodNewSignaturesOnExistingBlock(
        _block: Block,
        _union: readonly Address[]
    ): Promise<BlockValidationResult> {
        // an audit never merges into this node's proof
        return BlockValidationResult.DUPLICATE;
    }
    public async blockAuthorIsNotParticipant(
        run: BlockRun
    ): Promise<BlockValidationResult> {
        const block = run.entry.block;
        const resultingStateSnapshot = this.stateManager.stateProof.getSnapshot(
            block.stateSnapshotHash
        );
        // the resulting snapshot is not held yet: the replay executes the
        // block and the participant-union check judges the author
        if (!resultingStateSnapshot) return BlockValidationResult.SUCCESS;
        return this.allege(() =>
            this.disputeFraudProofService.createDisputeBlockAuthorNotParticipant(
                this.dispute,
                getRunPredecessor(run)!,
                resultingStateSnapshot,
                this.blockIndex
            )
        );
    }
    public async doubleSignDetected(
        conflictingBlock: Block,
        block: Block
    ): Promise<BlockValidationResult> {
        // Create and apply normal fraud proof to slash the offender + DEFER creating a new dispute - this dispute may still be honest, so continute validation
        this.stateManager.fraudProofService.createDoubleSignProof(
            conflictingBlock,
            block
        );
        // TODO - apply the fraud proof without creating a new dispute
        return BlockValidationResult.SUCCESS; // so we continue 'syncing' and checking new blocks
    }
    public async conflictingHistoriesDetected(
        _block: Block,
        _historiesProof: ConflictingHistoriesProofStruct,
        _slashes: Address[]
    ): Promise<BlockValidationResult> {
        // The audit compares the dispute's whole proof with this peer's and
        // stores the proof (DisputeValidationService); conflicting does not
        // invalidate the replayed block.
        return BlockValidationResult.SUCCESS;
    }
    public async invalidStateTransitionDetected(
        run: BlockRun
    ): Promise<BlockValidationResult> {
        return this.applyFraudProof(() =>
            this.stateManager.fraudProofService.createInvalidStateTransitionProof(
                run.entry.block,
                getRunPredecessor(run)!
            )
        );
    }
    public async wrongGenesisDetected(
        run: BlockRun
    ): Promise<BlockValidationResult> {
        const block = run.entry.block;
        // Invariant: by the time a state-proof block reaches this dispute path,
        // the upstream Solidity header-mismatch check has already killed any
        // wrong-fork dispute, so block[0] is on the disputed fork and its
        // genesis snapshot MUST be present. A missing one is a bug, not a peer
        // fault - fail loudly rather than silently mis-proving.
        const genesis = this.stateManager.stateProof.getGenesis(block.forkId);
        if (!genesis) {
            throw new Error("Unexpected genesisSnapshot missing");
        }
        return this.applyFraudProof(() =>
            this.stateManager.fraudProofService.createWrongGenesisProof(
                block,
                genesis
            )
        );
    }
    public async forgedInboundMessageBlockDetected(
        block: Block,
        messageBlock: MessageBlockStruct
    ): Promise<BlockValidationResult> {
        return this.applyFraudProof(() =>
            this.stateManager.fraudProofService.createForgedInboundMessageBlockProof(
                block,
                messageBlock
            )
        );
    }
    public async conflictingButNotLinkedBlockDetected(
        _run: BlockRun
    ): Promise<BlockValidationResult> {
        // The block extends another history than the one stored at its
        // height; the replay judges it from its own predecessor.
        return BlockValidationResult.SUCCESS;
    }
    public async blockForkIsDisputed(
        _run: BlockRun
    ): Promise<BlockValidationResult> {
        // Guarded by enforcesLiveForkAndOrderingGates: dispute replay never
        // reaches the disputed-fork gate (it audits the disputed fork itself).
        throw new Error(
            "DisputeValidationStrategy - blockForkIsDisputed should not be called"
        );
    }
    public async blockIsNotNextAndIsInTheFuture(
        _run: BlockRun
    ): Promise<BlockValidationResult> {
        // Guarded by enforcesLiveForkAndOrderingGates: dispute replay never
        // reaches the future-block gate (it walks a proof out of live order).
        throw new Error(
            "DisputeValidationStrategy - blockIsNotNextAndIsInTheFuture should not be called"
        );
    }
    public async blockIsNotLinkedAndIsNotFirstBlock(
        _run: BlockRun
    ): Promise<BlockValidationResult> {
        // The replay judges each block from the previous block of the
        // structure-checked run, so a replayed block is always linked.
        throw new Error(
            "DisputeValidationStrategy - blockIsNotLinkedAndIsNotFirstBlock should not be called"
        );
    }
    public async objectiveInvalidTimestampDetected(
        run: BlockRun
    ): Promise<BlockValidationResult> {
        // TODO - think about this - can this change over time? i.e. can onChainTimestamp or the presence of calldata change things
        return this.applyFraudProof(() =>
            this.stateManager.fraudProofService.createInvalidTimestampProof(
                run.entry.block,
                getRunPredecessor(run)!.block
            )
        );
    }
    public async latePostDetected(
        _run: BlockRun
    ): Promise<BlockValidationResult> {
        // the author's late post is no fault of the disputer
        return BlockValidationResult.SUCCESS;
    }
    public async subjectiveInvalidTimestampDetected(
        _block: Block
    ): Promise<BlockValidationResult> {
        // This is not relevant here - just continue and accept the block
        return BlockValidationResult.SUCCESS;
    }

    /**
     * Stores a block allegation. For a block the chain protects nothing is
     * stored: the chain-tier replay starts after those blocks and throws on a
     * failure without a proof. A lower tier only reports the failure.
     */
    private async allege(store: () => void): Promise<BlockValidationResult> {
        if (!this.doesEstablishFault) return BlockValidationResult.DISPUTE;
        const isEligible =
            await this.stateManager.stateChannelManagerContract.isBlockChallengeEligible.staticCall(
                this.dispute,
                this.blockIndex
            );
        if (isEligible) store();
        return BlockValidationResult.DISPUTE;
    }

    /** Builds the block fraud proof only where it establishes the fault. */
    private async applyFraudProof(
        createFraudProof: () => Hash
    ): Promise<BlockValidationResult> {
        return this.allege(() => {
            const fraudProof =
                this.stateManager.storage.fraudProofs.getFraudProofByHash(
                    createFraudProof()
                )!;
            this.disputeFraudProofService.createDisputeInvalidBlockInStateProofApplyFraudProof(
                this.dispute,
                fraudProof,
                this.blockIndex
            );
        });
    }
}
