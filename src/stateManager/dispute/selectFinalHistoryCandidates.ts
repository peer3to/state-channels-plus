import { Block, StateSnapshot } from "@/models";
import type { FinalHistory } from "@/stateProof/types";
import { BlockHeight, ForkId } from "@/types/types";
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
