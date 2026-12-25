// @spec-test-coverage-ignore: fixture support; executable evidence belongs to its calling test declarations.
import ChainReadsRpcMethods from "./ChainReadsRpcMethods";
import { getCarriedCallIndices } from "./multicallCalls";
import type { HarnessControlRpcShape } from "../../HarnessControlRpc";
import type AContractExecutor from "@/evm/contractExecutor/AContractExecutor";
import type { ContractExecutionResult } from "@/evm/contractExecutor/AContractExecutor";
import type RpcContractExecutor from "@/evm/contractExecutor/RpcContractExecutor";
import type EvmDiamondStateMachine from "@/evm/EvmDiamondStateMachine";
import { ChainReadFailedError } from "@/evm/p2pRuntime/rpcNodes/ChainReadFailedError";
import MultiRpcProvider from "@/evm/p2pRuntime/rpcNodes/MultiRpcProvider";
import type P2PManager from "@/P2PManager";
import ANetworkRpcService from "@/rpc/network/ANetworkRpcService";
import type NetworkTransport from "@/transport/NetworkTransport";
import type { Bytes } from "@/types/types";
import { reportFatal } from "@/utils/reportFatal";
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
    "isBalanceInvariantBroken",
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
    "getStateSnapshotAndForkDispute",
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

/** The message prefix of a chain read no RPC provider answered (`ChainReadFailedError`). */
export const CHAIN_READ_FAILED_MESSAGE = "chain read failed";

/**
 * How the next chain read fails. `revert`: the real contract runs the same
 * function with its ABI arguments cut off, so the EVM reverts in the ABI
 * decoder. `transport`: the call never gets a verdict - it goes to an RPC
 * endpoint that refuses the connection, and fails fatally as the provider
 * fails a read no node answers.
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
 * The chain reads of `readChainMembership` a fault can fail: the head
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

const isDirectRead = (read: string): boolean =>
    (REPLICATED_READS as readonly string[]).includes(read);

/** A call's selector alone: its ABI arguments cut off, a real EVM revert. */
const cutArguments = (data: string): string => ethers.dataSlice(data, 0, 4);

/**
 * The failure of a chain read no provider answered, as the provider makes it
 * (`MultiRpcProvider.failRead`): reported to the runtime's fatal handler, for
 * the caller to throw. A read of the runtime is never one the provider leaves
 * unreported (those are its own gas estimate and proof requests).
 */
