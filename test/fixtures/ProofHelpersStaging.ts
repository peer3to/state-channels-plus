// @spec-test-coverage-ignore: proof-helper staging; executable evidence belongs to the proofHelpers declarations
import * as factory from "../factory";
import { StateSnapshot } from "@/models";
import { selectReceivedHops } from "@/stateProof/proofHelpers";
import { ProofTier, type ProofTierWalk } from "@/stateProof/types";
import type { StoredProof, StoredProofHop } from "@/types/disputes";

/** A genesis snapshot: its fork ID is its snapshot data hash. */
export function genesisSnapshot(): StateSnapshot {
    const snapshot = factory.stateSnapshot({ blockHeight: 0 });
    return StateSnapshot.from({
        ...snapshot.toStruct(),
        forkId: snapshot.snapshotDataHash
    });
}

/** The received hops `selectReceivedHops` takes from `proof`, as a served proof with one milestone per hop. */
export function selectHops(
    proof: StoredProof,
    start: StateSnapshot | undefined,
    replayBlockIndex: number
): StoredProofHop[] {
    const walk: ProofTierWalk = {
        tier: ProofTier.Chain,
        valid: true,
        snapshotMismatch: false,
        finalizedSnapshot: StateSnapshot.from(proof.finalizedSnapshot),
        replayBlockIndex,
        failedMilestoneIndex: 0
    };
    return selectReceivedHops(
        { milestones: proof.hops.map(({ milestone }) => milestone) },
        {
            genesisStateSnapshotData: factory.snapshotData(),
            milestoneSnapshots: proof.hops.map(({ snapshot }) => snapshot)
        },
        walk,
        start
    );
}
