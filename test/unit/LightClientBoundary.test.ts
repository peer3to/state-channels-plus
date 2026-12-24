import {
    decodeLocalCall,
    decodeQuantity,
    encodeLocalCall,
    encodeQuantity
} from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientBoundary";
import { expect } from "chai";
import { getAddress, toBeHex, ZeroAddress, ZeroHash } from "ethers";

const SENDER = getAddress("0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266");
const CONTRACT = getAddress("0x5fbdb2315678afecb367f032d93f642f64180aa3");

describe("LightClientBoundary", function () {
    it("carries a call with no optional field across as one with none: no sender, value, gas, fee fields or access list", function () {
        const call = { to: CONTRACT, data: "0x1234" };

        expect(decodeLocalCall(encodeLocalCall(call))).to.deep.equal({
            from: undefined,
            to: CONTRACT,
            data: "0x1234",
            value: undefined,
            gas: undefined,
            fees: undefined,
            accessList: undefined
        });
    });

    it("carries a call whose optional fields are present at zero or empty across as present, not as absent", function () {
        const call = {
            from: ZeroAddress,
            to: CONTRACT,
            data: "0x",
            value: 0n,
            gas: 0n,
            fees: {
                gasPrice: false,
                maxFeePerGas: false,
                maxPriorityFeePerGas: false
            },
            accessList: []
        };

        expect(decodeLocalCall(encodeLocalCall(call))).to.deep.equal(call);
    });

    it("carries an estimate with every field set across unchanged, its access list keys in order", function () {
        const estimate = {
            from: SENDER,
            to: CONTRACT,
            data: "0xdeadbeef",
            value: 2n ** 255n,
            gas: 30_000_000n,
            fees: {
                gasPrice: false,
                maxFeePerGas: true,
                maxPriorityFeePerGas: true
            },
            accessList: [
                { address: CONTRACT, storageKeys: [toBeHex(2, 32), ZeroHash] },
                { address: SENDER, storageKeys: [] }
            ]
        };

        expect(decodeLocalCall(encodeLocalCall(estimate))).to.deep.equal(
            estimate
        );
    });

    it("carries a quantity across as the same bigint, from zero to the largest uint256", function () {
        const largest = 2n ** 256n - 1n;

        expect(decodeQuantity(encodeQuantity(0n))).to.equal(0n);
        expect(decodeQuantity(encodeQuantity(largest))).to.equal(largest);
    });

    it("carries a call across as a hex string, which a structured clone keeps unchanged", function () {
        const encoded = encodeLocalCall({ to: CONTRACT, data: "0x", gas: 1n });

        expect(encoded).to.be.a("string");
        expect(decodeLocalCall(structuredClone(encoded)).gas).to.equal(1n);
    });
});
