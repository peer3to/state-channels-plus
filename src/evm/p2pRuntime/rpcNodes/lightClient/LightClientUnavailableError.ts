/** The light client cannot answer now; the request goes to the RPC node. */
export class LightClientUnavailableError extends Error {}

/**
 * Every reason the light client leaves a read to the node, with the
 * requirement that leaves it there. Nothing failed in any of them. The table
 * "Why a read goes to the endpoint" in docs/spec/specification/runtime/light-client.md
 * gives the same reasons by the same names. A check that throws raises its
 * reason with {@link NotLocalError}; a check that only declines to parse a
 * request names its reason in a comment.
 */
export const LEFT_TO_NODE = {
    /** A method the light client does not answer: sends, receipts, blocks, logs and the rest. */
    otherMethod: "REQ-LC-23-SBA62Q",
    /** A block other than the latest or the one it reads at: another number, a block hash, a tag, a block below the floor. */
    otherBlock: "REQ-LC-1-JT5PKT",
    /** A pending read other than a gas estimate. */
    pendingRead: "REQ-LC-23-SBA62Q",
    /** A field the local run does not take, a creation, or an estimate's `gas` cap. */
    unknownField: "REQ-LC-23-SBA62Q",
    /** A call with a fee above zero. */
    feeAboveZero: "REQ-LC-23-SBA62Q",
    /** A call whose gas limit is above the block's or below its intrinsic gas. */
    gasLimitOutOfRange: "REQ-LC-21-6C48MG",
    /** A call that needs gas within the near-limit band of its limit. */
    gasNearLimit: "REQ-LC-21-6C48MG",
    /** A run that reaches a precompile the local hardfork prices below the chain's. */
    precompilePriceGap: "REQ-LC-21-6C48MG",
    /** A transfer to an account that holds nothing in the proven state. */
    unprovenCredit: "REQ-LC-21-6C48MG",
    /** A call that failed without reverting, with an error that has no known name. */
    unnamedFailure: "REQ-LC-21-6C48MG",
    /** A call that reaches an address the chain serves with a precompile of its own. */
    chainPrecompile: "REQ-LC-17-A7Y32V",
    /** A call that reads the blob base fee. */
    blobBaseFee: "REQ-LC-23-SBA62Q",
    /** An estimate whose simulation reverted, failed, or found the sender short of the value. */
    estimateNotRunToItsEnd: "REQ-LC-20-D5P9W5",
    /** A call that reads more block hashes than one read proves. */
    tooManyBlockHashes: "REQ-LC-22-794TN8",
    /** A block hash asked for other than through the BLOCKHASH opcode. */
    unprovenBlockHash: "REQ-LC-22-794TN8"
} as const;

/** A reason of {@link LEFT_TO_NODE}. */
export type LeftToNodeReason = keyof typeof LEFT_TO_NODE;

/**
 * The read would run here differently from the node: the whole top-level
 * read goes to the node, for `reason`. Nothing failed.
 */
export class NotLocalError extends LightClientUnavailableError {
    constructor(
        readonly reason: LeftToNodeReason,
        message: string
    ) {
        super(message);
    }
}
