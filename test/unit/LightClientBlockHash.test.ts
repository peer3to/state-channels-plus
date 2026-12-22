import { NotLocalError } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientUnavailableError";
import StorageProofError from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/StorageProofError";
import { sleep } from "@/utils";
import { Address } from "@ethereumjs/util";
import {
    lightClientOverAccounts,
    RecordedAccountsReader
} from "@test/fixtures/lightClient/RecordedAccountsReader";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { keccak256, toBeHex, ZeroHash } from "ethers";

/** Returns BLOCKHASH of the word it is called with. */
const BLOCK_HASH_OF = "0x6000354060005260206000f3";
const CONTRACT = `0x${"b10c".repeat(10)}`;
/** The block the call runs on. */
const CURRENT = 100n;
/** A window of three blocks, small enough to leave in a test. */
const WINDOW = 3;
/** Far longer than a call over recorded state takes: one still unanswered by then waits for something else. */
const OTHER_CALL_WAIT_MS = 2_000;
/** The most block hashes one read proves; a call that asks for more is left to the node. */
const MAX_PROVEN_BLOCK_HASHES = 256;
/** The block the call that reads many hashes runs on, and the window that reaches back to the genesis block. */
const FAR_CURRENT = 300n;
const FAR_WINDOW = 300;
/**
 * Reads the hash of the numbers 0 up to the word it is called with, and stops:
 * PUSH1 0; JUMPDEST; DUP1 BLOCKHASH POP; PUSH1 1 ADD; PUSH1 0 CALLDATALOAD;
 * DUP2 LT; PUSH1 2 JUMPI; STOP.
 */
const READS_MANY_HASHES = "0x60005b804050600101600035811060025700";

/**
 * STATICCALLs the counted precompile, then reads the hash of the word it is
 * called with and, when that is not zero, runs JUMPDEST PUSH1 POP before it stops.
 */
const COUNTED = "0x0000000000000000000000000000000000000101";
const ESTIMATED = `0x600060006000600073${COUNTED.slice(2)}5afa5060003540602857005b60005000`;

/**
 * What ESTIMATED executes with a hash that is not zero: 5 x 3 for the pushes, 2
 * for GAS, 100 for the call of a warm address, 2 for POP; 3 + 3 + 20 for the
 * hash; 3 + 10 for the jump; 1 + 3 + 2 where it lands. A zero hash ends 6 short.
 */
const ESTIMATED_EXECUTION = 164;
/** The runs of ESTIMATED that reach its precompile: one that finds the hash unproven, then one at Ethereum's prices and one at the chain's over the proven hash. */
const DISCOVERY_RUNS = 3;

/** A hash a test gives block `number`. */
function hashOf(number: number): string {
    return keccak256(toBeHex(number, 32));
}

/** A light client over a chain that holds the hash of every number 0 to 100, with `reader` recording what it is asked. */
function lightClientOverBlocks(
    options: { refuses?: boolean; answered?: Promise<void> } = {}
) {
    const blockHashes = Object.fromEntries(
        Array.from({ length: 101 }, (_, number) => [number, hashOf(number)])
    );
    const reader = new RecordedAccountsReader(
        { [CONTRACT]: { code: BLOCK_HASH_OF } },
        {
            currentNumber: CURRENT,
            blockHashes,
            refusesBlockHashes: options.refuses,
            blockHashesAnswered: options.answered
        }
    );
    return {
        reader,
        lightClient: lightClientOverAccounts({}, [], reader, WINDOW)
    };
}

async function blockHashOf(
    lightClient: ReturnType<typeof lightClientOverBlocks>["lightClient"],
    number: number
): Promise<string> {
    const { value } = await lightClient.call({
        to: CONTRACT,
        data: toBeHex(number, 32)
    });
    if (value.kind !== "return") throw new Error("The call did not return");
    return value.data;
}

/** A light client over a chain of 301 blocks, whose window holds all of them, with a contract that reads many hashes. */
function lightClientOverFarBlocks() {
    const blockHashes = Object.fromEntries(
        Array.from({ length: 301 }, (_, number) => [number, hashOf(number)])
    );
    const reader = new RecordedAccountsReader(
        { [CONTRACT]: { code: READS_MANY_HASHES } },
        { currentNumber: FAR_CURRENT, blockHashes }
    );
    return {
        reader,
        lightClient: lightClientOverAccounts({}, [], reader, FAR_WINDOW)
    };
}

