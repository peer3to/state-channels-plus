import {
    ChainGasMeter,
    chainOpcodes,
    chainPrecompiles,
    transactionProofSize,
    type FeeFields
} from "./ChainGasModel";
import type { AccessListEntry } from "./IntrinsicGas";
import type { ChainGasPricing } from "./LightClientChain";
import { LightClientState, type ProveMissing } from "./LightClientState";
import { NotLocalError } from "./NotLocalError";
import type { BlockEnvironment, ProvenBlock } from "./proof/AProvenStateReader";
import type { EvmNativeCustomPrecompile } from "@/evm/EvmCustomPrecompiles";
import { createEvm } from "@/evm/EvmFactory";
import type { Logger } from "@/utils/logging/Logger";
import type { EVM, EVMOpts } from "@ethereumjs/evm";
import { Address } from "@ethereumjs/util";
import { getBytes } from "ethers";

/** The lowercase 0x-prefixed address of a precompile. */
type PrecompileAddress = string;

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
 * Precompile 5, modexp, which the local EVMs do not run: the chain's hardfork
 * prices it otherwise than the local one, and the protocol does not use it.
 */
const MODEXP: EvmNativeCustomPrecompile = {
    address: Address.fromString(`0x${"5".padStart(40, "0")}`),
    function: () => {
        throw new NotLocalError(
            "modexp",
            "The chain's price of modexp is not known here"
        );
    }
};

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

export type LocalEvmOptions = {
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
    logger: Logger;
};

/** Proves what a running call needs, at the block it runs at. */
export type CallProofs = {
    /** Fills the state of the EVM the call runs in. */
    state: ProveMissing;
    /** The Ethereum hash of the block numbered `number`. */
    blockHash: (number: number) => Promise<string>;
};

/** The lowercase addresses of the application's precompiles; their accounts are the chain's. */
export function registeredAddresses(
    customPrecompiles: EvmNativeCustomPrecompile[]
): ReadonlySet<PrecompileAddress> {
    return new Set(
        customPrecompiles.map(({ address }) => address.toString().toLowerCase())
    );
}

/**
 * A local EVM with a state of its own. It runs one call at a time; a call
 * that needs state not proven yet waits for the proof and goes on, so a call
 * runs once, and calls that run at once each take an EVM of their own. With a
 * `meter` it runs at the chain's prices, else at Ethereum's.
 */
export class LocalEvm<
    TMeter extends ChainGasMeter | undefined = ChainGasMeter | undefined
