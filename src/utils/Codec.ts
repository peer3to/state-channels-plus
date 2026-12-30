import type { ContractExecutionResult } from "@/evm/contractExecutor";
import type { SyncPayload } from "@/types";
import type { LightClientCallStruct, LightClientQuantityStruct } from "@/types";
import {
    LightClientCallEthersType,
    LightClientQuantityEthersType,
    SyncPayloadEthersType
} from "@/types";
import {
    BlockEthersType,
    BlockCommitmentEthersType,
    DisputeEthersType,
    DisputeConfirmationEthersType,
    JoinChannelEthersType,
    SignedJoinChannelEthersType,
    JoinChannelCountersignDataEthersType,
    JoinChannelConfirmationEthersType,
    OpenChannelEthersType,
    TransactionEthersType,
    StateSnapshotEthersType,
    JoinChannelBlockEthersType,
    ExitChannelEthersType,
    ExitChannelBlockEthersType,
    BlockConfirmationEthersType,
    SnapshotDataEthersType,
    BlockDoubleSignProofEthersType,
    BlockInvalidStateTransitionProofEthersType,
    InvalidTimestampProofEthersType,
    WrongGenesisProofEthersType,
    ForgedInboundMessageBlockProofEthersType,
    ConflictingHistoriesProofEthersType,
    DisputeAuditingDataEthersType,
    DisputeNotLatestStateProofEthersType,
    DisputeInvalidOutputStateProofEthersType,
    DisputeInvalidStateProofProofEthersType,
    DisputeInvalidBalanceInvariantProofEthersType,
    DisputeOnChainSlashesNotSubsetProofEthersType,
    DisputeLastMilestoneNotFinalAndNoAuditingDataProofEthersType,
    DisputeStateProofHeaderMismatchProofEthersType,
    DisputeInboundHashNotInChainProofEthersType,
    DisputeInboundAnchorBehindLatestStateProofEthersType,
    DisputeStateProofBelowOnChainAnchorProofEthersType,
    InvalidDisputeReasonProofEthersType,
    TimeoutSupersededByFinalStateProofEthersType,
    DisputeInvalidFinalizedStateProofEthersType,
    DisputeInvalidOutboundRunProofEthersType,
    TimeoutThresholdProofEthersType,
    TimeoutCalldataPostedProofEthersType,
    TimeoutNotLinkedToLatestStateProofEthersType,
    TimeoutParticipantNotNextProofEthersType,
    TimeoutTooEarlyProofEthersType,
    DisputeInvalidBlockInStateProofApplyFraudProofEthersType,
    DisputeBlockAuthorNotParticipantProofEthersType,
    DisputeInvalidBlockStructureProofEthersType,
    MessageBlockEthersType,
    BalanceEthersType,
    SignedBlockEthersType,
    StateProofEthersType
} from "@/types";
import { DisputeFraudProofType, FraudProofType } from "@/types/sol-enums";
import { Bytes, Timestamp } from "@/types/types";
import { isEthersResult } from "@/utils/ObjectChecks";
import {
    BlockStruct,
    JoinChannelStruct,
    SignedJoinChannelStruct,
    JoinChannelCountersignDataStruct,
    JoinChannelConfirmationStruct,
    OpenChannelStruct,
    TransactionStruct,
    StateSnapshotStruct,
    ExitChannelBlockStruct,
    BlockConfirmationStruct,
    ExitChannelStruct,
    JoinChannelBlockStruct,
    SnapshotDataStruct,
    SignedBlockStruct,
    MessageBlockStruct,
    BalanceStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import {
    DisputeInvalidBalanceInvariantStruct,
    DisputeOnChainSlashesNotSubsetStruct,
    DisputeInvalidBlockInStateProofApplyFraudProofStruct,
    DisputeInvalidOutputStateStruct,
    DisputeInvalidStateProofStruct,
    DisputeNotLatestStateStruct,
    TimeoutCalldataPostedStruct,
    TimeoutNotLinkedToLatestStateStruct,
    TimeoutParticipantNotNextStruct,
    TimeoutThresholdStruct,
    TimeoutTooEarlyStruct,
    DisputeLastMilestoneNotFinalAndNoAuditingDataStruct,
    InvalidDisputeReasonStruct,
    DisputeStateProofHeaderMismatchStruct,
    DisputeInboundHashNotInChainStruct,
    DisputeInvalidBlockStructureStruct,
    DisputeBlockAuthorNotParticipantStruct,
    DisputeInboundAnchorBehindLatestStateStruct,
    DisputeStateProofBelowOnChainAnchorStruct,
    TimeoutSupersededByFinalStateStruct,
    DisputeInvalidFinalizedStateStruct,
    DisputeInvalidOutboundRunStruct
} from "@typechain-types/contracts/V1/types/DisputeFraudProofTypes";
import {
    DisputeStruct,
    DisputeConfirmationStruct,
    DisputeAuditingDataStruct,
    StateProofStruct
} from "@typechain-types/contracts/V1/types/DisputeTypes";
import {
    BlockDoubleSignProofStruct,
    BlockInvalidStateTransitionProofStruct,
    InvalidTimestampProofStruct,
    WrongGenesisProofStruct,
    ForgedInboundMessageBlockProofStruct,
    ConflictingHistoriesProofStruct
} from "@typechain-types/contracts/V1/types/FraudProofTypes";
import { ethers } from "ethers";

export type FraudStruct =
    | BlockDoubleSignProofStruct
    | BlockInvalidStateTransitionProofStruct
    | InvalidTimestampProofStruct
    | WrongGenesisProofStruct
    | ForgedInboundMessageBlockProofStruct
    | ConflictingHistoriesProofStruct;

export type DisputeFraudStruct =
    | DisputeNotLatestStateStruct
    | DisputeInvalidOutputStateStruct
    | DisputeInvalidStateProofStruct
    | DisputeInvalidBalanceInvariantStruct
    | DisputeOnChainSlashesNotSubsetStruct
    | TimeoutThresholdStruct
    | TimeoutCalldataPostedStruct
    | TimeoutNotLinkedToLatestStateStruct
    | TimeoutParticipantNotNextStruct
    | TimeoutTooEarlyStruct
    | DisputeInvalidBlockInStateProofApplyFraudProofStruct
    | DisputeLastMilestoneNotFinalAndNoAuditingDataStruct
    | InvalidDisputeReasonStruct
    | DisputeStateProofHeaderMismatchStruct
    | DisputeInboundHashNotInChainStruct
    | DisputeInvalidBlockStructureStruct
    | DisputeBlockAuthorNotParticipantStruct
    | DisputeInboundAnchorBehindLatestStateStruct
    | DisputeStateProofBelowOnChainAnchorStruct
    | TimeoutSupersededByFinalStateStruct
    | DisputeInvalidOutboundRunStruct
    | DisputeInvalidFinalizedStateStruct;

type StructType =
    | FraudStruct
    | DisputeFraudStruct
    | BlockStruct
    | { signedBlock: SignedBlockStruct; timestamp: Timestamp }
    | BlockConfirmationStruct
    | JoinChannelStruct
    | SignedJoinChannelStruct
    | JoinChannelCountersignDataStruct
    | JoinChannelConfirmationStruct
    | OpenChannelStruct
    | TransactionStruct
    | DisputeStruct
    | DisputeConfirmationStruct
    | StateSnapshotStruct
    | SnapshotDataStruct
    | JoinChannelBlockStruct
    | ExitChannelBlockStruct
    | ExitChannelStruct
    | DisputeAuditingDataStruct
    | MessageBlockStruct
    | BalanceStruct
    | SignedBlockStruct
    | StateProofStruct
    | SyncPayload
    | LightClientCallStruct
    | LightClientQuantityStruct;

// Enum for better autocomplete and type safety
export enum Type {
    Block,
    BlockCommitment,
    JoinChannel,
    SignedJoinChannel,
    JoinChannelCountersignData,
    JoinChannelConfirmation,
    OpenChannel,
    BlockConfirmation,
    Transaction,
    Dispute,
    DisputeConfirmation,
    StateSnapshot,
    SnapshotData,
    JoinChannelBlock,
    ExitChannelBlock,
    ExitChannel,
    DisputeAuditingData,
    MessageBlock,
    Balance,
    SignedBlock,
    StateProof,
    SyncPayload,
    LightClientCall,
    LightClientQuantity
}

/** The bytes of one ABI word. */
const WORD_BYTES = 32;

export class Codec {
    private static readonly abiCoder = ethers.AbiCoder.defaultAbiCoder();

    private static readonly structToEthersType = new Map<
        Type | FraudProofType | DisputeFraudProofType,
        string
    >([
        [Type.Block, BlockEthersType],
        [Type.BlockCommitment, BlockCommitmentEthersType],
        [Type.JoinChannel, JoinChannelEthersType],
        [Type.SignedJoinChannel, SignedJoinChannelEthersType],
        [Type.JoinChannelCountersignData, JoinChannelCountersignDataEthersType],
        [Type.JoinChannelConfirmation, JoinChannelConfirmationEthersType],
        [Type.OpenChannel, OpenChannelEthersType],
        [Type.BlockConfirmation, BlockConfirmationEthersType],
        [Type.Transaction, TransactionEthersType],
        [Type.Dispute, DisputeEthersType],
        [Type.DisputeConfirmation, DisputeConfirmationEthersType],
        [Type.StateSnapshot, StateSnapshotEthersType],
        [Type.SnapshotData, SnapshotDataEthersType],
        [Type.JoinChannelBlock, JoinChannelBlockEthersType],
        [Type.ExitChannelBlock, ExitChannelBlockEthersType],
        [Type.ExitChannel, ExitChannelEthersType],
        [Type.DisputeAuditingData, DisputeAuditingDataEthersType],
        [Type.MessageBlock, MessageBlockEthersType],
        [Type.Balance, BalanceEthersType],
        [Type.SignedBlock, SignedBlockEthersType],
        [Type.StateProof, StateProofEthersType],
        [Type.SyncPayload, SyncPayloadEthersType],
        [Type.LightClientCall, LightClientCallEthersType],
        [Type.LightClientQuantity, LightClientQuantityEthersType],
        // Fraud proofs
        [FraudProofType.BlockDoubleSign, BlockDoubleSignProofEthersType],
        [
            FraudProofType.BlockInvalidStateTransition,
            BlockInvalidStateTransitionProofEthersType
        ],
        [FraudProofType.InvalidTimestamp, InvalidTimestampProofEthersType],
        [FraudProofType.WrongGenesis, WrongGenesisProofEthersType],
        [
            FraudProofType.ForgedInboundMessageBlock,
            ForgedInboundMessageBlockProofEthersType
        ],
        [
            FraudProofType.ConflictingHistories,
            ConflictingHistoriesProofEthersType
        ],
        // Dispute fraud proofs
        [
            DisputeFraudProofType.DisputeNotLatestState,
            DisputeNotLatestStateProofEthersType
        ],
        [
            DisputeFraudProofType.DisputeInvalidOutputState,
            DisputeInvalidOutputStateProofEthersType
        ],
        [
            DisputeFraudProofType.DisputeInvalidStateProof,
            DisputeInvalidStateProofProofEthersType
        ],
        [
            DisputeFraudProofType.DisputeInvalidBalanceInvariant,
            DisputeInvalidBalanceInvariantProofEthersType
        ],
        [
            DisputeFraudProofType.DisputeOnChainSlashesNotSubset,
            DisputeOnChainSlashesNotSubsetProofEthersType
        ],
        [
            DisputeFraudProofType.TimeoutThreshold,
            TimeoutThresholdProofEthersType
        ],
        [
            DisputeFraudProofType.TimeoutCalldataPosted,
            TimeoutCalldataPostedProofEthersType
        ],
        [
            DisputeFraudProofType.TimeoutNotLinkedToLatestState,
            TimeoutNotLinkedToLatestStateProofEthersType
        ],
        [
            DisputeFraudProofType.TimeoutParticipantNotNext,
            TimeoutParticipantNotNextProofEthersType
        ],
        [DisputeFraudProofType.TimeoutTooEarly, TimeoutTooEarlyProofEthersType],
        [
            DisputeFraudProofType.DisputeInvalidBlockInStateProofApplyFraudProof,
            DisputeInvalidBlockInStateProofApplyFraudProofEthersType
        ],
        [
            DisputeFraudProofType.DisputeLastMilestoneNotFinalAndNoAuditingData,
            DisputeLastMilestoneNotFinalAndNoAuditingDataProofEthersType
        ],
        [
            DisputeFraudProofType.InvalidDisputeReason,
            InvalidDisputeReasonProofEthersType
        ],
        [
            DisputeFraudProofType.DisputeStateProofHeaderMismatch,
            DisputeStateProofHeaderMismatchProofEthersType
        ],
        [
            DisputeFraudProofType.DisputeInboundHashNotInChain,
            DisputeInboundHashNotInChainProofEthersType
        ],
        [
            DisputeFraudProofType.DisputeInvalidBlockStructure,
            DisputeInvalidBlockStructureProofEthersType
        ],
        [
            DisputeFraudProofType.DisputeBlockAuthorNotParticipant,
            DisputeBlockAuthorNotParticipantProofEthersType
        ],
        [
            DisputeFraudProofType.DisputeInboundAnchorBehindLatestState,
            DisputeInboundAnchorBehindLatestStateProofEthersType
        ],
        [
            DisputeFraudProofType.DisputeStateProofBelowOnChainAnchor,
            DisputeStateProofBelowOnChainAnchorProofEthersType
        ],
        [
            DisputeFraudProofType.TimeoutSupersededByFinalState,
            TimeoutSupersededByFinalStateProofEthersType
        ],
        [
            DisputeFraudProofType.DisputeInvalidOutboundRun,
            DisputeInvalidOutboundRunProofEthersType
        ],
        [
            DisputeFraudProofType.DisputeInvalidFinalizedState,
            DisputeInvalidFinalizedStateProofEthersType
        ]
    ]);

    private static readonly abiTypesCache = new Map<
        Type | FraudProofType | DisputeFraudProofType,
        readonly [ethers.ParamType]
    >();

    private static readonly evmAbiTypesCache = new Map<
        string,
        readonly [ethers.ParamType]
    >();

    private static getAbiTypes(
        type: Type | FraudProofType | DisputeFraudProofType
    ): readonly [ethers.ParamType] {
        let abiTypes = this.abiTypesCache.get(type);
        if (!abiTypes) {
            const ethersType = this.structToEthersType.get(type);
            if (!ethersType) {
                throw new Error(`No ethers type mapping found for ${type}`);
            }
            abiTypes = [ethers.ParamType.from(ethersType)];
            this.abiTypesCache.set(type, abiTypes);
        }
        return abiTypes;
    }

    private static getEvmAbiTypes(
        ethersType: string
    ): readonly [ethers.ParamType] {
        let abiTypes = this.evmAbiTypesCache.get(ethersType);
        if (!abiTypes) {
            abiTypes = [ethers.ParamType.from(ethersType)];
            this.evmAbiTypesCache.set(ethersType, abiTypes);
        }
        return abiTypes;
    }

    public static encode(
        struct: StructType,
        type: Type | FraudProofType | DisputeFraudProofType
    ): Bytes {
        try {
            return this.abiCoder.encode(this.getAbiTypes(type), [struct]);
        } catch (error) {
            const preview =
                typeof struct === "object"
                    ? JSON.stringify(
                          struct,
                          (_key, value) =>
                              typeof value === "bigint"
                                  ? value.toString()
                                  : value,
                          2
                      )
                    : String(struct);
            const typeName =
                typeof type === "number" && Type[type]
                    ? `Type.${Type[type]}`
                    : String(type);
            throw new Error(
                `Codec.encode failed for ${typeName}: ${(error as Error).message}. value=${preview}`
            );
        }
    }

    // Function overloads for type safety
    public static decode(encoded: Bytes, type: Type.Block): BlockStruct;
    public static decode(
        encoded: Bytes,
        type: Type.BlockCommitment
    ): { signedBlock: SignedBlockStruct; timestamp: Timestamp };
    public static decode(
        encoded: Bytes,
        type: Type.JoinChannel
    ): JoinChannelStruct;
    public static decode(
        encoded: Bytes,
        type: Type.SignedJoinChannel
    ): SignedJoinChannelStruct;
    public static decode(
        encoded: Bytes,
        type: Type.JoinChannelCountersignData
    ): JoinChannelCountersignDataStruct;
    public static decode(
        encoded: Bytes,
        type: Type.JoinChannelConfirmation
    ): JoinChannelConfirmationStruct;
    public static decode(
        encoded: Bytes,
        type: Type.OpenChannel
    ): OpenChannelStruct;
    public static decode(
        encoded: Bytes,
        type: Type.ExitChannel
    ): ExitChannelStruct;
    public static decode(
        encoded: Bytes,
        type: Type.Transaction
    ): TransactionStruct;
    public static decode(encoded: Bytes, type: Type.Dispute): DisputeStruct;
    public static decode(
        encoded: Bytes,
        type: Type.DisputeConfirmation
    ): DisputeConfirmationStruct;
    public static decode(
        encoded: Bytes,
        type: Type.DisputeAuditingData
    ): DisputeAuditingDataStruct;
    public static decode(
        encoded: Bytes,
        type: Type.StateSnapshot
    ): StateSnapshotStruct;
    public static decode(
        encoded: Bytes,
        type: Type.SnapshotData
    ): SnapshotDataStruct;
    public static decode(encoded: Bytes, type: Type.SyncPayload): SyncPayload;
    public static decode(
        encoded: Bytes,
        type: Type.LightClientCall
    ): LightClientCallStruct;
    public static decode(
        encoded: Bytes,
        type: Type.LightClientQuantity
    ): LightClientQuantityStruct;
    public static decode(
        encoded: Bytes,
        type: Type.JoinChannelBlock
    ): JoinChannelBlockStruct;
    public static decode(
        encoded: Bytes,
        type: Type.ExitChannelBlock
    ): ExitChannelBlockStruct;
    public static decode(
        encoded: Bytes,
        type: Type.MessageBlock
    ): MessageBlockStruct;
    public static decode(encoded: Bytes, type: Type.Balance): BalanceStruct;
    public static decode(
        encoded: Bytes,
        type: Type.BlockConfirmation
    ): BlockConfirmationStruct;
    public static decode(
        encoded: Bytes,
        type: Type.SignedBlock
    ): SignedBlockStruct;
    public static decode(
        encoded: Bytes,
        type: Type.StateProof
    ): StateProofStruct;
    public static decode(
        encoded: Bytes,
        type: FraudProofType.BlockDoubleSign
    ): BlockDoubleSignProofStruct;
    public static decode(
        encoded: Bytes,
        type: FraudProofType.BlockInvalidStateTransition
    ): BlockInvalidStateTransitionProofStruct;
    public static decode(
        encoded: Bytes,
        type: FraudProofType.InvalidTimestamp
    ): InvalidTimestampProofStruct;
    public static decode(
        encoded: Bytes,
        type: FraudProofType.WrongGenesis
    ): WrongGenesisProofStruct;
    public static decode(
        encoded: Bytes,
        type: FraudProofType.ForgedInboundMessageBlock
    ): ForgedInboundMessageBlockProofStruct;
    public static decode(
        encoded: Bytes,
        type: FraudProofType.ConflictingHistories
    ): ConflictingHistoriesProofStruct;
    public static decode(
        encoded: Bytes,
        type: DisputeFraudProofType.DisputeNotLatestState
    ): DisputeNotLatestStateStruct;
    public static decode(
        encoded: Bytes,
        type: DisputeFraudProofType.DisputeInvalidOutputState
    ): DisputeInvalidOutputStateStruct;
    public static decode(
        encoded: Bytes,
        type: DisputeFraudProofType.DisputeInvalidStateProof
    ): DisputeInvalidStateProofStruct;
    public static decode(
        encoded: Bytes,
        type: DisputeFraudProofType.DisputeInvalidBalanceInvariant
    ): DisputeInvalidBalanceInvariantStruct;
    public static decode(
        encoded: Bytes,
        type: DisputeFraudProofType.DisputeOnChainSlashesNotSubset
    ): DisputeOnChainSlashesNotSubsetStruct;
    public static decode(
        encoded: Bytes,
        type: DisputeFraudProofType.TimeoutThreshold
    ): TimeoutThresholdStruct;
    public static decode(
        encoded: Bytes,
        type: DisputeFraudProofType.TimeoutCalldataPosted
    ): TimeoutCalldataPostedStruct;
    public static decode(
        encoded: Bytes,
        type: DisputeFraudProofType.TimeoutNotLinkedToLatestState
    ): TimeoutNotLinkedToLatestStateStruct;
    public static decode(
        encoded: Bytes,
        type: DisputeFraudProofType.TimeoutParticipantNotNext
    ): TimeoutParticipantNotNextStruct;
    public static decode(
        encoded: Bytes,
        type: DisputeFraudProofType.TimeoutTooEarly
    ): TimeoutTooEarlyStruct;
    public static decode(
        encoded: Bytes,
        type: DisputeFraudProofType.DisputeInvalidBlockInStateProofApplyFraudProof
    ): DisputeInvalidBlockInStateProofApplyFraudProofStruct;
    public static decode(
        encoded: Bytes,
        type: DisputeFraudProofType.DisputeLastMilestoneNotFinalAndNoAuditingData
    ): DisputeLastMilestoneNotFinalAndNoAuditingDataStruct;
    public static decode(
        encoded: Bytes,
        type: DisputeFraudProofType.InvalidDisputeReason
    ): InvalidDisputeReasonStruct;
    public static decode(
        encoded: Bytes,
        type: DisputeFraudProofType.DisputeStateProofHeaderMismatch
    ): DisputeStateProofHeaderMismatchStruct;
    public static decode(
        encoded: Bytes,
        type: DisputeFraudProofType.DisputeInboundHashNotInChain
    ): DisputeInboundHashNotInChainStruct;
    public static decode(
        encoded: Bytes,
        type: DisputeFraudProofType.DisputeInvalidBlockStructure
    ): DisputeInvalidBlockStructureStruct;
    public static decode(
        encoded: Bytes,
        type: DisputeFraudProofType.DisputeBlockAuthorNotParticipant
    ): DisputeBlockAuthorNotParticipantStruct;
    public static decode(
        encoded: Bytes,
        type: DisputeFraudProofType.DisputeInboundAnchorBehindLatestState
    ): DisputeInboundAnchorBehindLatestStateStruct;
    public static decode(
        encoded: Bytes,
        type: DisputeFraudProofType.DisputeStateProofBelowOnChainAnchor
    ): DisputeStateProofBelowOnChainAnchorStruct;
    public static decode(
        encoded: Bytes,
        type: DisputeFraudProofType.TimeoutSupersededByFinalState
    ): TimeoutSupersededByFinalStateStruct;
    public static decode(
        encoded: Bytes,
        type: DisputeFraudProofType.DisputeInvalidOutboundRun
    ): DisputeInvalidOutboundRunStruct;
    public static decode(
        encoded: Bytes,
        type: DisputeFraudProofType.DisputeInvalidFinalizedState
    ): DisputeInvalidFinalizedStateStruct;

    public static decode<T extends StructType>(
        encoded: Bytes,
        type: Type | FraudProofType | DisputeFraudProofType
    ): T {
        const abiTypes = this.getAbiTypes(type);
        this.requireCanonicalLayout(abiTypes, encoded);
        const decoded = this.abiCoder.decode(abiTypes, encoded);
        const reencoded = ethers
            .hexlify(this.abiCoder.encode(abiTypes, decoded))
            .toLowerCase();
        const normalizedInput = ethers.hexlify(encoded).toLowerCase();
        if (reencoded !== normalizedInput)
            throw new Error("Non-canonical encoding");
        return this.ethersResultToObjectRecursive(decoded[0]) as T;
    }

    public static ethersResultToObjectRecursive(result: ethers.Result) {
        let obj: Record<string, any> = {};
        try {
            obj = result.toObject();
            let cnt = 0;
            for (const key in obj) {
                if (key == "_") obj = result.toArray();
                cnt++;
            }
            if (cnt == 0) obj = result.toArray();
        } catch {
            obj = result.toArray();
        }
        for (const key in obj) {
            if (isEthersResult(obj[key])) {
                obj[key] = this.ethersResultToObjectRecursive(obj[key]);
            }
        }
        return obj;
    }

    public static decodeEvmResult<T>(
        execResult: ContractExecutionResult,
        ethersType: string,
        options: {
            useObjectConversion: boolean;
        } = {
            useObjectConversion: false
        }
    ): T {
        const decoded = this.abiCoder.decode(
            this.getEvmAbiTypes(ethersType),
            execResult.returnValue
        );

        const value = decoded[0];
        const shouldConvert =
            options.useObjectConversion || isEthersResult(value);

        if (shouldConvert) {
            return Codec.ethersResultToObjectRecursive(value) as T;
        }

        return value as T;
    }

    public static convertEthersResultToObject<T>(result: ethers.Result): T {
        return this.ethersResultToObjectRecursive(result) as T;
    }

    /**
     * Throws unless the parts of `encoded` follow each other without a gap up
     * to its end, each named once, and every list holds the entries it claims,
     * as in a canonical encoding. It reads each word at most once, before ethers does: ethers
     * follows any offset and creates an object for each entry a list claims,
     * so a small input could cost it millions of objects.
     */
    private static requireCanonicalLayout(
        abiTypes: readonly ethers.ParamType[],
        encoded: Bytes
    ): void {
        const bytes = ethers.getBytes(encoded);
        if (this.endOfParts(abiTypes, bytes, 0) !== bytes.length)
            this.throwNonCanonicalLayout();
    }

    /** Where the values of `types`, encoded together from `start`, end. */
    private static endOfParts(
        types: readonly ethers.ParamType[],
        bytes: Uint8Array,
        start: number
    ): number {
        let head = start;
        let end = start + this.headBytes(types);
        if (end > bytes.length) this.throwNonCanonicalLayout();
        for (const type of types) {
            if (this.isDynamic(type)) {
                if (start + this.readNumber(bytes, head) !== end)
                    this.throwNonCanonicalLayout();
                end = this.endOfDynamicValue(type, bytes, end);
            }
            head += this.headBytes([type]);
        }
        return end;
    }

    private static endOfDynamicValue(
        type: ethers.ParamType,
        bytes: Uint8Array,
        start: number
    ): number {
        if (type.isTuple())
            return this.endOfParts(type.components, bytes, start);
        const count = this.readNumber(bytes, start);
        const contentStart = start + WORD_BYTES;
        if (!type.isArray()) {
            const end =
                contentStart + Math.ceil(count / WORD_BYTES) * WORD_BYTES;
            if (end > bytes.length) this.throwNonCanonicalLayout();
            return end;
        }
        // checked before anything is created per claimed entry
        const headBytes = count * this.headBytes([type.arrayChildren]);
        if (contentStart + headBytes > bytes.length)
            this.throwNonCanonicalLayout();
        return this.endOfParts(
            new Array<ethers.ParamType>(count).fill(type.arrayChildren),
            bytes,
            contentStart
        );
    }

    /** The bytes `types` take before the first dynamic value: a dynamic one takes its offset. */
    private static headBytes(types: readonly ethers.ParamType[]): number {
        return types.reduce(
            (total, type) =>
                total +
                (type.isTuple() && !this.isDynamic(type)
                    ? this.headBytes(type.components)
                    : WORD_BYTES),
            0
        );
    }

    /** The registered types hold no fixed-size array and no `string`. */
    private static isDynamic(type: ethers.ParamType): boolean {
        if (type.isTuple())
            return type.components.some((part) => this.isDynamic(part));
        return type.isArray() || type.type === "bytes";
    }

    private static readNumber(bytes: Uint8Array, start: number): number {
        return Number(
            ethers.toBigInt(bytes.subarray(start, start + WORD_BYTES))
        );
    }

    private static throwNonCanonicalLayout(): never {
        throw new Error("Non-canonical encoding: unexpected layout");
    }
}
