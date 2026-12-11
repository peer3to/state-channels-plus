// @spec-test-coverage-ignore: fixture support; executable evidence belongs to its calling test declarations.
import ChainReadsRpcMethods from "./ChainReadsRpcMethods";
import type { HarnessControlRpcShape } from "../../HarnessControlRpc";
import type AContractExecutor from "@/evm/contractExecutor/AContractExecutor";
import type { ContractExecutionResult } from "@/evm/contractExecutor/AContractExecutor";
import type RpcContractExecutor from "@/evm/contractExecutor/RpcContractExecutor";
import type EvmDiamondStateMachine from "@/evm/EvmDiamondStateMachine";
import MultiRpcProvider from "@/evm/p2pRuntime/rpcNodes/MultiRpcProvider";
import type P2PManager from "@/P2PManager";
import ANetworkRpcService from "@/rpc/network/ANetworkRpcService";
import type NetworkTransport from "@/transport/NetworkTransport";
import type { Bytes } from "@/types/types";
import { ChainReadFailedError } from "@/utils/chainRead";
import {
    AConsumerFacet__factory,
    type LocalDisputeExecutor,
    type StateChannelManagerInterface,
    type UtilityFacet
} from "@typechain-types";
import {
    BaseContract,
    type BaseContractMethod,
    type ContractRunner,
    ethers
} from "ethers";

/**
 * The chain reads the validators make (no local contract is read for them), plus
 * the state-proof walk the chain tier runs
 * (`AgreementManager.walkStateProofTiers`), the walk from a supplied start
 * included.
 */
export const CHAIN_READS = [
    "isAuditingDataOmissionAllowed",
    "isCorrectLatestState",
    "verifyBalanceInvariantCheckSnapshot",
    "validateTimeoutCalldataPostedProof",
    "isDisputeInboundHashValid",
    "hasStateProofHeaderMismatch",
    "verifyMilestones",
    "verifyMilestonesFromTrustedStart",
    "hasInvalidTimestamp",
    "reduce"
] as const satisfies readonly (keyof StateChannelManagerInterface)[];
export type ChainRead = (typeof CHAIN_READS)[number];

/**
 * Reads that must stay on the local dispute executor. Observing them shows
 * that no chain read happens.
 */
export const LOCAL_ONLY_READS = [
    "isInvalidBlockStructureInStateProof"
] as const satisfies readonly (keyof LocalDisputeExecutor &
    keyof StateChannelManagerInterface)[];
export type LocalOnlyRead = (typeof LOCAL_ONLY_READS)[number];

/**
 * Reads the local UtilityFacet must not serve (its checks binding hides them
 * by type; the runtime object still holds them): they go to the chain alone. The
 * runtime calls them directly (not through `staticCall`), so observing one
 * counts those calls too.
 */
export const REPLICATED_READS = [
    "isForkDisputed",
    "getOnChainSlashedParticipants",
    "getStateSnapshot",
    "getDisputeWindowCreationTimestamp",
    "getBlockCallDataCommitment",
    "getOnChainThresholdSet",
    "getParticipants",
    "getPendingParticipants",
    "isUncommittedInboundMessageBlock",
    "getWindowCommitments"
] as const satisfies readonly (keyof UtilityFacet &
    keyof StateChannelManagerInterface)[];
export type ReplicatedRead = (typeof REPLICATED_READS)[number];

/** Every read the service can observe. */
export type ObservableRead = ChainRead | LocalOnlyRead | ReplicatedRead;
const OBSERVABLE_READS: readonly ObservableRead[] = [
    ...CHAIN_READS,
    ...LOCAL_ONLY_READS,
    ...REPLICATED_READS
];

/**
 * How the next chain read fails. `revert`: the real contract runs the same
 * function with its ABI arguments cut off, so the EVM reverts in the ABI
 * decoder. `transport`: the call never gets a verdict - it goes to an RPC
 * endpoint that refuses the connection.
 */
export type ChainReadFault = "revert" | "transport";

/** Chain events a chain read can be served just before. */
export type ChainReadsEvent =
    | "InboundMessagesProcessed"
    | "BlockCalldataPosted"
    | "StateSnapshotUpdated";

/** What one side answered for one read, in call order. */
export type ChainReadSide = {
    reads: number;
    /** The boolean answer (a walk's `valid`), or null for another struct answer. */
    answers: (boolean | null)[];
    /** Messages of failed reads. */
    failures: string[];
    /** ethers error codes of failed reads ("" when the error has none). */
    failureCodes: string[];
};

export type ChainReadObservation = {
    local: ChainReadSide;
    chain: ChainReadSide;
};

