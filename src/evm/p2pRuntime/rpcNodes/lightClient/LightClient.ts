import { effectiveGas, type ChainGasMeter } from "./ChainGasModel";
import {
    calldataFloor,
    intrinsicGas,
    type AccessListEntry
} from "./IntrinsicGas";
import type { PushedBlockTiming } from "./LightClientCounters";
import { LightClientState } from "./LightClientState";
import type { SubscriptionKey } from "./LightClientSubscriptions";
import {
    LocalEvm,
    registeredAddresses,
    type CallProofs,
    type LocalCall,
    type LocalEvmOptions
} from "./LocalEvm";
import { NotLocalError } from "./NotLocalError";
import type { ProvenAccount } from "./proof/AAccountProofVerifier";
import type AProvenStateReader from "./proof/AProvenStateReader";
import type {
    AccountStateRead,
    BlockEnvironment,
    BlockHeader,
    ProvenAccountState,
    ProvenBlock
} from "./proof/AProvenStateReader";
import type APushedPartition from "./proof/APushedPartition";
import { PushedOrderError, type PartitionView } from "./proof/APushedPartition";
import { Address } from "@ethereumjs/util";
import { getBytes, hexlify, toBeHex, zeroPadValue } from "ethers";

/**
 * Most idle EVMs kept for the calls that follow, of each kind: a burst of
 * calls takes one each, and the rest are dropped after it.
 * The value was chosen, not measured or derived.
 */
const MAX_IDLE_EVMS = 8;
/**
 * Most block hashes one read proves for the block it runs at, so that a call that asks for many does not ask a node for each.
 * The value was chosen, not measured or derived.
 */
const MAX_PROVEN_BLOCK_HASHES = 256;
/**
 * Most requests for storage slots no push holds one call or estimate makes, one after the other:
 * past it the RPC node runs the call. An engineer decision of 29 Dec 2026.
 */
const MAX_MISSING_SLOT_REQUESTS = 2;

