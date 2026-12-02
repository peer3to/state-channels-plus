// @spec-test-coverage-ignore: milestone snapshot selection for dispute uploads, shared by the harness dispute service and orchestrator that mapped dispute tests drive
import Block from "@/models/Block";
import StateSnapshot from "@/models/StateSnapshot";
import type { Hash } from "@/types/types";
import type { StateSnapshotStruct } from "@typechain-types/contracts/V1/types/DataTypes";
import type { StateProofStruct } from "@typechain-types/contracts/V1/types/ProofTypes";

/** Per milestone of `stateProof` the snapshot hash its first block commits to; undefined when it does not decode. */
export function committedMilestoneSnapshotHashes(
    stateProof: StateProofStruct
): (Hash | undefined)[] {
    return stateProof.milestones.map(
        ({ blockConfirmations: [first] }) =>
            (first &&
                (Block.tryFromBlockConfirmation(first)?.stateSnapshotHash as
                    | Hash
                    | undefined)) ||
            undefined
    );
}

/**
 * The `milestoneSnapshots` an upload of `stateProof` posts: per milestone the
 * one of `known` its first block commits to, else the fork genesis, read
 * only when an entry needs it.
 */
export function selectMilestoneSnapshots(
    stateProof: StateProofStruct,
    known: StateSnapshotStruct[],
    readGenesis: () => StateSnapshotStruct
): StateSnapshotStruct[] {
    const knownByHash = new Map(
        known.map((struct) => [StateSnapshot.from(struct).hash, struct])
    );
    return committedMilestoneSnapshotHashes(stateProof).map(
        (hash) => (hash && knownByHash.get(hash)) || readGenesis()
    );
}
