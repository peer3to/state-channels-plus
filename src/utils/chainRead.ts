import { errorMessage } from "@/utils/errorMessage";
import { isError } from "ethers";

/** Upper bound of the doubling recheck delay after a failed chain read: four of the peer3 chain's 2 s blocks. */
export const CHAIN_READ_RECHECK_MAX_DELAY_MS = 8_000;

/**
 * A chain read got no answer: no verdict on what was being decided. The
 * caller tries again later instead of deciding or dropping its work.
 */
export class ChainReadFailedError extends Error {
    readonly cause: unknown;

    constructor(cause: unknown) {
        super(`chain read failed: ${errorMessage(cause)}`);
        this.name = "ChainReadFailedError";
        this.cause = cause;
    }
}

/**
 * Whether `error` is the chain's answer: a revert that carries revert data is
 * deterministic, so it must never be retried.
 */
function isChainAnswer(error: unknown): boolean {
    return isError(error, "CALL_EXCEPTION") && typeof error.data === "string";
}

/**
 * What a failed read throws: a revert with data is an answer and stays as it
 * is; any other failure is no answer and becomes a `ChainReadFailedError`.
 */
export function asChainReadError(error: unknown): unknown {
    return error instanceof ChainReadFailedError || isChainAnswer(error)
        ? error
        : new ChainReadFailedError(error);
}

/** Runs one chain read, throwing what `asChainReadError` makes of its failure. */
export async function readChain<T>(read: () => Promise<T>): Promise<T> {
    try {
        return await read();
    } catch (error) {
        throw asChainReadError(error);
    }
}