> {
    readonly state: LightClientState;
    /** The block {@link state} was proven at. */
    block?: ProvenBlock;
    /** What the chain's runner counts of the call run last. */
    readonly meter: TMeter;
    private readonly options: LocalEvmOptions;
    /** Ethereum precompile addresses of the local EVM; they have no account on chain. */
    private readonly precompileAddresses = new Set<PrecompileAddress>();
    private readonly registeredPrecompiles: ReadonlySet<PrecompileAddress>;
    /** Proves the block hashes the running call asks for. */
    private proveBlockHash?: CallProofs["blockHash"];
    private evm!: EVM;

    private constructor(options: LocalEvmOptions, meter: TMeter) {
        this.options = options;
        this.meter = meter;
        this.registeredPrecompiles = registeredAddresses(
            options.customPrecompiles
        );
        this.state = new LightClientState({
            isLocalOnly: (address) => this.precompileAddresses.has(address),
            isRegistered: (address) => this.registeredPrecompiles.has(address),
            precompileStub: getBytes(options.precompileStub)
        });
    }

    /** An EVM at Ethereum's prices, for the chain with the id `chainId`. */
    static async create(
        options: LocalEvmOptions,
        chainId: bigint
    ): Promise<LocalEvm<undefined>> {
        const local = new LocalEvm(options, undefined);
        local.evm = await local.createEvm(chainId);
        return local;
    }

    /**
     * An EVM with the chain's prices on top of those of `ethereum`, which
     * runs gas estimates and calls that name a gas limit: the light client's
     * other answers to reads come from an EVM without them.
     */
    static async createWithChainPrices(
        options: LocalEvmOptions,
        ethereum: LocalEvm
    ): Promise<LocalEvm<ChainGasMeter>> {
        const { gasPricing } = options;
        const meter = new ChainGasMeter(gasPricing);
        const local = new LocalEvm(options, meter);
        const evm = await local.createEvm(
            ethereum.common.chainId(),
            chainOpcodes(ethereum.evm, gasPricing, meter),
            chainPrecompiles(ethereum.evm, gasPricing)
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
        local.evm = evm;
        return local;
    }

    /** The rules the EVM runs, with Ethereum's prices unless the chain's were added. */
    get common(): EVM["common"] {
        return this.evm.common;
    }

    /**
     * Runs `request` as a call of the block `environment` with `gasLimit`,
     * with what it needs proven by `proofs`, and clears what the run left in
     * the EVM. With `accessList`, it runs as a transaction does: the caller,
     * the recipient, the coinbase, the precompiles and the list start warm.
     */
    async runCall(
        request: LocalCall,
        environment: BlockEnvironment,
        proofs: CallProofs,
        gasLimit: bigint,
        accessList?: readonly AccessListEntry[]
    ) {
        const { evm, state } = this;
        state.proveMissing = proofs.state;
        this.proveBlockHash = proofs.blockHash;
        try {
            if (this.meter) await this.startMeter(this.meter, request);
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
            const { execResult } = await evm.runCall({
                caller: request.from
                    ? Address.fromString(request.from)
                    : undefined,
                to: Address.fromString(request.to),
                data: getBytes(request.data),
                value: request.value,
                gasLimit,
                block: this.blockOf(environment)
            });
            return execResult;
        } finally {
            state.proveMissing = undefined;
            this.proveBlockHash = undefined;
            state.resetCallWrites();
            evm.journal.cleanJournal();
            evm.transientStorage.clear();
        }
    }

    /** Starts counting what the chain's runner estimates for the transaction `request`. */
    private async startMeter(
        meter: ChainGasMeter,
        request: LocalCall
    ): Promise<void> {
        const to = Address.fromString(request.to);
        meter.reset();
        meter.transaction(
            transactionProofSize(this.options.gasPricing, request, request.fees)
        );
        // the run reads the recipient's account next: asked for first, it is proven together with the code
        await this.state.getAccount(to);
        meter.recipientRead(
            to,
            BigInt((await this.state.getContractCode(to)).length)
        );
    }

    private async createEvm(
        chainId: bigint,
        customOpcodes: NonNullable<EVMOpts["customOpcodes"]> = [],
        chainPricedPrecompiles: EvmNativeCustomPrecompile[] = []
    ): Promise<EVM> {
        const evm = await createEvm(
            {
                stateManager: this.state,
                blockchain: this.blockHashes(),
                customPrecompiles: [
                    ...this.options.customPrecompiles,
                    ...chainPricedPrecompiles,
                    MODEXP
                ],
                customOpcodes: [
                    ...customOpcodes,
                    this.blockHashOpcode(),
                    // an entry with only the opcode deletes it
                    ...WITHDRAWN_OPCODES.map((opcode) => ({ opcode }))
                ]
            },
            this.options.logger
        );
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
            logicFunction: async (runState) => {
                const number = runState.stack.pop();
                runState.stack.push(
                    await this.blockHashOf(
                        number,
                        runState.env.block.header.number
                    )
                );
            }
        };
    }

    /** The hash BLOCKHASH of `number` pushes in a call that runs on the state after block `current`. */
    private async blockHashOf(
        number: bigint,
        current: bigint
    ): Promise<bigint> {
        if (!this.proveBlockHash)
            throw new Error("BLOCKHASH ran outside a call");
        const { blockHashWindow } = this.options;
        // the state read is the one after block `current`, which holds that block's hash: a later block holds none yet; the map prunes the rest, the genesis hash apart
        if (
            number > current ||
            (number !== 0n && number + BigInt(blockHashWindow) < current)
        )
            return 0n;
        const hash = await this.proveBlockHash(Number(number));
        // a hash the node proved on request, not a pushed one
        this.state.markUsedNodeProof();
        return BigInt(hash);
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