/**
 * The chain reads of `readPinnedChainMembership` a fault can fail: the head
 * block read, the multicall (no answer), or the multicall answered by a
 * revert (its ABI arguments cut off, as in `ChainReadFault` `revert`).
 */
export type MembershipRead = "headBlock" | "multicall" | "multicallRevert";

type StaticCallArgs = unknown[];

type ObservedRead = {
    observation: ChainReadObservation;
    chainFault?: ChainReadFault;
    // chain reads that still pass before `chainFault` applies
    chainFaultSkips: number;
    chainBlockTag?: number;
    restore: () => void;
};

// A chain RPC endpoint that refuses connections (port 1 is never served).
const REFUSING_RPC_URL = "http://127.0.0.1:1";

const isDirectRead = (read: ObservableRead): boolean =>
    (REPLICATED_READS as readonly ObservableRead[]).includes(read);

const emptySide = (): ChainReadSide => ({
    reads: 0,
    answers: [],
    failures: [],
    failureCodes: []
});

/** A peer's local contract executor, which runs its local contracts. */
export function localExecutor(sm: {
    diamondStateMachine: unknown;
}): AContractExecutor {
    // Structural checks: importing these classes as values here closes an
    // import cycle through @/evm in some test entry orders.
    const machine = sm.diamondStateMachine as Partial<EvmDiamondStateMachine>;
    if (!machine.contractExecutor)
        throw new Error(
            "The local dispute executor does not run on an executor"
        );
    return machine.contractExecutor;
}

/** A peer's real connection to the executor runtime of its local dispute executor. */
export function localExecutorConnection(sm: { diamondStateMachine: unknown }) {
    const executor = localExecutor(sm) as RpcContractExecutor;
    if (!("contractExecutorRemoteRoot" in executor))
        throw new Error("The executor is not behind a runtime connection");
    // private: the executor client's connection to its runtime root
    return executor["contractExecutorRemoteRoot"];
}

/**
 * Route the local genesis hook calls through `handle`, which gets the call's
 * data and `forward` to run any data on the real executor at the call's
 * address. Returns the restore.
 */
export function interceptLocalGenesisHook(
    sm: { diamondStateMachine: unknown },
    handle: (
        data: Bytes,
        forward: (data: Bytes) => Promise<ContractExecutionResult>
    ) => Promise<ContractExecutionResult>
): () => void {
    const executor = localExecutor(sm);
    const simulateCall = executor.simulateCall.bind(executor);
    const selector =
        AConsumerFacet__factory.createInterface().getFunction(
            "openChannelGenesis"
        ).selector;
    executor.simulateCall = (data, contractAddress) =>
        ethers.hexlify(data).startsWith(selector)
            ? handle(data, (forwarded) =>
                  simulateCall(forwarded, contractAddress)
              )
            : simulateCall(data, contractAddress);
    return () => {
        executor.simulateCall = simulateCall;
    };
}

/**
 * Host-side observation of the chain reads (and of the local reads
 * that must not happen). Observation is record-only: every read is forwarded to
 * the real contract. Chain reads can be served from the chain state just
 * before a chosen event (a lagging chain view). One-shot faults make a chain
 * read fail through the real contract and connection.
 */
export class ChainReadsService extends ANetworkRpcService<
    ChainReadsRpcMethods,
    P2PManager<HarnessControlRpcShape>
