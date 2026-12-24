// @spec-test-coverage-ignore: proof growth observation shared by the StateProofModule tests and the stub service
import { getProofBytes, type ProofGrowth } from "@/stateProof/ProofBuilder";
import type { StateProofModule } from "@/stateProof/StateProofModule";
import type { ForkId } from "@/types/types";

/**
 * The growth the proof's triggers measure, read from the module's proofs:
 * the encoded bytes of the whole proof through the tip (0 while not
 * provable) and the blocks above the final point. Undefined for a fork not
 * held.
 */
export function observeProofGrowth(
    proof: StateProofModule,
    forkId: ForkId
): ProofGrowth | undefined {
    const tip = proof.getTip(forkId);
    const final = proof.getFinalPoint(forkId);
    if (!tip || !final) return undefined;
    const built = proof.getProof(forkId);
    return {
        proofBytes: built ? getProofBytes(built.stateProof.milestones) : 0,
        tailBlocks: tip.block.height - final.block.height
    };
}
