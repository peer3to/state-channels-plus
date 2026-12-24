import StorageProofError from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/StorageProofError";
import { sleep } from "@/utils";
import { Address } from "@ethereumjs/util";
import { peer3PartitionPushes } from "@test/fixtures/lightClient/peer3PartitionPushes";
import {
    BLOCK_TIME_MS,
    lightClientOverHeldProofs,
    SERVING_NODE
} from "@test/fixtures/lightClient/PushedLightClientFixture";
import { rejectionOf } from "@test/utils/rejectionOf";
import { expect } from "chai";
import { concat, getAddress, toBeHex } from "ethers";

const { contract, followedTopic, messages, sender } = peer3PartitionPushes;
const SUBSCRIPTION = "recorded followed topic";
const HELD = getAddress("0x1000000000000000000000000000000000000001");
/** An account the chain holds nothing of, which the reader answers at once. */
const EMPTY = getAddress("0x2000000000000000000000000000000000000002");
/** A contract that calls {@link HELD}. */
const OUTER = getAddress("0x3000000000000000000000000000000000000003");
/** Where the application registers a precompile that counts its calls. */
const COUNTED = "0x0000000000000000000000000000000000000101";
/** STATICCALL of the counted precompile, then the sum of slots 0 and 1 returned. */
const COUNTS_THEN_ADDS = `0x600060006000600073${COUNTED.slice(2)}5afa506001546000540160005260206000f3`;
/** Returns the slot named by the word it is called with. */
const READS_NAMED_SLOT = "0x6000355460005260206000f3";
/** More calls at once than the light client keeps idle EVMs for. */
const CALLS_AT_ONCE = 12;

/** STATICCALLs `target`, drops how it went and returns 1. */
function toleratesFailureOf(target: string): string {
    return `0x600060006000600073${target.slice(2)}5afa50600160005260206000f3`;
}

/** A light client whose node proofs of {@link HELD} the test settles, and what reached the counted precompile. */
function heldClient() {
    const runs = { reached: 0 };
    return {
        runs,
        ...lightClientOverHeldProofs(
            [HELD],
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
            ]
        )
    };
}

