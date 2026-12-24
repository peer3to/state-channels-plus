import type { Finality, RequiredSigners } from "./Finality";
import type { ProofView } from "./ProofView";
import { ProofScope, type BuiltStateProof } from "./types";
import { Block } from "@/models";
import { Address, Hash } from "@/types/types";
import { Codec, Type } from "@/utils/Codec";
import type {
    BlockConfirmationStruct,
    StateSnapshotStruct
} from "@typechain-types/contracts/V1/types/DataTypes";
import type { MilestoneProofStruct } from "@typechain-types/contracts/V1/types/ProofTypes";
import { ethers } from "ethers";

/** The proof's tracked growth: what the growth triggers measure. */
export type ProofGrowth = {
    /** encoded bytes of the whole proof through the tip (`getProofBytes`; 0 while not provable) */
    proofBytes: number;
    /** blocks of the unfinalized tail */
    tailBlocks: number;
};

/** A held fork's proofs of each scope (undefined while not provable) and its growth, as last written. */
export type MaintainedProof = Record<
    ProofScope,
    BuiltStateProof | undefined
> & {
    growth: ProofGrowth;
};

/**
 * Proof construction: the encoded proof of a view in each scope, with the
 * signatures trimmed to what each hop's required signers need.
 */
export class ProofBuilder {
    constructor(private readonly finality: Finality) {}

    /**
     * Builds the written proof once in each scope and measures its growth:
     * reads fetch them until the next write.
     */
    buildMaintained(view: ProofView): MaintainedProof {
        const requiredSigners = this.finality.createSignerLookup();
        // the runs are verified once for all scopes
        const runs = this.finality.getProvenRuns(view, requiredSigners);
        const build = (scope: ProofScope) =>
            runs && this.build(view, scope, requiredSigners, runs);
        const tip = build(ProofScope.Tip);
        return {
            [ProofScope.Tip]: tip,
            [ProofScope.Final]: build(ProofScope.Final),
            [ProofScope.Dispute]: build(ProofScope.Dispute),
            growth: {
                proofBytes: tip ? getProofBytes(tip.stateProof.milestones) : 0,
                tailBlocks: view.tail.length
            }
        };
    }

    /** The proof of `scope` while the held signatures prove it from the start; undefined otherwise. */
    buildIfProven(
        view: ProofView,
        scope: ProofScope
    ): BuiltStateProof | undefined {
        const requiredSigners = this.finality.createSignerLookup();
        const runs = this.finality.getProvenRuns(view, requiredSigners);
        return runs && this.build(view, scope, requiredSigners, runs);
    }

    /**
     * The encoded proof through the tip (the milestones' runs, then the last
     * final block with the tail), or of the latest final point alone
     * (undefined without a milestone). Earlier runs and the final-only run
     * carry only the signatures their required signers need. `runs`: each
     * milestone's proven run (`Finality.getProvenRuns`).
     */
    private build(
        view: ProofView,
        scope: ProofScope,
        requiredSigners: RequiredSigners,
        runs: Block[][]
    ): BuiltStateProof | undefined {
        const isFinalOnly = scope === ProofScope.Final;
        const isTailTrimmed = scope === ProofScope.Dispute;
        if (isFinalOnly && view.milestones.length === 0) return undefined;
        const block = (hash: Hash) => view.blocks.get(hash)!;
        // the last run: the final block (the start's without a milestone) and the tail
        const lastRun = (first: Hash, required: Set<Address>) => {
            const run = [first, ...view.tail].map(block);
            return isTailTrimmed
                ? this.trimSignatures(run, required)
                : run.map((runBlock) => runBlock.blockConfirmationStruct);
        };
        const milestones: MilestoneProofStruct[] = [];
        const milestoneSnapshots: StateSnapshotStruct[] = [];
        let base = view.start;
        view.milestones.forEach((milestone, index) => {
            const snapshot = view.getSnapshot(milestone.blockHash);
            const isLast = index === view.milestones.length - 1;
            const required = requiredSigners(base, snapshot)!;
            milestones.push({
                blockConfirmations:
                    isLast && !isFinalOnly
                        ? lastRun(milestone.blockHash, required)
                        : this.trimSignatures(runs[index], required)
            });
            milestoneSnapshots.push(snapshot.toStruct());
            base = snapshot;
        });
        if (view.milestones.length === 0) {
            // no final point above the start: the run from the start's block
            // (block zero at the genesis), so a proof is never empty
            milestones.push({
                blockConfirmations: lastRun(view.startBlockHash!, new Set())
            });
            milestoneSnapshots.push(view.start.toStruct());
        }
        const final = view.getFinalHash();
        return {
            blockHeight: block(isFinalOnly ? final : view.getTipHash()).height,
            stateProof: { milestones },
            evidence: {
                genesisStateSnapshotData: view.genesis.snapshotData,
                milestoneSnapshots
            },
            finalizedSnapshot: view.getSnapshot(final)
        };
    }

    /**
     * `blocks` with only the signatures that cover `required`, in order. The
     * chain counts every block author of the run, so a required signer that
     * authors any of them needs no confirmation signature.
     */
    private trimSignatures(
        blocks: Block[],
        required: Set<Address>
    ): BlockConfirmationStruct[] {
        const remaining = new Set(required);
        for (const block of blocks) remaining.delete(block.author);
        return blocks.map((block) => {
            const signatures = [];
            for (const signature of block.confirmationSignatures) {
                const signer = block.signatureToAddress(signature);
                if (!remaining.delete(signer)) continue;
                signatures.push(signature);
            }
            return {
                signedBlock: block.signedBlock,
                signatures
            } as BlockConfirmationStruct;
        });
    }
}

/**
 * Encoded bytes of the whole proof: every milestone, the last one with its
 * tail. The local growth and a received proof's sync admission measure the
 * same content.
 */
export function getProofBytes(milestones: MilestoneProofStruct[]): number {
    return ethers.dataLength(Codec.encode({ milestones }, Type.StateProof));
}
