import type AProvenStateReader from "./proof/AProvenStateReader";
import type { NodeRequest, WatchRequest } from "./proof/AProvenStateReader";
import type APushedPartition from "./proof/APushedPartition";
import { PEER3_CHAIN_CONSTANTS } from "./proof/substrate/FrontierChainConstants";
import FrontierProvenStateReader from "./proof/substrate/FrontierProvenStateReader";
import FrontierPushedPartition from "./proof/substrate/FrontierPushedPartition";

/**
 * What a chain charges beyond Ethereum's prices, and what its runner
 * charges for proof size and storage growth.
 */
export type ChainGasPricing = {
    /** An `SSTORE` of a new slot, in place of Ethereum's 20,000; the cold-slot charge comes on top. */
    sstoreSet: bigint;
    /** Per `CALL`, `CALLCODE`, `DELEGATECALL` and `STATICCALL`. */
    call: bigint;
    /** Per 32-byte word of a call's input. */
    callInputWord: bigint;
    /** More for a cold `EXTCODESIZE`, `EXTCODEHASH` and `EXTCODECOPY`. */
    coldCodeAccount: bigint;
    /** More for `SHA3`, and per word of its input. */
    sha3: bigint;
    sha3Word: bigint;
    /** More per word of `CREATE2`'s init code. */
    create2Word: bigint;
    /** The multiple of Ethereum's price each precompile pays, by its address (0 to 9). */
    precompileMultipliers: readonly bigint[];
    /**
     * The precompiles whose price the local hardfork gives below the chain's
     * before the multiple (modexp: the chain runs Osaka's EIP-7883, the local
     * Common stops at Prague): a run that calls one is not gas-exact.
     */
    precompilesBelowChain: readonly number[];
    /** The runner's estimate of the proof size an access reads or writes, in bytes. */
    proofSize: {
        account: bigint;
        codeMetadata: bigint;
        storage: bigint;
        isEmpty: bigint;
        write: bigint;
    };
    /** What the transaction's extrinsic adds to its proof size besides its fields: the signature, the pallet and the call index. */
    extrinsicOverhead: bigint;
    /** Gas the runner charges per byte of proof size; the block's gas limit over its proof size limit. */
    gasPerProofSizeByte: bigint;
    /** Gas the runner charges per byte of storage growth; the block's gas limit over its growth limit. */
    gasPerStorageGrowthByte: bigint;
    /**
     * How near its gas limit, in percent of it, a call's modelled gas may
     * come before the call is left to the node: this model may undercount
     * what the chain uses (`REQ-LC-21-6C48MG`).
     */
    nearLimitPercent: bigint;
};

/** What the light client must know of the chain its nodes serve. */
export type LightClientChain = {
    /** The name the light client root finds this chain by, in {@link LIGHT_CLIENT_CHAINS}. */
    name: string;
    /**
     * The reader of the chain's proof representation, over requests to a
     * node and, where a subscription takes them, watches of the keys it proves.
     */
    createReader: (
        requestNode: NodeRequest,
        watch?: WatchRequest
    ) => AProvenStateReader;
    /** A partition of the chain's proof representation, for one subscription. */
    createPartition: () => APushedPartition;
    /**
     * The code the chain stores at each precompile address it serves itself,
     * as 0x-prefixed hex. An address that holds it and that the application
     * registered no precompile at is not run locally: the read goes to the
     * node.
     */
    precompileStub: string;
    /** What the chain charges beyond Ethereum's prices. */
    gasPricing: ChainGasPricing;
    /** The Ethereum hardfork whose rules the chain's EVM runs, as `@ethereumjs/common` names it. */
    hardfork: string;
    /**
     * The addresses of Ethereum's precompiles the chain serves, lowercase.
     * The local EVM runs no other: an address the hardfork adds a precompile
     * at is a plain account on the chain.
     */
    ethereumPrecompiles: readonly string[];
    /**
     * How many blocks back from the block whose state a call runs on the
     * chain still holds a block hash for, the genesis one apart: its
     * runtime's `BlockHashCount`. pallet-ethereum stores block n's hash and
     * removes block n - BlockHashCount - 1's when n is finalized, so the
     * state after block n holds n - BlockHashCount to n. A number further
     * back is the zero hash; a number this near is proven.
     */
    blockHashWindow: number;
    /**
     * The messages the chain's nodes answer a call's execution failure with,
     * as prefixes: a local answer carrying one is marked as the node's is.
     */
    executionFailureMessages: readonly string[];
};

