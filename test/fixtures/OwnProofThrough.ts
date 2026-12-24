// @spec-test-coverage-ignore: test control helper that reads a peer's own proof
import { Block } from "@/models";
import type {
    BuiltStateProof,
    StateProofModule
} from "@/stateProof/StateProofModule";
import type { BlockHeight, ForkId } from "@/types/types";

/**
 * This peer's own proof of `forkId`, read from its module `proof`, through
 * `blockHeight` (default: the tip; an RPC caller's omitted height arrives as
 * null): the module's proof through the tip with its unfinalized tail cut
 * above `blockHeight`. The module keeps no history below the latest final
 * point, so a height below it (or above the tip) throws.
 */
export function buildOwnProofThrough(
    proof: StateProofModule,
    forkId: ForkId,
    blockHeight?: BlockHeight | null
): BuiltStateProof {
    const built = proof.getProof(forkId);
    if (!built)
        throw new Error(`buildOwnProofThrough: fork ${forkId} has no proof`);
    if (blockHeight == null || blockHeight === built.blockHeight) return built;
    const milestones = built.stateProof.milestones;
    const last = milestones.at(-1)!;
    const finalHeight = Block.fromBlockConfirmation(
        last.blockConfirmations[0]
    ).height;
    if (blockHeight < finalHeight || blockHeight > built.blockHeight)
        throw new Error(
            `buildOwnProofThrough: height ${blockHeight} of fork ${forkId} is outside the kept tail ${finalHeight}..${built.blockHeight}`
        );
    return {
        ...built,
        blockHeight,
        stateProof: {
            milestones: [
                ...milestones.slice(0, -1),
                {
                    blockConfirmations: last.blockConfirmations.filter(
                        (confirmation) =>
                            Block.fromBlockConfirmation(confirmation).height <=
                            blockHeight
                    )
                }
            ]
        }
    };
}
