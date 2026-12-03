import { Block, StateSnapshot } from "@/models";
import type { FinalHistory } from "@/stateProof/types";
import { BlockHeight, ForkId } from "@/types/types";
import {
    BlockConfirmationStruct,
    StateSnapshotStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import { DisputeConflictsWithFinalStateStruct } from "@typechain-types/contracts/V1/types/DisputeFraudProofTypes";
import { StateProofStruct } from "@typechain-types/contracts/V1/types/ProofTypes";

/** A block of a dispute's proof that commits another snapshot than the final point at its height. */
export type FinalStateConflict = {
    milestoneIndex: number;
    blockIndex: number;
    height: BlockHeight;
};

/**
 * What a dispute's proof offers against one final history, read in one
 * pass: the conflicts with its final points, and the final points a
 * regression is measured from with the latest finalized block G it is
 * measured to.
 */
export type FinalHistoryCandidates = {
    conflicts: FinalStateConflict[];
    /** the first block of the proof's last milestone; undefined when it does not decode */
    latestFinalized?: Block;
    regressionPoints: StateSnapshot[];
};

/**
 * The final-history candidates of `stateProof` on `forkId` against
 * `history`, with `anchorHeight` the height of the same-fork chain anchor.
 *
 * A conflict: the proof holds a block that commits another snapshot than a
 * final point of `history` at that height. A block at any other height is
 * no conflict, even when this peer holds a block there.
 *
 * A regression: G, the first block of the proof's last milestone, against
 * the final points of `history` (its regression points). When G is above
 * the latest final point, F is that point, with no fallback. Otherwise F is
 * each final point below G, fewest hops first.
 */
export function selectFinalHistoryCandidates(
    forkId: ForkId,
    stateProof: StateProofStruct,
    history: Pick<FinalHistory, "conflictPoints" | "regressionPoints">,
    anchorHeight?: BlockHeight
): FinalHistoryCandidates {
    const finalPoints = history.conflictPoints;
    const conflicts = stateProof.milestones.flatMap((milestone, i) =>
        milestone.blockConfirmations.flatMap((confirmation, j) => {
            const block = Block.tryFromBlockConfirmation(confirmation);
            // the run holding the chain anchor commits the anchor itself
            if (
                !block ||
                block.forkId !== forkId ||
                (anchorHeight !== undefined && block.height <= anchorHeight)
            )
                return [];
            return finalPoints.some(
                (point) =>
                    point.blockHeight === block.height &&
                    point.hash !== block.stateSnapshotHash
            )
                ? [
                      {
                          milestoneIndex: i,
                          blockIndex: j,
                          height: block.height
                      }
                  ]
                : [];
        })
    );
    const first = stateProof.milestones.at(-1)?.blockConfirmations[0];
    const latestFinalized =
        (first && Block.tryFromBlockConfirmation(first)) || undefined;
    if (!latestFinalized) return { conflicts, regressionPoints: [] };
    const provable = history.regressionPoints;
    const latest = provable.at(-1);
    // G above the latest final point: that point is F, with no fallback;
    // otherwise every final point below G is a candidate
    const regressionPoints =
        latest && latestFinalized.height > latest.blockHeight
            ? [latest]
            : provable.filter(
                  (point) => point.blockHeight < latestFinalized.height
              );
    return { conflicts, latestFinalized, regressionPoints };
}

/** The agreed block of a final-history kill: its index in the dispute's last milestone and the snapshot it commits. */
export type AgreedBlock = Pick<
    DisputeConflictsWithFinalStateStruct,
    "agreedBlockIndex" | "agreedSnapshot"
>;

/**
 * The agreed block B the final-history kills compare inbound with: the
 * lowest block of `lastRun` (the dispute's last milestone) on `forkId`
 * whose snapshot is known. The first block counts with `firstSnapshot`
 * when it commits it; any block counts with `heldSnapshotOf`, the
 * snapshot this peer holds for a block of its own history. Without one,
 * the first block with `firstSnapshot`: the chain then reads the anchor
 * as the latest finalized point, or refuses the kill. Undefined when
 * there is no `firstSnapshot` either.
 */
export function selectAgreedBlock(
    forkId: ForkId,
    lastRun: BlockConfirmationStruct[],
    firstSnapshot: StateSnapshotStruct | undefined,
    heldSnapshotOf: (block: Block) => StateSnapshotStruct | undefined
): AgreedBlock | undefined {
    for (const [agreedBlockIndex, confirmation] of lastRun.entries()) {
        const block = Block.tryFromBlockConfirmation(confirmation);
        if (!block || block.forkId !== forkId) continue;
        if (
            agreedBlockIndex === 0 &&
            firstSnapshot &&
            StateSnapshot.from(firstSnapshot).hash === block.stateSnapshotHash
        )
            return { agreedBlockIndex, agreedSnapshot: firstSnapshot };
        const agreedSnapshot = heldSnapshotOf(block);
        if (agreedSnapshot) return { agreedBlockIndex, agreedSnapshot };
    }
    return (
        firstSnapshot && { agreedBlockIndex: 0, agreedSnapshot: firstSnapshot }
    );
}
