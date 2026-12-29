import {
    BlockConfirmationEthersType,
    SignedBlockEthersType,
    SnapshotDataEthersType,
    TimeoutEthersType,
    StateSnapshotEthersType,
    DisputeAuditingDataEthersType,
    MessageBlockEthersType
} from "./ethers";
import { Bytes, ForkId } from "./types";

import {
    MessageBlockStruct,
    StateSnapshotStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import {
    DisputeAuditingDataStruct,
    DisputeStruct,
    ReduceOutputStruct
} from "@typechain-types/contracts/V1/types/DisputeTypes";
import { FraudProofStruct } from "@typechain-types/contracts/V1/types/ProofTypes";

export const MilestoneProofEthersType = `tuple(
    ${BlockConfirmationEthersType}[] blockConfirmations
)`;

export const StateProofEthersType = `tuple(
    ${MilestoneProofEthersType}[] milestones
)`;

export const FraudProofEthersType = `tuple(
    uint8 proofType,
    address[] slashes,
    bytes encodedProof
)`;

export const DisputeInputEthersType = `tuple(
    bytes32 channelId,
    bytes32 forkId,
    bytes32 latestStateSnapshotHash,
    bytes32 latestInboundMessageBlockHash,
    uint256 lastInboundMessageBlockHeight,
    ${StateProofEthersType} stateProof,
    address[] onChainSlashes,
    bytes32 disputeAuditingDataHash,
    address disputer,
    ${TimeoutEthersType} timeout,
    address[] selfRemovals,
    bool requireExistingDisputeWindow
)`;

export const DisputeEthersType = `tuple(
    ${DisputeInputEthersType} input,
    bool postedAuditingData,
    bytes32 outputSnapshotDataHash
)`;

export const SignedDisputeEthersType = `tuple(
    bytes encodedDispute,
    bytes signature
)`;

export const DisputeConfirmationEthersType = `tuple(
        ${SignedDisputeEthersType} signedDispute,
        bytes[] signatures
)`;

/** A member's unsigned dispute with all the others need to audit it. */
export type DisputeView = {
    dispute: DisputeStruct;
    auditingData: DisputeAuditingDataStruct;
    fraudProofs: FraudProofStruct[];
    /** the chain block the author built it at */
    chainBlock: number | bigint;
};

export const DisputeViewEthersType = `tuple(
    ${DisputeEthersType} dispute,
    ${DisputeAuditingDataEthersType} auditingData,
    ${FraudProofEthersType}[] fraudProofs,
    uint256 chainBlock
)`;

// ---- Spectate sync payload types ----
// These are ABI tuple definitions used for encoding/decoding spectate sync payloads
// over RPC without relying on JSON serialization (which breaks on bigint).

export const DisputeWindowReductionEthersType = `tuple(
    ${DisputeConfirmationEthersType}[] disputeConfirmations,
    ${StateSnapshotEthersType} latestStateSnapshot,
    bytes latestEncodedStateMachineState,
    ${MessageBlockEthersType}[] inboundMessageBlocksAppliedInReduce
)`;

export const DisputeWindowVerificationEthersType = `tuple(
    bytes32 forkId,
    bytes32 reducedForkId,
    ${DisputeWindowReductionEthersType}[] reduction
)`;

export const SyncPayloadEthersType = `tuple(
    ${DisputeWindowVerificationEthersType}[] disputeWindows,
    ${StateSnapshotEthersType} latestForkGenesisSnapshot,
    ${StateProofEthersType} stateProof,
    ${StateSnapshotEthersType}[] milestoneSnapshots,
    bytes latestFinalizedEncodedState,
    ${MessageBlockEthersType}[] outboundMessageBlocksUpToLatestGenesis,
    ${MessageBlockEthersType}[] outboundMessageBlocksOfTheLatestFork,
    uint256 chainBlock
)`;

export const BlockDoubleSignProofEthersType = `tuple(
    ${SignedBlockEthersType} block1,
    ${SignedBlockEthersType} block2
    )`;

export const BlockInvalidStateTransitionProofEthersType = `tuple(
            ${SignedBlockEthersType} invalidBlock,
            ${SignedBlockEthersType} previousBlock,
            ${StateSnapshotEthersType} previousBlockStateSnapshot,
            bytes previousStateStateMachineState
            )`;

export const InvalidTimestampProofEthersType = `tuple(
            ${SignedBlockEthersType} invalidBlock,
            ${SignedBlockEthersType} previousBlock,
            bytes participantSignatureOnPreviousBlock,
            uint256 previousBlockOnChainTimestamp
            )`;

export const WrongGenesisProofEthersType = `tuple(
    ${SignedBlockEthersType} invalidBlock,
    ${StateSnapshotEthersType} genesisSnapshot
    )`;

export const ForgedInboundMessageBlockProofEthersType = `tuple(
    ${SignedBlockEthersType} invalidBlock,
    ${MessageBlockEthersType} forgedInboundMessageBlock
)`;

export const ConflictingHistoriesProofEthersType = `tuple(
    ${BlockConfirmationEthersType}[] historyA,
    ${BlockConfirmationEthersType}[] historyB
)`;

export const IncorrectDataProofEthersType = `tuple(
    ${SignedBlockEthersType} block1,
    ${SignedBlockEthersType} block2,
    string encodedState
    )`;

export const NewerStateProofEthersType = `tuple(
    string encodedBlock,
    string confirmationSignature
    )`;

export const BlockTooFarInFutureProofEthersType = `tuple(
    ${SignedBlockEthersType} block1
    )`;

export type ReduceData = {
    forkId: ForkId;
    reducedOutput: ReduceOutputStruct;
    latestStateSnapshot: StateSnapshotStruct;
    encodedStateMachineState: Bytes;
    inboundMessageBlocks: MessageBlockStruct[];
};

// DisputeFraudProofs etheres types

export const DisputeNotLatestStateProofEthersType = SignedBlockEthersType;

export const DisputeInvalidOutputStateProofEthersType = `tuple(
    ${StateSnapshotEthersType} latestStateSnapshot,
    bytes latestStateMachineState,
    ${MessageBlockEthersType}[] inboundMessageBlocks
)`;

export const DisputeInvalidStateProofProofEthersType = `tuple(
    uint256 milestoneIndex,
    bool hasBlockIndex,
    uint256 blockIndex,
    ${DisputeAuditingDataEthersType} auditingData,
    ${StateSnapshotEthersType} previousStateSnapshot,
    ${StateSnapshotEthersType} resultingStateSnapshot
)`;

export const DisputeInvalidBalanceInvariantProofEthersType = `tuple(
    ${StateSnapshotEthersType} latestStateSnapshot,
    bytes latestStateMachineState,
    ${MessageBlockEthersType}[] laterOutboundMessageBlocks
)`;

export const DisputeOnChainSlashesNotSubsetProofEthersType = `tuple(
    bool __
)`;

export const TimeoutThresholdProofEthersType = `tuple(
    ${BlockConfirmationEthersType} thresholdBlock,
    ${StateSnapshotEthersType} latestStateSnapshot,
    ${StateSnapshotEthersType} thresholdStateSnapshot
)`;

export const TimeoutCalldataPostedProofEthersType = `tuple(
    ${StateSnapshotEthersType} latestStateSnapshot,
    bytes latestStateStateMachineState,
    ${SignedBlockEthersType} postedBlock,
    uint256 onChainTimestamp,
    uint256 previousBlockOnChainTimestamp,
    ${SignedBlockEthersType} previousBlockcalldata
)`;

export const TimeoutNotLinkedToLatestStateProofEthersType = `tuple(
    bool __
)`;

export const DisputeLastMilestoneNotFinalAndNoAuditingDataProofEthersType = `tuple(
    bool __
)`;

export const DisputeStateProofHeaderMismatchProofEthersType = `tuple(
    bool __
)`;

export const DisputeInboundHashNotInChainProofEthersType = `tuple(
    bool __
)`;

export const DisputeInboundAnchorBehindLatestStateProofEthersType = `tuple(
    ${StateSnapshotEthersType} latestStateSnapshot
)`;

export const InvalidDisputeReasonProofEthersType = `tuple(
    ${StateSnapshotEthersType} latestStateSnapshot
)`;

export const TimeoutParticipantNotNextProofEthersType = `tuple(
    ${StateSnapshotEthersType} latestStateSnapshot,
    bytes latestStateStateMachineState
)`;

export const TimeoutTooEarlyProofEthersType = `tuple(
    uint256 previousBlockOnChainTimestamp,
    ${SignedBlockEthersType} previousBlockcalldata
)`;

export const DisputeInvalidBlockInStateProofApplyFraudProofEthersType = `tuple(
    ${FraudProofEthersType} fraudProof,
    uint256 blockIndex
)`;

export const DisputeBlockAuthorNotParticipantProofEthersType = `tuple(
    uint256 blockIndex,
    ${SignedBlockEthersType} previousBlock,
    ${StateSnapshotEthersType} previousStateSnapshot,
    ${StateSnapshotEthersType} resultingStateSnapshot
)`;

export const DisputeInvalidBlockStructureProofEthersType = `tuple(
    uint256 blockIndex
)`;

export const DisputeStateProofBelowOnChainAnchorProofEthersType = `tuple(
    bool __
)`;

export const ProofWalkInputEthersType = `tuple(
    bytes32 channelId,
    bytes32 forkId,
    ${StateProofEthersType} stateProof,
    ${SnapshotDataEthersType} genesisStateSnapshotData,
    ${StateSnapshotEthersType}[] milestoneSnapshots
)`;

export const TimeoutSupersededByFinalStateProofEthersType = `tuple(
    ${ProofWalkInputEthersType} finalProof
)`;

export const DisputeInvalidOutboundRunProofEthersType = `tuple(
    ${DisputeAuditingDataEthersType} auditingData
)`;

export const DisputeInvalidFinalizedStateProofEthersType = `tuple(
    ${DisputeAuditingDataEthersType} auditingData
)`;

/**
 * The chain's kill period of a dispute window (`isKillPeriodExpired`), read
 * at `latest`. The chain answers `isExpired = false` for a missing window.
 */
export type KillPeriod = {
    windowExists: boolean;
    isExpired: boolean;
    killPeriodEnd: bigint;
};

/** Whether no kill can land in `killPeriod`: it is over or the window is gone. */
export function isKillPeriodOver(killPeriod: KillPeriod): boolean {
    return killPeriod.isExpired || !killPeriod.windowExists;
}