/**
 * What the peer3 node (`zero-fee-runtime`, Frontier's `eth_call` and
 * `eth_estimateGas`) answers when a call's execution fails without
 * reverting: `-32603` with one of these messages and no revert data, the
 * shape of a read it cannot serve. Recorded from the node on 3 Dec 2026
 * (`zero-fee-node-lc-gas`, peer3-parachain PR #9 at ddf1bf7): out of gas
 * answers "out of gas" for a call and for a gas limit below the intrinsic
 * cost; an estimate that no gas limit satisfies answers "gas required
 * exceeds allowance <limit>". A message listed here is a message prefix.
 */
export const PEER3_EXECUTION_FAILURE_MESSAGES: readonly string[] = [
    "out of gas",
    "gas required exceeds allowance"
];

/**
 * The peer3 chain (`zero-fee-runtime`, peer3-parachain at d845dbfb): a
 * Frontier chain whose runtime adds the XCM precompile to Ethereum's
 * precompiles 1 to 9 (`runtime/src/precompiles.rs`), on Frontier's EVM rules
 * (`EVM_CONFIG = Config::osaka()` in `primitives/evm/src/lib.rs` at Frontier
 * 24fcbdb1). The local EVM's Common knows no hardfork after Prague: an opcode
 * only Osaka has fails locally, and a call that fails without reverting goes
 * to the node. A runtime upgrade that changes either must change these too.
 */
export const PEER3_LIGHT_CLIENT_CHAIN: LightClientChain = {
    name: "peer3",
    createReader: (requestNode, watch) =>
        new FrontierProvenStateReader(
            requestNode,
            PEER3_CHAIN_CONSTANTS,
            watch
        ),
    createPartition: () => new FrontierPushedPartition(PEER3_CHAIN_CONSTANTS),
    // `REVERT_STUB`: PUSH1 0, PUSH1 0, REVERT
    precompileStub: "0x60006000fd",
    // peer3-parachain PR #9 at ddf1bf7 (`runtime/src/configs/frontier.rs`),
    // its evm fork at 8ba60351 (`mod peer3` in `src/executor/stack/executor.rs`)
    // and Frontier at 24fcbdb (`frame/evm/src/runner/stack.rs`, `primitives/evm`)
    gasPricing: {
        sstoreSet: 12_252n,
        call: 900n,
        callInputWord: 3n,
        coldCodeAccount: 2_600n,
        sha3: 60n,
        sha3Word: 12n,
        create2Word: 12n,
        // `PRECOMPILE_PRICE`, indexed by address; the README's list agrees
        precompileMultipliers: [1n, 2n, 1n, 1n, 2n, 26n, 5n, 11n, 12n, 2n],
        precompilesBelowChain: [5],
        proofSize: {
            account: 108n,
            codeMetadata: 76n,
            storage: 116n,
            isEmpty: 93n,
            write: 32n
        },
        // `proof_size_base_cost` in `primitives/ethereum`: 65 + 1 + 1
        extrinsicOverhead: 67n,
        // 75M block gas over 5 MiB, and over 600 KiB
        gasPerProofSizeByte: 75_000_000n / (5n * 1024n * 1024n),
        gasPerStorageGrowthByte: 75_000_000n / (600n * 1024n),
        // the spec's margin for an undercount; no measured bound is known
        nearLimitPercent: 5n
    },
    hardfork: "prague",
    ethereumPrecompiles: [1, 2, 3, 4, 5, 6, 7, 8, 9].map(
        (index) => `0x${index.toString(16).padStart(40, "0")}`
    ),
    // polkadot-runtime-common's BlockHashCount, which peer3's frame_system uses
    blockHashWindow: 4_096,
    executionFailureMessages: PEER3_EXECUTION_FAILURE_MESSAGES
};

/** The chains a light client root can serve, by {@link LightClientChain.name}. */
export const LIGHT_CLIENT_CHAINS: ReadonlyMap<string, LightClientChain> =
    new Map([[PEER3_LIGHT_CLIENT_CHAIN.name, PEER3_LIGHT_CLIENT_CHAIN]]);
