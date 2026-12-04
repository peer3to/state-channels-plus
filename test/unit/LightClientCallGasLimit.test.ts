import { NotLocalError } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientUnavailableError";
import { lightClientOverAccounts } from "@test/fixtures/lightClient/RecordedAccountsReader";
import { expect } from "chai";

const CONTRACT = `0x${"c0de".repeat(10)}`;
/** Returns the word 0x2a. */
const RETURNS_42 = "0x602a60005260206000f3";
/** The gas of a call with no calldata: the base cost. */
const INTRINSIC_GAS = 21_000n;
/** The gas limit of the block the recorded chain's calls run on. */
const BLOCK_GAS_LIMIT = 30_000_000n;

/** The outcome of a call to the contract with the gas limit `gas`, or the error that leaves it to the node. */
async function callWithGas(gas: bigint) {
    const lightClient = lightClientOverAccounts({
        [CONTRACT]: { code: RETURNS_42 }
    });
    return await lightClient.call({ to: CONTRACT, data: "0x", gas }).then(
        ({ value }) => value,
        (error: unknown) => error
    );
}

describe("LightClient call with a gas limit at the bounds", function () {
    it("leaves to the node a call whose gas limit is below its intrinsic gas", async function () {
        expect(await callWithGas(INTRINSIC_GAS - 1n)).to.be.instanceOf(
            NotLocalError
        );
    });

    it("runs locally a call whose gas limit is its intrinsic gas, and answers out of gas for a call that executes anything", async function () {
        expect(await callWithGas(INTRINSIC_GAS)).to.deep.equal({
            kind: "failure",
            message: "out of gas"
        });
    });

    it("leaves to the node a call whose gas limit is above the block's", async function () {
        expect(await callWithGas(BLOCK_GAS_LIMIT + 1n)).to.be.instanceOf(
            NotLocalError
        );
    });

    it("runs locally a call whose gas limit is the block's", async function () {
        expect(await callWithGas(BLOCK_GAS_LIMIT)).to.have.property(
            "kind",
            "return"
        );
    });
});
