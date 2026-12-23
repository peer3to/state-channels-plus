import { StateSnapshot } from "@/models";
import type { HeldPoint } from "@/stateProof/StateProofModule";
import Storage from "@/storage";
import {
    DisputeFraudProofType,
    toSolidityDisputeFraudProofType
} from "@/types/sol-enums";
import { BlockCalldata, Bytes, Hash, Signature } from "@/types/types";
import { Codec, DisputeFraudStruct, Logger } from "@/utils";
import {
    BlockConfirmationStruct,
    MessageBlockStruct,
    StateSnapshotStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import {
    DisputeInvalidBalanceInvariantStruct,
    DisputeInvalidBlockInStateProofApplyFraudProofStruct,
    DisputeInvalidOutputStateStruct,
    DisputeInvalidStateProofStruct,
    DisputeNotLatestStateStruct,
    DisputeOnChainSlashesNotSubsetStruct,
    TimeoutCalldataPostedStruct,
    TimeoutNotLinkedToLatestStateStruct,
    TimeoutParticipantNotNextStruct,
    TimeoutThresholdStruct,
    TimeoutTooEarlyStruct,
    DisputeLastMilestoneNotFinalAndNoAuditingDataStruct,
    InvalidDisputeReasonStruct,
    DisputeStateProofHeaderMismatchStruct,
    DisputeInvalidBlockStructureStruct,
    DisputeBlockAuthorNotParticipantStruct,
    DisputeInboundAnchorBehindLatestStateStruct,
    TimeoutSupersededByFinalStateStruct,
    DisputeInvalidFinalizedStateStruct,
    DisputeInvalidOutboundRunStruct
} from "@typechain-types/contracts/V1/types/DisputeFraudProofTypes";
import { DisputeStruct } from "@typechain-types/contracts/V1/types/DisputeTypes";
import {
    DisputeFraudProofStruct,
    FraudProofStruct
} from "@typechain-types/contracts/V1/types/ProofTypes";
import { BytesLike } from "ethers";
// ────────────────────── FRAUD PROOF SERVICE ─────────────────────

/**
 * Service class for handling fraud proof creation and validation
 */
export default class DisputeFraudProofService {
    constructor(
        private readonly storage: Storage,
        private readonly logger: Logger
    ) {
        this.logger = logger.child({ component: "DisputeFraudProofService" });
    }

    createDisputeNotLatestState(
        dispute: DisputeStruct,
        encodedBlock: BytesLike,
        signature: Signature
    ): Hash {
        const proof: DisputeNotLatestStateStruct = {
            encodedBlock,
            signature: signature as BytesLike
        };

        return this.storeFraudProof(dispute, {
            type: DisputeFraudProofType.DisputeNotLatestState,
            struct: proof
        });
    }

    createDisputeInvalidOutputState(
        dispute: DisputeStruct,
        latestStateSnapshot: StateSnapshotStruct,
        latestStateMachineState: Bytes,
        inboundMessageBlocks: MessageBlockStruct[]
    ): Hash {
        const proof: DisputeInvalidOutputStateStruct = {
            latestStateSnapshot,
            latestStateMachineState,
            inboundMessageBlocks
        };

        return this.storeFraudProof(dispute, {
            type: DisputeFraudProofType.DisputeInvalidOutputState,
            struct: proof
        });
    }

    createDisputeInvalidStateProof(
        dispute: DisputeStruct,
        proof: DisputeInvalidStateProofStruct
    ): Hash {
        return this.storeFraudProof(dispute, {
            type: DisputeFraudProofType.DisputeInvalidStateProof,
            struct: proof
        });
    }
    createDisputeInvalidBalanceInvariant(
        dispute: DisputeStruct,
        latestStateSnapshot: StateSnapshotStruct,
        latestStateMachineState: Bytes,
        laterOutboundMessageBlocks: MessageBlockStruct[]
    ): Hash {
        const proof: DisputeInvalidBalanceInvariantStruct = {
            latestStateSnapshot,
            latestStateMachineState,
            laterOutboundMessageBlocks
        };

        return this.storeFraudProof(dispute, {
            type: DisputeFraudProofType.DisputeInvalidBalanceInvariant,
            struct: proof
        });
    }
    createDisputeOnChainSlashesNotSubset(dispute: DisputeStruct): Hash {
        const proof: DisputeOnChainSlashesNotSubsetStruct = {
            __: false
        };

        return this.storeFraudProof(dispute, {
            type: DisputeFraudProofType.DisputeOnChainSlashesNotSubset,
            struct: proof
        });
    }
    createTimeoutThreshold(
        dispute: DisputeStruct,
        thresholdBlock: BlockConfirmationStruct,
        latestStateSnapshot: StateSnapshotStruct,
        thresholdStateSnapshot: StateSnapshotStruct
    ): Hash {
        const proof: TimeoutThresholdStruct = {
            thresholdBlock,
            latestStateSnapshot,
            thresholdStateSnapshot
        };

        return this.storeFraudProof(dispute, {
            type: DisputeFraudProofType.TimeoutThreshold,
            struct: proof
        });
    }
    buildTimeoutCalldataPosted(
        latestStateSnapshot: StateSnapshotStruct,
        latestStateStateMachineState: Bytes,
        timeoutPosting: BlockCalldata,
        previousPost?: BlockCalldata
    ): TimeoutCalldataPostedStruct {
        return {
            latestStateSnapshot,
            latestStateStateMachineState,
            postedBlock: timeoutPosting.signedBlock,
            onChainTimestamp: timeoutPosting.onChainTimestamp,
            ...this.previousPostEvidence(previousPost)
        };
    }

    storeTimeoutCalldataPosted(
        dispute: DisputeStruct,
        proof: TimeoutCalldataPostedStruct
    ): Hash {
        return this.storeFraudProof(dispute, {
            type: DisputeFraudProofType.TimeoutCalldataPosted,
            struct: proof
        });
    }
    createTimeoutNotLinkedToLatestState(dispute: DisputeStruct): Hash {
        const proof: TimeoutNotLinkedToLatestStateStruct = {
            __: false
        };

        return this.storeFraudProof(dispute, {
            type: DisputeFraudProofType.TimeoutNotLinkedToLatestState,
            struct: proof
        });
    }

    createDisputeLastMilestoneNotFinalAndNoAuditingData(
        dispute: DisputeStruct
    ): Hash {
        const proof: DisputeLastMilestoneNotFinalAndNoAuditingDataStruct = {
            __: false
        };

        return this.storeFraudProof(dispute, {
            type: DisputeFraudProofType.DisputeLastMilestoneNotFinalAndNoAuditingData,
            struct: proof
        });
    }

    createTimeoutParticipantNotNext(
        dispute: DisputeStruct,
        latestStateSnapshot: StateSnapshotStruct,
        latestStateStateMachineState: Bytes
    ): Hash {
        const proof: TimeoutParticipantNotNextStruct = {
            latestStateSnapshot,
            latestStateStateMachineState
        };

        return this.storeFraudProof(dispute, {
            type: DisputeFraudProofType.TimeoutParticipantNotNext,
            struct: proof
        });
    }
    createTimeoutTooEarly(
        dispute: DisputeStruct,
        previousPost?: BlockCalldata
    ): Hash {
        const proof: TimeoutTooEarlyStruct =
            this.previousPostEvidence(previousPost);

        return this.storeFraudProof(dispute, {
            type: DisputeFraudProofType.TimeoutTooEarly,
            struct: proof
        });
    }

    createInvalidDisputeReason(
        dispute: DisputeStruct,
        latestStateSnapshot: StateSnapshotStruct
    ): Hash {
        const proof: InvalidDisputeReasonStruct = {
            latestStateSnapshot
        };

        return this.storeFraudProof(dispute, {
            type: DisputeFraudProofType.InvalidDisputeReason,
            struct: proof
        });
    }

    createDisputeStateProofHeaderMismatch(dispute: DisputeStruct): Hash {
        const proof: DisputeStateProofHeaderMismatchStruct = { __: false };
        return this.storeFraudProof(dispute, {
            type: DisputeFraudProofType.DisputeStateProofHeaderMismatch,
            struct: proof
        });
    }

    createDisputeInboundHashNotInChain(dispute: DisputeStruct): Hash {
        const proof: { __: boolean } = { __: false };
        return this.storeFraudProof(dispute, {
            type: DisputeFraudProofType.DisputeInboundHashNotInChain,
            struct: proof
        });
    }

    createDisputeInboundAnchorBehindLatestState(
        dispute: DisputeStruct,
        latestStateSnapshot: StateSnapshotStruct
    ): Hash {
        const proof: DisputeInboundAnchorBehindLatestStateStruct = {
            latestStateSnapshot
        };
        return this.storeFraudProof(dispute, {
            type: DisputeFraudProofType.DisputeInboundAnchorBehindLatestState,
            struct: proof
        });
    }

    createDisputeStateProofBelowOnChainAnchor(dispute: DisputeStruct): Hash {
        return this.storeFraudProof(dispute, {
            type: DisputeFraudProofType.DisputeStateProofBelowOnChainAnchor,
            struct: { __: false }
        });
    }

    createTimeoutSupersededByFinalState(
        dispute: DisputeStruct,
        proof: TimeoutSupersededByFinalStateStruct
    ): Hash {
        return this.storeFraudProof(dispute, {
            type: DisputeFraudProofType.TimeoutSupersededByFinalState,
            struct: proof
        });
    }

    createDisputeInvalidOutboundRun(
        dispute: DisputeStruct,
        proof: DisputeInvalidOutboundRunStruct
    ): Hash {
        return this.storeFraudProof(dispute, {
            type: DisputeFraudProofType.DisputeInvalidOutboundRun,
            struct: proof
        });
    }

    createDisputeInvalidFinalizedState(
        dispute: DisputeStruct,
        proof: DisputeInvalidFinalizedStateStruct
    ): Hash {
        return this.storeFraudProof(dispute, {
            type: DisputeFraudProofType.DisputeInvalidFinalizedState,
            struct: proof
        });
    }

    createDisputeInvalidBlockInStateProofApplyFraudProof(
        dispute: DisputeStruct,
        fraudProof: FraudProofStruct,
        blockIndex: number
    ): Hash {
        const proof: DisputeInvalidBlockInStateProofApplyFraudProofStruct = {
            fraudProof,
            blockIndex
        };

        return this.storeFraudProof(dispute, {
            type: DisputeFraudProofType.DisputeInvalidBlockInStateProofApplyFraudProof,
            struct: proof
        });
    }

    createDisputeInvalidBlockStructure(
        dispute: DisputeStruct,
        blockIndex: number
    ): Hash {
        const proof: DisputeInvalidBlockStructureStruct = { blockIndex };
        return this.storeFraudProof(dispute, {
            type: DisputeFraudProofType.DisputeInvalidBlockStructure,
            struct: proof
        });
    }

    createDisputeBlockAuthorNotParticipant(
        dispute: DisputeStruct,
        predecessor: HeldPoint,
        resultingStateSnapshot: StateSnapshot,
        blockIndex: number
    ): Hash {
        const proof: DisputeBlockAuthorNotParticipantStruct = {
            blockIndex,
            previousBlock: predecessor.block.signedBlock,
            previousStateSnapshot: predecessor.snapshot.toStruct(),
            resultingStateSnapshot: resultingStateSnapshot.toStruct()
        };
        return this.storeFraudProof(dispute, {
            type: DisputeFraudProofType.DisputeBlockAuthorNotParticipant,
            struct: proof
        });
    }

    /** The post a timeout proof's deadline runs from; empty when none counts. */
    private previousPostEvidence(
        previousPost: BlockCalldata | undefined
    ): TimeoutTooEarlyStruct {
        return {
            previousBlockOnChainTimestamp: previousPost?.onChainTimestamp ?? 0,
            previousBlockcalldata: previousPost?.signedBlock ?? {
                encodedBlock: "0x",
                signature: "0x"
            }
        };
    }

    private storeFraudProof(
        dispute: DisputeStruct,
        proof: { type: DisputeFraudProofType; struct: DisputeFraudStruct }
    ): Hash {
        const disputeFraudProof: DisputeFraudProofStruct = {
            proofType: toSolidityDisputeFraudProofType(proof.type),
            // every dispute fraud proof slashes the disputer
            slashes: [dispute.input.disputer],
            dispute: dispute,
            encodedProof: Codec.encode(proof.struct, proof.type)
        };

        const disputeHash =
            this.storage.disputeFraudProofs.storeFraudProof(disputeFraudProof);

        this.logger.debug("Stored dispute fraud proof", {
            forkId: dispute.input.forkId,
            type: DisputeFraudProofType[proof.type]
        });

        return disputeHash;
    }
}
