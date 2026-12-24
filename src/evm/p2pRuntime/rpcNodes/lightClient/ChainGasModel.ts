import type { ChainGasPricing } from "./LightClientChain";
import {
    getActivePrecompiles,
    getOpcodesForHF,
    type EVM,
    type EVMOpts,
    type ExecResult,
    type PrecompileInput
} from "@ethereumjs/evm";
import { Address } from "@ethereumjs/util";
import { Buffer } from "buffer";

type CustomOpcode = NonNullable<EVMOpts["customOpcodes"]>[number];
type CustomPrecompile = NonNullable<EVMOpts["customPrecompiles"]>[number];
type AddOpcode = Extract<CustomOpcode, { logicFunction: unknown }>;
/** The dynamic gas of one opcode: the gas so far and what the opcode's state adds. */
type GasFunction = NonNullable<AddOpcode["gasFunction"]>;
type RunState = Parameters<GasFunction>[0];

const SHA3 = 0x20;
const BALANCE = 0x31;
const EXTCODESIZE = 0x3b;
const EXTCODECOPY = 0x3c;
const EXTCODEHASH = 0x3f;
const SLOAD = 0x54;
const SSTORE = 0x55;
const CREATE = 0xf0;
const CALL = 0xf1;
const CALLCODE = 0xf2;
const DELEGATECALL = 0xf4;
const CREATE2 = 0xf5;
const STATICCALL = 0xfa;
const SELFDESTRUCT = 0xff;

/** A lowercase 0x-prefixed account address. */
type AccountAddress = string;
/** An account's address and one of its storage slots, as `address:slot`. */
type SlotId = string;

/** The word of the stack at `index`, top first, as the address it names. */
function addressAt(state: RunState, index: number): Address {
    const word = state.stack.peek(index + 1)[index];
    return Address.fromString(
        `0x${BigInt.asUintN(160, word).toString(16).padStart(40, "0")}`
    );
}

/** The 32-byte words that `bytes` bytes take. */
function wordsOf(bytes: bigint): bigint {
    return (bytes + 31n) / 32n;
}

/**
 * What the chain's runner estimates one transaction reads and writes: the
 * proof size of its accesses, and the storage it grows. Each is counted as
 * Frontier's runner counts it (`record_external_operation` and
 * `record_external_dynamic_opcode_cost`): a code access and a slot once per
 * transaction, an account read each time.
 */
export class ChainGasMeter {
    proofSize = 0n;
    storageGrowth = 0n;
    /** Whether the run called a precompile that {@link ChainGasPricing.precompilesBelowChain} lists. */
    hasPriceGap = false;
    /** The accounts whose code a read recorded. */
    private readonly codes = new Set<AccountAddress>();
    /** The slots a read or write recorded. */
    private readonly slots = new Set<SlotId>();
    /** The slots whose growth was recorded. */
    private readonly grown = new Set<SlotId>();

    constructor(private readonly pricing: ChainGasPricing) {}

    /** Starts counting a new transaction. */
    reset(): void {
        this.proofSize = 0n;
        this.storageGrowth = 0n;
        this.hasPriceGap = false;
        this.codes.clear();
        this.slots.clear();
        this.grown.clear();
    }

    /** The proof size of the transaction itself, which its extrinsic puts in the block. */
    transaction(proofSize: bigint): void {
        this.proofSize += proofSize;
    }

    /** An account's basic read. */
    accountRead(): void {
        this.proofSize += this.pricing.proofSize.account;
    }

    /**
     * The first read of the code of `address`, `size` bytes long; a call also
     * checks the account for emptiness.
     */
    codeRead(address: Address, size: bigint, isCall: boolean): void {
        const key = address.toString();
        if (this.codes.has(key)) return;
        const { proofSize } = this.pricing;
        this.proofSize += proofSize.codeMetadata + size;
        if (isCall) this.proofSize += proofSize.isEmpty;
        this.codes.add(key);
    }

    /** The first read of a transaction's recipient: its emptiness, and its code when it has some. */
    recipientRead(address: Address, size: bigint): void {
        const { proofSize } = this.pricing;
        this.accountRead();
        this.proofSize += proofSize.isEmpty;
        if (size > 0n) {
            this.proofSize += proofSize.codeMetadata + size;
            this.codes.add(address.toString());
        }
        // the value transfer
        this.accountRead();
    }

