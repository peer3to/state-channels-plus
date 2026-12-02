import { LightClientRpcMethods } from "./LightClientRpcMethods";
import type { RemoteRoot } from "../../RemoteRoot";
import type { LightClientHostRoot } from "../../roots/LightClientHostRoot";
import type { ContractExecutorInitialization } from "../contractExecutor/ContractExecutorService";
import type {
    LightClient,
    LocalCallOutcome,
    ProvenAnswer
} from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClient";
import type {
    PushedReply,
    ReadReply,
    RemoteLocalCall
} from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientBoundary";
import { PEER3_LIGHT_CLIENT_CHAIN } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientChain";
import { NotLocalError } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientUnavailableError";
import { AInternalRpcService } from "@/rpc/internal/AInternalRpcService";
import { serializeError } from "@/rpc/internal/errorWire";
import type { InternalRpcRouter } from "@/rpc/router/InternalRpcRouter";
import type InternalTransport from "@/transport/InternalTransport";
import type { Logger } from "@/utils";

/** What the root starts with. */
export type LightClientInitialization = {
    /** Always empty until the light client's EVM runs the application's precompiles. */
    customPrecompiles: ContractExecutorInitialization["customPrecompiles"];
};

/** Whether `error` is a storage proof that did not prove what it was given for, also one that crossed a port. */
function isProofRejection(error: unknown): boolean {
    return error instanceof Error && error.name === "StorageProofError";
}

export class LightClientService extends AInternalRpcService<LightClientRpcMethods> {
    private lightClient?: LightClient;
    // Set once shutdown begins; later reads settle without entering the light client.
    private admissionClosed = false;
    // Caller rejections of admitted reads still running.
    private readonly admitted = new Set<(error: Error) => void>();

    constructor(
        router: InternalRpcRouter,
        private readonly logger: Logger,
        private readonly host: () => RemoteRoot<LightClientHostRoot>
    ) {
        super(router);
    }

    public createRPCMethods(sender: InternalTransport) {
        return new LightClientRpcMethods(this, sender);
    }

    public async init(_request: LightClientInitialization): Promise<void> {
        // Loaded here, not at import: the light client brings the EVM's
        // module graph, which only a provider that answers reads pays for.
        const { LightClient } = await import(
            "@/evm/p2pRuntime/rpcNodes/lightClient/LightClient"
        );
        const chain = PEER3_LIGHT_CLIENT_CHAIN;
        const host = () => this.host().rpc.host;
        this.lightClient = new LightClient({
            reader: chain.createReader(
                async (method, params) =>
                    (await host().requestNode(method, params).request()).result,
                {
                    repeated: async (keys, block) =>
                        (await host().repeatedKeys(keys, block).request()).keys,
                    watch: async (keys, block) =>
                        (await host().watchKeys(keys, block).request()).watched
                }
            ),
            createPartition: () => chain.createPartition(),
            chainPrecompiles: chain.chainPrecompiles,
            hardfork: chain.hardfork,
            ethereumPrecompiles: chain.ethereumPrecompiles,
            getChainId: async () =>
                BigInt((await host().chainId().request()).chainId),
            pushWaitMs: chain.blockTimeMs,
            logger: this.logger
        });
    }

    public call(
        request: RemoteLocalCall,
        blockNumber?: number
    ): Promise<ReadReply<LocalCallOutcome>> {
        return this.read(
            (lightClient) =>
                lightClient.call(
                    {
                        ...request,
                        value:
                            request.value === undefined
                                ? undefined
                                : BigInt(request.value)
                    },
                    blockNumber
                ),
            (outcome) => outcome
        );
    }

    public getStorageAt(
        address: string,
        slot: string,
        blockNumber?: number
    ): Promise<ReadReply<string>> {
        return this.read(
            (lightClient) =>
                lightClient.getStorageAt(address, slot, blockNumber),
            (value) => value
        );
    }

    public getBalance(
        address: string,
        blockNumber?: number
    ): Promise<ReadReply<string>> {
        return this.read(
            (lightClient) => lightClient.getBalance(address, blockNumber),
            (value) => value.toString()
        );
    }

    public getTransactionCount(
        address: string,
        blockNumber?: number
    ): Promise<ReadReply<string>> {
        return this.read(
            (lightClient) =>
                lightClient.getTransactionCount(address, blockNumber),
            (value) => value.toString()
        );
    }

    public getCode(
        address: string,
        blockNumber?: number
    ): Promise<ReadReply<string>> {
        return this.read(
            (lightClient) => lightClient.getCode(address, blockNumber),
            (value) => value
        );
    }

    public subscribed(key: string, contract: string, nodeId: string): void {
        this.getLightClient().subscribed(key, contract, nodeId);
    }

    public unsubscribed(key: string): void {
        this.getLightClient().unsubscribed(key);
    }

    public pushed(
        key: string,
        message: unknown,
        receivedAt: number
    ): PushedReply {
        const result = this.getLightClient().pushed(key, message, receivedAt);
        return result.accepted
            ? { status: "accepted", timing: result.timing }
            : { status: "refused", error: serializeError(result.error) };
    }

    public servingChanged(
        nodeId: string | undefined,
        blockFloor: number | undefined
    ): void {
        this.getLightClient().servingChanged(nodeId, blockFloor);
    }

    /**
     * Stops admission and rejects every admitted read at once; each read's
     * later outcome is dropped. Repeated calls do nothing.
     */
    public closeAdmission(): void {
        if (this.admissionClosed) return;
        this.admissionClosed = true;
        const abandoned = new Error(
            "Light client shut down before the read finished"
        );
        for (const rejectCaller of this.admitted) rejectCaller(abandoned);
        this.admitted.clear();
    }

    public recordDetachedError(error: unknown): void {
        this.logger.error("Light client root caught a detached error", {
            error
        });
    }

    /**
     * Runs one read unless shutdown has begun, and says how it ended as the
     * provider needs to know: answered, left to the nodes, or failed.
     */
    private read<T, V>(
        operation: (lightClient: LightClient) => Promise<ProvenAnswer<T>>,
        toValue: (value: T) => V
    ): Promise<ReadReply<V>> {
        if (this.admissionClosed)
            return Promise.reject(new Error("Light client is shutting down"));
        const running = operation(this.getLightClient()).then(
            ({ value, block, source }): ReadReply<V> => ({
                status: "answered",
                value: toValue(value),
                block,
                source
            }),
            (error: unknown): ReadReply<V> =>
                error instanceof NotLocalError
                    ? { status: "notLocal", message: error.message }
                    : {
                          status: "failed",
                          reason: isProofRejection(error)
                              ? "proof rejected"
                              : "read failed",
                          error: serializeError(error)
                      }
        );
        return new Promise<ReadReply<V>>((resolve, reject) => {
            this.admitted.add(reject);
            void running
                .then(resolve, reject)
                .finally(() => this.admitted.delete(reject));
        });
    }

    private getLightClient(): LightClient {
        if (!this.lightClient)
            throw new Error("Light client root has not been initialized");
        return this.lightClient;
    }
}
