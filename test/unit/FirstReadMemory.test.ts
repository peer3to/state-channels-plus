import { FirstReadMemory } from "@/evm/p2pRuntime/rpcNodes/lightClient/FirstReadMemory";
import { contractStorageKey } from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/substrate/frontierStateKeys";
import { expect } from "chai";
import { getAddress, keccak256, toBeHex, toUtf8Bytes, Wallet } from "ethers";

/** The blocks a key's first read is remembered, as the memory keeps it. */
const FIRST_READ_WINDOW = 64;

const contract = getAddress(
    new Wallet(keccak256(toUtf8Bytes("first read memory contract"))).address
);

/** The state trie key of a slot of the contract. */
function keyOf(slot: number): string {
    return contractStorageKey(contract, toBeHex(slot, 32));
}

describe("FirstReadMemory", function () {
    let memory: FirstReadMemory;

    beforeEach(function () {
        memory = new FirstReadMemory();
    });

    it("does not repeat the first read of a key", function () {
        expect(memory.repeated([keyOf(1)], 10)).to.deep.equal([]);
    });

    it("repeats a key read again at a later block", function () {
        memory.repeated([keyOf(1)], 10);

        expect(memory.repeated([keyOf(1)], 11)).to.deep.equal([keyOf(1)]);
    });

    it("does not repeat a key read again at the same block", function () {
        memory.repeated([keyOf(1)], 10);

        expect(memory.repeated([keyOf(1)], 10)).to.deep.equal([]);
        // the same block did not move the first read: a later block still repeats it
        expect(memory.repeated([keyOf(1)], 11)).to.deep.equal([keyOf(1)]);
    });

    it("does not repeat a key read again at an earlier block", function () {
        memory.repeated([keyOf(1)], 10);

        expect(memory.repeated([keyOf(1)], 9)).to.deep.equal([]);
    });

    it("tells a repeated key from a first-read key in one read", function () {
        memory.repeated([keyOf(1)], 10);

        expect(memory.repeated([keyOf(2), keyOf(1)], 11)).to.deep.equal([
            keyOf(1)
        ]);
        // the new key was a first read at block 11, so block 12 repeats both
        expect(memory.repeated([keyOf(1), keyOf(2)], 12)).to.deep.equal([
            keyOf(1),
            keyOf(2)
        ]);
    });

    it("compares keys without their case", function () {
        const key = keyOf(1);
        const upperCased = `0x${key.slice(2).toUpperCase()}`;
        memory.repeated([upperCased], 10);

        expect(memory.repeated([key], 11)).to.deep.equal([key]);
    });

    it("repeats a key read again within the window and forgets its first read after it", function () {
        memory.repeated([keyOf(1), keyOf(2)], 100);

        expect(
            memory.repeated([keyOf(1)], 100 + FIRST_READ_WINDOW - 1)
        ).to.deep.equal([keyOf(1)]);
        // the key read at the window's edge is a first read again
        expect(
            memory.repeated([keyOf(2)], 100 + FIRST_READ_WINDOW)
        ).to.deep.equal([]);
        // a repeat did not move the first read: the first key's window ended too
        expect(
            memory.repeated([keyOf(1)], 100 + FIRST_READ_WINDOW)
        ).to.deep.equal([]);
    });

    it("repeats no key of a read at a new height over a thousand blocks, and forgets the old reads", function () {
        for (let height = 1; height <= 1000; height++)
            expect(memory.repeated([keyOf(height)], height)).to.deep.equal([]);

        // the newest key is remembered, the oldest was forgotten long ago
        expect(memory.repeated([keyOf(1000)], 1001)).to.deep.equal([
            keyOf(1000)
        ]);
        expect(memory.repeated([keyOf(1)], 1001)).to.deep.equal([]);
    });

    it("repeats nothing of a key it forgot", function () {
        memory.repeated([keyOf(1), keyOf(2)], 10);
        memory.forget(keyOf(1));

        expect(memory.repeated([keyOf(1), keyOf(2)], 11)).to.deep.equal([
            keyOf(2)
        ]);
    });

    it("forgets the first reads when cleared", function () {
        memory.repeated([keyOf(1)], 10);
        memory.clear();

        expect(memory.repeated([keyOf(1)], 11)).to.deep.equal([]);
    });
});