    storageRead(address: Address, slot: Uint8Array, isWrite: boolean): void {
        const id = `${address.toString()}:${Buffer.from(slot).toString("hex")}`;
        if (this.slots.has(id)) return;
        this.slots.add(id);
        const { proofSize } = this.pricing;
        this.proofSize += proofSize.storage + (isWrite ? proofSize.write : 0n);
    }

    /** A write that makes `slot` hold a value where it held none at the start of the transaction. */
    slotGrown(address: Address, slot: Uint8Array): void {
        const id = `${address.toString()}:${Buffer.from(slot).toString("hex")}`;
        if (this.grown.has(id)) return;
        this.grown.add(id);
        this.storageGrowth += this.pricing.proofSize.storage;
    }

    write(): void {
        this.proofSize += this.pricing.proofSize.write;
    }

    isEmptyCheck(): void {
        this.proofSize += this.pricing.proofSize.isEmpty;
    }
}

/** Which fee fields a transaction names. */
export type FeeFields = {
    gasPrice: boolean;
    maxFeePerGas: boolean;
    maxPriorityFeePerGas: boolean;
};

/** The bytes SCALE encodes a length of `length` in. */
function compactLength(length: number): bigint {
    if (length < 64) return 1n;
    if (length < 16_384) return 2n;
    return length < 2 ** 30 ? 4n : 5n;
}

/**
 * The proof size the runner counts for the transaction itself
 * (`proof_size_base_cost` in Frontier's `primitives/ethereum`): its extrinsic,
 * and the SCALE encoding of its `TransactionData`. A call, signed for a chain
 * id, with an optional fee field present or not as the request names it.
 */
export function transactionProofSize(
    pricing: ChainGasPricing,
    call: { data: string; accessList?: readonly { storageKeys: string[] }[] },
    fees: FeeFields = {
        gasPrice: false,
        maxFeePerGas: false,
        maxPriorityFeePerGas: false
    }
): bigint {
    const word = 32n;
    const data = (call.data.length - 2) / 2;
    const optional = (isPresent: boolean) => (isPresent ? 1n + word : 1n);
    let size =
        pricing.extrinsicOverhead +
        // the action: a call's tag and address
        21n +
        compactLength(data) +
        BigInt(data) +
        // the nonce and the gas limit
        2n * word +
        optional(fees.gasPrice) +
        optional(fees.maxFeePerGas) +
        optional(fees.maxPriorityFeePerGas) +
        // the value, and the chain id: present, a u64
        word +
        9n +
        // the authorization list, empty
        1n +
        compactLength(call.accessList?.length ?? 0);
    for (const { storageKeys } of call.accessList ?? [])
        size +=
            20n +
            compactLength(storageKeys.length) +
            word * BigInt(storageKeys.length);
    return size;
}

/** The gas of the chain's runner for a transaction that used `execution` gas: the most of the three it charges. */
export function effectiveGas(
    pricing: ChainGasPricing,
    execution: bigint,
    meter: ChainGasMeter
): bigint {
    const proofSize = meter.proofSize * pricing.gasPerProofSizeByte;
    const growth = meter.storageGrowth * pricing.gasPerStorageGrowthByte;
    return [execution, proofSize, growth].reduce((most, gas) =>
        gas > most ? gas : most
    );
}

/**
 * The opcodes of `evm` with the chain's prices: each keeps its own logic and
 * dynamic gas, adds the chain's surcharge, and has `meter` count what the
 * chain's runner counts.
 */
