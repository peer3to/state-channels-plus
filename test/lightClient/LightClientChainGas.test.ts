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

    it("charges 12 times Ethereum's price for a bn128 pairing, as the gas used the gas test node recorded", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true
        });

        const { record, recorded } =
            await fixture.estimateProbe("bn128Pairing");

        expect(chainGasOf(record)).to.equal(recorded.gasUsed);
    });
});
