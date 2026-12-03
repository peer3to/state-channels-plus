import type { ReadSource } from "./LightClient";
import type { PushedBlockTiming } from "./LightClientCounters";
import type { ProvenBlock } from "./proof/AProvenStateReader";
import type { SerializedError } from "@/rpc/internal/errorWire";

/**
 * What crosses between the provider and the light client root. Every value is
 * JSON-safe, so the placement of the root (this thread or a worker) changes
 * nothing for either side: a bigint crosses as a decimal string, and the
 * errors of the root cross as {@link SerializedError}.
 */

/** An `eth_call` the light client can run: a call, not a creation. */
export type RemoteLocalCall = {
    from?: string;
    to: string;
    data: string;
    /** Decimal. */
    value?: string;
    /** The caller's gas limit, decimal. */
    gas?: string;
    fees?: {
        gasPrice: boolean;
        maxFeePerGas: boolean;
        maxPriorityFeePerGas: boolean;
    };
};

/** An `eth_estimateGas` the light client can simulate: a call, not a creation. */
export type RemoteLocalEstimate = RemoteLocalCall & {
    accessList?: { address: string; storageKeys: string[] }[];
};

/** How a read of the root ended. */
export type ReadReply<T> =
    | {
          status: "answered";
          value: T;
          block: ProvenBlock;
          /** Absent when the value does not answer the read: a call that failed locally. */
          source?: ReadSource;
      }
    /** The read cannot be answered here and the node answers it; nothing failed. */
    | { status: "notLocal"; message: string }
    | {
          status: "failed";
          reason: "proof rejected" | "read failed";
          error: SerializedError;
      };

/** How the root took a pushed message. */
export type PushedReply =
    /** The timing is absent for a block the subscription already held. */
    | { status: "accepted"; timing?: PushedBlockTiming }
    | { status: "refused"; error: SerializedError };

/** What the root asks of the provider's nodes. */
export type LightClientNodeAccess = {
    /** The `result` of `method` as the serving node answers it; a node's rejection is thrown. */
    requestNode(method: string, params: unknown[]): Promise<unknown>;
    /** A read proof of `keys` at `block` that also has the node keep them current, if a subscription can take them. */
    watchKeys(
        keys: string[],
        block: ProvenBlock
    ): Promise<{ proof: unknown } | undefined>;
    /** The keys of `keys` to watch when read at `block`. */
    repeatedKeys(keys: string[], block: ProvenBlock): Promise<string[]>;
    chainId(): Promise<bigint>;
};

/**
 * A read that failed in the root: the light client was relied on and could
 * not answer. Not {@link NotLocalError}, which says nothing failed.
 */
export class LightClientReadFailure extends Error {
    constructor(
        readonly reason: "proof rejected" | "read failed",
        readonly failure: Error
    ) {
        super(failure.message);
        this.name = "LightClientReadFailure";
    }
}
