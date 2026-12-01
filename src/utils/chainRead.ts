import { errorMessage } from "@/utils/errorMessage";
import { isError } from "ethers";

/** Base of the doubling recheck delay after a failed chain read, and the delay of a fixed recheck. */
export const TIMEOUT_RECHECK_DELAY_MS = 1000;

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
 * Whether the chain access itself refused the read: it was destroyed, or the
 * node does not serve the method. Reading again cannot help.
 */
function isChainAccessRefusal(error: unknown): boolean {
    return isError(error, "UNSUPPORTED_OPERATION");
}

/**
 * What a failed read throws: a revert with data is an answer and stays as it
 * is, and so does a refusal of the chain access; any other failure is no
 * answer and becomes a `ChainReadFailedError`.
 */
export function asChainReadError(error: unknown): unknown {
    return error instanceof ChainReadFailedError ||
        isChainAnswer(error) ||
        isChainAccessRefusal(error)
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
