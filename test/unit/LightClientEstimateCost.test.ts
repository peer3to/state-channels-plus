import type {
    AccountStateRead,
    ProvenAccountState,
    ProvenBlock
} from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/AProvenStateReader";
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

const ESTIMATE = { from: SENDER, to: CHAIN[0], data: "0x" };

describe("LightClient estimate that needs several discovery passes", function () {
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

    it("simulates it at the chain's prices once, not in every pass", async function () {
        const { lightClient, runs } = countedClient();

        await lightClient.estimateGas(ESTIMATE);

        // each pass proves one more contract of the chain, and its run at
        // Ethereum's prices reaches the precompile once per contract proven:
        // 1 + 2 + 3 + 4; the one run at the chain's prices reaches it from all 4
        const sumOfPasses = (CHAIN.length * (CHAIN.length + 1)) / 2;
        expect(runs.reached).to.equal(sumOfPasses + CHAIN.length);
    });

    it("lets the event loop run other work before it ends", async function () {
        const { lightClient } = countedClient();
        // the EVMs start before the estimate under test: their start is not
        // part of what it is asked to yield in
        await lightClient.estimateGas({ from: SENDER, to: SENDER, data: "0x" });
        let otherWorkRan = false;
        setTimeout(() => {
            otherWorkRan = true;
        }, 0);

        await lightClient.estimateGas(ESTIMATE);

        expect(otherWorkRan).to.equal(true);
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
