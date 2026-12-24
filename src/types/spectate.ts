import { Bytes, Hash } from "./types";
import {
    StateSnapshotStruct,
    MessageBlockStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import { DisputeConfirmationStruct } from "@typechain-types/contracts/V1/types/DisputeTypes";
import { StateProofStruct } from "@typechain-types/contracts/V1/types/ProofTypes";
import type { BigNumberish } from "ethers";

/** The reduce input of a window whose reduction is not final on chain: the requester runs the chain's reduction on it. */
export interface DisputeWindowReduction {
    disputeConfirmations: DisputeConfirmationStruct[];
    latestStateSnapshot: StateSnapshotStruct;
    latestEncodedStateMachineState: Bytes;
    inboundMessageBlocksAppliedInReduce: MessageBlockStruct[];
}

export interface DisputeWindowVerification {
    forkId: Hash;
    reducedForkId: Hash;
    /** empty once the window's reduction is final on chain (the chain's result is authoritative), else its one reduce input */
    reduction: DisputeWindowReduction[];
}

export interface SyncPayload {
    disputeWindows: DisputeWindowVerification[];
    latestForkGenesisSnapshot: StateSnapshotStruct;
    stateProof: StateProofStruct;
    milestoneSnapshots: StateSnapshotStruct[];
    /** the full state at the proof's final point, the replay base: the genesis state only when that point is the genesis */
    latestFinalizedEncodedState: Bytes;
    outboundMessageBlocksUpToLatestGenesis: MessageBlockStruct[];
    outboundMessageBlocksOfTheLatestFork: MessageBlockStruct[];
    /** the server's chain head after its last chain read: the requester judges once its own head reaches it */
    chainBlock: BigNumberish;
}
