import { errorMessage } from "@/utils/errorMessage";

/**
 * A chain read failed for good: no RPC node answered it, or the light
 * client failed. Only the provider throws it, and it reports it to the runtime's
 * fatal handler itself, so no caller handles it.
 */
export class ChainReadFailedError extends Error {
    readonly cause: unknown;

    constructor(cause: unknown) {
        super(`chain read failed: ${errorMessage(cause)}`);
        this.name = "ChainReadFailedError";
        this.cause = cause;
    }
}
