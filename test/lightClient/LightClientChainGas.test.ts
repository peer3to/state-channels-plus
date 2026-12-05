// @distributed-requires: lightClient
import {
    chainGasOf,
    LightClientProviderFixture
} from "@test/fixtures/lightClient/LightClientProviderFixture";
import { expect } from "chai";

describe("Light client gas at the chain's prices", function () {
    let fixture: LightClientProviderFixture | undefined;

    afterEach(async function () {
        await fixture?.stop();
        fixture = undefined;
    });

    it("charges 26 times the price of modexp that the local hardfork has, short of the gas used the gas test node recorded by Osaka's higher minimum", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true
        });

        const { record, recorded } = await fixture.estimateProbe("modexp");

        // the node runs Osaka (EIP-7883), whose modexp costs at least 500;
        // the local Common knows no hardfork after Prague, whose minimum is 200
        expect(chainGasOf(record)).to.equal(
            recorded.gasUsed - 26 * (500 - 200)
        );
    });

    it("charges 12 times Ethereum's price for a bn128 pairing, as the gas used the gas test node recorded", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true
        });

        const { record, recorded } =
            await fixture.estimateProbe("bn128Pairing");

        expect(chainGasOf(record)).to.equal(recorded.gasUsed);
    });
});
