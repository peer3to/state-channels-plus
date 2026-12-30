// @spec-test-coverage-ignore: test-owned light client provider over a peer3 node; executable evidence belongs to its calling test declarations
import { CHAIN_GAS_ANSWERS } from "./chainGasAnswers";
import {
    CHAIN_GAS_PROBES,
    creationCodeOf,
    type ChainGasAnswers,
    type ChainGasProbeName
} from "./ChainGasProbes";
import { LightClientNodeFixture } from "./LightClientNodeFixture";
import type { EvmCustomPrecompileManifest } from "@/evm/EvmCustomPrecompiles";
import type { GasEstimateRecord } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientCounters";
import {
    LIGHT_CLIENT_METHODS,
    type LightClientStorageBlock
} from "@/evm/p2pRuntime/rpcNodes/lightClient/lightClientWire";
import LightClientRpcProvider from "@/evm/p2pRuntime/rpcNodes/LightClientRpcProvider";
import { createRpcNodesProvider } from "@/index";
import type { LogEntry } from "@/utils/logging/Logger";
import type { RpcNodeProxy } from "@test/fixtures/node/RpcNodeProxy";
import { recordingLogger } from "@test/fixtures/node/RpcNodesFixture";
import {
    answerMethodsWithout,
    isLightClientMethod
} from "@test/fixtures/node/RpcNodeWithoutLightClient";
import { restoreClock, stageBlockTime } from "@test/fixtures/StagedClock";
import { waitFor } from "@test/utils/waitFor";
import { toBeHex, type Interface } from "ethers";
import { ethers } from "hardhat";

/** A channel id, which the partition contract logs as its second topic. */
export const CHANNEL_A = toBeHex(0xa1, 32);
/** How often the node seals a block. */
const NODE_BLOCK_TIME_MS = 2_000;
/** A slot the partition contract writes to make a block, which no test reads. */
export const FILLER_SLOT = 99;

/**
 * The SDK's RPC provider over a peer3 node of this test's own, which serves
 * the light client endpoints. A proxy sits between the provider and the node,
 * so a test sees what the provider asked the node and can answer in the
 * node's place.
 */
export class LightClientProviderFixture {
    readonly node: LightClientNodeFixture;
    /** Between the provider and the endpoint it was given first. */
    readonly proxy: RpcNodeProxy;
    /** One per endpoint the provider was given, in its order; the first is {@link proxy}. */
    readonly proxies: readonly RpcNodeProxy[];
    readonly provider: LightClientRpcProvider;
    /** Everything the provider logged. */
    private readonly logged: () => LogEntry[];
    private readonly disposeLogger: () => void;

    private constructor(
        node: LightClientNodeFixture,
        proxies: RpcNodeProxy[],
        provider: LightClientRpcProvider,
        logged: () => LogEntry[],
        disposeLogger: () => void
    ) {
        this.node = node;
        this.proxies = proxies;
        this.proxy = proxies[0];
        this.provider = provider;
        this.logged = logged;
        this.disposeLogger = disposeLogger;
    }

    /**
     * Starts the node and the provider, over `endpoints` endpoints to the
     * node (one when unset), each behind a proxy of its own. With
     * `withoutEndpoints`, the first proxy answers `rpc_methods` with the
     * node's list less the light client methods, as a node without them
     * would; with `withoutWatch`, less only the watch of keys, as a node
     * from before it would.
     */
    static async start(
        options: {
            withoutEndpoints?: boolean;
            withoutWatch?: boolean;
            endpoints?: number;
            /** Ask the node every read the light client answers too, and count how they match. */
            comparesReads?: boolean;
            /** Run the light client root in a worker; the run's `LIGHT_CLIENT_DEDICATED_THREAD` (a worker if unset) when unset. */
            dedicatedThread?: boolean;
            /** Give the provider's configuration no placement at all, so that the SDK's default decides; wins over `dedicatedThread` and the run's setting. */
            withoutPlacement?: boolean;
            /** The application's precompiles, which the light client's EVM runs. */
            customPrecompiles?: EvmCustomPrecompileManifest[];
        } = {}
    ): Promise<LightClientProviderFixture> {
        const node = await LightClientNodeFixture.start();
        try {
            await node.firstBlockSealed();
            // as a runtime's Clock measures it on this chain, without its reads through the provider
            await stageBlockTime(NODE_BLOCK_TIME_MS);
            const proxies: RpcNodeProxy[] = [];
            for (let index = 0; index < (options.endpoints ?? 1); index++)
                proxies.push(await node.proxyToNode());
            const [proxy] = proxies;
            if (options.withoutEndpoints || options.withoutWatch) {
                const { methods } = (await node.provider.send(
                    "rpc_methods",
                    []
                )) as { methods: string[] };
                answerMethodsWithout(proxy, methods, (method) =>
                    options.withoutEndpoints
                        ? isLightClientMethod(method)
                        : method === LIGHT_CLIENT_METHODS.watch
                );
            }
            const { logger, entries } = recordingLogger("debug");
            const provider = await createRpcNodesProvider(
                {
                    PROVIDER_URL: proxy.url,
                    PROVIDER_URLS: proxies.map(({ url }) => url),
                    LIGHT_CLIENT_COMPARE_READS: options.comparesReads ?? false,
                    // as the test config: a worker, unless the runner says otherwise
                    ...(options.withoutPlacement
                        ? {}
                        : {
                              LIGHT_CLIENT_DEDICATED_THREAD:
                                  options.dedicatedThread ??
                                  process.env.LIGHT_CLIENT_DEDICATED_THREAD !==
                                      "false"
                          })
                },
                logger,
                undefined,
                options.customPrecompiles
            );
            if (!(provider instanceof LightClientRpcProvider))
                throw new Error("Expected the light client provider");
            return new LightClientProviderFixture(
                node,
                proxies,
                provider,
                entries,
                () => logger.dispose()
            );
        } catch (error) {
            await node.stop();
            await restoreClock();
            throw error;
        }
    }