> {
    private readonly observed = new Map<ObservableRead, ObservedRead>();
    // eth_blockNumber requests the nodes' sockets sent since counting began
    private blockNumberRequests = 0;
    private stopCountingRequests: (() => void)[] = [];
    private restoreMembershipReadFaults: (() => void)[] = [];

    constructor(p2pManager: P2PManager<HarnessControlRpcShape>) {
        super(
            p2pManager.rpcRouter,
            p2pManager.stateManager.logger.child({
                component: "HarnessChainReadsService"
            })
        );
    }

    get sm() {
        return this.p2pManager.stateManager;
    }

    public createRPCMethods(transport: NetworkTransport) {
        return new ChainReadsRpcMethods(transport, this);
    }

    /** Start record-only observation of `read` on both contracts. */
    public observe(read: ObservableRead): void {
        if (!OBSERVABLE_READS.includes(read))
            throw new Error("Invalid chain read selection");
        if (this.observed.has(read)) return;
        // the local contract that declares `read`. The narrowed checks binding
        // is the real UtilityFacet at runtime, so a chain getter that the type
        // hides is still found there and counted if anything calls it. A chain
        // read no local contract declares keeps a local side of zero reads.
        const local = [
            this.sm.diamondStateMachine.localDisputeExecutor,
            this.sm.diamondStateMachine.localUtilityChecks
        ].find(
            (contract): contract is typeof contract & BaseContract =>
                contract instanceof BaseContract &&
                contract.interface.hasFunction(read)
        );
        const chain: BaseContract = this.sm.stateChannelManagerContract;
        const entry: ObservedRead = {
            observation: { local: emptySide(), chain: emptySide() },
            chainFaultSkips: 0,
            restore: () => {}
        };
        const restoreLocal = local
            ? this.wrapStaticCall(local, read, (original, args) =>
                  this.localRead(entry, read, original, args)
              )
            : () => {};
        const restoreChain = this.wrapStaticCall(
            chain,
            read,
            (original, args) =>
                this.chainRead(entry, chain, read, original, args)
        );
        entry.restore = () => {
            restoreLocal();
            restoreChain();
        };
        this.observed.set(read, entry);
    }

    public observation(read: ObservableRead): ChainReadObservation {
        const { local, chain } = this.require(read).observation;
        const copy = (side: ChainReadSide): ChainReadSide => ({
            reads: side.reads,
            answers: [...side.answers],
            failures: [...side.failures],
            failureCodes: [...side.failureCodes]
        });
        return { local: copy(local), chain: copy(chain) };
    }

    /** Stop observing `read`; clears any pending fault or chain view. */
    public restore(read: ObservableRead): void {
        this.observed.get(read)?.restore();
        this.observed.delete(read);
    }

    /** The chain read after `skipReads` more chain reads fails. */
    public failNextChainRead(
        read: ObservableRead,
        fault: ChainReadFault,
        skipReads = 0
    ): void {
        const entry = this.require(read);
        entry.chainFault = fault;
        entry.chainFaultSkips = skipReads;
    }

    /**
     * Serve every later chain read of `read` from the chain state one block
     * before this channel's latest `event` log: the chain view lags the
     * newest block. Returns the block the reads are served at.
     */
    public async serveChainReadsBefore(
        read: ObservableRead,
        event: ChainReadsEvent
    ): Promise<number> {
        const entry = this.require(read);
        const contract: BaseContract = this.sm.stateChannelManagerContract;
        const logs = await contract.queryFilter(event, 0, "latest");
        const channelLogs = logs.filter(
            (log) => log.topics[1] === this.sm.channelId
        );
        const latest = channelLogs.at(-1);
        if (!latest) throw new Error(`serveChainReadsBefore: no ${event} log`);
        entry.chainBlockTag = latest.blockNumber - 1;
        return entry.chainBlockTag;
    }

    /**
     * Count the eth_blockNumber requests the runtime's provider sends to its
     * nodes, until restored. Each node's own heartbeat does not pass the
     * provider and is not counted.
     */
    public countBlockNumberRequests(): void {
        this.restoreBlockNumberCount();
        this.blockNumberRequests = 0;
        const provider = this.multiRpcProvider;
        const original = provider._send.bind(provider);
        provider._send = async (payload) => {
            for (const { method } of Array.isArray(payload)
                ? payload
                : [payload])
                if (method === "eth_blockNumber") this.blockNumberRequests++;
            return original(payload);
        };
        this.stopCountingRequests.push(() =>
            Reflect.deleteProperty(provider, "_send")
        );
    }

    public getBlockNumberRequestCount(): number {
        return this.blockNumberRequests;
    }

    public restoreBlockNumberCount(): void {
        for (const stop of this.stopCountingRequests.splice(0)) stop();
    }

    /** The newest head the serving node's own socket pushed, or null. */
    public servingNodeHead(): number | null {
        return this.multiRpcProvider.servingNodeHead() ?? null;
    }

    /** The head the serving node's socket pushed, whatever a stub hides from the runtime. */
    public pushedServingNodeHead(): number | null {
        const provider = this.multiRpcProvider;
        return (
            MultiRpcProvider.prototype.servingNodeHead.call(provider) ?? null
        );
    }

    /** The head the node answers a plain head request with. */
    public askNodeHead(): Promise<number> {
        return this.multiRpcProvider.getBlockNumber();
    }

    /** The head `readAtHead` pinned its read to. */
    public async readAtHead(atLeast?: number): Promise<number> {
        const { blockNumber } = await this.sm.eventSyncService.readAtHead(
            async () => 0,
            atLeast
        );
        return blockNumber;
    }

    /** Resolves once the event handler's read at a head at or past `target` returned. */
    public async readAtHeadReaching(target: number): Promise<number> {
        const reaching = Reflect.get(
            this.sm.eventHandler,
            "readAtHeadReaching"
        );
        const result = await Reflect.apply(reaching, this.sm.eventHandler, [
            target,
            async (blockTag: number) => blockTag
        ]);
        return result as number;
    }

    /**
     * The next head request of the runtime's provider fails once, as it does
     * when the provider has been stopped. The pushed head is hidden until
     * then, so a read at the head asks the node.
     */
    public failNextHeadRead(): void {
        const provider = this.multiRpcProvider;
        provider.servingNodeHead = () => undefined;
        provider.getBlockNumber = async () => {
            Reflect.deleteProperty(provider, "servingNodeHead");
            Reflect.deleteProperty(provider, "getBlockNumber");
            throw new ChainReadFailedError(
                new Error("stubbed head read failure")
            );
        };
    }

    /**
     * The next `times` `read` calls of `readPinnedChainMembership` fail as an
     * RPC outage does (the head block read or its multicall); other reads of
     * the provider and the contract are untouched. Restore with
     * `restoreMembershipReads`.
     */
    public failMembershipReads(read: MembershipRead, times: number): void {
        const service = this.sm.eventSyncService;
        const readMembership = service.readPinnedChainMembership;
        let isReading = false;
        let remaining = times;
        const fails = () => isReading && remaining-- > 0;
        service.readPinnedChainMembership = async (...args) => {
            isReading = true;
            try {
                return await readMembership.apply(service, args);
            } finally {
                isReading = false;
            }
        };
        this.restoreMembershipReadFaults.push(() => {
            service.readPinnedChainMembership = readMembership;
        });
        if (read === "headBlock") {
            const provider = this.multiRpcProvider;
            const getBlock = provider.getBlock.bind(provider);
            provider.getBlock = async (...args) => {
                if (fails()) throw new Error("stubbed head block read failure");
                return getBlock(...args);
            };
            this.restoreMembershipReadFaults.push(() =>
                Reflect.deleteProperty(provider, "getBlock")
            );
            return;
        }
        const contract: BaseContract = this.sm.stateChannelManagerContract;
        const previous = Object.getOwnPropertyDescriptor(contract, "multicall");
        const original = contract.getFunction("multicall");
        const method = (...args: StaticCallArgs) => original(...args);
        const descriptors = Object.getOwnPropertyDescriptors(original);
        Reflect.deleteProperty(descriptors, "staticCall");
        Object.defineProperties(method, descriptors);
        Object.defineProperty(method, "staticCall", {
            value: async (...args: StaticCallArgs) => {
                if (fails()) {
                    if (read === "multicall")
                        throw new Error("stubbed multicall read failure");
                    return this.runnerOf(contract).call!({
                        to: await contract.getAddress(),
                        data: original.fragment.selector
                    });
                }
                return original.staticCall(...args);
            },
            configurable: true,
            writable: true
        });
        Object.defineProperty(contract, "multicall", {
            value: method,
            configurable: true,
            writable: true
        });
        this.restoreMembershipReadFaults.push(() => {
            if (previous)
                Object.defineProperty(contract, "multicall", previous);
            else Reflect.deleteProperty(contract, "multicall");
        });
    }

    public restoreMembershipReads(): void {
        for (const restore of this.restoreMembershipReadFaults
            .splice(0)
            .reverse())
            restore();
    }

    /** Close the serving node's open WebSocket; the node reconnects. */
    public endServingSocket(): void {
        const provider = this.multiRpcProvider;
        const node = provider.nodes.find((candidate) => candidate.isConnected);
        // the node's open socket is private to its provider
        const connection: { socket: { websocket: { close(): void } } } =
            Reflect.get(node!, "connection");
        connection.socket.websocket.close();
    }

    get multiRpcProvider(): MultiRpcProvider {
        const provider = this.sm.stateChannelManagerContract.runner?.provider;
        if (!(provider instanceof MultiRpcProvider))
            throw new Error("Expected the runtime RPC node provider");
        return provider;
    }

    private require(read: ObservableRead): ObservedRead {
        const entry = this.observed.get(read);
        if (!entry) throw new Error(`Chain read ${read} is not observed`);
        return entry;
    }

    /**
     * Replace `contract[read]` with the real method whose `staticCall` goes
     * through `staticCall`. Returns the restore.
     */
    private wrapStaticCall(
        contract: BaseContract,
        read: ObservableRead,
        staticCall: (
            original: BaseContractMethod,
            args: StaticCallArgs
        ) => Promise<unknown>
    ): () => void {
        return this.replaceMethod(contract, read, (original) => {
            // the real method's helpers (`populateTransaction`, `fragment`,
            // ...) stay; only its `staticCall` is observed
            const method = (...args: StaticCallArgs) =>
                isDirectRead(read)
                    ? staticCall(original, args)
                    : original(...args);
            const descriptors = Object.getOwnPropertyDescriptors(original);
            Reflect.deleteProperty(descriptors, "staticCall");
            Object.defineProperties(method, descriptors);
            Object.defineProperty(method, "staticCall", {
                value: (...args: StaticCallArgs) => staticCall(original, args),
                configurable: true,
                writable: true
            });
            return method;
        });
    }

    /**
     * Install `replacement(original)` as `contract[name]`; the contract's
     * callers reach it through their usual property access. Returns the
     * restore.
     */
    private replaceMethod(
        contract: BaseContract,
        name: ObservableRead,
        replacement: (original: BaseContractMethod) => unknown
    ): () => void {
        const previous = Object.getOwnPropertyDescriptor(contract, name);
        const original = contract.getFunction(name);
        Object.defineProperty(contract, name, {
            value: replacement(original),
            configurable: true,
            writable: true
        });
        return () => {
            if (previous) Object.defineProperty(contract, name, previous);
            else Reflect.deleteProperty(contract, name);
        };
    }

    private async localRead(
        entry: ObservedRead,
        read: ObservableRead,
        original: BaseContractMethod,
        args: StaticCallArgs
    ): Promise<unknown> {
        const side = entry.observation.local;
        side.reads++;
        return this.record(side, async () => original.staticCall(...args));
    }

    private async chainRead(
        entry: ObservedRead,
        contract: BaseContract,
        read: ObservableRead,
        original: BaseContractMethod,
        args: StaticCallArgs
    ): Promise<unknown> {
        const side = entry.observation.chain;
        side.reads++;
        let fault = entry.chainFault;
        if (fault && entry.chainFaultSkips > 0) {
            entry.chainFaultSkips--;
            fault = undefined;
        } else entry.chainFault = undefined;
        return this.record(side, async () => {
            if (fault === "revert")
                return this.revertingCall(contract, read, args);
            if (fault === "transport")
                return this.refusedChainCall(contract, read, args);
            if (entry.chainBlockTag === undefined)
                return original.staticCall(...args);
            return original.staticCall(...args, {
                blockTag: entry.chainBlockTag
            });
        });
    }

    private async record(
        side: ChainReadSide,
        run: () => Promise<unknown>
    ): Promise<unknown> {
        try {
            const answer = await run();
            const value =
                (answer as { valid?: unknown } | null)?.valid ?? answer;
            side.answers.push(typeof value === "boolean" ? value : null);
            return answer;
        } catch (error) {
            side.failures.push(
                error instanceof Error ? error.message : String(error)
            );
            const code = ethers.isError(error, "CALL_EXCEPTION")
                ? error.code
                : ((error as { code?: unknown } | null)?.code ?? "");
            side.failureCodes.push(String(code));
            throw error;
        }
    }

    private runnerOf(contract: BaseContract): ContractRunner {
        const runner = contract.runner;
        if (!runner?.call) throw new Error("Contract runner cannot call");
        return runner;
    }

    /** The call's ABI arguments: a trailing overrides object (a `blockTag`) is no argument. */
    private abiArguments(
        contract: BaseContract,
        read: ObservableRead,
        args: StaticCallArgs
    ): StaticCallArgs {
        return args.slice(
            0,
            contract.interface.getFunction(read)!.inputs.length
        );
    }

    /** The same function with its ABI arguments cut off: a real EVM revert. */
    private async revertingCall(
        contract: BaseContract,
        read: ObservableRead,
        args: StaticCallArgs
    ): Promise<string> {
        const selector = ethers.dataSlice(
            contract.interface.encodeFunctionData(
                read,
                this.abiArguments(contract, read, args)
            ),
            0,
            4
        );
        return this.runnerOf(contract).call!({
            to: await contract.getAddress(),
            data: selector
        });
    }

    /** Send the read to an RPC endpoint that refuses the connection. */
    private async refusedChainCall(
        contract: BaseContract,
        read: ObservableRead,
        args: StaticCallArgs
    ): Promise<string> {
        const provider = this.runnerOf(contract).provider;
        if (!provider) throw new Error("Chain runner has no provider");
        const network = await provider.getNetwork();
        const refusing = new ethers.JsonRpcProvider(REFUSING_RPC_URL, network, {
            staticNetwork: network
        });
        try {
            return await refusing.call({
                to: await contract.getAddress(),
                data: contract.interface.encodeFunctionData(
                    read,
                    this.abiArguments(contract, read, args)
                )
            });
        } finally {
            refusing.destroy();
        }
    }
}
