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
export type LeftToNodeReason =
    /** A method the light client does not answer: sends, receipts, blocks, logs and the rest. REQ-LC-23-SBA62Q. */
    | "otherMethod"
    /** A block other than the latest or the one it reads at: another number, a block hash, a tag, a block below the floor. REQ-LC-1-JT5PKT. */
    | "otherBlock"
    /** A pending read other than a gas estimate. REQ-LC-23-SBA62Q. */
    | "pendingRead"
    /** A field the local run does not take, a creation, or an estimate's `gas` cap. REQ-LC-23-SBA62Q. */
    | "unknownField"
    /** A call with a fee above zero. REQ-LC-23-SBA62Q. */
    | "feeAboveZero"
    /** A call whose gas limit is above the block's or below its intrinsic gas. REQ-LC-21-6C48MG. */
    | "gasLimitOutOfRange"
    /** A call that needs gas within the near-limit band of its limit. REQ-LC-21-6C48MG. */
    | "gasNearLimit"
    /** A run that reaches a precompile the local hardfork prices below the chain's. REQ-LC-21-6C48MG. */
    | "precompilePriceGap"
    /** A transfer to an account that holds nothing in the proven state. REQ-LC-21-6C48MG. */
    | "unprovenCredit"
    /** A call that failed without reverting, with an error that has no known name. REQ-LC-21-6C48MG. */
    | "unnamedFailure"
    /** A call that reaches an address the chain serves with a precompile of its own. REQ-LC-17-A7Y32V. */
    | "chainPrecompile"
    /** A call that reads the blob base fee. REQ-LC-23-SBA62Q. */
    | "blobBaseFee"
    /** An estimate whose simulation reverted, failed, or found the sender short of the value. REQ-LC-20-D5P9W5. */
    | "estimateNotRunToItsEnd"
    /** A call that reads more block hashes than one read proves. REQ-LC-22-794TN8. */
    | "tooManyBlockHashes"
    /** A call that needs more proofs of state no push holds than one call waits for. REQ-LC-9-KWXV43. */
    | "tooManyStateProofs"
    /** A block hash asked for other than through the BLOCKHASH opcode. REQ-LC-22-794TN8. */
    | "unprovenBlockHash";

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
