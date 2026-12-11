import type { LocalEstimate, ReadSource } from "./LightClient";
import type { PushedBlockTiming } from "./LightClientCounters";
import type { LeftToNodeReason } from "./LightClientUnavailableError";
import type { ProvenBlock } from "./proof/AProvenStateReader";
import type { SerializedError } from "@/rpc/internal/errorWire";
import { Codec, Type } from "@/utils/Codec";
import { hexlify, ZeroAddress } from "ethers";

/**
 * What crosses between the provider and the light client root. Every value is
 * JSON-safe, so the placement of the root (this thread or a worker) changes
 * nothing for either side: a call or estimate request and a bigint cross
 * encoded with {@link Codec}, and the errors of the root cross as
 * {@link SerializedError}.
 */

/** A {@link LocalCall} or {@link LocalEstimate} encoded with {@link encodeLocalCall}. */
export type EncodedLocalCall = string;

/** A bigint encoded with {@link encodeQuantity}. */
export type EncodedQuantity = string;

/** `request` as it crosses to the root. */
export function encodeLocalCall(request: LocalEstimate): EncodedLocalCall {
    return hexlify(
        Codec.encode(
            {
                hasFrom: request.from !== undefined,
                from: request.from ?? ZeroAddress,
                to: request.to,
                data: request.data,
                hasValue: request.value !== undefined,
                value: request.value ?? 0n,
                hasGas: request.gas !== undefined,
                gas: request.gas ?? 0n,
                hasFees: request.fees !== undefined,
                fees: request.fees ?? {
                    gasPrice: false,
                    maxFeePerGas: false,
                    maxPriorityFeePerGas: false
                },
                hasAccessList: request.accessList !== undefined,
                accessList: (request.accessList ?? []).map((entry) => ({
                    account: entry.address,
                    storageKeys: entry.storageKeys
                }))
            },
            Type.LightClientCall
        )
    );
}

/** The request {@link encodeLocalCall} encoded. */
export function decodeLocalCall(encoded: EncodedLocalCall): LocalEstimate {
    const call = Codec.decode(encoded, Type.LightClientCall);
    return {
        from: call.hasFrom ? call.from : undefined,
        to: call.to,
        data: call.data,
        value: call.hasValue ? call.value : undefined,
        gas: call.hasGas ? call.gas : undefined,
        fees: call.hasFees ? { ...call.fees } : undefined,
        accessList: call.hasAccessList
            ? call.accessList.map((entry) => ({
                  address: entry.account,
                  storageKeys: [...entry.storageKeys]
              }))
            : undefined
    };
}

/** `quantity` as it crosses the boundary. */
export function encodeQuantity(quantity: bigint): EncodedQuantity {
    return hexlify(Codec.encode({ quantity }, Type.LightClientQuantity));
}

/** The quantity {@link encodeQuantity} encoded. */
export function decodeQuantity(encoded: EncodedQuantity): bigint {
    return Codec.decode(encoded, Type.LightClientQuantity).quantity;
}

/** How a read of the root ended. */
export type ReadReply<T> =
    | {
          status: "answered";
          value: T;
          block: ProvenBlock;
          source: ReadSource;
      }
    /** The read cannot be answered here and the node answers it; nothing failed. */
    | { status: "notLocal"; reason: LeftToNodeReason; message: string }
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
