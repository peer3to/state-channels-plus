import {
    ChainGasMeter,
    transactionProofSize,
    type FeeFields,
    chainOpcodes,
    chainPrecompiles,
    effectiveGas
} from "./ChainGasModel";
import {
    calldataFloor,
    intrinsicGas,
    type AccessListEntry
} from "./IntrinsicGas";
import type { ChainGasPricing } from "./LightClientChain";
import type { PushedBlockTiming } from "./LightClientCounters";
import { LightClientState } from "./LightClientState";
import type {
    ContractAddress,
    SubscriptionKey
} from "./LightClientSubscriptions";
import {
    LightClientUnavailableError,
    NotLocalError
} from "./LightClientUnavailableError";
import type { ProvenAccount } from "./proof/AAccountProofVerifier";
import type AProvenStateReader from "./proof/AProvenStateReader";
import type {
    AccountStateRead,
    BlockEnvironment,
    ProvenAccountState,
    ProvenBlock
} from "./proof/AProvenStateReader";
import type APushedPartition from "./proof/APushedPartition";
import type { EvmNativeCustomPrecompile } from "@/evm/EvmCustomPrecompiles";
import { createEvm } from "@/evm/EvmFactory";
import type { Logger } from "@/utils/logging/Logger";
import { Mutex } from "@/utils/Mutex";
import type { EVM, EVMOpts } from "@ethereumjs/evm";
import { Address } from "@ethereumjs/util";
import { getBytes, hexlify, toBeHex, zeroPadValue } from "ethers";

/**
 * Most passes one read makes: each pass runs on what was proven so far and
 * names the state it still lacks.
 * The value was chosen, not measured or derived.
 */
const MAX_DISCOVERY_PASSES = 256;