export function chainOpcodes(
    evm: EVM,
    pricing: ChainGasPricing,
    meter: ChainGasMeter
): CustomOpcode[] {
    const base = getOpcodesForHF(evm.common);
    const codeSize = async (state: RunState, address: Address) =>
        BigInt((await state.stateManager.getContractCode(address)).length);
    const surcharges: Record<number, GasFunction> = {
        [SHA3]: (state) =>
            pricing.sha3 + pricing.sha3Word * wordsOf(state.stack.peek(2)[1]),
        [CREATE2]: async (state) => {
            meter.write();
            meter.accountRead();
            meter.accountRead();
            return pricing.create2Word * wordsOf(state.stack.peek(3)[2]);
        },
        [CREATE]: async () => {
            meter.write();
            meter.accountRead();
            meter.accountRead();
            return 0n;
        },
        [BALANCE]: async () => {
            meter.accountRead();
            return 0n;
        },
        [SELFDESTRUCT]: async () => {
            meter.isEmptyCheck();
            return 0n;
        },
        [SLOAD]: async (state) => {
            meter.storageRead(
                state.interpreter.getAddress(),
                bigIntSlot(state.stack.peek(1)[0]),
                false
            );
            return 0n;
        },
        [SSTORE]: async (state) => {
            const [key, value] = state.stack.peek(2);
            const address = state.interpreter.getAddress();
            const slot = bigIntSlot(key);
            meter.storageRead(address, slot, true);
            const original = await state.interpreter.storageLoad(slot, true);
            if (value !== 0n && original.every((byte) => byte === 0))
                meter.slotGrown(address, slot);
            return 0n;
        }
    };
    for (const op of [EXTCODESIZE, EXTCODECOPY, EXTCODEHASH])
        surcharges[op] = async (state) => {
            const address = addressAt(state, 0);
            const isCold = !state.interpreter.journal.isWarmedAddress(
                address.bytes
            );
            meter.codeRead(address, await codeSize(state, address), false);
            return isCold ? pricing.coldCodeAccount : 0n;
        };
    for (const [op, inputLength, transfers] of [
        [CALL, 4, true],
        [CALLCODE, 4, true],
        [DELEGATECALL, 3, false],
        [STATICCALL, 3, false]
    ] as const)
        surcharges[op] = async (state) => {
            const address = addressAt(state, 1);
            // the EVM reads the account of these next: asked for first, it is proven together with the code
            if (op === CALL || op === STATICCALL)
                await state.stateManager.getAccount(address);
            meter.codeRead(address, await codeSize(state, address), true);
            if (transfers) meter.accountRead();
            return (
                pricing.call +
                pricing.callInputWord *
                    wordsOf(state.stack.peek(inputLength + 1)[inputLength])
            );
        };
    return Object.entries(surcharges).map(([key, surcharge]) => {
        const opcode = Number(key);
        const info = base.opcodes.get(opcode);
        const logicFunction = base.handlers.get(opcode);
        if (!info || !logicFunction)
            throw new Error(`The EVM has no opcode ${opcode}`);
        const dynamicGas = base.dynamicGasHandlers.get(opcode);
        return {
            opcode,
            opcodeName: info.name,
            baseFee: info.fee,
            logicFunction,
            gasFunction: async (
                state: RunState,
                gas: bigint,
                common: Parameters<GasFunction>[2]
            ) => {
                // the surcharge reads the state before the opcode's own gas warms the account
                const extra = await surcharge(state, gas, common);
                return (
                    (dynamicGas ? await dynamicGas(state, gas, common) : gas) +
                    extra
                );
            }
        };
    });
}

/** The 32-byte slot a stack word names. */
function bigIntSlot(word: bigint): Uint8Array {
    return Uint8Array.from(
        Buffer.from(
            BigInt.asUintN(256, word).toString(16).padStart(64, "0"),
            "hex"
        )
    );
}

/**
 * Ethereum's precompiles 1 to 9 of `evm`, each at the multiple of its gas the
 * chain charges.
 */
export function chainPrecompiles(
    evm: EVM,
    pricing: ChainGasPricing,
    meter: ChainGasMeter
): CustomPrecompile[] {
    const ethereum = getActivePrecompiles(evm.common);
    return pricing.precompileMultipliers.flatMap((multiplier, index) => {
        const original = ethereum.get(index.toString(16).padStart(40, "0"));
        if (!original || multiplier === 1n) return [];
        return [
            {
                address: Address.fromString(
                    `0x${index.toString(16).padStart(40, "0")}`
                ),
                function: async (
                    input: PrecompileInput
                ): Promise<ExecResult> => {
                    if (pricing.precompilesBelowChain.includes(index))
                        meter.hasPriceGap = true;
                    // the precompile gets the gas limit's share, so that it runs out where the chain's does
                    const result = await original({
                        ...input,
                        gasLimit: input.gasLimit / multiplier
                    });
                    return {
                        ...result,
                        executionGasUsed: result.executionGasUsed * multiplier
                    };
                }
            }
        ];
    });
}