    async stop(): Promise<void> {
        this.provider.destroy();
        this.disposeLogger();
        await this.node.stop();
        await restoreClock();
    }

    /** Deploys `SimpleNumberStorage`; its lowercase address. */
    async deployNumberStorage(): Promise<string> {
        const factory = await ethers.getContractFactory("SimpleNumberStorage");
        return this.node.deploy(factory.bytecode);
    }

    /**
     * Estimates the gas of the probe `name` through the provider, which
     * compares its reads, and gives the record it kept with what the gas test
     * node recorded for the probe.
     */
    async estimateProbe(name: ChainGasProbeName): Promise<{
        record: GasEstimateRecord;
        recorded: ChainGasAnswers["answers"][ChainGasProbeName];
    }> {
        const { tx, recorded } = await this.probe(name);
        const before = this.provider.gasEstimates.length;
        await this.provider.send("eth_estimateGas", [tx]);
        const [record] = this.provider.gasEstimates.slice(before);
        return { record, recorded };
    }

    /**
     * The estimate request of the probe `name`, with a contract deployed for
     * it when it has code, and what the gas test node recorded for it.
     */
    async probe(name: ChainGasProbeName): Promise<{
        tx: { from: string; to: string; data: string; gasPrice: string };
        recorded: ChainGasAnswers["answers"][ChainGasProbeName];
    }> {
        const probe: (typeof CHAIN_GAS_PROBES)[ChainGasProbeName] =
            CHAIN_GAS_PROBES[name];
        const to =
            "to" in probe
                ? probe.to
                : await this.node.deploy(
                      creationCodeOf(probe.runtime),
                      10_000_000n
                  );
        return {
            tx: {
                // the node's legacy transactions name a gas price
                from: this.node.senderAddress,
                to,
                data: probe.data,
                gasPrice: "0x2540be400"
            },
            recorded: CHAIN_GAS_ANSWERS.answers[name]
        };
    }

    /** Deploys a contract that returns BLOCKHASH of the word it is called with; its lowercase address. */
    async deployBlockHashProbe(): Promise<string> {
        return await this.node.deploy(
            creationCodeOf("0x6000354060005260206000f3"),
            10_000_000n
        );
    }

    /** The error of `revertWithMessage("not today")` on the number storage at `address`, read through the provider. */
    async revertOf(address: string, abi: Interface): Promise<unknown> {
        return await this.provider
            .call({
                to: address,
                data: abi.encodeFunctionData("revertWithMessage", ["not today"])
            })
            .then(
                () => {
                    throw new Error("The call was expected to revert");
                },
                (error: unknown) => error
            );
    }

    /** The messages the provider logged at info level, in order. */
    loggedInfoMessages(): string[] {
        return this.logged()
            .filter((entry) => entry.level === "info")
            .map((entry) => entry.message);
    }

    /** Everything the provider logged at error level. */
    loggedErrors(): LogEntry[] {
        return this.logged().filter((entry) => entry.level === "error");
    }

    /** The messages the provider logged at error level, in order. */
    loggedErrorMessages(): string[] {
        return this.loggedErrors().map((entry) => entry.message);
    }

    /** Everything the provider logged as a warning. */
    loggedWarnings(): LogEntry[] {
        return this.logged().filter((entry) => entry.level === "warn");
    }

    /** The messages the provider logged as warnings, in order. */
    loggedWarningMessages(): string[] {
        return this.loggedWarnings().map((entry) => entry.message);
    }