/** Lets the event loop run its other work before the caller goes on. */
function yieldToEventLoop(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

/** The name the provider gives a node; the light client knows nodes by it only. */
export type NodeId = string;

/** What the chain access tells the light client as it changes. */
export type ServingState = {
    /** The node the chain access sends its requests to now. */
    node?: NodeId;
    /**
     * Whether the nodes answer the reads now, since that node pushes no state
     * or the chain access closes: a read that waits for a push waits in vain.
     */
    areReadsLeftToNodes: boolean;
    /** The highest block any node has shown the chain access. */
    blockFloor?: number;
};

/** The state one subscription on a socket of the node `node` pushed. */
type Subscription = {
    node: NodeId;
    partition: APushedPartition;
};

/** A block a subscription pushed, with the block values a call reads at it. */
type PushedBlock = { block: ProvenBlock; environment: BlockEnvironment };

/** What a node proved for one read, kept so that a plain read can fill it again. */
type Fetched = { read: AccountStateRead; proven: ProvenAccountState };

/** The hash the node knows a block by ({@link ProvenBlock.hash}). */
type BlockHash = string;
/** A lowercase 0x-prefixed account address. */
type AccountAddress = string;
/** An account's address and one of its storage slots, as `address:slot` in lowercase hex. */
type SlotId = string;
/** What a call or estimate runs, told apart from every other one ({@link runId}). */
type RunId = string;

/** A state and the block it was proven at. */
type HeldState = { state: LightClientState; block?: ProvenBlock };

/** The pushed block a read is made at, with what the node proves there. */
type ReadPoint = {
    block: ProvenBlock;
    environment: BlockEnvironment;
    proofs: BlockProofs;
    /** What the partitions held at the block as the read started: a later push leaves it as it is. */
    views: PartitionView[];
};

/** The local EVMs of one kind no call runs in now, the last used one last, and how one more is made. */
type EvmPool<E extends LocalEvm> = { idle: E[]; create: () => Promise<E> };

/**
 * What the node proved, or is proving, at one block on request: every read
 * at that block takes it from here, so that reads running at once ask for
 * nothing twice. A proof that failed is not kept.
 */
type BlockProofs = {
    /** The reads running at the block. */
    readers: number;
    accounts: Map<AccountAddress, Promise<ProvenAccount>>;
    /** Each account's code as hex. */
    codes: Map<AccountAddress, Promise<string>>;
    /** Each slot's 32-byte word as hex. */
    slots: Map<SlotId, Promise<string>>;
    /** Each block's Ethereum hash, by number. */
    blockHashes: Map<number, Promise<string>>;
    /** The calls and estimates running now: an equal one made meanwhile takes the answer of the first. */
    runs: Map<RunId, Promise<ProvenAnswer<unknown>>>;
};

function slotId(
    address: AccountAddress,
    slot: AccountStateRead["slots"][0]
): SlotId {
    return `${address}:${hexlify(slot)}`;
}

function runId(
    kind: "call" | "estimate",
    request: LocalCall | LocalEstimate
): RunId {
    return JSON.stringify([kind, request], (_, value) =>
        typeof value === "bigint" ? toBeHex(value) : value
    );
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

/** An `eth_estimateGas` the light client can simulate: a call with an access list, not a creation. */
export type LocalEstimate = LocalCall & {
    accessList?: AccessListEntry[];
};

/**
 * How a simulated transaction ended, in gas as a node's estimate counts it:
 * the gas the transaction needs before any refund, at the chain's prices.
 */
export type LocalEstimateOutcome =
    | {
          kind: "estimate";
          /** The most of the gas used, the proof size's gas and the storage growth's gas. */
          gas: number;
          /** The base cost, calldata and access list. */
          intrinsic: number;
          /** EIP-7623: the least gas the calldata makes the transaction use. */
          floor: number;
          /** The larger of `floor` and `intrinsic` with what the EVM used running the call, before the refund. */
          execution: number;
          /** The runner's estimate of the transaction's proof size, in bytes. */
          proofSize: number;
          /** The runner's estimate of the storage the transaction grows, in bytes. */
          storageGrowth: number;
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
 * What a push to a subscription came to: taken, with its timing when the
 * subscription did not hold the block yet, or out of order: the subscription
 * holds nothing after it and must sync again.
 */
export type PushedResult =
    | { status: "accepted"; timing?: PushedBlockTiming }
    | { status: "outOfOrder"; message: string };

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

export type LightClientOptions = LocalEvmOptions & {
    /** Proves the state this light client reads. */
    reader: AProvenStateReader;
    /** A partition of the chain's proof representation, for one subscription. */
    createPartition: () => APushedPartition;
    getChainId: () => Promise<bigint>;
};

/**
 * Answers chain reads from state a node proved: every value a read uses was
 * checked against the state root of one block. A call runs in a local EVM over
 * that state. A read it leaves to the nodes throws a {@link NotLocalError};
 * any other error is a failure.
 *
 * The block is the newest one a subscription on the serving node pushed and
 * the light client verified, never one below the highest block any node has
 * shown: a read waits for that push. It takes from that node's pushed
 * partitions everything they prove at that block, without a request. What
 * they do not reach, it has the node prove at that block.
 */
export class LightClient {
    private readonly options: LightClientOptions;
    /**
     * The state the plain reads (storage, balance, nonce, code) read: a pass
     * of theirs is one synchronous stretch, so it needs no lock, and it never
     * moves the block of a call in flight, whose EVM has a state of its own.
     */
    private readonly plainHeld: HeldState;
    /**
     * The EVMs at Ethereum's prices, for calls. A running call has one to
     * itself, so a call that waits for a node's proof holds up no other call.
     */
    private readonly ethereumEvms: EvmPool<LocalEvm> = {
        idle: [],
        create: async () =>
            await LocalEvm.create(
                this.options,
                (await this.getRules()).common.chainId()
            )
    };
    /** The EVMs at the chain's prices, for estimates and calls that name a gas limit. */
    private readonly chainEvms: EvmPool<LocalEvm<ChainGasMeter>> = {
        idle: [],
        create: async () =>
            await LocalEvm.createWithChainPrices(
                this.options,
                await this.getRules()
            )
    };
    /** The turn of the call that starts its run last ({@link takeTurn}). */
    private lastTurn: Promise<void> = Promise.resolve();
    private readonly subscriptions = new Map<SubscriptionKey, Subscription>();
    /** Wake the reads that wait for a push of the block floor. */
    private waitingReads: (() => void)[] = [];
    /** The failure of the first push that did not prove what it carries: every read that waits, or comes later, fails with it. */
    private pushFailure?: Error;
    /**
     * The node the chain access sends its requests to now, and the highest
     * block any node has shown the chain access (in its new heads, the logs
     * it delivered and the receipts, blocks, logs and block numbers it
     * answered): no read is made at an earlier block. Only what the
     * subscriptions on the serving node pushed is read. Told by
     * {@link servingChanged}.
     */
    private serving?: ServingState;
    /**
     * What the node proved on request at each block a read runs at, and at
     * the blocks the states are held at.
     */
    private readonly blockProofs = new Map<BlockHash, BlockProofs>();
    /** The first EVM, which runs no call: the rules and chain id the others are made with. */
    private rules?: Promise<LocalEvm>;

    constructor(options: LightClientOptions) {
        this.options = options;
        const registered = registeredAddresses(options.customPrecompiles);
        this.plainHeld = {
            state: new LightClientState({
                // a plain read of a precompile's address reads the chain's account
                isLocalOnly: () => false,
                isRegistered: (address) => registered.has(address),
                precompileStub: getBytes(options.precompileStub)
            })
        };
    }

    /**
     * The chain access sends its requests to `serving.node` now, and the
     * nodes have shown it blocks up to `serving.blockFloor`. A read made after
     * this sees them.
     */
    servingChanged(serving: ServingState): void {
        this.serving = serving;
        this.wakeReads();
    }

    /** Subscription `key` on a socket of `node` began: its pushes go to a partition of its own. */
    subscribed(key: SubscriptionKey, node: NodeId): void {
        this.subscriptions.set(key, {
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
     * Throws when it does not prove what it carries, and no read is answered
     * after it.
     */
    pushed(
        key: SubscriptionKey,
        message: unknown,
        receivedAt: number
    ): PushedResult {
        const subscription = this.subscriptions.get(key);
        if (!subscription) return { status: "accepted" };
        try {
            const accepted = subscription.partition.accept(message);
            // the block it already holds, pushed again
            if (!accepted) return { status: "accepted" };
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
            this.wakeReads();
            return { status: "accepted", timing };
        } catch (error) {
            if (error instanceof PushedOrderError)
                return { status: "outOfOrder", message: error.message };
            this.pushFailure ??= error as Error;
            this.wakeReads();
            throw error;
        }
    }

    async call(
        request: LocalCall,
        blockNumber?: number
    ): Promise<ProvenAnswer<LocalCallOutcome>> {
        if (request.gas !== undefined)
            return await this.callWithLimit(request, request.gas, blockNumber);
        return await this.runInEvm(
            this.ethereumEvms,
            runId("call", request),
            async (evm, environment, proofs) =>
                outcomeOf(
                    await evm.runCall(
                        request,
                        environment,
                        proofs,
                        environment.gasLimit
                    )
                ),
            blockNumber
        );
    }

    /**
     * The gas the transaction `request` needs at the block it is read at: its
     * intrinsic gas and what the local EVM uses running it at the chain's
     * prices with the block's gas limit, or the EIP-7623 floor if that is
     * more, or the gas of its proof size or storage growth if that is.
     */
    async estimateGas(
        request: LocalEstimate,
        blockNumber?: number
    ): Promise<ProvenAnswer<LocalEstimateOutcome>> {
        const { common } = await this.getRules();
        const { gasPricing } = this.options;
        const data = getBytes(request.data);
        const intrinsic = intrinsicGas(common, data, request.accessList);
        const floor = calldataFloor(common, data);
        return await this.runInEvm(
            this.chainEvms,
            runId("estimate", request),
            async (evm, environment, proofs) => {
                const result = await evm.runCall(
                    request,
                    environment,
                    proofs,
                    environment.gasLimit - intrinsic,
                    request.accessList ?? []
                );
                const error = result.exceptionError;
                if (error?.error === "revert")
                    return {
                        kind: "revert",
                        data: hexlify(result.returnValue)
                    };
                if (error?.error === "insufficient balance")
                    return { kind: "balanceShort" };
                if (error) return { kind: "failure", message: error.error };
                const { meter } = evm;
                const used = intrinsic + result.executionGasUsed;
                const execution = used > floor ? used : floor;
                return {
                    kind: "estimate",
                    gas: Number(effectiveGas(gasPricing, execution, meter)),
                    intrinsic: Number(intrinsic),
                    floor: Number(floor),
                    execution: Number(execution),
                    proofSize: Number(meter.proofSize),
                    storageGrowth: Number(meter.storageGrowth)
                };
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
        return await this.runPlain(
            (state) =>
                hexlify(state.readStorageOf(Address.fromString(address), key)),
            blockNumber
        );
    }

    async getBalance(
        address: string,
        blockNumber?: number
    ): Promise<ProvenAnswer<bigint>> {
        return await this.runPlain(
            (state) => state.readAccountOf(Address.fromString(address)).balance,
            blockNumber
        );
    }

    async getTransactionCount(
        address: string,
        blockNumber?: number
    ): Promise<ProvenAnswer<bigint>> {
        return await this.runPlain(
            (state) => state.readAccountOf(Address.fromString(address)).nonce,
            blockNumber
        );
    }

    async getCode(
        address: string,
        blockNumber?: number
    ): Promise<ProvenAnswer<string>> {
        return await this.runPlain(
            (state) => hexlify(state.readCodeOf(Address.fromString(address))),
            blockNumber
        );
    }

    /** The header of the latest block. */
    async getLatestHeader(): Promise<ProvenAnswer<BlockHeader>> {
        return await this.atBlock(async ({ block, environment }) => ({
            value: environment.header,
            block,
            source: "pushedState"
        }));
    }

    /**
     * A call with the caller's gas limit `limit`, run at the chain's prices:
     * out of gas where the run uses more than `limit` (the gas of its proof
     * size included, which the chain refuses as it does the gas of its
     * execution), and left to the node where the gas it needs is within
     * {@link ChainGasPricing.nearLimitPercent} of `limit`, which the model
     * may undercount.
     */
    private async callWithLimit(
        request: LocalCall,
        limit: bigint,
        blockNumber?: number
    ): Promise<ProvenAnswer<LocalCallOutcome>> {
        const { common } = await this.getRules();
        const { gasPricing } = this.options;
        const intrinsic = intrinsicGas(common, getBytes(request.data));
        return await this.runInEvm(
            this.chainEvms,
            runId("call", request),
            async (evm, environment, proofs) => {
                if (limit > environment.gasLimit || limit < intrinsic)
                    throw new NotLocalError(
                        "gasLimitOutOfRange",
                        "The call's gas limit is above the block's or below its intrinsic gas"
                    );
                // the chain runs it as a transaction: its sender, recipient,
                // coinbase and precompiles start warm (a call that names an
                // access list goes to the node, see parseCall)
                const result = await evm.runCall(
                    request,
                    environment,
                    proofs,
                    limit - intrinsic,
                    []
                );
                const { meter } = evm;
                const needed = effectiveGas(
                    gasPricing,
                    intrinsic + result.executionGasUsed,
                    meter
                );
                if (
                    result.exceptionError?.error === "out of gas" ||
                    needed > limit
                )
                    return { kind: "failure", message: "out of gas" };
                const { nearLimitPercent } = gasPricing;
                if (needed * 100n >= limit * (100n - nearLimitPercent))
                    throw new NotLocalError(
                        "gasNearLimit",
                        `The call needs gas within ${nearLimitPercent}% of its limit`
                    );
                return outcomeOf(result);
            },
            blockNumber
        );
    }

    /**
     * Makes `read` at one block, whose proofs are kept while it runs. A read
     * of the block numbered `blockNumber` is answered only when that is the
     * block it would read at; any other is left to the node.
     */
    private async atBlock<T>(
        read: (point: ReadPoint) => Promise<T>,
        blockNumber?: number
    ): Promise<T> {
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
        const { block, environment } = await this.pushedBlockAtFloor();
        if (blockNumber !== undefined && block.number !== blockNumber)
            throw new NotLocalError(
                "otherBlock",
                `The read asks for block ${blockNumber}, not the proven block ${block.number}`
            );
        const proofs = this.proofsAt(block);
        proofs.readers++;
        try {
            return await read({
                block,
                environment,
                proofs,
                views: this.servingViewsAt(block)
            });
        } finally {
            proofs.readers--;
            this.dropUnusedProofs();
        }
    }

    /**
     * Runs `read` once in a local EVM of `pool` that is its own, with its
     * block's environment and the proofs of what it finds missing: that
     * is taken from the partitions pushed at that block, or proven by the
     * node at that block, so one read sees one block. While the run `id` is
     * going on at the block, an equal read takes its answer, or its failure.
     */
    private async runInEvm<T, E extends LocalEvm>(
        pool: EvmPool<E>,
        id: RunId,
        read: (
            evm: E,
            environment: BlockEnvironment,
            proofs: CallProofs
        ) => Promise<T>,
        blockNumber?: number
    ): Promise<ProvenAnswer<T>> {
        // the first EVM takes long to start: started later, the read's block would be old by then
        await this.getRules();
        const run = async ({
            block,
            environment,
            proofs,
            views
        }: ReadPoint): Promise<ProvenAnswer<T>> => {
            await this.takeTurn();
            const evm = await this.takeEvm(pool, block);
            const { state } = evm;
            const requestedSlots: SlotId[][] = [];
            try {
                // a read counts only the state it reads itself
                state.takeUsedNodeProof();
                const value = await read(evm, environment, {
                    state: async (missing) => {
                        const undecided = this.fillFromPartitions(
                            state,
                            block,
                            views,
                            [missing]
                        );
                        if (undecided.length === 0) return;
                        this.noteSlotRequest(
                            requestedSlots,
                            block,
                            proofs,
                            undecided
                        );
                        const proven = await this.prove(
                            block,
                            proofs,
                            undecided
                        );
                        state.fill(undecided, proven, true);
                    },
                    blockHash: (number) =>
                        this.proveBlockHash(block, proofs, number)
                });
                return this.answerOf(value, block, state);
            } finally {
                if (pool.idle.length < MAX_IDLE_EVMS) pool.idle.push(evm);
            }
        };
        return await this.atBlock(async (point) => {
            const { runs } = point.proofs;
            const running = runs.get(id);
            // the id names the kind of the read too, so the answer is of its type
            if (running) return (await running) as ProvenAnswer<T>;
            const started = run(point);
            const drop = () => runs.delete(id);
            runs.set(id, started);
            started.then(drop, drop);
            return await started;
        }, blockNumber);
    }

    /**
     * Notes in `requested` the slots of `reads` that a call has the node prove
     * now. Throws a {@link NotLocalError} that names them all when the call
     * already made {@link MAX_MISSING_SLOT_REQUESTS} such requests.
     */
    private noteSlotRequest(
        requested: SlotId[][],
        block: ProvenBlock,
        proofs: BlockProofs,
        reads: AccountStateRead[]
    ): void {
        const slots = reads.flatMap((read) =>
            read.slots
                .map((slot) => slotId(read.address.toLowerCase(), slot))
                .filter((slot) => !proofs.slots.has(slot))
        );
        if (slots.length === 0) return;
        if (requested.length >= MAX_MISSING_SLOT_REQUESTS)
            throw new NotLocalError(
                "missingSlots",
                `No push holds these storage slots at block ${block.number}: ${[...requested, slots].flat().join(", ")}`
            );
        requested.push(slots);
    }

    /**
     * Makes the plain read `read` over the plain state, each pass in one
     * synchronous stretch. State it finds missing is taken from the partitions
     * pushed at its block, or proven by the node at that block, and the read
     * is made again.
     */
    private async runPlain<T>(
        read: (state: LightClientState) => T,
        blockNumber?: number
    ): Promise<ProvenAnswer<T>> {
        return await this.atBlock(async ({ block, proofs, views }) => {
            const held = this.plainHeld;
            const fetched: Fetched[] = [];
            for (;;) {
                // no await from the move to the block to the fill: no other pass can run in between
                this.moveTo(held, block, fetched);
                // a pass counts only the state it reads itself
                held.state.takeUsedNodeProof();
                const value = read(held.state);
                const misses = held.state.takeMisses();
                if (misses.length === 0)
                    return this.answerOf(value, block, held.state);
                const undecided = this.fillFromPartitions(
                    held.state,
                    block,
                    views,
                    misses
                );
                if (undecided.length === 0) continue;
                const proven = await this.prove(block, proofs, undecided);
                undecided.forEach((missing, index) =>
                    fetched.push({ read: missing, proven: proven[index] })
                );
            }
        }, blockNumber);
    }

    /**
     * Ends when a call may start its run: runs start one after the other, and
     * the event loop does its other work before each. A run waits for nothing
     * but proofs, so calls that start at once would hold the thread together.
     */
    private async takeTurn(): Promise<void> {
        this.lastTurn = this.lastTurn.then(yieldToEventLoop);
        await this.lastTurn;
    }

    /** The answer `value` of a read of `state` at `block`. */
    private answerOf<T>(
        value: T,
        block: ProvenBlock,
        state: LightClientState
    ): ProvenAnswer<T> {
        // state a node proved for an earlier read at this block counts too
        const source = state.takeUsedNodeProof() ? "nodeProof" : "pushedState";
        return { value, block, source };
    }

    /** The Ethereum hash of the block numbered `number`, which the node proves at `block`: asked once for the block. */
    private async proveBlockHash(
        block: ProvenBlock,
        { blockHashes }: BlockProofs,
        number: number
    ): Promise<string> {
        const kept = blockHashes.get(number);
        if (kept) return await kept;
        if (blockHashes.size >= MAX_PROVEN_BLOCK_HASHES)
            throw new NotLocalError(
                "tooManyBlockHashes",
                "The call reads more block hashes than are proven for one read"
            );
        const proof = this.options.reader.blockHash(block, number);
        share(blockHashes, number, proof);
        return await proof;
    }

    /**
     * An EVM of `pool` for one call at `block`: an idle one that holds state
     * proven at that block, else the last used one, else a new one. With none
     * at the block, the idle EVMs of both kinds forget what they hold at the
     * blocks before it: reads move on to newer blocks.
     */
    private async takeEvm<E extends LocalEvm>(
        { idle, create }: EvmPool<E>,
        block: ProvenBlock
    ): Promise<E> {
        const atBlock = idle.findIndex((evm) => evm.block?.hash === block.hash);
        if (atBlock === -1)
            for (const held of [
                ...this.ethereumEvms.idle,
                ...this.chainEvms.idle
            ])
                if (
                    held.block &&
                    held.block.hash !== block.hash &&
                    held.block.number <= block.number
                ) {
                    held.state.forgetProvenState();
                    held.block = undefined;
                }
        // with none at the block, -1 takes the last one
        const evm = idle.splice(atBlock, 1).at(0) ?? (await create());
        this.moveTo(evm, block, []);
        return evm;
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
                runs: new Map()
            };
            this.blockProofs.set(block.hash, proofs);
        }
        return proofs;
    }

    /** Forgets the proofs of every block no read runs at and the state is not held at. */
    private dropUnusedProofs(): void {
        const held = new Set(
            [
                this.plainHeld,
                ...this.ethereumEvms.idle,
                ...this.chainEvms.idle
            ].map(({ block }) => block?.hash)
        );
        for (const [hash, proofs] of this.blockProofs)
            if (proofs.readers === 0 && !held.has(hash))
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
     * The newest block the serving node pushed, once it is not below the block
     * floor the read began under. It is waited for as long as it takes: the
     * chain access owns the nodes' connections and moves to another one.
     */
    private async pushedBlockAtFloor(): Promise<PushedBlock> {
        const floor = this.serving?.blockFloor ?? 0;
        for (;;) {
            if (this.pushFailure) throw this.pushFailure;
            if (this.serving?.areReadsLeftToNodes)
                throw new NotLocalError(
                    "nodeWithoutPushes",
                    "The serving node pushes no state"
                );
            const newest = this.newestPushedBlock();
            if (newest && newest.block.number >= floor) return newest;
            await new Promise<void>((resolve) =>
                this.waitingReads.push(resolve)
            );
        }
    }

    private wakeReads(): void {
        for (const wake of this.waitingReads.splice(0)) wake();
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

    /** Fills what `views` and the serving node's partitions at `block` decide of `misses`; the rest, for the node. */
    private fillFromPartitions(
        state: LightClientState,
        block: ProvenBlock,
        views: PartitionView[],
        misses: AccountStateRead[]
    ): AccountStateRead[] {
        let undecided = misses;
        // a partition may also have reached the block since the read started
        for (const view of new Set([...views, ...this.servingViewsAt(block)])) {
            if (undecided.length === 0) break;
            const decision = view.decide(undecided);
            state.fill(
                decision.decided.map(({ read }) => read),
                decision.decided.map(({ proven }) => proven),
                false
            );
            undecided = decision.undecided;
        }
        return undecided;
    }

    /** What the serving node's partitions hold at `block`, where one is at it. */
    private servingViewsAt(block: ProvenBlock): PartitionView[] {
        return this.servingPartitions().flatMap(({ view }) =>
            view?.block.hash === block.hash ? [view] : []
        );
    }

    /** The partitions of the subscriptions on the node the chain access sends its requests to now. */
    private servingPartitions(): APushedPartition[] {
        const serving = this.serving?.node;
        return [...this.subscriptions.values()]
            .filter(({ node }) => node === serving)
            .map(({ partition }) => partition);
    }

    /** The first EVM, started by the first call. */
    private getRules(): Promise<LocalEvm> {
        // a failed start is not kept: the next call starts the EVM again
        this.rules ??= this.options
            .getChainId()
            .then((chainId) => LocalEvm.create(this.options, chainId))
            .catch((error) => {
                this.rules = undefined;
                throw error;
            });
        return this.rules;
    }
}
