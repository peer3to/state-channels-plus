import {
    type ProofStart,
    ProofTier,
    type ProofTierWalk,
    type StateProofEvidence
} from "./types";
import { Block, StateSnapshot } from "@/models";
import type Storage from "@/storage";
import type { StoredProofHop } from "@/types/disputes";
import type { BlockHeight, ChannelId, ForkId } from "@/types/types";
import type { StateChannelManagerInterface } from "@typechain-types";
import type { ProofWalkInputStruct } from "@typechain-types/contracts/V1/StateChannelManagerInterface";
import type { StateProofStruct } from "@typechain-types/contracts/V1/types/ProofTypes";

export async function readAnchor(
    contract: StateChannelManagerInterface,
    channelId: ChannelId,
    forkId: ForkId
): Promise<StateSnapshot | undefined> {
    const { canUseOnChainSnapshot, onChainSnapshot } =
        await contract.getAnchorSnapshot.staticCall(channelId, forkId);
    return canUseOnChainSnapshot
        ? StateSnapshot.from(onChainSnapshot)
        : undefined;
}

/** Whether `blockHeight` is above the anchor of `start`; always true when `start` is the fork genesis. */
export function isAboveStart(
    start: ProofStart,
    blockHeight: BlockHeight
): boolean {
    return (
        !start.canUseOnChainSnapshot || blockHeight > start.snapshot.blockHeight
    );
}

export function getGenesisSnapshot(
    storage: Storage,
    forkId: ForkId
): StateSnapshot {
    const genesis = storage.stateSnapshots.getGenesisSnapshotByForkId(forkId);
    if (!genesis) throw new Error(`Fork not found: no genesis for ${forkId}`);
    return genesis;
}

/** The threshold hops of a verified `stateProof` above `start` (undefined: the fork genesis), each milestone as received with its snapshot. */
export function selectReceivedHops(
    stateProof: StateProofStruct,
    evidence: StateProofEvidence,
    walk: ProofTierWalk,
    start: StateSnapshot | undefined
): StoredProofHop[] {
    const lastIndex = stateProof.milestones.length - 1;
    const hops: StoredProofHop[] = [];
    stateProof.milestones.forEach((milestone, i) => {
        // the unfinalized run from genesis block zero proves no hop
        if (i === lastIndex && walk.replayBlockIndex === 0) return;
        const first = Block.tryFromBlockConfirmation(
            milestone.blockConfirmations[0]
        );
        if (
            !first ||
            (start && !start.isGenesis && first.height <= start.blockHeight)
        )
            return;
        hops.push({ milestone, snapshot: evidence.milestoneSnapshots[i] });
    });
    return hops;
}

export function toWalkInput(
    channelId: ChannelId,
    forkId: ForkId,
    stateProof: StateProofStruct,
    evidence: StateProofEvidence
): ProofWalkInputStruct {
    return {
        channelId,
        forkId,
        stateProof,
        genesisStateSnapshotData: evidence.genesisStateSnapshotData,
        milestoneSnapshots: evidence.milestoneSnapshots
    };
}

/**
 * `walk` passed only from a trusted start below this peer's own final point
 * (the local diamond's or the chain's anchor, or the fork genesis), not from
 * that final point. An anchor at or above the final point is this peer's
 * start: a proof walked from it is walked from where this peer stands.
 */
export function passedBelowOwnFinalPoint(walk: ProofTierWalk): boolean {
    const localFinalized = walk.localFinalized;
    if (!localFinalized || walk.tier === ProofTier.LocalFinalized) return false;
    return (walk.start?.blockHeight ?? -1) < localFinalized.blockHeight;
}

/**
 * `walk` passed from this peer's own final point, but the proof ends below
 * it (`provenHeight`): the walk skipped every milestone and checked nothing
 * of the proof.
 */
export function checkedNothingBelowOwnFinalPoint(
    walk: ProofTierWalk,
    provenHeight: number
): boolean {
    return (
        walk.tier === ProofTier.LocalFinalized &&
        provenHeight < walk.localFinalized!.blockHeight
    );
}
