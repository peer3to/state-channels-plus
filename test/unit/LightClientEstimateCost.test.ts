import type {
    AccountStateRead,
    ProvenAccountState,
    ProvenBlock
} from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/AProvenStateReader";
import { withGasHeadroom } from "@/utils/gas";
import { Address } from "@ethereumjs/util";
import {
    lightClientOverAccounts,
    RecordedAccountsReader
} from "@test/fixtures/lightClient/RecordedAccountsReader";
import { expect } from "chai";

/** What the chain stores at each precompile address it serves itself. */
const STUB = "0x60006000fd";
/** Where the application registers its precompile, which the chain holds the stub at. */
const COUNTED = "0x0000000000000000000000000000000000000101";
const SENDER = `0x${"5e0d".repeat(10)}`;
/** A chain of contracts, each reached by a STATICCALL of the one before it. */
const CHAIN = [1, 2, 3, 4].map(
    (index) => `0x${index.toString(16).padStart(40, "a")}`
);

/** PUSH20 of `address`. */
function push(address: string): string {
    return `73${address.slice(2)}`;
}

/** A STATICCALL to `address` with no data, whose result is dropped. */
function staticCall(address: string): string {
    return `6000600060006000${push(address)}5afa50`;
}

/** Code that calls the counted precompile, then `next` when there is one. */
function callerCode(next?: string): string {
    return `0x${staticCall(COUNTED).slice(0)}${next ? staticCall(next) : ""}00`;
}

/** A reader that counts the requests it is asked to prove. */
class CountingReader extends RecordedAccountsReader {
    proofRequests = 0;

    override async read(
        block: ProvenBlock,
        reads: AccountStateRead[]
    ): Promise<ProvenAccountState[]> {
        this.proofRequests++;
        return await super.read(block, reads);
    }
}

/** A light client over the chain of contracts, which counts the runs that reach the application's precompile. */
function countedClient() {
    const accounts = {
        [COUNTED]: { code: STUB },
        ...Object.fromEntries(
            CHAIN.map((address, index) => [
                address,
                { code: callerCode(CHAIN[index + 1]) }
            ])
        )
    };
    const reader = new CountingReader(accounts);
    const runs = { reached: 0 };
    const lightClient = lightClientOverAccounts(
        accounts,
        [
            {
                address: Address.fromString(COUNTED),
                function: () => {
                    runs.reached++;
                    return {
                        executionGasUsed: 0n,
                        returnValue: new Uint8Array()
                    };
                }
            }
        ],
        reader
    );
    return { lightClient, reader, runs };
}

/** Code that writes slot 1 and reads it back, which the chain prices by slot. */
const TOUCHES_STORAGE = "0x600160015560015400";
const STORING = `0x${"57a0".repeat(10)}`;

/** Levels of calls below the first contract that the signers' headroom covers. */
const CALL_LEVELS = 16;
/** Hashes 1.5 MB of memory: most of the gas of the calls above it. */
const HASHES_MUCH = "0x621800006000205000";

/** Code that gives all its gas to a call of `next`, and fails when that fails. */
function failsWithItsCall(next: string): string {
    // STATICCALL, JUMPI to the JUMPDEST at 41 when it succeeded, else REVERT
    return `0x6000600060006000${push(next)}5afa602657600080fd5b00`;
}

const ESTIMATE = { from: SENDER, to: CHAIN[0], data: "0x" };

describe("LightClient estimate that finds state missing as it runs", function () {
    it("gives the gas it gives once all the state is proven", async function () {
        const { lightClient, reader } = countedClient();

        const discovered = await lightClient.estimateGas(ESTIMATE);
        const requestsToDiscover = reader.proofRequests;
        const proven = await lightClient.estimateGas(ESTIMATE);

        expect(requestsToDiscover).to.be.greaterThan(1);
        expect(reader.proofRequests).to.equal(requestsToDiscover);
        expect(discovered.value.kind).to.equal("estimate");
        expect(discovered.value).to.deep.equal(proven.value);
    });

    it("runs it once, however much of its state is proven while it runs", async function () {
        const { lightClient, runs } = countedClient();

        await lightClient.estimateGas(ESTIMATE);

        // each contract of the chain calls the precompile once
        expect(runs.reached).to.equal(CHAIN.length);
    });

    it("gives gas that is short for 16 levels of calls, which each keep 1/64 back, and enough with the signers' headroom", async function () {
        const levels = Array.from(
            { length: CALL_LEVELS + 1 },
            (_, level) => `0x${(level + 1).toString(16).padStart(40, "b")}`
        );
        const lightClient = lightClientOverAccounts(
            Object.fromEntries(
                levels.map((address, level) => [
                    address,
                    {
                        code:
                            level === CALL_LEVELS
                                ? HASHES_MUCH
                                : failsWithItsCall(levels[level + 1])
                    }
                ])
            )
        );
        const request = { from: SENDER, to: levels[0], data: "0x" };

        const { value } = await lightClient.estimateGas(request);

        if (value.kind !== "estimate")
            throw new Error(`Expected an estimate, got ${value.kind}`);
        const estimate = BigInt(value.gas);
        // above the 5% within which a call is left to the node
        const short = (estimate * 110n) / 100n;
        expect(
            (await lightClient.call({ ...request, gas: short })).value.kind
        ).to.equal("revert");
        expect(
            (
                await lightClient.call({
                    ...request,
                    gas: withGasHeadroom(estimate)
                })
            ).value.kind
        ).to.equal("return");
    });

    it("prices the storage a run touches where no Buffer global exists, as in a browser thread without a shim", async function () {
        const lightClient = lightClientOverAccounts({
            [STORING]: { code: TOUCHES_STORAGE }
        });
        const estimate = { from: SENDER, to: STORING, data: "0x" };
        // the EVMs start before the global goes: only the pricing runs without it
        await lightClient.estimateGas(estimate);
        const held = globalThis.Buffer;
        let answer;
        try {
            // @ts-expect-error a browser thread without a shim has no Buffer
            delete globalThis.Buffer;
            answer = await lightClient.estimateGas(estimate);
        } finally {
            globalThis.Buffer = held;
        }

        expect(answer.value.kind).to.equal("estimate");
    });
});
