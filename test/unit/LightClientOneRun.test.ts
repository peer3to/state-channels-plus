import StorageProofError from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/StorageProofError";
import { sleep } from "@/utils";
import { Address } from "@ethereumjs/util";
import {
    HeldProofReader,
    type HeldRequest
} from "@test/fixtures/lightClient/HeldProofReader";
import { peer3PartitionPushes } from "@test/fixtures/lightClient/peer3PartitionPushes";
import {
    lightClientOverReader,
    SERVING_NODE
} from "@test/fixtures/lightClient/PushedLightClientFixture";
import { recordingLogger } from "@test/fixtures/node/RpcNodesFixture";
import { expect } from "chai";
import { concat, getAddress, toBeHex } from "ethers";

const { contract, followedTopic, messages, sender } = peer3PartitionPushes;
const SUBSCRIPTION = "recorded followed topic";
const HELD = getAddress("0x1000000000000000000000000000000000000001");
/** An account the chain holds nothing of, which the reader answers at once. */
const EMPTY = getAddress("0x2000000000000000000000000000000000000002");
/** Where the application registers a precompile that counts its calls. */
const COUNTED = "0x0000000000000000000000000000000000000101";
/** STATICCALL of the counted precompile, then the sum of slots 0 and 1 returned. */
const COUNTS_THEN_ADDS = `0x600060006000600073${COUNTED.slice(2)}5afa506001546000540160005260206000f3`;
/** Returns the slot named by the word it is called with. */
const READS_NAMED_SLOT = "0x6000355460005260206000f3";
/** More calls at once than the light client keeps idle EVMs for. */
const CALLS_AT_ONCE = 12;

/** A light client whose node proofs of {@link HELD} the test settles, and what reached the counted precompile. */
function heldClient() {
    const reader = new HeldProofReader(HELD);
    const { logger } = recordingLogger("error");
    const runs = { reached: 0 };
    const lightClient = lightClientOverReader(logger, reader, [
        {
            address: Address.fromString(COUNTED),
            function: () => {
                runs.reached++;
                return { executionGasUsed: 0n, returnValue: new Uint8Array() };
            }
        }
    ]);
    return { lightClient, reader, runs };
}

/** The first request for the state of {@link HELD} from request `from` on that names a slot, or its code. */
async function heldRequest(
    reader: HeldProofReader,
    kind: "code" | "slot",
    from = 0
): Promise<HeldRequest> {
    for (let count = from + 1; ; count++) {
        await reader.requested(count);
        const request = reader.requests[count - 1];
        const [read] = request.reads;
        if (
            read.address.toLowerCase() === HELD.toLowerCase() &&
            (kind === "code" ? read.code : read.slots.length > 0)
        )
            return request;
    }
}

/** Answers `request` for the account and code of {@link HELD}, whose code is `code`. */
function answerAccount(request: HeldRequest, code: string): void {
    request.resolve(
        request.reads.map(({ address }) => ({
            address,
            storage: [],
            account: { nonce: 1n, balance: 0n },
            code
        }))
    );
}

/** Answers `request` for one slot with `value`. */
function answerSlot(request: HeldRequest, value: number): void {
    request.resolve(
        request.reads.map(({ address }) => ({
            address,
            storage: [toBeHex(value, 32)]
        }))
    );
}

describe("LightClient calls that find state missing", function () {
    it("run the EVM once, also when the account called and two slots are proven while they run", async function () {
        const { lightClient, reader, runs } = heldClient();

        const call = lightClient.call({ to: HELD, data: "0x" });
        answerAccount(await heldRequest(reader, "code"), COUNTS_THEN_ADDS);
        const first = await heldRequest(reader, "slot");
        const askedBefore = reader.requests.length;
        answerSlot(first, 40);
        answerSlot(await heldRequest(reader, "slot", askedBefore), 2);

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
        const account = await heldRequest(reader, "code");
        // the first recorded push has the number of the node's best block, the second a higher one
        for (const message of messages.slice(0, 2))
            lightClient.pushed(SUBSCRIPTION, message, Date.now());
        const newer = await lightClient.call({ to: EMPTY, data: "0x" });
        answerAccount(account, READS_NAMED_SLOT);
        const slot = await heldRequest(reader, "slot");
        answerSlot(slot, 9);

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
        answerAccount(await heldRequest(reader, "code"), READS_NAMED_SLOT);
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
            if (request.reads[0].account) answerAccount(request, "0x");
            await sleep(0);
        }

        // every one of them waits: a call that needs none of it is answered
        const other = await lightClient.call({ to: EMPTY, data: "0x" });
        expect(other.value).to.deep.equal({ kind: "return", data: "0x" });

        // answered last to first
        for (const request of slotsAsked().reverse())
            answerSlot(request, 100 + Number(request.reads[0].slots[0]));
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
        answerAccount(await heldRequest(reader, "code"), READS_NAMED_SLOT);
        const refused = new StorageProofError("the node's proof is refused");
        (await heldRequest(reader, "slot")).reject(refused);

        expect(await failing).to.equal(refused);

        const asked = reader.requests.length;
        const answered = lightClient.call(request);
        answerSlot(await heldRequest(reader, "slot", asked), 5);
        expect((await answered).value).to.deep.equal({
            kind: "return",
            data: toBeHex(5, 32)
        });
        // what was proven for the call that failed is kept
        expect(reader.requests).to.have.length(asked + 1);
    });
});
