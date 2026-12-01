import type { Block, StateSnapshot } from "@/models";
import type { BlockHeight, Bytes } from "@/types/types";
import type { ProofWalkInputStruct } from "@typechain-types/contracts/V1/StateChannelManagerInterface";
import type {
    MessageBlockStruct,
    SnapshotDataStruct,
    StateSnapshotStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import type { StateProofStruct } from "@typechain-types/contracts/V1/types/ProofTypes";

/** A snapshot with the state machine state it commits to. */
export type StatePoint = { snapshot: StateSnapshot; encodedState: Bytes };

/** A replayed block's point, and the outbound message block it wrote. */
export type ReplayedPoint = StatePoint & {
    outboundMessageBlock?: MessageBlockStruct;
};

/**
 * Executes linked `blocks` from the point `base` below them and returns the
 * point after each one; undefined when one does not execute to the snapshot
 * it commits to. The state machine ends as it was. The caller holds the mutex.
 */
export type UnsafeReplay = (
    base: StatePoint,
    blocks: Block[]
) => Promise<ReplayedPoint[] | undefined>;

/** Where a proof of a fork starts: its same-fork non-genesis anchor, else its genesis. */
export type ProofStart = {
    canUseOnChainSnapshot: boolean;
    snapshot: StateSnapshot;
};

/** The walk inputs besides the proof itself. */
export type StateProofEvidence = {
    genesisStateSnapshotData: SnapshotDataStruct;
    milestoneSnapshots: StateSnapshotStruct[];
};

/** A locally built proof with the evidence its walk reads and the final point it proves. */
export type BuiltStateProof = {
    /** the latest block the proof reaches; -1 for the fork genesis */
    blockHeight: BlockHeight;
    stateProof: StateProofStruct;
    /** the construction anchor: the local diamond's same-fork anchor, else the fork genesis */
    startSnapshot: StateSnapshot;
    evidence: StateProofEvidence;
    /** the walk's final point: the anchor or the last threshold-proven snapshot */
    finalizedSnapshot: StateSnapshot;
    /** the state at `finalizedSnapshot` when it is the stored proof's final point */
    encodedFinalizedState?: Bytes;
};

/** The trusted starts a proof is verified from, in order. */
export enum ProofTier {
    /** the latest locally finalized state in storage */
    LocalFinalized = "localFinalized",
    /** the local diamond's mirrored anchor */
    LocalDiamond = "localDiamond",
    /** the chain's anchor */
    Chain = "chain"
}

/** One tier's walk of a proof. */
export type ProofTierWalk = {
    tier: ProofTier;
    /** the latest locally finalized state this verification used, if any */
    localFinalized?: StateSnapshot;
    /** the trusted start the tier walked from; undefined for the fork genesis */
    start?: StateSnapshot;
    valid: boolean;
    /** a supplied milestone snapshot is not the one its block commits to */
    snapshotMismatch: boolean;
    /** the walk's final point: the start or the last threshold-proven snapshot */
    finalizedSnapshot: StateSnapshot;
    /** the last milestone's unfinalized tail starts here; its length means no tail */
    replayBlockIndex: number;
    /** when not valid: the milestone whose walk step failed */
    failedMilestoneIndex: number;
    /** when not valid and that step failed on a per-block rule: the block of that milestone */
    failedBlockIndex?: number;
};

/**
 * The final history a final-history kill takes its F from, in hop order:
 * the points a conflict compares the dispute's blocks with, the points a
 * regression measures (the last one is the latest), and the proof of
 * exactly one of those points as a walk input (undefined when none).
 */
export type FinalHistory = {
    conflictPoints: StateSnapshot[];
    regressionPoints: StateSnapshot[];
    proveAt: (
        finalHeight: BlockHeight
    ) => Promise<ProofWalkInputStruct | undefined>;
};
