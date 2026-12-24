import { peer3PartitionPushes } from "@test/fixtures/lightClient/peer3PartitionPushes";
import {
    lightClientOverHeldProofs,
    SERVING_NODE
} from "@test/fixtures/lightClient/PushedLightClientFixture";
import { expect } from "chai";
import { getAddress } from "ethers";

const { contract, messages, sender } = peer3PartitionPushes;
const SUBSCRIPTION = "recorded followed topic";
const HELD = getAddress("0x1000000000000000000000000000000000000001");
/** Counts down from 5000 in a loop, then stops: some 40,000 steps for the EVM. */
const COUNTING_LOOP = "0x6113885b600190038060035700";
/** Microtask turns that carry a call well past its start and into its loop. */
const TURNS_INTO_THE_LOOP = 200;

/** Lets `turns` turns of the microtask queue pass. */
async function pass(turns: number): Promise<void> {
    for (let turn = 0; turn < turns; turn++) await Promise.resolve();
}

describe("LightClient plain reads and calls", function () {
    it("answers a plain read while a call runs in the EVM", async function () {
        const { lightClient, reader } = lightClientOverHeldProofs([HELD]);
        // the loop's code and its account, proven first
        const code = lightClient.getCode(HELD);
        reader.answerAccount(
            await reader.requestFor(HELD, "code"),
            COUNTING_LOOP
        );
        await code;
        const balance = lightClient.getBalance(HELD);
        reader.answerAccount(
            await reader.requestFor(HELD, "account"),
            COUNTING_LOOP
        );
        await balance;

        // the EVM starts on the first call, which takes more than microtask turns
        await lightClient.call({ to: HELD, data: "0x" });

        const settled: string[] = [];
        const call = lightClient
            .call({ to: HELD, data: "0x" })
            .then(() => settled.push("call"));
        await pass(TURNS_INTO_THE_LOOP);
        const plain = lightClient
            .getCode(HELD)
            .then(() => settled.push("plain read"));
        await Promise.all([call, plain]);

        expect(settled).to.deep.equal(["plain read", "call"]);
    });

    it("keeps the EVM state at the block of a call waiting for a proof while a plain read moves to a newer block", async function () {
        const { lightClient, reader } = lightClientOverHeldProofs([HELD]);
        lightClient.subscribed(SUBSCRIPTION, contract, SERVING_NODE);
        const push = (index: number) =>
            lightClient.pushed(SUBSCRIPTION, messages[index], Date.now());
        push(0);
        push(1);
        // the call at this block asks the node for what the push does not hold of the sender, then for the account of HELD, whose empty code the push proves
        const call = lightClient.call({ from: sender, to: HELD, data: "0x" });
        const held = await reader.requestFor(HELD, "account");

        push(2);
        // a plain read moves to the pushed block, the newest
        const balance = await lightClient.getBalance(sender);
        reader.answerAccount(held, "0x00");
        const answer = await call;

        // the call kept the state it had read at its own block
        expect(answer.value).to.deep.equal({ kind: "return", data: "0x" });
        expect(answer.block.number).to.be.lessThan(balance.block.number);
        expect(reader.requests).to.have.length(2);
    });
});
