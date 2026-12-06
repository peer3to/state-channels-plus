// @spec-test-coverage-ignore: test-owned probe transactions of the chain's gas prices; executable evidence belongs to its calling test declarations
import { concat, toBeHex } from "ethers";

/** One transaction that exercises one price the chain adds to Ethereum's. */
export type ChainGasProbe = {
    /** The contract the transaction calls, as its runtime code; absent when it goes to `to`. */
    runtime?: string;
    /** The address the transaction goes to when there is no contract: a precompile. */
    to?: string;
    data: string;
};

/**
 * Creation code of a contract whose runtime code is `runtime`: it copies the
 * runtime code to memory and returns it.
 */
export function creationCodeOf(runtime: string): string {
    const length = (runtime.length - 2) / 2;
    return concat([
        // PUSH2 length, DUP1, PUSH1 0x0c, PUSH1 0, CODECOPY, PUSH1 0, RETURN
        `0x61${length.toString(16).padStart(4, "0")}80600c6000396000f3`,
        runtime
    ]);
}

/** The address of precompile `n`. */
function precompile(n: number): string {
    return toBeHex(n, 20);
}

/** A call-family opcode with 64 bytes of input to the empty address 0xaa. */
function callTo(opcode: string, withValue: boolean): string {
    return concat([
        // out length, out offset, in length, in offset
        "0x6000600060406000",
        // the value
        withValue ? "0x6000" : "0x",
        // the empty address 0xaa, GAS, the opcode, STOP
        "0x60aa5a",
        opcode,
        "0x00"
    ]);
}

/** Input of blake2f: 100,000 rounds, then the state, message and offsets, all zero. */
const BLAKE2F_INPUT = concat(["0x000186a0", "0x" + "00".repeat(208), "0x00"]);

/** The probes, by the price they exercise. */
export const CHAIN_GAS_PROBES = {
    // SSTORE of a new slot
    sstoreNew: { runtime: "0x6001600055" + "00", data: "0x" },
    // CALL, CALLCODE, DELEGATECALL and STATICCALL, each with 64 bytes of input
    call: { runtime: callTo("0xf1", true), data: "0x" },
    callCode: { runtime: callTo("0xf2", true), data: "0x" },
    delegateCall: { runtime: callTo("0xf4", false), data: "0x" },
    staticCall: { runtime: callTo("0xfa", false), data: "0x" },
    // a cold EXTCODESIZE
    extCodeSize: { runtime: "0x60bb3b00", data: "0x" },
    // SHA3 of 64 bytes
    sha3: { runtime: "0x604060002000", data: "0x" },
    // CREATE2 of 64 bytes of init code
    create2: { runtime: "0x6000604060006000f500", data: "0x" },
    // a call to a contract with 24,000 bytes of code, whose proof size's gas is more than its execution's
    proofSize: { runtime: "0x" + "00".repeat(24_000), data: "0x" },
    // precompiles 1, 5, 6, 7, 8 and 9
    ecrecover: { to: precompile(1), data: "0x" + "00".repeat(128) },
    modexp: {
        to: precompile(5),
        data: concat([
            toBeHex(1, 32),
            toBeHex(1, 32),
            toBeHex(1, 32),
            "0x020305"
        ])
    },
    // no calldata, so that the floor stays below the gas used
    bn128Add: { to: precompile(6), data: "0x" },
    bn128Mul: { to: precompile(7), data: "0x" + "00".repeat(96) },
    bn128Pairing: { to: precompile(8), data: "0x" },
    blake2f: { to: precompile(9), data: BLAKE2F_INPUT }
} satisfies Record<string, ChainGasProbe>;

export type ChainGasProbeName = keyof typeof CHAIN_GAS_PROBES;

/** What a node answered for one probe, recorded by `scripts/bench/chainGasAnswers.ts`. */
export type ChainGasAnswer = {
    /** The node's `eth_estimateGas`. */
    estimate: number;
    /** The receipt's `gasUsed`. */
    gasUsed: number;
};

/** The file of recorded answers. */
export type ChainGasAnswers = {
    /** The commit of the node that answered. */
    nodeCommit: string;
    answers: Record<ChainGasProbeName, ChainGasAnswer>;
};
