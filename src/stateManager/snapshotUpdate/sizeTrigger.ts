import type { Address, BlockHeight } from "@/types/types";

/** The size of a stored proof's hops, as a dispute that posts its auditing data carries them. */
export type StoredProofSize = {
    hopCount: number;
    /** the encoded state proof of the hops plus their encoded snapshots */
    encodedHopBytes: number;
};

/**
 * Whether the stored proof has grown enough to post its final point as the
 * chain anchor: it holds two hops or more, and its hops encode to more than
 * half of the chain's dispute upload cap. One hop is never enough: the next
 * final point above a new anchor brings one hop back, so a post shrinks the
 * proof for good only when it drops more than that hop.
 */
export function isSnapshotPostDue(
    { hopCount, encodedHopBytes }: StoredProofSize,
    maxDisputeUploadBytes: bigint
): boolean {
    return (
        hopCount >= 2 && BigInt(encodedHopBytes) * 2n > maxDisputeUploadBytes
    );
}

/**
 * Whether `signer` posts the final point at `finalHeight`: the participant
 * at `finalHeight` modulo their count, in the final point's order. Every
 * member reaches the same final point, so one of them posts; a later final
 * point names the next one when that post does not land.
 */
export function isSnapshotPoster(
    participants: readonly Address[],
    finalHeight: BlockHeight,
    signer: Address
): boolean {
    return (
        participants.length > 0 &&
        participants[finalHeight % participants.length] === signer
    );
}
