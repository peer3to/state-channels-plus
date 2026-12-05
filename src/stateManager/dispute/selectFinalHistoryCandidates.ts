import { Block, StateSnapshot } from "@/models";
import type { FinalHistory } from "@/stateProof/types";
import { BlockHeight, ForkId } from "@/types/types";
import {
    BlockConfirmationStruct,
    StateSnapshotStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import { DisputeFinalPointRegressionStruct } from "@typechain-types/contracts/V1/types/DisputeFraudProofTypes";
import { StateProofStruct } from "@typechain-types/contracts/V1/types/ProofTypes";

/** A block of a dispute's proof that commits another snapshot than the final point at its height. */
export type FinalStateConflict = {
    milestoneIndex: number;
    blockIndex: number;
    height: BlockHeight;
};

/**
 * The agreed block B of a final-history kill: its index in the dispute's
 * last milestone and the snapshot it commits.
 */
export type AgreedBlock = Pick<
    DisputeFinalPointRegressionStruct,
    "agreedBlockIndex" | "agreedSnapshot"
>;

/** A regression to offer: a final point F and the agreed block B above it. */
export type RegressionCandidate = {
    finalPoint: StateSnapshot;
    agreed: AgreedBlock;
};

/**
 * What a dispute's proof offers against one final history, read in one
 * pass: the conflicts with its final points, and the regressions of its
 * final points' inbound.
 */
export type FinalHistoryCandidates = {
    conflicts: FinalStateConflict[];
    regressions: RegressionCandidate[];
};

/**
 * The final-history candidates of `stateProof` on `forkId` against
 * `history`, with `anchorHeight` the height of the same-fork chain anchor.
 *
 * A conflict: the proof holds a block that commits another snapshot than a
 * final point of `history` at that height. A block at any other height is
 * no conflict, even when this peer holds a block there.
 *
 * A regression: each final point F of `history` (its regression points, in
 * hop order) with the lowest of `agreedBlocks` above F's height. The lowest
 * has the most later blocks whose signatures count for its finality, and on
 * one history the fewest consumed inbound blocks. A final point with no
 * agreed block above it has no regression.
 */
export function selectFinalHistoryCandidates(
    forkId: ForkId,
    stateProof: StateProofStruct,
    history: Pick<FinalHistory, "conflictPoints" | "regressionPoints">,
    agreedBlocks: AgreedBlock[],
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
    const regressions = history.regressionPoints.flatMap((finalPoint) => {
        const agreed = agreedBlocks.find(
            ({ agreedSnapshot }) =>
                StateSnapshot.from(agreedSnapshot).blockHeight >
                finalPoint.blockHeight
        );
        return agreed ? [{ finalPoint, agreed }] : [];
    });
    return { conflicts, regressions };
}

/**
 * The agreed blocks B a regression can measure from, in run order: the
 * blocks of `lastRun` (the dispute's last milestone) on `forkId` whose
 * snapshot is known. The first block counts with `firstSnapshot` when it
 * commits it; any block counts with `heldSnapshotOf`, the snapshot this
 * peer holds for a block of its own history. The chain proves B final
 * itself.
 */
export function selectAgreedBlocks(
    forkId: ForkId,
    lastRun: BlockConfirmationStruct[],
    firstSnapshot: StateSnapshotStruct | undefined,
    heldSnapshotOf: (block: Block) => StateSnapshotStruct | undefined
): AgreedBlock[] {
    return lastRun.flatMap((confirmation, agreedBlockIndex) => {
        const block = Block.tryFromBlockConfirmation(confirmation);
        if (!block || block.forkId !== forkId) return [];
        const agreedSnapshot =
            agreedBlockIndex === 0 &&
            firstSnapshot &&
            StateSnapshot.from(firstSnapshot).hash === block.stateSnapshotHash
                ? firstSnapshot
                : heldSnapshotOf(block);
        return agreedSnapshot ? [{ agreedBlockIndex, agreedSnapshot }] : [];
    });
}

/**
 * The agreed block B the conflict kill compares inbound with: the lowest of
 * `agreedBlocks` (`selectAgreedBlocks`). Without one, the first block of the
 * last milestone with `firstSnapshot`: the chain then reads the anchor as
 * the latest finalized point, or refuses the kill. Undefined when there is
 * no `firstSnapshot` either.
 */
export function selectAgreedBlock(
    agreedBlocks: AgreedBlock[],
    firstSnapshot: StateSnapshotStruct | undefined
): AgreedBlock | undefined {
    return (
        agreedBlocks[0] ??
        (firstSnapshot && {
            agreedBlockIndex: 0,
            agreedSnapshot: firstSnapshot
        })
    );
}