/** Lets the event loop run its other work before the caller goes on. */
function yieldToEventLoop(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

const BLOCKHASH = 0x40;
/**
 * AUTH and AUTHCALL of EIP-3074, which was withdrawn: this `@ethereumjs/evm`
 * still enables them under Prague, but no chain defines them, Frontier's
 * Osaka included. The local EVMs drop them, so a call that runs one fails as
 * an invalid opcode, as on the chain.
 */
const WITHDRAWN_OPCODES = [0xf6, 0xf7];
const BLOCKHASH_GAS = 20;
/**
 * Most block hashes one read proves for the block it runs at, so that a call that asks for many does not ask a node for each.
 * The value was chosen, not measured or derived.
 */
const MAX_PROVEN_BLOCK_HASHES = 256;

/** The name the provider gives a node; the light client knows nodes by it only. */
export type NodeId = string;

/** What the chain access tells the light client as it changes. */
export type ServingState = {
    /** The node the chain access sends its requests to now. */
    node?: NodeId;
    /** The highest block that node has shown the chain access. */
    blockFloor?: number;
    /** The chain's block time: the longest a read waits for that node to push the block at the floor. */
    blockTimeMs: number;
};

/** The state one subscription on a socket of the node `node` pushed, for the contract it follows. */
type Subscription = {
    contract: ContractAddress;
    node: NodeId;
    partition: APushedPartition;
};

/** A block a subscription pushed, with the block values a call reads at it. */
type PushedBlock = { block: ProvenBlock; environment: BlockEnvironment };

/** What a node proved for one read, kept so that each pass can fill it again. */
type Fetched = { read: AccountStateRead; proven: ProvenAccountState };

/** The hash the node knows a block by ({@link ProvenBlock.hash}). */
type BlockHash = string;
/** A lowercase 0x-prefixed account address. */
type AccountAddress = string;
/** An account's address and one of its storage slots, as `address:slot` in lowercase hex. */
type SlotId = string;

/** A state and the block it was proven at. */
type HeldState = { state: LightClientState; block?: ProvenBlock };

/** One pass's way to read: an EVM pass over the block's environment, or a plain read in one synchronous stretch. */
type Pass<T> =
    | {
          kind: "evm";
          read: (environment: BlockEnvironment) => Promise<T>;
      }
    | { kind: "plain"; read: (state: LightClientState) => T };

/** What one pass came to: the answer, or the state it still lacks and the block hashes being proven for it. */
type PassResult<T> =
    | { answer: ProvenAnswer<T> }
    | { undecided: AccountStateRead[]; provingHashes: Promise<string>[] };

/**
 * What the node proved, or is proving, at one block on request: every read
 * at that block takes it from here, so that reads running at once ask for
 * nothing twice. A proof that failed is not kept.
 */
type BlockProofs = {
    /** The reads running at the block. */
    readers: number;
    environment?: Promise<BlockEnvironment>;
    accounts: Map<AccountAddress, Promise<ProvenAccount>>;
    /** Each account's code as hex. */
    codes: Map<AccountAddress, Promise<string>>;
    /** Each slot's 32-byte word as hex. */
    slots: Map<SlotId, Promise<string>>;
    /** Each block's Ethereum hash, by number. */
    blockHashes: Map<number, Promise<string>>;
    /** Each block's Ethereum hash, by number, once its proof above succeeded. */
    provenBlockHashes: Map<number, string>;
};

function slotId(
    address: AccountAddress,
    slot: AccountStateRead["slots"][0]
): SlotId {
    return `${address}:${hexlify(slot)}`;
}

/** Keeps `proof` under `key` for the reads that follow; one that fails is dropped again. */
function share<K, V>(
    proofs: Map<K, Promise<V>>,
    key: K,
    proof: Promise<V>
): void {
    proofs.set(key, proof);
    proof.catch(() => {
        if (proofs.get(key) === proof) proofs.delete(key);
    });
}

/** The proof kept under `key`, which the caller has just made sure of. */
function shared<K, V>(proofs: Map<K, Promise<V>>, key: K): Promise<V> {
    const proof = proofs.get(key);
    if (!proof) throw new Error("A proof asked for is not kept");
    return proof;
}

/** `value`, which the node's proof decides whenever it was asked. */
function decided<T>(value: T | undefined): T {
    if (value === undefined)
        throw new Error("The proof left out what was asked of it");
    return value;
}

/** An `eth_call` the light client can run: a call, not a creation. */
export type LocalCall = {
    from?: string;
    to: string;
    data: string;
    value?: bigint;
    /** The caller's gas limit; the call then runs at the chain's prices. */
    gas?: bigint;
    /** The fee fields the request names, all at zero; the runner's proof size counts the transaction's encoding. */
    fees?: FeeFields;
};

/** An `eth_estimateGas` the light client can simulate: a call with an access list, not a creation. */
export type LocalEstimate = LocalCall & {
    accessList?: AccessListEntry[];
};

/**
 * How a simulated transaction ended, in gas as a node's estimate counts it:
 * the gas the transaction needs before any refund.
 */
export type LocalEstimateOutcome =
    | {
          kind: "estimate";
          /** The larger of `intrinsic + execution` and `floor`. */
          gas: number;
          /** The base cost, calldata and access list. */
          intrinsic: number;
          /** What the EVM used running the call, before the refund. */
          execution: number;
          /** The refund the call earned; a node's receipt takes it off. */
          refund: number;
          /** EIP-7623: the least gas the calldata makes the transaction use. */
          floor: number;
          /**
           * The same transaction run with the chain's prices beyond
           * Ethereum's; absent when that run failed.
           */
          chain?: {
              /** The most of the gas used, the proof size's gas and the storage growth's gas. */
              gas: number;
              /** The larger of `intrinsic + execution` and `floor`, with the chain's prices. */
              execution: number;
              /** The runner's estimate of the transaction's proof size, in bytes. */
              proofSize: number;
              /** The runner's estimate of the storage the transaction grows, in bytes. */
              storageGrowth: number;
              /** The run called a precompile the local hardfork prices below the chain's: the gas is short of the chain's. */
              hasPriceGap: boolean;
          };
      }
    | { kind: "revert"; data: string }
    /** The proven balance of the sender is short of the value, which the chain keeps its existential deposit back from. */
    | { kind: "balanceShort" }
    | { kind: "failure"; message: string };

/**
 * Where a read's answer came from: state the subscriptions pushed alone, or
 * state of which at least one proof came from a node on request.
 */
export type ReadSource = "pushedState" | "nodeProof";

/**
 * A read's answer, the block whose state root proved it, and where the state
 * it was read from came from.
 */
export type ProvenAnswer<T> = {
    value: T;
    block: ProvenBlock;
    source: ReadSource;
};

/**
 * What a push to a subscription came to: refused, with the error that
 * refused it, or accepted. An accepted block that the subscription did not
 * hold yet carries its timing.
 */
export type PushedResult =
    | { accepted: false; error: unknown }
    | { accepted: true; timing?: PushedBlockTiming };

/** How a call ended, as an RPC node would report it. */
export type LocalCallOutcome =
    | { kind: "return"; data: string }
    | { kind: "revert"; data: string }
    | { kind: "failure"; message: string; opcode?: number };

/** How a call ended, as an RPC node would report it. */
function outcomeOf(result: {
    returnValue: Uint8Array;
    exceptionError?: { error: string };
    runState?: { opCode: number };
}): LocalCallOutcome {
    const data = hexlify(result.returnValue);
    const error = result.exceptionError;
    if (!error) return { kind: "return", data };
    if (error.error === "revert") return { kind: "revert", data };
    return {
        kind: "failure",
        message: error.error,
        opcode: result.runState?.opCode
    };
}

export type LightClientOptions = {
    /** Proves the state this light client reads. */
    reader: AProvenStateReader;
    /** A partition of the chain's proof representation, for one subscription. */
    createPartition: () => APushedPartition;
    /** The code the chain stores at each precompile address it serves itself, as 0x-prefixed hex. */
    precompileStub: string;
    /** The application's precompiles, which the local EVM runs at their addresses. */
    customPrecompiles: EvmNativeCustomPrecompile[];
    /** What the chain charges beyond Ethereum's prices. */
    gasPricing: ChainGasPricing;
    /** How many blocks back the chain holds block hashes ({@link LightClientChain.blockHashWindow}). */
    blockHashWindow: number;
    /** The Ethereum hardfork whose rules the chain's EVM runs. */
    hardfork: string;
    /** The addresses of Ethereum's precompiles the chain serves, lowercase; the local EVM runs no other. */
    ethereumPrecompiles: readonly string[];
    getChainId: () => Promise<bigint>;
    logger: Logger;
};

/**
 * Answers chain reads from state a node proved: every value a read uses was
 * checked against the state root of one block. A call runs in a local EVM over
 * that state. A read the light client cannot answer throws, and the caller
 * asks the RPC node instead.
 *
 * The block is the newest one a subscription on the serving node pushed and
 * the light client verified, and a read takes from that node's pushed
 * partitions everything they prove at that block, without a request. What they do not reach, it has the node
 * prove at that block. With nothing pushed yet it reads at the node's best
 * block and has the node prove everything.
 */
export class LightClient {
    private readonly options: LightClientOptions;
    /** The state the EVM runs over: its passes are one at a time, under {@link lock}. */
    private readonly evmHeld: HeldState;
    /**
     * The state the plain reads (storage, balance, nonce, code) read: a pass
     * of theirs is one synchronous stretch, so it needs no lock, and it never
     * moves {@link evmHeld}'s block, which a call in flight holds.
     */
    private readonly plainHeld: HeldState;
    /** Ethereum precompile addresses of the local EVM; they have no account on chain. */
    private readonly precompileAddresses = new Set<string>();
    /** Lowercase addresses of the application's precompiles; their accounts are the chain's. */
    private readonly registeredPrecompiles: ReadonlySet<string>;
    /**
     * One EVM pass at a time: the EVM state and the EVM are one pass's while
     * it runs. A read waiting for a node's proof does not hold it.
     */
    private readonly lock = new Mutex();
    private readonly subscriptions = new Map<SubscriptionKey, Subscription>();
    /** Reads waiting for a push of the block floor; each is called after every accepted push. */
    private readonly pushWaiters = new Set<() => void>();
    /**
     * The nodes a read waited for in vain, until one of their subscriptions
     * pushes again: reads served by them do not wait.
     */
    private readonly stalledNodes = new Set<NodeId>();
    /**
     * The node the chain access sends its requests to now, and the highest
     * block it has shown the chain access (in its new heads, the logs it
     * delivered and the receipts, blocks, logs and block numbers it
     * answered): no read is made at an earlier block. Only what the
     * subscriptions on that node pushed is read: another endpoint's pushes
     * cannot move the block a read is made at. Told by
     * {@link servingChanged}; other nodes' blocks do not count.
     */
    private serving?: ServingState;
    /**
     * What the node proved on request at each block a read runs at, and at
     * the blocks the states are held at.
     */
    private readonly blockProofs = new Map<BlockHash, BlockProofs>();
    /**
     * The best-block lookup sent and not answered yet, with the node it went
     * to and the block floor it was sent under: a read made meanwhile on that
     * node under that floor takes its answer instead of asking again.
     */
    private headLookup?: {
        node: NodeId | undefined;
        floor: number | undefined;
        head: Promise<ProvenBlock>;
    };
    private evm?: Promise<EVM>;
    /** The block and proofs the EVM pass running now reads at, for BLOCKHASH; the passes run one at a time. */
    private hashPass?: {
        block: ProvenBlock;
        proofs: BlockProofs;
        /** The proofs of the block hashes the pass ran on placeholders for. */
        provingHashes: Promise<string>[];
    };
    /** The EVM with the chain's prices, and what its runner counts, once a gas estimate needs it. */
    private chainEvm?: Promise<{ evm: EVM; meter: ChainGasMeter }>;

    constructor(options: LightClientOptions) {
        this.options = options;
        this.registeredPrecompiles = new Set(
            options.customPrecompiles.map(({ address }) =>
                address.toString().toLowerCase()
            )
        );
        const stateOptions = {
            isLocalOnly: (address: string) =>
                this.precompileAddresses.has(address),
            isRegistered: (address: string) =>
                this.registeredPrecompiles.has(address),
            precompileStub: getBytes(options.precompileStub)
        };
        this.evmHeld = { state: new LightClientState(stateOptions) };
        this.plainHeld = { state: new LightClientState(stateOptions) };
    }

    /**
     * The chain access sends its requests to `serving.node` now, and that
     * node has shown it blocks up to `serving.blockFloor`. A read made after
     * this sees them.
     */
    servingChanged(serving: ServingState) {
        this.serving = serving;
    }

    /** Subscription `key` on a socket of `node` follows the contract at `contract`: its pushes go to a partition of its own. */
    subscribed(
        key: SubscriptionKey,
        contract: ContractAddress,
        node: NodeId
    ): void {
        this.subscriptions.set(key, {
            contract,
            node,
            partition: this.options.createPartition()
        });
    }

    /** Subscription `key` ended: what it pushed is not used any more. */
    unsubscribed(key: SubscriptionKey): void {
        this.subscriptions.delete(key);
    }

    /**
     * Takes a message pushed to subscription `key`, received at `receivedAt`.
     * Refused when the subscription holds nothing after it: it must sync
     * again.
     */
    pushed(
        key: SubscriptionKey,
        message: unknown,
        receivedAt: number
    ): PushedResult {
        const subscription = this.subscriptions.get(key);
        if (!subscription) return { accepted: true };
        try {
            const accepted = subscription.partition.accept(message);
            // the block it already holds, pushed again
            if (!accepted) return { accepted: true };
            const { stages } = accepted;
            const timing = {
                number: accepted.block.number,
                executedAt: stages.executedAt,
                builtAt: stages.builtAt,
                sentAt: stages.sentAt,
                receivedAt,
                verifiedAt: Date.now(),
                newNodes: accepted.newNodes,
                heldNodes: accepted.heldNodes
            };
            this.stalledNodes.delete(subscription.node);
            for (const waiter of [...this.pushWaiters]) waiter();
            return { accepted: true, timing };
        } catch (error) {
            return { accepted: false, error };
        }
    }

    async call(
        request: LocalCall,
        blockNumber?: number
    ): Promise<ProvenAnswer<LocalCallOutcome>> {
        if (request.gas !== undefined)
            return await this.callWithLimit(request, request.gas, blockNumber);
        const evm = await this.getEvm();
        return await this.run(
            {
                kind: "evm",
                read: async (environment) => {
                    const result = await this.runCall(
                        evm,
                        request,
                        environment,
                        environment.gasLimit
                    );
                    return outcomeOf(result.execResult);
                }
            },
            blockNumber
        );
    }

    /**
     * The gas the transaction `request` needs at the block it is read at: its
     * intrinsic gas and what the local EVM uses running it with the block's
     * gas limit, or the EIP-7623 floor if that is more.
     */
    async estimateGas(
        request: LocalEstimate,
        blockNumber?: number
    ): Promise<ProvenAnswer<LocalEstimateOutcome>> {
        const evm = await this.getEvm();
        const { evm: chainEvm, meter } = await this.getChainEvm();
        const { gasPricing } = this.options;
        const data = getBytes(request.data);
        const intrinsic = intrinsicGas(evm.common, data, request.accessList);
        const floor = calldataFloor(evm.common, data);
        const larger = (a: bigint, b: bigint) => (a > b ? a : b);
        return await this.run(
            {
                kind: "evm",
                read: async (environment) => {
                    const result = await this.runCall(
                        evm,
                        request,
                        environment,
                        environment.gasLimit - intrinsic,
                        request.accessList ?? []
                    );
                    const error = result.execResult.exceptionError;
                    if (error?.error === "revert")
                        return {
                            kind: "revert",
                            data: hexlify(result.execResult.returnValue)
                        };
                    if (error?.error === "insufficient balance")
                        return { kind: "balanceShort" };
                    if (error) return { kind: "failure", message: error.error };
                    // a pass that found state missing or a block hash unproven is
                    // discarded: the chain's prices run once, in the pass that ran to its end
                    if (
                        this.evmHeld.state.hasMisses() ||
                        this.hashPass?.provingHashes.length
                    )
                        return {
                            kind: "failure",
                            message: "The pass ran on placeholders"
                        };
                    await yieldToEventLoop();
                    const execution = result.execResult.executionGasUsed;
                    // the same call with the chain's prices, counting what its runner counts
                    await this.startMeter(chainEvm, meter, request);
                    const chainResult = await this.runCall(
                        chainEvm,
                        request,
                        environment,
                        environment.gasLimit - intrinsic,
                        request.accessList ?? []
                    );
                    const chainExecution = larger(
                        intrinsic + chainResult.execResult.executionGasUsed,
                        floor
                    );
                    return {
                        kind: "estimate",
                        gas: Number(larger(intrinsic + execution, floor)),
                        intrinsic: Number(intrinsic),
                        execution: Number(execution),
                        refund: Number(result.execResult.gasRefund ?? 0n),
                        floor: Number(floor),
                        chain: chainResult.execResult.exceptionError
                            ? undefined
                            : {
                                  gas: Number(
                                      effectiveGas(
                                          gasPricing,
                                          chainExecution,
                                          meter
                                      )
                                  ),
                                  execution: Number(chainExecution),
                                  proofSize: Number(meter.proofSize),
                                  storageGrowth: Number(meter.storageGrowth),
                                  hasPriceGap: meter.hasPriceGap
                              }
                    };
                }
            },
            blockNumber
        );
    }

    /** The 32-byte word of `slot`. */
    async getStorageAt(
        address: string,
        slot: string,
        blockNumber?: number
    ): Promise<ProvenAnswer<string>> {
        const key = getBytes(zeroPadValue(toBeHex(BigInt(slot)), 32));
        return await this.run(
            {
                kind: "plain",
                read: (state) =>
                    hexlify(
                        state.readStorageOf(Address.fromString(address), key)
                    )
            },
            blockNumber
        );
    }

    async getBalance(
        address: string,
        blockNumber?: number
    ): Promise<ProvenAnswer<bigint>> {
        return await this.run(
            {
                kind: "plain",
                read: (state) =>
                    state.readAccountOf(Address.fromString(address)).balance
            },
            blockNumber
        );
    }

    async getTransactionCount(
        address: string,
        blockNumber?: number
    ): Promise<ProvenAnswer<bigint>> {
        return await this.run(
            {
                kind: "plain",
                read: (state) =>
                    state.readAccountOf(Address.fromString(address)).nonce
            },
            blockNumber
        );
    }

    async getCode(
        address: string,
        blockNumber?: number
    ): Promise<ProvenAnswer<string>> {
        return await this.run(
            {
                kind: "plain",
                read: (state) =>
                    hexlify(state.readCodeOf(Address.fromString(address)))
            },
            blockNumber
        );
    }

    /**
     * A call with the caller's gas limit `limit`, run at the chain's prices:
     * out of gas where the run uses more than `limit` (the gas of its proof
     * size included, which the chain refuses as it does the gas of its
     * execution), and left to the node where it reaches a precompile priced
     * below the chain's, or where the gas it needs is within
     * {@link ChainGasPricing.nearLimitPercent} of `limit`, which the model
     * may undercount.
     */
    private async callWithLimit(
        request: LocalCall,
        limit: bigint,
        blockNumber?: number
    ): Promise<ProvenAnswer<LocalCallOutcome>> {
        const evm = await this.getEvm();
        const { evm: chainEvm, meter } = await this.getChainEvm();
        const { gasPricing } = this.options;
        const intrinsic = intrinsicGas(evm.common, getBytes(request.data));
        return await this.run(
            {
                kind: "evm",
                read: async (environment) => {
                    if (limit > environment.gasLimit || limit < intrinsic)
                        throw new NotLocalError(
                            "gasLimitOutOfRange",
                            "The call's gas limit is above the block's or below its intrinsic gas"
                        );
                    await this.startMeter(chainEvm, meter, request);
                    // the chain runs it as a transaction: its sender, recipient,
                    // coinbase and precompiles start warm (a call that names an
                    // access list goes to the node, see parseCall)
                    const result = await this.runCall(
                        chainEvm,
                        request,
                        environment,
                        limit - intrinsic,
                        []
                    );
                    if (meter.hasPriceGap)
                        throw new NotLocalError(
                            "precompilePriceGap",
                            "The call reaches a precompile that the local hardfork prices below the chain's"
                        );
                    const needed = effectiveGas(
                        gasPricing,
                        intrinsic + result.execResult.executionGasUsed,
                        meter
                    );
                    if (
                        result.execResult.exceptionError?.error ===
                            "out of gas" ||
                        needed > limit
                    )
                        return { kind: "failure", message: "out of gas" };
                    const { nearLimitPercent } = gasPricing;
                    if (needed * 100n >= limit * (100n - nearLimitPercent))
                        throw new NotLocalError(
                            "gasNearLimit",
                            `The call needs gas within ${nearLimitPercent}% of its limit`
                        );
                    return outcomeOf(result.execResult);
                }
            },
            blockNumber
        );
    }

    /** Starts counting what the chain's runner estimates for the transaction `request`. */
    private async startMeter(
        chainEvm: EVM,
        meter: ChainGasMeter,
        request: LocalCall
    ): Promise<void> {
        const to = Address.fromString(request.to);
        meter.reset();
        meter.transaction(
            transactionProofSize(this.options.gasPricing, request, request.fees)
        );
        meter.recipientRead(
            to,
            BigInt((await chainEvm.stateManager.getContractCode(to)).length)
        );
    }

    /**
     * Runs `pass` on state proven at one block, and with that block's
     * environment when it is an EVM pass. State a pass finds missing is
     * taken from the partitions pushed at that block, or proven by the node
     * at that block, and the read runs again from the start, so one read sees
     * one block. A read of the block numbered `blockNumber` is answered only when that
     * is the block it would read at; any other is left to the node.
     */
    private async run<T>(
        pass: Pass<T>,
        blockNumber?: number
    ): Promise<ProvenAnswer<T>> {
        // the block read at is never below the floor or the newest push, so an older number cannot match
        if (blockNumber !== undefined) {
            const lowest = Math.max(
                this.serving?.blockFloor ?? -1,
                this.newestPushedBlock()?.block.number ?? -1
            );
            if (blockNumber < lowest)
                throw new NotLocalError(
                    "otherBlock",
                    `The read asks for block ${blockNumber}, below the lowest block it can read at, ${lowest}`
                );
        }
        const pushed = await this.pushedBlockAtFloor();
        const block = pushed?.block ?? (await this.headAtFloor());
        if (blockNumber !== undefined && block.number !== blockNumber)
            throw new NotLocalError(
                "otherBlock",
                `The read asks for block ${blockNumber}, not the proven block ${block.number}`
            );
        const proofs = this.proofsAt(block);
        proofs.readers++;
        try {
            return await this.runAt(block, proofs, pushed, pass);
        } finally {
            proofs.readers--;
            this.dropUnusedProofs();
        }
    }

    /** {@link run} at `block`, which `pushed` is of when a subscription pushed it. */
    private async runAt<T>(
        block: ProvenBlock,
        proofs: BlockProofs,
        pushed: PushedBlock | undefined,
        pass: Pass<T>
    ): Promise<ProvenAnswer<T>> {
        let askedNode = pushed === undefined;
        let environment = pushed?.environment;
        if (pass.kind === "evm" && !environment) {
            askedNode = true;
            if (!proofs.environment) {
                const proof = this.options.reader.environment(block);
                proofs.environment = proof;
                proof.catch(() => {
                    if (proofs.environment === proof)
                        proofs.environment = undefined;
                });
            }
            environment = await proofs.environment;
        }
        const fetched: Fetched[] = [];
        for (let attempt = 0; attempt < MAX_DISCOVERY_PASSES; attempt++) {
            let result: PassResult<T>;
            if (pass.kind === "evm") {
                await this.lock.lock();
                try {
                    result = await this.evmPass(
                        block,
                        proofs,
                        fetched,
                        pass,
                        environment!,
                        askedNode
                    );
                } finally {
                    this.lock.unlock();
                }
            } else {
                // no await from the move to the block to the fill: no other pass can run in between
                result = this.plainPass(block, fetched, pass, askedNode);
            }
            if ("answer" in result) return result.answer;
            // the next pass is a fresh run of the EVM: let the thread's other work run first
            if (pass.kind === "evm") await yieldToEventLoop();
            // awaited outside the EVM lock, so that other reads run meanwhile
            if (result.provingHashes.length > 0) {
                askedNode = true;
                await Promise.all(result.provingHashes);
            }
            if (result.undecided.length === 0) continue;
            askedNode = true;
            const proven = await this.prove(block, proofs, result.undecided);
            result.undecided.forEach((missing, index) =>
                fetched.push({ read: missing, proven: proven[index] })
            );
        }
        throw new LightClientUnavailableError(
            "The read keeps finding state missing"
        );
    }

    /** One pass of the EVM over the EVM state; the caller holds the lock. */
    private async evmPass<T>(
        block: ProvenBlock,
        proofs: BlockProofs,
        fetched: Fetched[],
        pass: Extract<Pass<T>, { kind: "evm" }>,
        environment: BlockEnvironment,
        askedNode: boolean
    ): Promise<PassResult<T>> {
        const held = this.evmHeld;
        this.moveTo(held, block, fetched);
        // a pass counts only the state it reads itself
        held.state.takeUsedNodeProof();
        let outcome: { value: T } | { error: unknown };
        const provingHashes: Promise<string>[] = [];
        this.hashPass = { block, proofs, provingHashes };
        try {
            outcome = { value: await pass.read(environment) };
        } catch (error) {
            outcome = { error };
        } finally {
            this.hashPass = undefined;
        }
        return this.concludePass(
            held,
            block,
            outcome,
            askedNode,
            provingHashes
        );
    }

    /** One pass of a plain read over the plain state, in one synchronous stretch. */
    private plainPass<T>(
        block: ProvenBlock,
        fetched: Fetched[],
        pass: Extract<Pass<T>, { kind: "plain" }>,
        askedNode: boolean
    ): PassResult<T> {
        const held = this.plainHeld;
        this.moveTo(held, block, fetched);
        // a pass counts only the state it reads itself
        held.state.takeUsedNodeProof();
        let outcome: { value: T } | { error: unknown };
        try {
            outcome = { value: pass.read(held.state) };
        } catch (error) {
            outcome = { error };
        }
        return this.concludePass(held, block, outcome, askedNode);
    }

    /**
     * The answer a pass came to when it found no state missing; else what to
     * fill from the partitions and, for what they do not decide, to prove.
     */
    private concludePass<T>(
        held: HeldState,
        block: ProvenBlock,
        outcome: { value: T } | { error: unknown },
        askedNode: boolean,
        provingHashes: Promise<string>[] = []
    ): PassResult<T> {
        const misses = held.state.takeMisses();
        if (misses.length === 0 && provingHashes.length === 0) {
            if ("error" in outcome) throw outcome.error;
            // state a node proved for an earlier read at this block counts too
            const source =
                askedNode || held.state.takeUsedNodeProof()
                    ? "nodeProof"
                    : "pushedState";
            return { answer: { value: outcome.value, block, source } };
        }
        // the pass ran on placeholders: its outcome is discarded
        return {
            undecided: this.fillFromPartitions(held.state, block, misses),
            provingHashes
        };
    }

    /** The proofs kept for `block`, started when it has none. */
    private proofsAt(block: ProvenBlock): BlockProofs {
        let proofs = this.blockProofs.get(block.hash);
        if (!proofs) {
            proofs = {
                readers: 0,
                accounts: new Map(),
                codes: new Map(),
                slots: new Map(),
                blockHashes: new Map(),
                provenBlockHashes: new Map()
            };
            this.blockProofs.set(block.hash, proofs);
        }
        return proofs;
    }

    /** Forgets the proofs of every block no read runs at and the state is not held at. */
    private dropUnusedProofs(): void {
        for (const [hash, proofs] of this.blockProofs)
            if (
                proofs.readers === 0 &&
                hash !== this.evmHeld.block?.hash &&
                hash !== this.plainHeld.block?.hash
            )
                this.blockProofs.delete(hash);
    }

    /**
     * What `reads` ask, proven at `block`: the node is asked only for what
     * no read at that block has asked it yet, in one request, and the rest
     * is taken from the proofs those reads got or still wait for.
     */
    private async prove(
        block: ProvenBlock,
        proofs: BlockProofs,
        reads: AccountStateRead[]
    ): Promise<ProvenAccountState[]> {
        const unasked: AccountStateRead[] = [];
        for (const { address, slots, account, code } of reads) {
            const held = address.toLowerCase();
            const missing = {
                address,
                slots: slots.filter(
                    (slot) => !proofs.slots.has(slotId(held, slot))
                ),
                account: account && !proofs.accounts.has(held),
                code: code && !proofs.codes.has(held)
            };
            if (missing.slots.length > 0 || missing.account || missing.code)
                unasked.push(missing);
        }
        if (unasked.length > 0) {
            const request = this.options.reader.read(block, unasked);
            unasked.forEach(({ address, slots, account, code }, index) => {
                const held = address.toLowerCase();
                const answer = request.then((proven) => proven[index]);
                slots.forEach((slot, slotIndex) =>
                    share(
                        proofs.slots,
                        slotId(held, slot),
                        answer.then(({ storage }) => storage[slotIndex])
                    )
                );
                if (account)
                    share(
                        proofs.accounts,
                        held,
                        answer.then((proven) => decided(proven.account))
                    );
                if (code)
                    share(
                        proofs.codes,
                        held,
                        answer.then((proven) => decided(proven.code))
                    );
            });
        }
        return await Promise.all(
            reads.map(async ({ address, slots, account, code }) => {
                const held = address.toLowerCase();
                // Every kept proof is taken before the first await: one that
                // fails meanwhile is dropped from the maps, and a lookup after
                // the await would then hide its error behind "not kept".
                const storage = slots.map((slot) =>
                    shared(proofs.slots, slotId(held, slot))
                );
                const accountProof = account
                    ? shared(proofs.accounts, held)
                    : undefined;
                const codeProof = code ? shared(proofs.codes, held) : undefined;
                return {
                    address,
                    storage: await Promise.all(storage),
                    ...(accountProof && { account: await accountProof }),
                    ...(codeProof && { code: await codeProof })
                };
            })
        );
    }

    /**
     * The newest block the serving node pushed, once it is not below the
     * block floor: a push that has not reached the floor yet is waited for,
     * at most one block time, and not again until a
     * subscription on that node pushes again. Undefined when none reaches it,
     * and the read is then made at the node's best block.
     */
    private async pushedBlockAtFloor(): Promise<PushedBlock | undefined> {
        const floor = this.serving?.blockFloor;
        const isAtFloor = (pushed: PushedBlock | undefined) =>
            pushed !== undefined &&
            (floor === undefined || pushed.block.number >= floor);
        const pushed = this.newestPushedBlock();
        if (pushed === undefined || isAtFloor(pushed)) return pushed;
        const serving = this.serving?.node;
        // the serving node's pushes stopped: waiting again only delays the read
        if (serving && this.stalledNodes.has(serving)) return undefined;
        return await new Promise<PushedBlock | undefined>((resolve) => {
            const finish = (value: PushedBlock | undefined) => {
                clearTimeout(timer);
                this.pushWaiters.delete(check);
                resolve(value);
            };
            const check = () => {
                const newest = this.newestPushedBlock();
                if (isAtFloor(newest)) finish(newest);
            };
            const timer = setTimeout(() => {
                if (serving) this.stalledNodes.add(serving);
                finish(undefined);
            }, this.serving?.blockTimeMs);
            this.pushWaiters.add(check);
        });
    }

    /**
     * The serving node's best block, which the read is made at when no push
     * reaches the block floor. One below the floor would answer from an
     * older block than the node has shown, so the read is left to the node.
     */
    private async headAtFloor(): Promise<ProvenBlock> {
        const head = await this.bestBlock();
        const floor = this.serving?.blockFloor;
        if (floor !== undefined && head.number < floor)
            throw new LightClientUnavailableError(
                `The endpoint's best block ${head.number} is below the block floor ${floor}`
            );
        return head;
    }

    /**
     * The serving node's best block: reads made while a lookup on that node
     * is unanswered share it, unless the block floor rose since it was sent,
     * since the node may then have shown a block its answer predates.
     */
    private bestBlock(): Promise<ProvenBlock> {
        const node = this.serving?.node;
        const floor = this.serving?.blockFloor;
        const pending = this.headLookup;
        if (pending && pending.node === node && pending.floor === floor)
            return pending.head;
        const lookup = { node, floor, head: this.options.reader.head() };
        this.headLookup = lookup;
        const answered = () => {
            if (this.headLookup === lookup) this.headLookup = undefined;
        };
        lookup.head.then(answered, answered);
        return lookup.head;
    }

    /** The newest block a subscription on the serving node pushed and the light client holds, with its environment. */
    private newestPushedBlock(): PushedBlock | undefined {
        let newest: PushedBlock | undefined;
        for (const partition of this.servingPartitions()) {
            const { block, environment } = partition;
            if (
                block &&
                environment &&
                block.number > (newest?.block.number ?? -1)
            )
                newest = { block, environment };
        }
        return newest;
    }

    /**
     * Holds the state `held` has proven at `block`: what is held of another
     * block is forgotten. What the node proved for this read is filled again,
     * since another read may have moved the state in between.
     */
    private moveTo(
        held: HeldState,
        block: ProvenBlock,
        fetched: Fetched[]
    ): void {
        if (block.hash !== held.block?.hash) {
            held.state.forgetProvenState();
            held.block = block;
            this.dropUnusedProofs();
        }
        if (fetched.length > 0)
            held.state.fill(
                fetched.map(({ read }) => read),
                fetched.map(({ proven }) => proven),
                true
            );
    }

    /** Fills what the serving node's partitions pushed at `block` decide of `misses`; the rest, for the node. */
    private fillFromPartitions(
        state: LightClientState,
        block: ProvenBlock,
        misses: AccountStateRead[]
    ): AccountStateRead[] {
        let undecided = misses;
        for (const partition of this.servingPartitions()) {
            if (undecided.length === 0) break;
            if (partition.block?.hash !== block.hash) continue;
            const decision = partition.decide(undecided);
            state.fill(
                decision.decided.map(({ read }) => read),
                decision.decided.map(({ proven }) => proven),
                false
            );
            undecided = decision.undecided;
        }
        return undecided;
    }

    /** The partitions of the subscriptions on the node the chain access sends its requests to now. */
    private servingPartitions(): APushedPartition[] {
        const serving = this.serving?.node;
        return [...this.subscriptions.values()]
            .filter(({ node }) => node === serving)
            .map(({ partition }) => partition);
    }

    /**
     * Runs `request` in `evm` as a call of the block `environment` with
     * `gasLimit`, and clears what the run left in the EVM. With `accessList`,
     * it runs as a transaction does: the caller, the recipient, the coinbase,
     * the precompiles and the list start warm.
     */
    private async runCall(
        evm: EVM,
        request: LocalCall,
        environment: BlockEnvironment,
        gasLimit: bigint,
        accessList?: readonly AccessListEntry[]
    ) {
        try {
            if (accessList) {
                const warm = [
                    request.from
                        ? Address.fromString(request.from)
                        : Address.zero(),
                    Address.fromString(request.to),
                    Address.fromString(environment.coinbase),
                    ...[...evm.precompiles.keys()].map((address) =>
                        Address.fromString(`0x${address}`)
                    )
                ];
                for (const address of warm)
                    evm.journal.addWarmedAddress(address.bytes);
                for (const entry of accessList) {
                    const address = Address.fromString(entry.address);
                    evm.journal.addWarmedAddress(address.bytes);
                    for (const key of entry.storageKeys)
                        evm.journal.addWarmedStorage(
                            address.bytes,
                            getBytes(key)
                        );
                }
            }
            const result = await evm.runCall({
                caller: request.from
                    ? Address.fromString(request.from)
                    : undefined,
                to: Address.fromString(request.to),
                data: getBytes(request.data),
                value: request.value,
                gasLimit,
                block: this.blockOf(environment)
            });
            if (this.evmHeld.state.takeUnprovenCredit())
                throw new NotLocalError(
                    "unprovenCredit",
                    "A transfer to an account that may not exist: the chain keeps its existential deposit back"
                );
            return result;
        } finally {
            this.evmHeld.state.resetCallWrites();
            evm.journal.cleanJournal();
            evm.transientStorage.clear();
        }
    }

    private getEvm(): Promise<EVM> {
        // a failed start is not kept: the next call starts the EVM again
        this.evm ??= this.createLocalEvm().catch((error) => {
            this.evm = undefined;
            throw error;
        });
        return this.evm;
    }

    /**
     * The EVM with the chain's prices, which runs gas estimates and calls
     * that name a gas limit: the light client's other answers to reads come
     * from the EVM without them.
     */
    private getChainEvm(): Promise<{ evm: EVM; meter: ChainGasMeter }> {
        // a failed start is not kept: the next estimate starts the EVM again
        this.chainEvm ??= this.createChainEvm().catch((error) => {
            this.chainEvm = undefined;
            throw error;
        });
        return this.chainEvm;
    }

    private async createChainEvm(): Promise<{
        evm: EVM;
        meter: ChainGasMeter;
    }> {
        const { gasPricing } = this.options;
        const meter = new ChainGasMeter(gasPricing);
        const ethereumEvm = await this.getEvm();
        const evm = await this.createLocalEvm(
            chainOpcodes(ethereumEvm, gasPricing, meter),
            chainPrecompiles(ethereumEvm, gasPricing, meter)
        );
        // the chain's price of a new slot, which the EVM reads from its Common
        // as the EIP-2200 price of a slot that holds nothing, and the refund
        // of a slot set back to nothing, its price less a warm read
        const param = evm.common.param.bind(evm.common);
        evm.common.param = (topic, name) => {
            if (topic !== "gasPrices") return param(topic, name);
            if (name === "sstoreInitGasEIP2200") return gasPricing.sstoreSet;
            if (name === "sstoreInitRefundEIP2200")
                return (
                    gasPricing.sstoreSet - param("gasPrices", "warmstorageread")
                );
            return param(topic, name);
        };
        return { evm, meter };
    }

    private async createLocalEvm(
        customOpcodes?: EVMOpts["customOpcodes"],
        chainPrecompiles: EvmNativeCustomPrecompile[] = []
    ): Promise<EVM> {
        const evm = await createEvm(
            {
                stateManager: this.evmHeld.state,
                blockchain: this.blockHashes(),
                customPrecompiles: [
                    ...this.options.customPrecompiles,
                    ...chainPrecompiles
                ],
                customOpcodes: [
                    ...(customOpcodes ?? []),
                    this.blockHashOpcode(),
                    // an entry with only the opcode deletes it
                    ...WITHDRAWN_OPCODES.map((opcode) => ({ opcode }))
                ]
            },
            this.options.logger
        );
        const chainId = await this.options.getChainId();
        // the EVM's own Common is a nested package this module cannot
        // construct a copy of; its chain id is the one CHAINID reads
        evm.common.chainId = () => chainId;
        // the chain's rules; the change makes the EVM list its precompiles again
        evm.common.setHardfork(this.options.hardfork);
        const served = new Set(this.options.ethereumPrecompiles);
        for (const address of [...evm.precompiles.keys()]) {
            // the application's precompiles stay, and their accounts are the chain's
            if (this.registeredPrecompiles.has(`0x${address}`)) continue;
            // the hardfork's later precompiles and the console's are plain accounts on the chain
            if (served.has(`0x${address}`))
                this.precompileAddresses.add(`0x${address}`);
            else evm.precompiles.delete(address);
        }
        return evm;
    }

    /**
     * BLOCKHASH as the chain answers it, in place of Ethereum's: the hash of
     * any block in the chain's window up to the one whose state the call runs
     * on, from pallet-ethereum's map, which that state proves (a transaction
     * of the next block sees the same); zero for any later block and for any
     * earlier than the window.
     */
    private blockHashOpcode(): NonNullable<EVMOpts["customOpcodes"]>[number] {
        return {
            opcode: BLOCKHASH,
            opcodeName: "BLOCKHASH",
            baseFee: BLOCKHASH_GAS,
            logicFunction: (runState) => {
                const number = runState.stack.pop();
                runState.stack.push(
                    this.blockHashOf(number, runState.env.block.header.number)
                );
            }
        };
    }

    /** The hash BLOCKHASH of `number` pushes in a call that runs on the state after block `current`. */
    private blockHashOf(number: bigint, current: bigint): bigint {
        const pass = this.hashPass;
        if (!pass) throw new Error("BLOCKHASH ran outside a pass");
        const { blockHashWindow } = this.options;
        // the state read is the one after block `current`, which holds that block's hash: a later block holds none yet; the map prunes the rest, the genesis hash apart
        if (
            number > current ||
            (number !== 0n && number + BigInt(blockHashWindow) < current)
        )
            return 0n;
        const asked = Number(number);
        const { blockHashes, provenBlockHashes } = pass.proofs;
        const hash = provenBlockHashes.get(asked);
        if (hash !== undefined) {
            // a hash the node proved on request, not a pushed one
            this.evmHeld.state.markUsedNodeProof();
            return BigInt(hash);
        }
        let proof = blockHashes.get(asked);
        if (!proof) {
            if (blockHashes.size >= MAX_PROVEN_BLOCK_HASHES)
                throw new NotLocalError(
                    "tooManyBlockHashes",
                    "The call reads more block hashes than are proven for one read"
                );
            proof = this.options.reader.blockHash(pass.block, asked);
            share(blockHashes, asked, proof);
            proof.then(
                (proven) => provenBlockHashes.set(asked, proven),
                // the pass that awaits it fails with it
                () => undefined
            );
        }
        // the pass runs on a placeholder and is run again once the hash is proven, outside the EVM lock
        pass.provingHashes.push(proof);
        return 0n;
    }

    /**
     * The blockchain the EVM asks for block hashes is no source of them: the
     * BLOCKHASH opcode above is, and a hash asked for otherwise goes to the node.
     */
    // the package does not export its Blockchain type, only the option that takes one
    private blockHashes(): NonNullable<EVMOpts["blockchain"]> {
        const blockchain: NonNullable<EVMOpts["blockchain"]> = {
            getBlock: async (number: number) => {
                throw new NotLocalError(
                    "unprovenBlockHash",
                    `The hash of block ${number} is not proven here`
                );
            },
            shallowCopy: () => blockchain
        };
        return blockchain;
    }

    private blockOf(environment: BlockEnvironment) {
        return {
            header: {
                number: environment.number,
                cliqueSigner: () => Address.zero(),
                coinbase: Address.fromString(environment.coinbase),
                timestamp: environment.timestamp,
                difficulty: environment.difficulty,
                prevRandao: getBytes(environment.prevRandao),
                gasLimit: environment.gasLimit,
                baseFeePerGas: environment.baseFeePerGas,
                // the chain has no blobs, and its blob base fee is not in the state a read proves
                getBlobGasPrice: () => {
                    throw new NotLocalError(
                        "blobBaseFee",
                        "The blob base fee is not proven here"
                    );
                }
            }
        };
    }
}