describe("LightClient BLOCKHASH", function () {
    it("answers the hash of the blocks before the one it runs on from the chain's map, the previous one included, the hash of the block whose state it runs on and zero for a later block, asks the chain for the blocks inside its window and answers zero for older ones, and asks it for the genesis block's hash whatever the window", async function () {
        const previous = lightClientOverBlocks();

        expect(
            await blockHashOf(previous.lightClient, 99),
            "previous block"
        ).to.equal(hashOf(99));
        expect(
            await blockHashOf(previous.lightClient, 98),
            "block before the previous"
        ).to.equal(hashOf(98));

        const current = lightClientOverBlocks();

        expect(
            await blockHashOf(current.lightClient, 100),
            "block whose state it runs on"
        ).to.equal(hashOf(100));
        expect(
            await blockHashOf(current.lightClient, 101),
            "later block"
        ).to.equal(ZeroHash);

        expect(
            current.reader.requestedBlockHashes,
            "requested for the current and a later block"
        ).to.deep.equal([100]);

        const window = lightClientOverBlocks();

        expect(
            await blockHashOf(window.lightClient, 97),
            "block inside the window"
        ).to.equal(hashOf(97));
        expect(
            await blockHashOf(window.lightClient, 96),
            "block older than the window"
        ).to.equal(ZeroHash);

        // the chain's window is three blocks back from block 100 here
        expect(
            window.reader.requestedBlockHashes,
            "requested for the window's edge"
        ).to.deep.equal([97]);

        const genesis = lightClientOverBlocks();

        expect(
            await blockHashOf(genesis.lightClient, 0),
            "genesis block"
        ).to.equal(hashOf(0));

        expect(
            genesis.reader.requestedBlockHashes,
            "requested for the genesis block"
        ).to.deep.equal([0]);
    });

    it("fails the call when the chain's proof of a hash is refused", async function () {
        const { lightClient } = lightClientOverBlocks({ refuses: true });

        const failure = await blockHashOf(lightClient, 99).then(
            () => undefined,
            (error: unknown) => error
        );

        expect(failure).to.be.instanceOf(StorageProofError);
    });

    it("answers another call while a call waits for the chain's proof of a block hash, then answers the waiting call with the proven hash", async function () {
        let answer!: () => void;
        const answered = new Promise<void>((resolve) => (answer = resolve));
        const { reader, lightClient } = lightClientOverBlocks({ answered });
        const waiting = blockHashOf(lightClient, 99);
        await waitFor(() => reader.requestedBlockHashes.includes(99));

        // a later block's hash is zero without a proof: this call asks the chain for nothing
        const other = await Promise.race([
            blockHashOf(lightClient, 101),
            sleep(OTHER_CALL_WAIT_MS).then(() => "still waiting")
        ]);

        expect(other).to.equal(ZeroHash);
        answer();
        expect(await waiting).to.equal(hashOf(99));
    });

    it("answers a call that reads as many block hashes as one read proves, and leaves to the node a call that reads one more, without asking the chain for it", async function () {
        const atMost = lightClientOverFarBlocks();

        const { value } = await atMost.lightClient.call({
            to: CONTRACT,
            data: toBeHex(MAX_PROVEN_BLOCK_HASHES, 32)
        });

        expect(value.kind, "call that reads 256 hashes").to.equal("return");
        expect(
            atMost.reader.requestedBlockHashes,
            "requested for 256 hashes"
        ).to.have.length(MAX_PROVEN_BLOCK_HASHES);

        const oneMore = lightClientOverFarBlocks();

        const failure = await oneMore.lightClient
            .call({
                to: CONTRACT,
                data: toBeHex(MAX_PROVEN_BLOCK_HASHES + 1, 32)
            })
            .then(
                () => undefined,
                (error: unknown) => error
            );

        expect(failure, "call that reads 257 hashes")
            .to.be.instanceOf(NotLocalError)
            .and.include({ reason: "tooManyBlockHashes" });
        expect(
            oneMore.reader.requestedBlockHashes,
            "requested for 257 hashes"
        ).to.have.length(MAX_PROVEN_BLOCK_HASHES);
    });

    it("estimates a call that reads a block hash with the gas its proven hash makes it use, asks the chain for the hash once, and runs it at the chain's prices once", async function () {
        const accounts = { [CONTRACT]: { code: ESTIMATED } };
        const reader = new RecordedAccountsReader(accounts, {
            currentNumber: CURRENT,
            blockHashes: { 99: hashOf(99) }
        });
        let runs = 0;
        const lightClient = lightClientOverAccounts(
            accounts,
            [
                {
                    address: Address.fromString(COUNTED),
                    function: () => {
                        runs++;
                        return {
                            executionGasUsed: 0n,
                            returnValue: new Uint8Array()
                        };
                    }
                }
            ],
            reader,
            WINDOW
        );
        const estimate = { to: CONTRACT, data: toBeHex(99, 32) };
        // a later block's hash is zero without a proof: this proves all the state
        await lightClient.estimateGas({
            to: CONTRACT,
            data: toBeHex(101, 32)
        });
        runs = 0;

        const discovered = await lightClient.estimateGas(estimate);
        const runsToDiscover = runs;
        const proven = await lightClient.estimateGas(estimate);

        expect(discovered.value).to.include({
            kind: "estimate",
            execution: ESTIMATED_EXECUTION
        });
        expect(discovered.value).to.deep.equal(proven.value);
        expect(reader.requestedBlockHashes).to.deep.equal([99]);
        expect(runs - runsToDiscover, "runs over proven state").to.equal(2);
        expect(runsToDiscover, "runs to discover").to.equal(DISCOVERY_RUNS);
    });
});
