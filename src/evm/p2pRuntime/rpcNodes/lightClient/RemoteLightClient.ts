import type {
    LocalCall,
    LocalCallOutcome,
    LocalEstimate,
    LocalEstimateOutcome,
    ProvenAnswer
} from "./LightClient";
import { LightClientReadFailure, type ReadReply } from "./LightClientBoundary";
import { NotLocalError } from "./LightClientUnavailableError";
import type { LightClientReads } from "./LocalReadParser";
import type { BlockHeader } from "./proof/AProvenStateReader";
import { deserializeError } from "@/rpc/internal/errorWire";
import type { RemoteRoot } from "@/rpc/internal/RemoteRoot";
import type { LightClientRoot } from "@/rpc/internal/roots/LightClientRoot";

/**
 * The reads of a light client that runs in a {@link LightClientRoot}: each
 * answers as the light client itself would, or throws what it would throw.
 */
export class RemoteLightClient implements LightClientReads {
    constructor(private readonly root: RemoteRoot<LightClientRoot>) {}

    async call(
        request: LocalCall,
        blockNumber?: number
    ): Promise<ProvenAnswer<LocalCallOutcome>> {
        return answered(
            await this.root.rpc.lightClient
                .call(
                    {
                        ...request,
                        value: request.value?.toString(),
                        gas: request.gas?.toString()
                    },
                    blockNumber
                )
                .request(),
            (outcome) => outcome
        );
    }

    async estimateGas(
        request: LocalEstimate,
        blockNumber?: number
    ): Promise<ProvenAnswer<LocalEstimateOutcome>> {
        return answered(
            await this.root.rpc.lightClient
                .estimateGas(
                    {
                        ...request,
                        value: request.value?.toString(),
                        gas: request.gas?.toString()
                    },
                    blockNumber
                )
                .request(),
            (outcome) => outcome
        );
    }

    async getStorageAt(
        address: string,
        slot: string,
        blockNumber?: number
    ): Promise<ProvenAnswer<string>> {
        return answered(
            await this.root.rpc.lightClient
                .getStorageAt(address, slot, blockNumber)
                .request(),
            (value) => value
        );
    }

    async getBalance(
        address: string,
        blockNumber?: number
    ): Promise<ProvenAnswer<bigint>> {
        return answered(
            await this.root.rpc.lightClient
                .getBalance(address, blockNumber)
                .request(),
            BigInt
        );
    }

    async getTransactionCount(
        address: string,
        blockNumber?: number
    ): Promise<ProvenAnswer<bigint>> {
        return answered(
            await this.root.rpc.lightClient
                .getTransactionCount(address, blockNumber)
                .request(),
            BigInt
        );
    }

    async getCode(
        address: string,
        blockNumber?: number
    ): Promise<ProvenAnswer<string>> {
        return answered(
            await this.root.rpc.lightClient
                .getCode(address, blockNumber)
                .request(),
            (value) => value
        );
    }

    async getLatestHeader(): Promise<ProvenAnswer<BlockHeader>> {
        return answered(
            await this.root.rpc.lightClient.getLatestHeader().request(),
            (header) => header
        );
    }
}

/** The answer in `reply`, or the error the read ended with. */
function answered<T, V>(
    reply: ReadReply<T>,
    toValue: (value: T) => V
): ProvenAnswer<V> {
    switch (reply.status) {
        case "answered":
            return {
                value: toValue(reply.value),
                block: reply.block,
                source: reply.source
            };
        case "notLocal":
            throw new NotLocalError(reply.message);
        case "failed":
            throw new LightClientReadFailure(
                reply.reason,
                deserializeError(reply.error)
            );
    }
}