export const failedChainRead = (cause: unknown): ChainReadFailedError =>
    reportFatal(new ChainReadFailedError(cause));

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
    private isMulticallObserved = false;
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

    /**
     * Start record-only observation of `read` on both contracts. A chain
     * multicall that carries the read counts as a read of it; a fault or a
     * lagging view of a carried read applies to the whole multicall.
     */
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
        this.observeMulticall(chain);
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
     * The next head request of the runtime's provider fails once, as it does
     * when no node answers it.
     */
    public failNextHeadRead(): void {
        const provider = this.multiRpcProvider;
        provider.getBlockNumber = async () => {
            Reflect.deleteProperty(provider, "getBlockNumber");
            throw failedChainRead(new Error("stubbed head read failure"));
        };
    }

    /** Whether the head read failure `failNextHeadRead` armed is still to fail a read. */
    public isHeadReadFailurePending(): boolean {
        return Object.prototype.hasOwnProperty.call(
            this.multiRpcProvider,
            "getBlockNumber"
        );
    }

    /**
     * The next `times` `read` calls of `readChainMembership` fail as an
     * RPC outage does (the head block read or its multicall); other reads of
     * the provider and the contract are untouched. Restore with
     * `restoreMembershipReads`.
     */
    public failMembershipReads(read: MembershipRead, times: number): void {
        const service = this.sm.eventSyncService;
        const readMembership = service.readChainMembership;
        let isReading = false;
        let remaining = times;
        const fails = () => isReading && remaining-- > 0;
        service.readChainMembership = async (...args) => {
            isReading = true;
            try {
                return await readMembership.apply(service, args);
            } finally {
                isReading = false;
            }
        };
        this.restoreMembershipReadFaults.push(() => {
            service.readChainMembership = readMembership;
        });
        if (read === "headBlock") {
            const provider = this.multiRpcProvider;
            const getBlock = provider.getBlock.bind(provider);
            provider.getBlock = async (...args) => {
                if (fails())
                    throw failedChainRead(
                        new Error("stubbed head block read failure")
                    );
                return getBlock(...args);
            };
            this.restoreMembershipReadFaults.push(() =>
                Reflect.deleteProperty(provider, "getBlock")
            );
            return;
        }
        const contract: BaseContract = this.sm.stateChannelManagerContract;
        this.restoreMembershipReadFaults.push(
            this.wrapStaticCall(
                contract,
                "multicall",
                async (original, args) => {
                    if (!fails()) return original.staticCall(...args);
                    if (read === "multicall")
                        throw failedChainRead(
                            new Error("stubbed multicall read failure")
                        );
                    return this.runnerOf(contract).call!({
                        to: await contract.getAddress(),
                        data: original.fragment.selector
                    });
                }
            )
        );
    }

    public restoreMembershipReads(): void {
        for (const restore of this.restoreMembershipReadFaults
            .splice(0)
            .reverse())
            restore();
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
     * Routes every chain multicall through `chainMulticall`, once: with no
     * observed read carried it only forwards.
     */
    private observeMulticall(chain: BaseContract): void {
        if (this.isMulticallObserved) return;
        this.isMulticallObserved = true;
        this.wrapStaticCall(chain, "multicall", (original, args) =>
            this.chainMulticall(chain, original, args)
        );
    }

    /**
     * Replace `contract[read]` with the real method whose `staticCall` goes
     * through `staticCall`. Returns the restore.
     */
    private wrapStaticCall(
        contract: BaseContract,
        read: ObservableRead | "multicall",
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
     * callers reach it through their usual property access. `original` is the
     * replacement installed before when it serves `staticCall`, so
     * replacements stack. Returns the restore.
     */
    private replaceMethod(
        contract: BaseContract,
        name: ObservableRead | "multicall",
        replacement: (original: BaseContractMethod) => unknown
    ): () => void {
        const previous = Object.getOwnPropertyDescriptor(contract, name);
        const original: BaseContractMethod = previous?.value?.staticCall
            ? previous.value
            : contract.getFunction(name);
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
        const fault = this.takeChainFault(entry);
        return this.record(side, async () => {
            const data = contract.interface.encodeFunctionData(
                read,
                this.abiArguments(contract, read, args)
            );
            if (fault === "revert")
                return this.runnerOf(contract).call!({
                    to: await contract.getAddress(),
                    data: cutArguments(data)
                });
            if (fault === "transport")
                return this.refusedChainCall(contract, data);
            if (entry.chainBlockTag === undefined)
                return original.staticCall(...args);
            return original.staticCall(...args, {
                blockTag: entry.chainBlockTag
            });
        });
    }

    /**
     * One chain multicall: a read of each observed read it carries. One
     * carried read's fault fails the whole multicall, so every carried read
     * records the failure.
     */
    private async chainMulticall(
        contract: BaseContract,
        original: BaseContractMethod,
        args: StaticCallArgs
    ): Promise<unknown> {
        const calls = args[0] as string[];
        const carried = [...this.observed].flatMap(([read, entry]) =>
            getCarriedCallIndices(contract, calls, read).map((index) => ({
                read,
                index,
                blockTag: entry.chainBlockTag,
                side: entry.observation.chain,
                fault: this.takeChainFault(entry)
            }))
        );
        for (const { side } of carried) side.reads++;
        let results: string[];
        try {
            if (carried.some(({ fault }) => fault === "transport"))
                await this.refusedChainCall(
                    contract,
                    contract.interface.encodeFunctionData("multicall", [calls])
                );
            const cut = new Set(
                carried
                    .filter(({ fault }) => fault === "revert")
                    .map(({ index }) => index)
            );
            const blockTags = carried.flatMap(({ blockTag }) => blockTag ?? []);
            results = (await original.staticCall(
                calls.map((data, index) =>
                    cut.has(index) ? cutArguments(data) : data
                ),
                ...args.slice(1),
                ...(blockTags.length > 0
                    ? [{ blockTag: Math.min(...blockTags) }]
                    : [])
            )) as string[];
        } catch (error) {
            for (const { side } of carried) this.recordFailure(side, error);
            throw error;
        }
        for (const { read, index, side } of carried) {
            const decoded = contract.interface.decodeFunctionResult(
                read,
                results[index]
            );
            this.recordAnswer(
                side,
                decoded.length === 1 ? decoded[0] : decoded
            );
        }
        return results;
    }

    /** The fault of this chain read, once the reads to skip passed. */
    private takeChainFault(entry: ObservedRead): ChainReadFault | undefined {
        const fault = entry.chainFault;
        if (fault && entry.chainFaultSkips > 0) {
            entry.chainFaultSkips--;
            return undefined;
        }
        entry.chainFault = undefined;
        return fault;
    }

    private async record(
        side: ChainReadSide,
        run: () => Promise<unknown>
    ): Promise<unknown> {
        try {
            const answer = await run();
            this.recordAnswer(side, answer);
            return answer;
        } catch (error) {
            this.recordFailure(side, error);
            throw error;
        }
    }

    private recordAnswer(side: ChainReadSide, answer: unknown): void {
        const value = (answer as { valid?: unknown } | null)?.valid ?? answer;
        side.answers.push(typeof value === "boolean" ? value : null);
    }

    /** A read no provider answered records the code of its cause. */
    private recordFailure(side: ChainReadSide, error: unknown): void {
        side.failures.push(
            error instanceof Error ? error.message : String(error)
        );
        const coded =
            error instanceof ChainReadFailedError ? error.cause : error;
        side.failureCodes.push(
            String((coded as { code?: unknown } | null)?.code ?? "")
        );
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

    /**
     * Send `data` to an RPC endpoint that refuses the connection: a contract
     * read no node answers, which the provider reports itself.
     */
    private async refusedChainCall(
        contract: BaseContract,
        data: string
    ): Promise<never> {
        const provider = this.runnerOf(contract).provider;
        if (!provider) throw new Error("Chain runner has no provider");
        const network = await provider.getNetwork();
        const refusing = new ethers.JsonRpcProvider(REFUSING_RPC_URL, network, {
            staticNetwork: network
        });
        let cause: unknown;
        try {
            await refusing.call({ to: await contract.getAddress(), data });
            cause = new Error("the refusing RPC endpoint answered");
        } catch (error) {
            cause = error;
        } finally {
            refusing.destroy();
        }
        throw failedChainRead(cause);
    }
}
