/* The public types of the state proof module. */
import type { StateProofModule } from "./StateProofModule";
import { Block, StateSnapshot } from "@/models";
import { Address, BlockHeight, Bytes, ForkId } from "@/types/types";
import type {
    SnapshotDataStruct,
    StateSnapshotStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import type { StateProofStruct } from "@typechain-types/contracts/V1/types/ProofTypes";

/** The diff of the participant set across one block: who a transition removed and added. */
export type ParticipantChanges = {
    left: Set<Address>;
    joined: Set<Address>;
};

/** The walk inputs besides the proof itself. */
export type StateProofEvidence = {
    genesisStateSnapshotData: SnapshotDataStruct;
    milestoneSnapshots: StateSnapshotStruct[];
};

/** A fork's proof with the evidence its walk reads and the final point it proves. */
export type BuiltStateProof = {
    /** the latest block the proof reaches; 0 at the fork genesis (block zero) */
    blockHeight: BlockHeight;
    stateProof: StateProofStruct;
    evidence: StateProofEvidence;
    /** the latest final point: the last milestone, else the start */
    finalizedSnapshot: StateSnapshot;
};

/** What became of a newer on-chain anchor of the active fork. */
export enum ReRootOutcome {
    Adopted = "adopted",
    /** a fork not held, a genesis, the current start, or an anchor below it */
    Ignored = "ignored",
    /** the anchor is above the local tip: the supplied history cannot follow it */
    Ahead = "ahead",
    /** the anchor conflicts with the retained history: another snapshot at the start's height, a block at its height, or the finality it proves */
    Conflict = "conflict"
}

/**
 * The side actions the canonical proof requests: its growth's (neither
 * blocks normal processing) and the report of each finality advance.
 */
export type ProofGrowthTriggers = {
    /**
     * the whole proof reached the byte threshold with a final point above
     * the start: the post advances the anchor. undefined when the node
     * cannot post now
     */
    postSnapshot(forkId: ForkId): Promise<void> | undefined;
    /**
     * finality lags: the last milestone is full at the chain's block bound,
     * or the whole proof reached the byte threshold with no final point a
     * post could advance the anchor to
     */
    forceExit(forkId: ForkId): void;
    /**
     * a change of the fork's held proof (a signature merge, an appended
     * block, a reinstall) moved its final point up: notified once per
     * change, whatever points it passed
     */
    finalityAdvanced(forkId: ForkId): void;
};

/** The limits a proof grows and is received within. */
export type ProofGrowthLimits = {
    /** encoded bytes of the whole proof at which this node posts the final snapshot, or disputes */
    snapshotPostProofBytes: number;
    /** encoded bytes of a received whole proof above which a sync refuses it */
    syncProofBytes: number;
    /** the chain's bound on a milestone's blocks, its first block included */
    maxMilestoneBlocks: number;
    /** encoded bytes above which a block, or a sync answer's start snapshot, is refused */
    maxBlockBytes: number;
};

/** Why a received proof is refused before any verification, as a description. */
export type AdmissionViolation = string;

/** A proof walk's result: where it started, the final point it proves and where the unfinalized tail starts. */
export type ProofWalk = {
    /** the trusted start: the chain's anchor, else the fork genesis */
    start: StateSnapshot;
    /** the start or the last threshold-proven snapshot */
    finalizedSnapshot: StateSnapshot;
    /** the last milestone's unfinalized tail starts here */
    replayBlockIndex: number;
};

/**
 * Where a verified sync starts a fork's proof: at the walk's final point,
 * the verified proof itself; else an earlier served point of its last run,
 * linked to the final point, from which the replay rebuilds the rest.
 */
export type SyncedStart =
    | {
          stateProof: StateProofStruct;
          milestoneSnapshots: StateSnapshotStruct[];
          /** the chain tier's walk, whose consumed inbound run from its start is stored */
          walk: ProofWalk;
      }
    | { point: StateSnapshot; block: Block };

/** What a fork's proof starts from: its genesis, a verified sync, or a detached proof. */
export type ForkInstall = {
    genesis: StateSnapshot;
    /** the full state of the installed point: the tip of a detached proof */
    finalState: Bytes;
    /**
     * the verified sync the proof starts from, or a detached proof a sync
     * verified and dry-ran, installed whole (`StateProofModule.toInstall`);
     * none: the fork genesis
     */
    synced?: SyncedStart | { detached: StateProofModule };
};

/** What `StateProofModule.merge` did with a detached proof. */
export enum MergeOutcome {
    /** the held fork took the detached signatures; its tip did not move */
    Merged = "merged",
    /** the held fork is frozen: it took nothing */
    Frozen = "frozen",
    /**
     * the detached tip is above the held one, or the fork is not held:
     * nothing changed; the caller installs `detached.toInstall(forkId)`
     * through the state lifecycle, which moves the VM, fork and status
     */
    Install = "install",
    /** a retained block differs from the detached block at its height: nothing is taken */
    Conflict = "conflict"
}

/**
 * A merge's outcome; a conflict carries the incoming runs that differ from
 * the retained one and the retained history they are judged against.
 */
export type MergeResult =
    | {
          outcome:
              | MergeOutcome.Merged
              | MergeOutcome.Frozen
              | MergeOutcome.Install;
      }
    | {
          outcome: MergeOutcome.Conflict;
          /** each incoming run from a differing height, linked upward, ascending */
          conflictingRuns: Block[][];
          /** a detached copy of the fork's retained proof at the merge */
          retained: StateProofModule;
      };

/**
 * A block a dry run committed into a detached proof, with what its commit
 * derived from the held snapshots: the live effects a merge applies once
 * the block is canonical, after compaction pruned those snapshots.
 */
export type AcceptedBlock = {
    block: Block;
    /** the block's previous and resulting participants */
    union: Address[];
    /** the writer after the block, from its dry-run state */
    nextToWrite: Address;
    /** who the block removed from and added to the participants */
    participantChanges: ParticipantChanges;
    /** publishes the block's contract events (its inbound messages', then its transaction's) */
    publishEvents: () => void;
};

/** Where a block stands against the retained history of its fork. */
export enum BlockPosition {
    /** the block itself is retained */
    Retained = "retained",
    /** another block is retained at its height */
    Conflicting = "conflicting",
    /** below the next height with nothing retained there: pruned, or a sync moved past it */
    Pruned = "pruned",
    /** at or above the next height */
    Ahead = "ahead"
}

/** How much of a fork's proof is built. */
export enum ProofScope {
    /** through the tip: the unfinalized tail included */
    Tip = "tip",
    /** the latest final point alone, what a snapshot post proves */
    Final = "final",
    /**
     * through the tip for a dispute upload: the last milestone
     * carries only the signatures that prove its first block final (the
     * tail is linked by its authors' signatures); stored signatures stay
     */
    Dispute = "dispute"
}

/** A held point: its block, the snapshot it results in and that snapshot's full state. */
export type HeldPoint = { block: Block; snapshot: StateSnapshot; state: Bytes };