describe("LightClient calls that find state missing", function () {
    it("run the EVM once, also when the account called and two slots are proven while they run", async function () {
        const { lightClient, reader, runs } = heldClient();

        const call = lightClient.call({ to: HELD, data: "0x" });
        reader.answerAccount(
            await reader.requestFor(HELD, "code"),
            COUNTS_THEN_ADDS
        );
        const first = await reader.requestFor(HELD, "slot");
        const askedBefore = reader.requests.length;
        reader.answerSlot(first, 40);
        reader.answerSlot(
            await reader.requestFor(HELD, "slot", askedBefore),
            2
        );

        const { value, source } = await call;
        expect(value).to.deep.equal({ kind: "return", data: toBeHex(42, 32) });
        expect(source).to.equal("nodeProof");
        expect(runs.reached).to.equal(1);
    });

    it("read all their state at the block they started at while pushes move on, and a call made meanwhile reads the newer block", async function () {
        const { lightClient, reader } = heldClient();
        lightClient.subscribed(SUBSCRIPTION, contract, SERVING_NODE);

        // nothing is pushed yet: the call runs at the node's best block
        const call = lightClient.call({ to: HELD, data: toBeHex(7, 32) });
        const account = await reader.requestFor(HELD, "code");
        // the first recorded push has the number of the node's best block, the second a higher one
        for (const message of messages.slice(0, 2))
            lightClient.pushed(SUBSCRIPTION, message, Date.now());
        const newer = await lightClient.call({ to: EMPTY, data: "0x" });
        reader.answerAccount(account, READS_NAMED_SLOT);
        const slot = await reader.requestFor(HELD, "slot");
        reader.answerSlot(slot, 9);

        const { value, block } = await call;
        expect(value).to.deep.equal({ kind: "return", data: toBeHex(9, 32) });
        expect(newer.block.number).to.be.greaterThan(block.number);
        expect(account.block.hash).to.equal(block.hash);
        expect(slot.block.hash).to.equal(block.hash);
        expect(slot.reads[0].slots).to.deep.equal([toBeHex(7, 32)]);
    });

    it("take what the pushed partition proves from it and ask the node for the rest, again at a newer block", async function () {
        const { lightClient, reader } = heldClient();
        lightClient.subscribed(SUBSCRIPTION, contract, SERVING_NODE);
        const push = (index: number) =>
            lightClient.pushed(SUBSCRIPTION, messages[index], Date.now());
        push(0);

        // the contract reads slot 5 and writes slot 10: the push holds both and the contract's code,
        // not its account or the sender's code
        const request = {
            from: sender,
            to: contract,
            data: concat([
                followedTopic,
                ...[5, 10, 7].map((word) => toBeHex(word, 32))
            ])
        };
        for (const index of [1, 2]) {
            push(index);
            const from = reader.requests.length;
            const { value, source, block } = await lightClient.call(request);
            expect(value).to.deep.equal({ kind: "return", data: "0x" });
            expect(source).to.equal("nodeProof");
            expect(block.number).to.equal(index + 1);
            const asked = reader.requests.slice(from);
            expect(asked.map(({ block: { hash } }) => hash)).to.deep.equal(
                asked.map(() => block.hash)
            );
            expect(asked.flatMap(({ reads }) => reads)).to.deep.equal([
                {
                    address: sender.toLowerCase(),
                    slots: [],
                    account: false,
                    code: true
                },
                {
                    address: contract.toLowerCase(),
                    slots: [],
                    account: true,
                    code: false
                }
            ]);
        }
    });

    it("do not hold up another call while they wait for a proof, and each of many calls at once answers with its own state", async function () {
        const { lightClient, reader } = heldClient();
        const code = lightClient.getCode(HELD);
        reader.answerAccount(
            await reader.requestFor(HELD, "code"),
            READS_NAMED_SLOT
        );
        await code;

        const calls = Array.from({ length: CALLS_AT_ONCE }, (_, slot) =>
            lightClient.call({ to: HELD, data: toBeHex(slot, 32) })
        );
        const slotsAsked = () =>
            reader.requests.filter(({ reads }) => reads[0].slots.length > 0);
        // the account of HELD is asked for once, for all of them
        for (let count = 1; slotsAsked().length < CALLS_AT_ONCE; count++) {
            await reader.requested(count);
            const request = reader.requests[count - 1];
            if (request.reads[0].account) reader.answerAccount(request, "0x");
            await sleep(0);
        }

        // every one of them waits: a call that needs none of it is answered
        const other = await lightClient.call({ to: EMPTY, data: "0x" });
        expect(other.value).to.deep.equal({ kind: "return", data: "0x" });

        // answered last to first
        for (const request of slotsAsked().reverse())
            reader.answerSlot(request, 100 + Number(request.reads[0].slots[0]));
        const answers = await Promise.all(calls);
        expect(answers.map(({ value }) => value)).to.deep.equal(
            answers.map((_, slot) => ({
                kind: "return",
                data: toBeHex(100 + slot, 32)
            }))
        );
    });

    it("fail with the proof's own error when a proof they wait for is refused, and the next call asks again and answers", async function () {
        const { lightClient, reader } = heldClient();
        const request = { to: HELD, data: toBeHex(3, 32) };
        const failing = lightClient.call(request).then(
            () => undefined,
            (error: unknown) => error
        );
        reader.answerAccount(
            await reader.requestFor(HELD, "code"),
            READS_NAMED_SLOT
        );
        const refused = new StorageProofError("the node's proof is refused");
        (await reader.requestFor(HELD, "slot")).reject(refused);

        expect(await failing).to.equal(refused);

        const asked = reader.requests.length;
        const answered = lightClient.call(request);
        reader.answerSlot(await reader.requestFor(HELD, "slot", asked), 5);
        expect((await answered).value).to.deep.equal({
            kind: "return",
            data: toBeHex(5, 32)
        });
        // what was proven for the call that failed is kept
        expect(reader.requests).to.have.length(asked + 1);
    });

    it("read what a partition pushed at their block from it after it moved on, and ask the node for none of it", async function () {
        const request = {
            from: sender,
            to: contract,
            data: concat([
                followedTopic,
                ...[5, 10, 7].map((word) => toBeHex(word, 32))
            ])
        };
        // slot 5 decides what the contract writes, and so the gas; the next push changes it
        const estimate = async (pushedMeanwhile: number[]) => {
            const { lightClient, reader } = lightClientOverHeldProofs([
                contract
            ]);
            lightClient.subscribed(SUBSCRIPTION, contract, SERVING_NODE);
            const push = (index: number) =>
                lightClient.pushed(SUBSCRIPTION, messages[index], Date.now());
            push(0);
            push(1);
            const answer = lightClient.estimateGas(request);
            const account = await reader.requestFor(contract, "account");
            pushedMeanwhile.forEach(push);
            reader.answerAccount(account, "0x");
            const { value, block } = await answer;
            return { value, block, requests: reader.requests };
        };

        const undisturbed = await estimate([]);
        const overtaken = await estimate([2]);

        expect(undisturbed.value.kind).to.equal("estimate");
        expect(overtaken.value).to.deep.equal(undisturbed.value);
        expect(overtaken.block.number).to.equal(2);
        expect(
            overtaken.requests.flatMap(({ reads }) =>
                reads.flatMap(({ slots }) => slots)
            )
        ).to.be.empty;
    });

    it("fail as a whole when a proof is refused inside a sub-call whose failure the caller tolerates, and the next call answers", async function () {
        for (const refusedKind of ["slot", "account"] as const) {
            const { lightClient, reader } = lightClientOverHeldProofs([
                OUTER,
                HELD
            ]);
            const request = { to: OUTER, data: "0x" };
            const failing = rejectionOf(lightClient.call(request));
            reader.answerAccount(
                await reader.requestFor(OUTER, "code"),
                toleratesFailureOf(HELD)
            );
            const account = await reader.requestFor(HELD, "account");
            const refused = new StorageProofError(
                "the node's proof is refused"
            );
            if (refusedKind === "account") account.reject(refused);
            else {
                reader.answerAccount(account, READS_NAMED_SLOT);
                (await reader.requestFor(HELD, "slot")).reject(refused);
            }

            expect(await failing, refusedKind).to.equal(refused);

            const from = reader.requests.length;
            const answered = lightClient.call(request);
            if (refusedKind === "account")
                reader.answerAccount(
                    await reader.requestFor(HELD, "account", from),
                    READS_NAMED_SLOT
                );
            reader.answerSlot(await reader.requestFor(HELD, "slot", from), 5);
            expect((await answered).value, refusedKind).to.deep.equal({
                kind: "return",
                data: toBeHex(1, 32)
            });
        }
    });

    it("fail once they have waited four block times for proofs, and a later call answers", async function () {
        const { lightClient, reader } = heldClient();
        const request = { to: HELD, data: toBeHex(3, 32) };
        lightClient.servingChanged({ node: SERVING_NODE, blockTimeMs: 20 });

        const failure = await rejectionOf(lightClient.call(request));

        expect(failure)
            .to.be.instanceOf(Error)
            .and.have.property("message")
            .that.matches(/did not end within 80 ms/);

        // the proofs come after all, and the next call uses them
        lightClient.servingChanged({
            node: SERVING_NODE,
            blockTimeMs: BLOCK_TIME_MS
        });
        const answered = lightClient.call(request);
        reader.answerAccount(
            await reader.requestFor(HELD, "code"),
            READS_NAMED_SLOT
        );
        reader.answerSlot(await reader.requestFor(HELD, "slot"), 9);
        expect((await answered).value).to.deep.equal({
            kind: "return",
            data: toBeHex(9, 32)
        });
    });

    it("forget what they had proven at a block once a call runs at another one", async function () {
        const { lightClient, reader } = heldClient();
        lightClient.subscribed(SUBSCRIPTION, contract, SERVING_NODE);
        const push = (index: number) =>
            lightClient.pushed(SUBSCRIPTION, messages[index], Date.now());
        const call = async () =>
            await lightClient.call({ from: sender, to: EMPTY, data: "0x" });
        push(0);
        const [{ block }] = await Promise.all([call(), call(), call()]);
        const askedAtBlock = () =>
            reader.requests.filter((asked) => asked.block.hash === block.hash)
                .length;
        const asked = askedAtBlock();
        expect(asked).to.be.greaterThan(0);

        push(1);
        await call();
        // the recorded sync again: the partition goes back to the first block
        push(0);
        expect((await call()).block.hash).to.equal(block.hash);

        expect(askedAtBlock()).to.equal(2 * asked);
    });
});
