/**
 * How a kill sent with our own dispute upload goes out. The fraud proofs
 * sent with the upload (`applyFraudProofs`) go out by the same rule.
 */
export enum KillDelivery {
    /** first in the upload's multicall */
    InMulticall,
    /** alone ahead of the upload: both do not fit one transaction */
    Alone,
    /** not at all: the kill alone does not fit one transaction */
    NotSent
}

/**
 * Where the kill goes, from the calldata bytes of the kill alone and of the
 * multicall that holds the kill and the upload. Our upload lists none of the
 * kill's slashes, so it never depends on the kill landing. Also where the
 * fraud proofs go, from the bytes of their call alone and of the multicall
 * with the upload; the upload lists their slashes only when they land first.
 */
export function planKillDelivery(
    killBytes: number,
    multicallBytes: number,
    maxTransactionBytes: number
): KillDelivery {
    if (killBytes > maxTransactionBytes) return KillDelivery.NotSent;
    if (multicallBytes > maxTransactionBytes) return KillDelivery.Alone;
    return KillDelivery.InMulticall;
}
