import { FirstReadMemory } from "@/evm/p2pRuntime/rpcNodes/lightClient/FirstReadMemory";
import { slotKey } from "@test/fixtures/lightClient/LightClientProxyRecords";
import { expect } from "chai";
import { getAddress, keccak256, toUtf8Bytes, Wallet } from "ethers";

/** The blocks a key's first read is remembered, as the memory keeps it. */
const FIRST_READ_WINDOW = 64;

const contract = getAddress(
    new Wallet(keccak256(toUtf8Bytes("first read memory contract"))).address
);

describe("FirstReadMemory", function () {
    let memory: FirstReadMemory;

    beforeEach(function () {
        memory = new FirstReadMemory();
    });

    it("does not repeat the first read of a key", function () {
        expect(memory.repeated([slotKey(contract, 1)], 10)).to.deep.equal([]);
    });

    it("repeats a key read again at a later block", function () {
        memory.repeated([slotKey(contract, 1)], 10);

        expect(memory.repeated([slotKey(contract, 1)], 11)).to.deep.equal([
            slotKey(contract, 1)
        ]);
    });

    it("does not repeat a key read again at the same block", function () {
        memory.repeated([slotKey(contract, 1)], 10);

        expect(memory.repeated([slotKey(contract, 1)], 10)).to.deep.equal([]);
        // the same block did not move the first read: a later block still repeats it
        expect(memory.repeated([slotKey(contract, 1)], 11)).to.deep.equal([
            slotKey(contract, 1)
        ]);
    });

    it("does not repeat a key read again at an earlier block", function () {
        memory.repeated([slotKey(contract, 1)], 10);

        expect(memory.repeated([slotKey(contract, 1)], 9)).to.deep.equal([]);
    });

    it("tells a repeated key from a first-read key in one read", function () {
        memory.repeated([slotKey(contract, 1)], 10);

        expect(
            memory.repeated([slotKey(contract, 2), slotKey(contract, 1)], 11)
        ).to.deep.equal([slotKey(contract, 1)]);
        // the new key was a first read at block 11, so block 12 repeats both
        expect(
            memory.repeated([slotKey(contract, 1), slotKey(contract, 2)], 12)
        ).to.deep.equal([slotKey(contract, 1), slotKey(contract, 2)]);
    });

    it("compares keys without their case", function () {
        const key = slotKey(contract, 1);
        const upperCased = `0x${key.slice(2).toUpperCase()}`;
        memory.repeated([upperCased], 10);

        expect(memory.repeated([key], 11)).to.deep.equal([key]);
    });

    it("repeats a key read again within the window and forgets its first read after it", function () {
        memory.repeated([slotKey(contract, 1), slotKey(contract, 2)], 100);

        expect(
            memory.repeated([slotKey(contract, 1)], 100 + FIRST_READ_WINDOW - 1)
        ).to.deep.equal([slotKey(contract, 1)]);
        // the key read at the window's edge is a first read again
        expect(
            memory.repeated([slotKey(contract, 2)], 100 + FIRST_READ_WINDOW)
        ).to.deep.equal([]);
        // a repeat did not move the first read: the first key's window ended too
        expect(
            memory.repeated([slotKey(contract, 1)], 100 + FIRST_READ_WINDOW)
        ).to.deep.equal([]);
    });

    it("repeats no key of a read at a new height over a thousand blocks, and forgets the old reads", function () {
        for (let height = 1; height <= 1000; height++)
            expect(
                memory.repeated([slotKey(contract, height)], height)
            ).to.deep.equal([]);

        // the newest key is remembered, the oldest was forgotten long ago
        expect(memory.repeated([slotKey(contract, 1000)], 1001)).to.deep.equal([
            slotKey(contract, 1000)
        ]);
        expect(memory.repeated([slotKey(contract, 1)], 1001)).to.deep.equal([]);
    });

    it("repeats nothing of a key it forgot", function () {
        memory.repeated([slotKey(contract, 1), slotKey(contract, 2)], 10);
        memory.forget(slotKey(contract, 1));

        expect(
            memory.repeated([slotKey(contract, 1), slotKey(contract, 2)], 11)
        ).to.deep.equal([slotKey(contract, 2)]);
    });

    it("forgets the first reads when cleared", function () {
        memory.repeated([slotKey(contract, 1)], 10);
        memory.clear();

        expect(memory.repeated([slotKey(contract, 1)], 11)).to.deep.equal([]);
    });
});
