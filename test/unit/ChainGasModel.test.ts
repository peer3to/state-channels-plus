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

    it("is the execution's gas when that is the most or where it equals the proof size's, the proof size's gas when that is the most, and the storage growth's gas when that is the most", function () {
        const executionMost = new ChainGasMeter(pricing);
        executionMost.transaction(100n);
        executionMost.slotGrown(CONTRACT, new Uint8Array(32));

        // 100 x 14 = 1,400 and 116 x 122 = 14,152
        expect(
            effectiveGas(pricing, 20_000n, executionMost),
            "execution's gas the most"
        ).to.equal(20_000n);

        const proofSizeMost = new ChainGasMeter(pricing);
        proofSizeMost.transaction(1_000n);

        expect(
            effectiveGas(pricing, 5_000n, proofSizeMost),
            "proof size's gas the most"
        ).to.equal(14_000n);

        const growthMost = new ChainGasMeter(pricing);
        for (let slot = 1; slot <= 3; slot++)
            growthMost.slotGrown(CONTRACT, Uint8Array.of(slot));

        // 3 slots x 116 bytes x 122
        expect(
            effectiveGas(pricing, 5_000n, growthMost),
            "storage growth's gas the most"
        ).to.equal(42_456n);

        const tie = new ChainGasMeter(pricing);
        tie.transaction(500n);

        expect(
            effectiveGas(pricing, 7_000n, tie),
            "execution's gas equals the proof size's"
        ).to.equal(7_000n);
    });
});

describe("The proof size of a transaction on the chain", function () {
    // The runner's `proof_size_base_cost`: the extrinsic's 67 bytes, the
    // call's tag and address 21, a data length of 1 byte, the nonce and gas
    // limit 64, three absent fee fields 3, the value 32, a chain id 9, an
    // empty authorization list 1 and an empty access list 1: 199 bytes.

    it("is 199 bytes for a call with no data, no fee fields and no access list, and adds each byte of data with a one byte length up to 63 bytes, a second byte of length for 64 bytes of data, and four bytes of length for 16,384 bytes of data", function () {
        expect(sizeWithData(0), "no data").to.equal(199n);
        expect(sizeWithData(63), "63 bytes of data").to.equal(199n + 63n);
        expect(sizeWithData(64), "64 bytes of data").to.equal(199n + 1n + 64n);
        expect(sizeWithData(16_384), "16,384 bytes of data").to.equal(
            199n + 3n + 16_384n
        );
    });

    it("adds 32 bytes for a gas price the request names, and for each of a max fee and a max priority fee", function () {
        const gasPrice = transactionProofSize(
            pricing,
            { data: "0x" },
            { gasPrice: true, maxFeePerGas: false, maxPriorityFeePerGas: false }
        );

        expect(gasPrice, "gas price").to.equal(199n + 32n);

        const maxFees = transactionProofSize(
            pricing,
            { data: "0x" },
            { gasPrice: false, maxFeePerGas: true, maxPriorityFeePerGas: true }
        );

        expect(maxFees, "max fee and max priority fee").to.equal(
            199n + 2n * 32n
        );
    });

    it("adds an access list entry's address, key count and 32 bytes a key, a second byte of length for 64 keys of an entry, and a second byte of length for 64 entries of the access list", function () {
        const twoKeys = transactionProofSize(pricing, {
            data: "0x",
            accessList: [entry(2)]
        });

        // 20 + 1 + 2 x 32
        expect(twoKeys, "an entry of two keys").to.equal(199n + 85n);

        const manyKeys = transactionProofSize(pricing, {
            data: "0x",
            accessList: [entry(64)]
        });

        // 20 + 2 + 64 x 32
        expect(manyKeys, "an entry of 64 keys").to.equal(199n + 2_070n);

        const manyEntries = transactionProofSize(pricing, {
            data: "0x",
            accessList: Array.from({ length: 64 }, () => entry(0))
        });

        // one more byte of length, and 64 x (20 + 1)
        expect(manyEntries, "64 entries").to.equal(199n + 1n + 1_344n);
    });
});
