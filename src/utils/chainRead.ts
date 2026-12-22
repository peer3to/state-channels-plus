import Clock from "@/Clock";
import { isFixedNodeAnswer } from "@/evm/p2pRuntime/rpcNodes/RpcNodeProvider";
import { errorMessage } from "@/utils/errorMessage";
import { getDoublingDelayMs } from "@/utils/retry";
import { isError } from "ethers";

/**
 * Base of the doubling recheck delay after a failed chain read, and the delay of a fixed recheck.
 * The value was chosen, not measured or derived.
 */
export const TIMEOUT_RECHECK_DELAY_MS = 1000;

/**
 * How many blocks the doubling recheck delay after a failed chain read grows to.
 * The value was chosen, not measured or derived.
 */
const CHAIN_READ_RECHECK_MAX_BLOCKS = 4;

/** Upper bound of the doubling recheck delay after a failed chain read, at the clock's measured block time. */
export function chainReadRecheckMaxDelayMs(): number {
    return Clock.getBlockSpanMs(CHAIN_READ_RECHECK_MAX_BLOCKS);
}

/**
 * How long a check waits to read the chain again after `failedReads` reads
 * in a row got no answer: {@link TIMEOUT_RECHECK_DELAY_MS}, doubling with
 * each, up to {@link chainReadRecheckMaxDelayMs}.
 */
export function chainReadRecheckDelayMs(failedReads: number): number {
    return getDoublingDelayMs(
        TIMEOUT_RECHECK_DELAY_MS,
        chainReadRecheckMaxDelayMs(),
        failedReads
    );
}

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
 * Whether `error` is an answer to the read: a revert that carries revert
 * data, or a node's answer other than "cannot answer now" (an execution
 * failure the chain lists, such as out of gas, or an error the node gives
 * every time), is deterministic, so it must never be retried. The provider
 * marks a node's answers (see `isFixedNodeAnswer`), so it alone decides
 * which node errors are answers.
 */
function isChainAnswer(error: unknown): boolean {
    return (
        (isError(error, "CALL_EXCEPTION") && typeof error.data === "string") ||
        isFixedNodeAnswer(error)
    );
}

/**
 * Whether the chain access itself refused the read: it was destroyed, or the
 * node does not serve the method. Reading again cannot help.
 */
function isChainAccessRefusal(error: unknown): boolean {
    return isError(error, "UNSUPPORTED_OPERATION");
}

/**
 * What a failed read throws: an answer to the read stays as it is, and so
 * does a refusal of the chain access; any other failure (no node could
 * answer, or none was reachable) is no answer and becomes a
 * `ChainReadFailedError`.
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
