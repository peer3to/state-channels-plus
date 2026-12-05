/** The size of a stored proof's hops, as a dispute that posts its auditing data carries them. */
export type StoredProofSize = {
    hopCount: number;
    /** the encoded state proof of the hops plus their encoded snapshots */
    encodedHopBytes: number;
};

/**
 * Whether the stored proof has grown enough to post its final point as the
 * chain anchor: its hops encode to more than half of the chain's dispute
 * upload cap. The hop count does not matter: one hop above the bound is due.
 */
export function isSnapshotPostDue(
    { encodedHopBytes }: StoredProofSize,
    maxDisputeUploadBytes: bigint
): boolean {
    return BigInt(encodedHopBytes) * 2n > maxDisputeUploadBytes;
}
