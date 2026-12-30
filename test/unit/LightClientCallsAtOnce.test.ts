import { Address } from "@ethereumjs/util";
import { lightClientOverHeldProofs } from "@test/fixtures/lightClient/PushedLightClientFixture";
import {
    lightClientOverAccounts,
    RecordedAccountsReader,
    staticCallerCode
} from "@test/fixtures/lightClient/RecordedAccountsReader";
import { expect } from "chai";
import { getAddress, toBeHex } from "ethers";

const READS = getAddress("0x1000000000000000000000000000000000000001");
const WRITES = getAddress("0x2000000000000000000000000000000000000002");
const RETURNS = getAddress("0x3000000000000000000000000000000000000003");
/** Each contract's code: reads slot 0; writes 1 to slot 0, which holds nothing; returns slot 0. */
const CODES = {
    [READS]: "0x60005400",
    [WRITES]: "0x600160005500",
    [RETURNS]: "0x60005460005260206000f3"
};
/** What the chain holds at slot 0 of each contract. */
const SLOTS = { [READS]: 5, [WRITES]: 0, [RETURNS]: 7 };
/** Far above what a call of these contracts needs, below the block's gas limit. */
const GAS_LIMIT = 1_000_000n;
/** Where the application registers a precompile that answers late. */
const LATE = "0x0000000000000000000000000000000000000101";
/** Gives the word it is called with to the late precompile and returns the word that answers. */
const ASKS_LATE = `0x6000356000526020600060206000${"73" + LATE.slice(2)}5afa5060206000f3`;

/** Runs an estimate or call to each of `targets` at once, their slots proven last to first, and gives how each ended. */
async function runAtOnce(targets: string[]) {
    const { lightClient, reader } = lightClientOverHeldProofs(targets);
    const answers = targets.map((to) =>
        to === RETURNS
            ? lightClient.call({ to, data: "0x", gas: GAS_LIMIT })
            : lightClient.estimateGas({ to, data: "0x" })
    );
    for (const target of targets)
        reader.answerAccount(
            await reader.requestFor(target, "code"),
            CODES[target]
        );
    // every one of them waits for its slot before the first is answered
    const slots = [];
    for (const target of targets)
        slots.push(await reader.requestFor(target, "slot"));
    for (const [index, slot] of [...slots.entries()].reverse())
        reader.answerSlot(slot, SLOTS[targets[index]]);
    return (await Promise.all(answers)).map(({ value }) => value);
}

describe("LightClient calls at once", function () {
    it("gives estimates and a call with a gas limit that wait at the same time what each gives alone", async function () {
        const targets = [READS, WRITES, RETURNS];
        const alone = [];
        for (const target of targets)
            alone.push(...(await runAtOnce([target])));
        const [reads, writes, returned] = alone;
        expect(reads.kind).to.equal("estimate");
        expect(writes.kind).to.equal("estimate");
        expect(writes).to.not.deep.equal(reads);
        expect(returned).to.deep.equal({
            kind: "return",
            data: toBeHex(7, 32)
        });

        expect(await runAtOnce(targets)).to.deep.equal(alone);
    });

    it("asks for the account and code of each contract an estimate reaches in one request", async function () {
        for (const [name, code] of [
            ["STATICCALL", staticCallerCode(READS)],
            ["CALL", `0x6000600060006000600073${READS.slice(2)}5af100`]
        ]) {
            const accounts = {
                [WRITES]: { code },
                [READS]: { code: "0x00" }
            };
            const reader = new RecordedAccountsReader(accounts);

            await lightClientOverAccounts(accounts, [], reader).estimateGas({
                to: WRITES,
                data: "0x"
            });

            expect(
                reader.requestedState
                    .flat()
                    .filter(({ address }) =>
                        [WRITES, READS].includes(getAddress(address))
                    ),
                name
            ).to.deep.equal(
                [WRITES, READS].map((address) => ({
                    address: address.toLowerCase(),
                    slots: [],
                    account: true,
                    code: true
                }))
            );
        }
    });

    it("lets the event loop do other work before the run of each", async function () {
        let turns = 0;
        const turnsAtRuns: number[] = [];
        const lightClient = lightClientOverAccounts({}, [
            {
                address: Address.fromString(LATE),
                function: () => {
                    turnsAtRuns.push(turns);
                    return {
                        executionGasUsed: 0n,
                        returnValue: new Uint8Array()
                    };
                }
            }
        ]);
        const request = { to: LATE, data: "0x" };
        // everything the runs need is proven and started before
        await Promise.all([
            lightClient.call(request),
            lightClient.estimateGas(request)
        ]);
        turnsAtRuns.length = 0;
        const otherWork = setInterval(() => turns++, 0);

        // equal calls would share one run
        const other = { ...request, data: "0x01" };
        await Promise.all([
            lightClient.call(request),
            lightClient.estimateGas(request),
            lightClient.call(other),
            lightClient.estimateGas(other)
        ]);
        clearInterval(otherWork);

        expect(new Set(turnsAtRuns).size).to.equal(4);
    });

    it("gives each of two calls inside one asynchronous precompile its own answer", async function () {
        const inside: (() => void)[] = [];
        let bothInside!: () => void;
        const entered = new Promise<void>((resolve) => (bothInside = resolve));
        const { lightClient, reader } = lightClientOverHeldProofs(
            [READS],
            [
                {
                    address: Address.fromString(LATE),
                    function: async ({ data }) => {
                        const word = Uint8Array.from(data);
                        await new Promise<void>((answer) => {
                            inside.push(answer);
                            if (inside.length === 2) bothInside();
                        });
                        return { executionGasUsed: 0n, returnValue: word };
                    }
                }
            ]
        );
        const words = [toBeHex(1, 32), toBeHex(2, 32)];
        const calls = words.map((data) =>
            lightClient.call({ to: READS, data })
        );
        reader.answerAccount(await reader.requestFor(READS, "code"), ASKS_LATE);

        await entered;
        for (const answer of inside.reverse()) answer();

        expect(
            (await Promise.all(calls)).map(({ value }) => value)
        ).to.deep.equal(words.map((data) => ({ kind: "return", data })));
    });
});
