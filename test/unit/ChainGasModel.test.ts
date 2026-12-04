import {
    ChainGasMeter,
    effectiveGas,
    transactionProofSize
} from "@/evm/p2pRuntime/rpcNodes/lightClient/ChainGasModel";
import { PEER3_LIGHT_CLIENT_CHAIN } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientChain";
import { Address } from "@ethereumjs/util";
import { expect } from "chai";
import { toBeHex } from "ethers";

const pricing = PEER3_LIGHT_CLIENT_CHAIN.gasPricing;
const CONTRACT = Address.fromString(`0x${"c0de".repeat(10)}`);

/** A transaction's proof size with a given data length and nothing else. */
function sizeWithData(bytes: number): bigint {
    return transactionProofSize(pricing, { data: "0x" + "00".repeat(bytes) });
}

/** An access list entry of `keys` storage keys. */
function entry(keys: number) {
    return {
        address: `0x${"ab".repeat(20)}`,
        storageKeys: Array.from({ length: keys }, (_, index) =>
            toBeHex(index, 32)
        )
    };
}

describe("The chain's gas of a transaction", function () {
    // The runner charges the largest of the execution's gas, the proof size at
    // floor(75,000,000 / (5 x 1,024 x 1,024)) = 14 gas a byte, and the
    // storage growth at floor(75,000,000 / (600 x 1,024)) = 122 gas a byte.

    it("is the execution's gas when that is the most", function () {
        const meter = new ChainGasMeter(pricing);
        meter.transaction(100n);
        meter.slotGrown(CONTRACT, new Uint8Array(32));

        // 100 x 14 = 1,400 and 116 x 122 = 14,152
        expect(effectiveGas(pricing, 20_000n, meter)).to.equal(20_000n);
    });

    it("is the proof size's gas when that is the most", function () {
        const meter = new ChainGasMeter(pricing);
        meter.transaction(1_000n);

        expect(effectiveGas(pricing, 5_000n, meter)).to.equal(14_000n);
    });

    it("is the storage growth's gas when that is the most", function () {
        const meter = new ChainGasMeter(pricing);
        for (let slot = 1; slot <= 3; slot++)
            meter.slotGrown(CONTRACT, Uint8Array.of(slot));

        // 3 slots x 116 bytes x 122
        expect(effectiveGas(pricing, 5_000n, meter)).to.equal(42_456n);
    });

    it("is the execution's gas where it equals the proof size's", function () {
        const meter = new ChainGasMeter(pricing);
        meter.transaction(500n);

        expect(effectiveGas(pricing, 7_000n, meter)).to.equal(7_000n);
    });
});

describe("The proof size of a transaction on the chain", function () {
    // The runner's `proof_size_base_cost`: the extrinsic's 67 bytes, the
    // call's tag and address 21, a data length of 1 byte, the nonce and gas
    // limit 64, three absent fee fields 3, the value 32, a chain id 9, an
    // empty authorization list 1 and an empty access list 1: 199 bytes.

    it("is 199 bytes for a call with no data, no fee fields and no access list", function () {
        expect(sizeWithData(0)).to.equal(199n);
    });

    it("adds each byte of data, with a one byte length up to 63 bytes", function () {
        expect(sizeWithData(63)).to.equal(199n + 63n);
    });

    it("adds a second byte of length for 64 bytes of data", function () {
        expect(sizeWithData(64)).to.equal(199n + 1n + 64n);
    });

    it("adds four bytes of length for 16,384 bytes of data", function () {
        expect(sizeWithData(16_384)).to.equal(199n + 3n + 16_384n);
    });

    it("adds 32 bytes for a gas price the request names", function () {
        const size = transactionProofSize(
            pricing,
            { data: "0x" },
            { gasPrice: true, maxFeePerGas: false, maxPriorityFeePerGas: false }
        );

        expect(size).to.equal(199n + 32n);
    });

    it("adds 32 bytes for each of a max fee and a max priority fee the request names", function () {
        const size = transactionProofSize(
            pricing,
            { data: "0x" },
            { gasPrice: false, maxFeePerGas: true, maxPriorityFeePerGas: true }
        );

        expect(size).to.equal(199n + 2n * 32n);
    });

    it("adds an access list entry's address, key count and 32 bytes a key", function () {
        const size = transactionProofSize(pricing, {
            data: "0x",
            accessList: [entry(2)]
        });

        // 20 + 1 + 2 x 32
        expect(size).to.equal(199n + 85n);
    });

    it("adds a second byte of length for 64 keys of an access list entry", function () {
        const size = transactionProofSize(pricing, {
            data: "0x",
            accessList: [entry(64)]
        });

        // 20 + 2 + 64 x 32
        expect(size).to.equal(199n + 2_070n);
    });

    it("adds a second byte of length for 64 entries of the access list", function () {
        const size = transactionProofSize(pricing, {
            data: "0x",
            accessList: Array.from({ length: 64 }, () => entry(0))
        });

        // one more byte of length, and 64 x (20 + 1)
        expect(size).to.equal(199n + 1n + 1_344n);
    });
});
