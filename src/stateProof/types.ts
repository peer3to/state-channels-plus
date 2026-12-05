import type { Block, StateSnapshot } from "@/models";
import type { StoredProof, StoredProofHop } from "@/types/disputes";
import type { DisputeFraudProofType } from "@/types/sol-enums";
import type {
    Address,
    BlockHeight,
    Bytes,
    ForkId,
    Hash,
    Signature,
    Timestamp
} from "@/types/types";
import type { ProofWalkInputStruct } from "@typechain-types/contracts/V1/StateChannelManagerInterface";
import type {
    MessageBlockStruct,
    SnapshotDataStruct,
    StateSnapshotStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import type { ConflictingFinalHistoriesProofStruct } from "@typechain-types/contracts/V1/types/FraudProofTypes";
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

/** Runs `run` while the state mutex is held: no block executes meanwhile. */
export type WithStateMutex = <T>(
    run: () => Promise<T>,
    taskName: string
) => Promise<T>;

/**
 * The history of a fork as its stored proof held it in one step: later
 * writes and prunes leave it as it is. The stored proof keeps the states at
 * its final point and head only; a state after an open tail block is
 * replayed from the final point.
 */
export type HeldHistory = {
    /** the final point when a hop proves it (`getLocalFinalizedSnapshot`) */
    localFinalized?: StateSnapshot;
    finalPoint: StatePoint;
    /** the executed blocks above the final point, in order */
    openTail: Block[];
    head: StatePoint;
};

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
    /**
     * this node's history of the fork when the tier walks began: an audit
     * reads the state at the walk's final point from it, so a prune
     * meanwhile cannot take that state
     */
    heldHistory?: HeldHistory;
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

/** A proof received in sync: the walk inputs, its fork genesis and the served state at its final point. */
export type ReceivedProof = {
    stateProof: StateProofStruct;
    evidence: StateProofEvidence;
    /** the fork genesis the sync checked (2.6) */
    genesis: StateSnapshot;
    encodedFinalizedState: Bytes;
};

/** The state a sync installs and where its last-run replay starts. */
export type ReplayBase = StatePoint & {
    /** the blocks from the base's to the final point, replayed before the install */
    blocks: Block[];
};

/** What an installable verdict installs: the walk, the replay base and the tail above the final point. */
export type ReceivedInstall = {
    walk: ProofTierWalk;
    base: ReplayBase;
    /** the received blocks above the final point, for the block pipeline */
    replay: Block[];
    /** the latest block the proof reaches; -1 for the fork genesis */
    provenHeight: BlockHeight;
};

/** Why a received proof and this node's record conflict. */
export enum ConflictBasis {
    /** a block of the received proof and a held block differ at one height */
    SameHeight = "sameHeight",
    /** a final-history kill holds and no held block differs: an inbound regression */
    InboundRegression = "inboundRegression"
}

/** Which history loses a conflict. */
export enum ConflictLoser {
    Received = "received",
    Own = "own",
    Both = "both"
}

/** A received block and the different block this node holds at its height. */
export type BlockPair = { held: Block; received: Block };

/** A block pair with every signer of both blocks but this node (`findDoubleSigners`). */
export type DoubleSignedPair = BlockPair & { doubleSigners: Set<Address> };

/** Smaller hops for a stored proof whose points stay the same. */
export type StoredProofCompaction = {
    /** the record the smaller hops replace the hops of */
    record: StoredProof;
    hops: StoredProofHop[];
};

/** The verdict of a received proof against this node's record (`classify`). */
export type ProofVerdict =
    | { kind: "invalid"; reason: string }
    | ({ kind: "extended" } & ReceivedInstall)
    | ({ kind: "compacted" } & StoredProofCompaction & ReceivedInstall)
    | ({ kind: "known"; isBelowFinalPoint: false } & ReceivedInstall)
    | {
          kind: "known";
          isBelowFinalPoint: true;
          walk: ProofTierWalk;
          /** the smaller hops the proof gives this node's record, merged below its final point */
          compaction?: StoredProofCompaction;
      }
    | { kind: "undecided"; walk: ProofTierWalk }
    | ({ kind: "lostOwnBlock"; height: BlockHeight } & ReceivedInstall)
    | {
          kind: "conflict";
          basis: ConflictBasis;
          /** undefined when no final-history kill holds in either direction */
          loser?: ConflictLoser;
          /** the slash sets of the final-history kills that hold against the received proof */
          doubleSigners: Address[];
          /**
           * the fraud proof the chain accepts that the received history and
           * this node's final history conflict (`proveConflictingFinalHistories`);
           * undefined when no kill holds against the received proof, when a
           * block pair proves every supporter, or when none can be sent
           */
          finalHistoriesProof?: ConflictingFinalHistoriesProofStruct;
          blockPairs: DoubleSignedPair[];
          /** the conflict was found on a proof that passes from this node's final point */
          isFromFinalPoint: boolean;
          /** the received proof ends below this node's final point */
          isBelowFinalPoint: boolean;
          walk: ProofTierWalk;
          ownPoint: StateSnapshot;
          receivedPoint: StateSnapshot;
      };

/** A verdict `unsafeMergeReceived` writes: the received proof installs from its replay base. */
export type InstallableVerdict = Extract<ProofVerdict, { base: ReplayBase }>;

/**
 * A stored proof staged for an install (`stageMergeReceived`): `isStale` is
 * true when the stored proof changed since in a way the install must not
 * overwrite; `write` stores it with the state at its final point.
 */
export type StagedProofWrite = {
    isStale: () => boolean;
    write: (encodedFinalizedState: Bytes) => void;
};

/** The result of `unsafeMergeReceived`. */
export enum MergeResult {
    /** the record and the state are written, or the node already holds that point */
    Merged = "merged",
    /** the record changed since the verdict, or cannot be written now: ask again */
    Stale = "stale",
    /** an executed block conflicts, or the install failed: nothing written */
    Aborted = "aborted"
}

/** The verdict of a re-root to a new anchor (`reRootStoredProof`). */
export enum ReRootVerdict {
    ReRooted = "rerooted",
    Known = "known",
    /** the anchor is above this node's head: it is behind the chain */
    Behind = "behind",
    /** the record changed meanwhile: the next chain event re-roots again */
    Undecided = "undecided",
    /** the anchor is not on this node's history */
    Conflict = "conflict"
}

/** An executed block with the point after it, for the commit's synchronous step. */
export type ExecutedBlockInput = {
    kind: "block";
    block: Block;
    after: StatePoint;
};

/** Admitted signatures of the held block of `forkId` with `blockHash`. */
export type SignaturesInput = {
    kind: "signatures";
    forkId: ForkId;
    blockHash: Hash;
    signatures: Iterable<Signature>;
};

/** When the tail block of `forkId` with `blockHash` was posted on chain. */
export type PostedBlockInput = {
    kind: "posted";
    forkId: ForkId;
    blockHash: Hash;
    timestamp: Timestamp;
};

/** An installed fork genesis with its state. */
export type GenesisInput = { kind: "genesis"; genesis: StatePoint };

/** A new chain anchor of its fork. */
export type AnchorInput = { kind: "anchor"; anchor: StateSnapshot };

/**
 * A received proof. `apply` gives its verdict against this node's record
 * (`classify`). An installable verdict is handed to `prepareInstall`: the
 * caller's own checks of it, which return the chain data of its sync,
 * written in the install's synchronous step, or undefined to install
 * nothing.
 */
export type ReceivedProofInput = {
    kind: "proof";
    received: ReceivedProof;
    prepareInstall: (
        verdict: InstallableVerdict
    ) => Promise<((replayed: ReplayedPoint[]) => void) | undefined>;
};

/**
 * What `apply` of a received proof gives: its verdict, and the result of
 * its install when one ran.
 */
export type ReceivedProofResult = {
    verdict: ProofVerdict;
    /** undefined: the verdict installs nothing, or `prepareInstall` declined it */
    merged?: MergeResult;
};

/** The compaction of a `known` verdict below the final point (`apply` of a received proof). */
export type CompactionInput = {
    kind: "compaction";
    forkId: ForkId;
    compaction: StoredProofCompaction;
};

/** What `StateProofModule.apply` writes. */
export type ProofInput =
    | ExecutedBlockInput
    | SignaturesInput
    | PostedBlockInput
    | GenesisInput
    | AnchorInput
    | ReceivedProofInput
    | CompactionInput;

/** A final-history kill the chain accepts against a proof judged as a dispute's state proof. */
export type FinalHistoryKill = {
    /** the addresses it slashes: they signed both conflicting histories */
    slashes: Address[];
    killType:
        | DisputeFraudProofType.DisputeConflictsWithFinalState
        | DisputeFraudProofType.DisputeFinalPointRegression;
    /** the kill's proof, `Codec`-encoded as `killType` */
    encodedKill: Bytes;
};

/** What the module reads from the services built after it. */
export type ReceivedProofPorts = {
    /** the final-history kills `history` gives against `stateProof` (the chain's gate) */
    findFinalHistoryKills: (
        forkId: ForkId,
        stateProof: StateProofStruct,
        evidence: StateProofEvidence,
        history: FinalHistory
    ) => Promise<FinalHistoryKill[]>;
    /**
     * the conflicting-final-histories fraud proof of `stateProof` with one of
     * `kills` that the chain accepts and that fits one transaction
     */
    proveConflictingFinalHistories: (
        forkId: ForkId,
        stateProof: StateProofStruct,
        evidence: StateProofEvidence,
        kills: FinalHistoryKill[]
    ) => Promise<ConflictingFinalHistoriesProofStruct | undefined>;
    getSignerAddress: () => Address;
    /** told after an advance of the stored proof of `forkId` is written; the size trigger reads it */
    onStoredProofAdvanced: (forkId: ForkId) => void;
    /** installs the state as the latest; `persist` runs in its synchronous step */
    installLatestState: (
        snapshot: StateSnapshot,
        encodedState: Bytes,
        persist: () => boolean
    ) => Promise<boolean>;
};
