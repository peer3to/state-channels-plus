import { Block } from "@/models";
import type {
    ProofHead,
    ProvenHistory,
    StoredProof,
    StoredProofHop
} from "@/types/disputes";
import type { Address } from "@/types/types";
import { difference } from "@/utils";
import type { BlockConfirmationStruct } from "@typechain-types/contracts/V1/types/DataTypes";

/**
 * `proven` and `head` as one record: the run blocks of the last hop that the
 * tail holds move into the tail, with their signatures.
 */
export function toStoredProof(
    proven: ProvenHistory,
    head: ProofHead
): StoredProof {
    const last = proven.hops.at(-1);
    if (!last) return { ...proven, ...head, lastRunSigners: [] };
    const run = last.milestone.blockConfirmations.map(toBlock);
    const tail = [...head.tail];
    let heldCount = 0;
    for (const runBlock of run.slice(1, 1 + tail.length)) {
        const tailBlock = toBlock(tail[heldCount]);
        if (tailBlock.hash !== runBlock.hash) break;
        tail[heldCount] = tailBlock.expandSignatures(
            runBlock.confirmationSignatures
        ).blockConfirmationStruct;
        heldCount += 1;
    }
    return {
        ...proven,
        ...head,
        hops: withLastRun(proven.hops, [run[0], ...run.slice(1 + heldCount)]),
        tail,
        lastRunSigners: [
            ...new Set(run.flatMap((block) => [...block.allSignerAddresses]))
        ]
    };
}

/**
 * What `stored` proves, with the whole run of its last hop: the final block,
 * the tail blocks (below the run blocks the hop still holds) and those, cut to
 * the signers of the run as it was proven.
 */
export function toProvenHistory(stored: StoredProof): ProvenHistory {
    const { anchorSnapshot, hops, finalizedSnapshot, encodedFinalizedState } =
        stored;
    const proven = {
        anchorSnapshot,
        hops,
        finalizedSnapshot,
        encodedFinalizedState
    };
    const last = hops.at(-1);
    if (!last || stored.tail.length === 0) return proven;
    const [final, ...rest] = last.milestone.blockConfirmations.map(toBlock);
    const missingSigners = difference(
        new Set(stored.lastRunSigners),
        final.allSignerAddresses
    );
    const held: Block[] = [];
    for (const confirmation of stored.tail) {
        if (missingSigners.size === 0) break;
        const block = toBlock(confirmation);
        const previous = held.at(-1) ?? final;
        if (
            block.height === rest.at(0)?.height ||
            block.previousBlockHash !== previous.hash
        )
            break;
        held.push(block);
        for (const signer of block.allSignerAddresses)
            missingSigners.delete(signer);
    }
    if (held.length === 0) return proven;
    const run = filterBlocksForMilestoneThreshold(
        [final, ...held, ...rest],
        new Set(stored.lastRunSigners)
    );
    return { ...proven, hops: withLastRun(hops, run) };
}

/** Ascending `blocks` with only the needed signatures, up to the last contributing block. */
export function filterBlocksForMilestoneThreshold(
    blocks: Block[],
    thresholdSigners: Set<Address>
): Block[] {
    const remainingSigners = new Set<Address>(thresholdSigners);
    const filteredBlocks: Block[] = [];
    let lastContributingIndex = 0;

    for (const block of blocks) {
        const filteredBlock = Block.fromSignedBlock(block.signedBlock);
        const remainingBefore = remainingSigners.size;
        remainingSigners.delete(block.author);

        for (const signature of block.confirmationSignatures) {
            const participantAddress = block.signatureToAddress(signature);

            if (!remainingSigners.has(participantAddress)) {
                continue;
            }

            filteredBlock.expandSignatures([signature]);
            remainingSigners.delete(participantAddress);
        }

        if (remainingSigners.size < remainingBefore)
            lastContributingIndex = filteredBlocks.length;
        filteredBlocks.push(filteredBlock);
    }

    if (remainingSigners.size !== 0) {
        throw new Error(
            `Not all threshold signers were covered by the provided blocks. Remaining signers: ${[...remainingSigners].join(", ")}`
        );
    }

    return filteredBlocks.slice(0, lastContributingIndex + 1);
}

/** `hops` with the run of the last one replaced by `run`. */
function withLastRun(hops: StoredProofHop[], run: Block[]): StoredProofHop[] {
    return [
        ...hops.slice(0, -1),
        {
            milestone: {
                blockConfirmations: run.map(
                    (block) => block.blockConfirmationStruct
                )
            },
            snapshot: hops.at(-1)!.snapshot
        }
    ];
}

function toBlock(confirmation: BlockConfirmationStruct): Block {
    return Block.fromBlockConfirmation(confirmation);
}
