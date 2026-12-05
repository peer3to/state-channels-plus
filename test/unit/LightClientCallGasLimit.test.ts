import { NotLocalError } from "@/evm/p2pRuntime/rpcNodes/lightClient/LightClientUnavailableError";
import { precompileAddress } from "@test/fixtures/lightClient/ChainGasEstimates";
import { lightClientOverAccounts } from "@test/fixtures/lightClient/RecordedAccountsReader";
import { expect } from "chai";
import { concat, toBeHex } from "ethers";

const CONTRACT = `0x${"c0de".repeat(10)}`;
/** Returns the word 0x2a. */
const RETURNS_42 = "0x602a60005260206000f3";
/** The gas of a call with no calldata: the base cost. */
const INTRINSIC_GAS = 21_000n;
/** The gas limit of the block the recorded chain's calls run on. */
const BLOCK_GAS_LIMIT = 30_000_000n;

/** The gas of RETURNS_42 at the chain's prices: its intrinsic gas and 18 of execution; its proof size's gas, 594 x 14, is less. */
const RETURNS_42_NEEDS = 21_018n;
/** ADDRESS BALANCE POP STOP: reads the balance of its own address. */
const READS_OWN_BALANCE = "0x30315000";
/** A contract of 24,000 bytes of code, which STOPs at once. */
const MUCH_CODE = "0x" + "00".repeat(24_000);
/** The gas of the proof size of a call to MUCH_CODE: (199 + 108 + 93 + 76 + 24,000 + 108) = 24,584 bytes x 14. */
const MUCH_CODE_NEEDS = 344_176n;

/** The outcome of a call to the contract with the gas limit `gas`, or the error that leaves it to the node. */
async function callWithGas(
    gas: bigint,
    code = RETURNS_42,
    to = CONTRACT,
    data = "0x"
) {
    const lightClient = lightClientOverAccounts({
        [CONTRACT]: { code }
    });
    return await lightClient.call({ to, data, gas }).then(
        ({ value }) => value,
        (error: unknown) => error
    );
}

describe("LightClient call with a gas limit at the bounds", function () {
    it("leaves to the node a call whose gas limit is below its intrinsic gas or above the block's, and runs locally a call whose gas limit is its intrinsic gas, answering out of gas for a call that executes anything, or the block's", async function () {
        expect(
            await callWithGas(INTRINSIC_GAS - 1n),
            "gas limit below the intrinsic gas"
        ).to.be.instanceOf(NotLocalError);
        expect(
            await callWithGas(INTRINSIC_GAS),
            "gas limit the intrinsic gas"
        ).to.deep.equal({
            kind: "failure",
            message: "out of gas"
        });
        expect(
            await callWithGas(BLOCK_GAS_LIMIT + 1n),
            "gas limit above the block's"
        ).to.be.instanceOf(NotLocalError);
        expect(
            await callWithGas(BLOCK_GAS_LIMIT),
            "gas limit the block's"
        ).to.have.property("kind", "return");
    });

    it("answers out of gas for a call whose gas limit is one below the gas it needs, and at the 95% boundary of that gas leaves the call to the node up to the highest limit at which it needs 95%, and runs it locally from the lowest at which it needs less, both for gas needed that is the limit's 95% and for one that is not", async function () {
        expect(
            await callWithGas(RETURNS_42_NEEDS - 1n),
            "gas limit one below the gas needed"
        ).to.deep.equal({
            kind: "failure",
            message: "out of gas"
        });
        expect(
            await callWithGas(RETURNS_42_NEEDS),
            "gas needed equal to the limit, within 5%"
        ).to.be.instanceOf(NotLocalError);
        // 21,018 x 100 >= 22,124 x 95, and 21,018 x 100 < 22,125 x 95
        expect(
            await callWithGas(22_124n),
            "highest limit at which it needs 95%"
        ).to.be.instanceOf(NotLocalError);
        expect(
            await callWithGas(22_125n),
            "lowest limit at which it needs less than 95%"
        ).to.have.property("kind", "return");
        // 18 zero bytes of calldata: 21,000 + 18 x 4 + 18 of execution = 21,090,
        // and 21,090 x 100 = 22,200 x 95
        expect(
            await callWithGas(
                22_200n,
                RETURNS_42,
                CONTRACT,
                "0x" + "00".repeat(18)
            ),
            "needs exactly 95%"
        ).to.be.instanceOf(NotLocalError);
        expect(
            await callWithGas(
                22_201n,
                RETURNS_42,
                CONTRACT,
                "0x" + "00".repeat(18)
            ),
            "limit one above the one at which it needs exactly 95%"
        ).to.have.property("kind", "return");
    });

    it("answers out of gas for a call whose proof size's gas is above its limit while its execution fits, leaves to the node one whose proof size's gas is within 5% of its limit, and runs locally one below 95% of it", async function () {
        // the contract stops at once: only the proof size's 344,176 is above the limit
        expect(
            await callWithGas(300_000n, MUCH_CODE),
            "proof size's gas above the limit"
        ).to.deep.equal({
            kind: "failure",
            message: "out of gas"
        });
        // 344,176 x 100 >= 362,290 x 95, and 344,176 x 100 < 362,291 x 95
        expect(
            await callWithGas(362_290n, MUCH_CODE),
            "proof size's gas within 5% of the limit"
        ).to.be.instanceOf(NotLocalError);
        expect(
            await callWithGas(362_291n, MUCH_CODE),
            "proof size's gas below 95% of the limit"
        ).to.have.property("kind", "return");
    });

    it("leaves to the node a call with a gas limit that reaches modexp, which the local hardfork prices below the chain's, and runs locally one that reaches bn128 addition, whose price the chain's multiple makes exact", async function () {
        const modexpInput = concat([
            toBeHex(1, 32),
            toBeHex(1, 32),
            toBeHex(1, 32),
            "0x020305"
        ]);

        expect(
            await callWithGas(
                1_000_000n,
                RETURNS_42,
                precompileAddress(5),
                modexpInput
            ),
            "modexp"
        ).to.be.instanceOf(NotLocalError);
        expect(
            await callWithGas(1_000_000n, RETURNS_42, precompileAddress(6)),
            "bn128 addition"
        ).to.have.property("kind", "return");
    });

    it("runs a call with a gas limit as the chain runs a transaction, its recipient warm: a call that reads its own balance returns at a gas limit it would run out of with its recipient cold", async function () {
        // warm: 21,000 + ADDRESS 2 + BALANCE 100 + POP 2 = 21,104, and 21,104 x 100 < 22,216 x 95;
        // cold, BALANCE costs 2,600: 23,604, above the limit
        expect(await callWithGas(22_216n, READS_OWN_BALANCE)).to.have.property(
            "kind",
            "return"
        );
    });
});
