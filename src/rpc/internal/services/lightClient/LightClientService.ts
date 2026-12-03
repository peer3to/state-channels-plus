import { LightClientRpcMethods } from "./LightClientRpcMethods";
import type { RemoteRoot } from "../../RemoteRoot";
import type { LightClientHostRoot } from "../../roots/LightClientHostRoot";
import { ShutdownAdmission } from "../../ShutdownAdmission";
import type { ContractExecutorInitialization } from "../contractExecutor/ContractExecutorService";
import { resolveCustomPrecompiles } from "@/evm/EvmCustomPrecompiles";
import type {
    LightClient,
    NodeId,
    LocalCallOutcome,
    LocalEstimateOutcome,
    ProvenAnswer
} from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClient";
import type {
    PushedReply,
    ReadReply,
    RemoteLocalCall,
    RemoteLocalEstimate
} from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientBoundary";
import { LIGHT_CLIENT_CHAINS } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientChain";
import type {
    ContractAddress,
    SubscriptionKey
} from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientSubscriptions";
import { NotLocalError } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientUnavailableError";
import { AInternalRpcService } from "@/rpc/internal/AInternalRpcService";
import { serializeError } from "@/rpc/internal/errorWire";
import type { InternalRpcRouter } from "@/rpc/router/InternalRpcRouter";
import type InternalTransport from "@/transport/InternalTransport";
import type { Logger } from "@/utils";

/** What the root starts with. */
export type LightClientInitialization = {
    /** The {@link LightClientChain.name} of the chain the nodes serve. */
    chain: string;
    /** The application's precompiles, which the light client's EVM runs. */
    customPrecompiles: ContractExecutorInitialization["customPrecompiles"];
};

/** Whether `error` is a storage proof that did not prove what it was given for, also one that crossed a port. */
function isProofRejection(error: unknown): boolean {
    return error instanceof Error && error.name === "StorageProofError";
}

export class LightClientService extends AInternalRpcService<LightClientRpcMethods> {
    private lightClient?: LightClient;
    private readonly admission = new ShutdownAdmission(
        "Light client is shutting down",
        "Light client shut down before the read finished"
    );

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

    public async init(request: LightClientInitialization): Promise<void> {
        const chain = LIGHT_CLIENT_CHAINS.get(request.chain);
        if (!chain)
            throw new Error(`Unknown light client chain '${request.chain}'`);
        // Loaded here, not at import: the light client brings the EVM's
        // module graph, which only a provider that answers reads pays for.
        const { LightClient } = await import(
            "@/evm/p2pRuntime/rpcNodes/lightClient/LightClient"
        );
        const customPrecompiles = await resolveCustomPrecompiles(
            request.customPrecompiles,
            this.logger,
            // Local-only: custom precompiles parent their child roots here.
            this.router.rpcRoot
        );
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
            precompileStub: chain.precompileStub,
            gasPricing: chain.gasPricing,
            blockHashWindow: chain.blockHashWindow,
            customPrecompiles,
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
                                : BigInt(request.value),
                        gas:
                            request.gas === undefined
                                ? undefined
                                : BigInt(request.gas)
                    },
                    blockNumber
                ),
            (outcome) => outcome
        );
    }

    public estimateGas(
        request: RemoteLocalEstimate,
        blockNumber?: number
    ): Promise<ReadReply<LocalEstimateOutcome>> {
        return this.read(
            (lightClient) =>
                lightClient.estimateGas(
                    {
                        ...request,
                        value:
                            request.value === undefined
                                ? undefined
                                : BigInt(request.value),
                        gas:
                            request.gas === undefined
                                ? undefined
                                : BigInt(request.gas)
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

    public subscribed(
        key: SubscriptionKey,
        contract: ContractAddress,
        nodeId: NodeId
    ): void {
        this.getLightClient().subscribed(key, contract, nodeId);
    }

    public unsubscribed(key: SubscriptionKey): void {
        this.getLightClient().unsubscribed(key);
    }

    public pushed(
        key: SubscriptionKey,
        message: unknown,
        receivedAt: number
    ): PushedReply {
        const result = this.getLightClient().pushed(key, message, receivedAt);
        return result.accepted
            ? { status: "accepted", timing: result.timing }
            : { status: "refused", error: serializeError(result.error) };
    }

    public servingChanged(
        nodeId: NodeId | undefined,
        blockFloor: number | undefined
    ): void {
        this.getLightClient().servingChanged(nodeId, blockFloor);
    }

    /** Rejects every admitted read at once and admits no more. */
    public closeAdmission(): void {
        this.admission.close();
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
        return this.admission.admit(() =>
            operation(this.getLightClient()).then(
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
            )
        );
    }

    private getLightClient(): LightClient {
        if (!this.lightClient)
            throw new Error("Light client root has not been initialized");
        return this.lightClient;
    }
}