    /**
     * Has the provider follow `channelId` of `contract` and resolves with the
     * number of the first block pushed to it: every later block is pushed
     * too.
     */
    follow(contract: string, channelId: string): Promise<number> {
        const pushed = this.nextPushedBlock();
        this.provider.followChannel(contract, channelId);
        return pushed;
    }

    /**
     * Has the provider follow the other `channelId` of the `contract` it
     * follows already, which opens a new subscription of the contract, and
     * resolves with the number of a block that one pushed.
     */
    async followOnNewSubscription(
        contract: string,
        channelId: string
    ): Promise<number> {
        const { subscribe } = LIGHT_CLIENT_METHODS;
        const subscribesBefore = this.forwardedCount(subscribe);
        this.provider.followChannel(contract, channelId);
        // the old subscription ended before the new one was asked for
        await waitFor(() => this.forwardedCount(subscribe) > subscribesBefore);
        return this.nextPushedBlock();
    }

    /**
     * Has the provider follow `contract` for itself, the subscription that
     * takes watched keys, with the whole storage of `wholeContracts` and the
     * `slots` of `contract`, and
     * resolves with the number of the first block pushed after it: the
     * subscription has then had its first message.
     */
    followContract(
        contract: string,
        wholeContracts: readonly string[] = [],
        slots: readonly string[] = []
    ): Promise<number> {
        const pushed = this.nextPushedBlock();
        this.provider.followContract(contract, wholeContracts, slots);
        return pushed;
    }

    /**
     * Runs `read` with the number of the node's newest block. The node seals
     * blocks on its own: a run during which one was sealed is repeated.
     */
    async readAtOneBlock<T>(read: (at: number) => Promise<T>): Promise<T> {
        for (;;) {
            const at = await this.node.headNumber();
            const result = await read(at);
            if ((await this.node.headNumber()) === at) return result;
        }
    }

    /** Resolves with the number of the next block pushed to the provider's socket. */
    async nextPushedBlock(): Promise<number> {
        const pushedBefore = this.pushedBlockNumbers().length;
        await waitFor(() => this.pushedBlockNumbers().length > pushedBefore);
        return this.pushedBlockNumbers()[pushedBefore];
    }

    /** Resolves once block `number` was pushed to the provider's socket. */
    async pushedThrough(number: number): Promise<void> {
        await waitFor(() =>
            this.pushedBlockNumbers().some((pushed) => pushed >= number)
        );
    }

    /** Reads `slot` of `contract`, proven by a read proof, and waits for a later block. */
    async readThenAdvance(contract: string, slot: number): Promise<void> {
        await this.provider.getStorage(contract, slot);
        const between = await this.node.readWriteLog(
            contract,
            CHANNEL_A,
            5,
            FILLER_SLOT,
            0
        );
        await this.pushedThrough(between.blockNumber);
    }

    /**
     * Reads `slot` of `contract` twice with a block between: the first read is
     * proven by a read proof, and the repeat at a later block is watched. Returns
     * the repeat's answer.
     */
    async readTwice(contract: string, slot: number): Promise<string> {
        await this.readThenAdvance(contract, slot);
        return await this.provider.getStorage(contract, slot);
    }

    /** How many requests of `methods` the provider sent its endpoints. */
    forwardedCount(...methods: string[]): number {
        return this.proxies.reduce(
            (count, proxy) =>
                methods.reduce(
                    (sum, method) => sum + proxy.forwardedCount(method),
                    count
                ),
            0
        );
    }

    /** The numbers of the blocks pushed to the provider's socket, in order; a subscription's end carries none. */
    private pushedBlockNumbers(): number[] {
        return this.proxy.sentNotifications
            .filter(
                ({ method }) => method === LIGHT_CLIENT_METHODS.notification
            )
            .map(
                ({ params }) =>
                    (params as { result?: LightClientStorageBlock }).result
            )
            .filter((block) => block !== undefined)
            .map((block) => Number(block.header.number));
    }

    /** How many of the reads the light client may answer the provider sent to its endpoint. */
    forwardedReadCount(): number {
        return [
            "eth_call",
            "eth_getStorageAt",
            "eth_getCode",
            "eth_getBalance",
            "eth_getTransactionCount"
        ].reduce((count, method) => count + this.forwardedCount(method), 0);
    }
}

/** The gas the chain's prices give the estimate `record` kept; throws when it kept none. */
export function chainGasOf(record: GasEstimateRecord): number {
    if (record.local.kind !== "estimate")
        throw new Error(
            `The simulation gave no estimate: ${JSON.stringify(record.local)}`
        );
    return record.local.gas;
}
