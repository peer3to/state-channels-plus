/**
 * Every reason the light client leaves a read it took up to the node, with
 * the requirement that leaves it there. Nothing failed in any of them. The
 * table "Why a read goes to the endpoint" in
 * docs/spec/specification/runtime/light-client.md gives the same reasons by
 * the same names. A read it does not take up has none: {@link LOCAL_READ_METHODS}
 * and the parsing of a request decide that.
 */
export type LeftToNodeReason =
    /** A block other than the latest or the one it reads at: another number, a block hash, a tag, a block below the floor. REQ-LC-1-JT5PKT. */
    | "otherBlock"
    /** An estimate that is no call the local run takes: an unknown field, a creation, a `gas` cap. REQ-LC-23-SBA62Q. */
    | "unknownField"
    /** A call whose gas limit is above the block's or below its intrinsic gas. REQ-LC-21-6C48MG. */
    | "gasLimitOutOfRange"
    /** A call that needs gas within the near-limit band of its limit. REQ-LC-21-6C48MG. */
    | "gasNearLimit"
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
    /** A call that needs storage slots no push holds after the requests one call makes for them; logged. REQ-LC-9-KWXV43. */
    | "missingSlots"
    /** A call that runs modexp, whose price on the chain the local EVM does not know. REQ-LC-19-40H4CC. */
    | "modexp"
    /** A read that waited for a push when the serving node changed to one that pushes no state. REQ-LC-4-E29Y46. */
    | "nodeWithoutPushes"
    /** A block hash asked for other than through the BLOCKHASH opcode. REQ-LC-22-794TN8. */
    | "unprovenBlockHash";

/**
 * The read would run here differently from the node: the whole top-level
 * read goes to the node, for `reason`. Nothing failed.
 */
export class NotLocalError extends Error {
    constructor(
        readonly reason: LeftToNodeReason,
        message: string
    ) {
        super(message);
    }
}
