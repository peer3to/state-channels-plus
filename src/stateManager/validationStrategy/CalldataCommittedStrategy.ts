import AValidationStrategy from "./AValidationStrategy";
import BlockValidationStrategy from "./BlockValidationStrategy";
import { Block } from "@/models";
import type ParticipantTimeoutService from "@/stateManager/chainFallback/ParticipantTimeoutService";
import { BlockValidationResult, Signature } from "@/types";
import type { BlockRun } from "@/types/blockRun";
import { Address } from "@/types/types";
import {
    BlockConfirmationStruct,
    MessageBlockStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import { ConflictingHistoriesProofStruct } from "@typechain-types/contracts/V1/types/FraudProofTypes";

export default class CalldataCommittedStrategy extends AValidationStrategy {
    constructor(
        private readonly participantTimeoutService: ParticipantTimeoutService,
        private readonly blockValidationStrategy: BlockValidationStrategy
    ) {
        super();
    }
    public get enforcesLiveForkAndOrderingGates(): boolean {
        return this.blockValidationStrategy.enforcesLiveForkAndOrderingGates;
    }
    public async interpretFinalValidationResult(
        blockValidationResult: BlockValidationResult
    ): Promise<boolean> {
        return this.blockValidationStrategy.interpretFinalValidationResult(
            blockValidationResult
        );
    }
    public async authenticateBlockFailed(
        blockConfirmation: BlockConfirmationStruct
    ): Promise<BlockValidationResult> {
        // The block is committed on-chain by a participant (otherwise we're not interested in the calldata) -> the participant created an objective fault
        // no fraud proof proves a bad signature -> force the author's timeout
        this.participantTimeoutService.forceTimeout(
            Block.fromBlockConfirmation(blockConfirmation)
        );
        return BlockValidationResult.DISPUTE;
    }
    public async wrongChannel(block: Block): Promise<BlockValidationResult> {
        return this.blockValidationStrategy.wrongChannel(block);
    }
    public async channelNotOpened(
        run: BlockRun
    ): Promise<BlockValidationResult> {
        // not ready
        return this.blockValidationStrategy.channelNotOpened(run);
    }
    public async malformedConfirmationSignatures(
        run: BlockRun,
        signatures: Set<Signature>
    ): Promise<BlockValidationResult> {
        // a queued calldata copy merges gossip copies' signatures -> judged as gossip
        return this.blockValidationStrategy.malformedConfirmationSignatures(
            run,
            signatures
        );
    }

    public async notAllSingersAreParticipants(
        run: BlockRun,
        unexpectedSignatures: Set<Signature>
    ): Promise<BlockValidationResult> {
        // a queued calldata copy merges gossip copies' signatures -> judged as gossip
        return this.blockValidationStrategy.notAllSingersAreParticipants(
            run,
            unexpectedSignatures
        );
    }
    public async noNewSignaturesOnExistingBlock(
        _block: Block
    ): Promise<BlockValidationResult> {
        return this.blockValidationStrategy.noNewSignaturesOnExistingBlock(
            _block
        );
    }
    public async goodNewSignaturesOnExistingBlock(
        block: Block,
        union: readonly Address[]
    ): Promise<BlockValidationResult> {
        // a queued calldata copy merges gossip copies' signatures -> judged as gossip
        return this.blockValidationStrategy.goodNewSignaturesOnExistingBlock(
            block,
            union
        );
    }
    public async blockAuthorIsNotParticipant(
        run: BlockRun
    ): Promise<BlockValidationResult> {
        return this.blockValidationStrategy.blockAuthorIsNotParticipant(run);
    }
    public async doubleSignDetected(
        conflictingBlock: Block,
        block: Block
    ): Promise<BlockValidationResult> {
        // DOUBLE SIGN
        return this.blockValidationStrategy.doubleSignDetected(
            conflictingBlock,
            block
        );
    }
    public async conflictingHistoriesDetected(
        block: Block,
        historiesProof: ConflictingHistoriesProofStruct,
        slashes: Address[]
    ): Promise<BlockValidationResult> {
        return this.blockValidationStrategy.conflictingHistoriesDetected(
            block,
            historiesProof,
            slashes
        );
    }
    public async invalidStateTransitionDetected(
        run: BlockRun
    ): Promise<BlockValidationResult> {
        return this.blockValidationStrategy.invalidStateTransitionDetected(run);
    }
    public async wrongGenesisDetected(
        run: BlockRun
    ): Promise<BlockValidationResult> {
        return this.blockValidationStrategy.wrongGenesisDetected(run);
    }
    public async forgedInboundMessageBlockDetected(
        block: Block,
        messageBlock: MessageBlockStruct
    ): Promise<BlockValidationResult> {
        return this.blockValidationStrategy.forgedInboundMessageBlockDetected(
            block,
            messageBlock
        );
    }
    public async conflictingButNotLinkedBlockDetected(
        run: BlockRun
    ): Promise<BlockValidationResult> {
        return this.blockValidationStrategy.conflictingButNotLinkedBlockDetected(
            run
        );
    }
    public async blockForkIsDisputed(
        run: BlockRun
    ): Promise<BlockValidationResult> {
        return this.blockValidationStrategy.blockForkIsDisputed(run);
    }
    public async blockIsNotNextAndIsInTheFuture(
        run: BlockRun
    ): Promise<BlockValidationResult> {
        return this.blockValidationStrategy.blockIsNotNextAndIsInTheFuture(run);
    }
    public async blockIsNotLinkedAndIsNotFirstBlock(
        run: BlockRun
    ): Promise<BlockValidationResult> {
        // We have to FORCE TIMEOUT this - the force timeout challenge HAS TO require that presenting this calldata on-chain is linked to the dispute.StateProof for the disputeFraudProof to be accepted,
        // otherwise our dispute.StateProof will reveal information for the timeout peer to do a dispute containing a double sign or invalid state transition fraud proof, which when reduce will cancel the timeout
        this.participantTimeoutService.forceTimeout(run.entry.block);
        return this.blockValidationStrategy.blockIsNotLinkedAndIsNotFirstBlock(
            run
        );
    }
    public async objectiveInvalidTimestampDetected(
        run: BlockRun
    ): Promise<BlockValidationResult> {
        return this.blockValidationStrategy.objectiveInvalidTimestampDetected(
            run
        );
    }
    public async latePostDetected(
        run: BlockRun
    ): Promise<BlockValidationResult> {
        return this.blockValidationStrategy.latePostDetected(run);
    }
    public async subjectiveInvalidTimestampDetected(
        _block: Block
    ): Promise<BlockValidationResult> {
        // Chain commitment timing is checked objectively before this hook.
        throw new Error(
            "Subjective timing is not applicable to chain-committed blocks"
        );
    }
}
