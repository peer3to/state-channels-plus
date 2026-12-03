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

    it("prices a new storage slot as the chain does, as the gas used the gas test node recorded", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true
        });

        const { record, recorded } = await fixture.estimateProbe("sstoreNew");

        expect(chainGasOf(record)).to.equal(recorded.gasUsed);
    });

    it("adds the chain's price of a CALL and of its input, as the gas used the gas test node recorded", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true
        });

        const { record, recorded } = await fixture.estimateProbe("call");

        expect(chainGasOf(record)).to.equal(recorded.gasUsed);
    });

    it("adds the chain's price of a CALLCODE and of its input, as the gas used the gas test node recorded", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true
        });

        const { record, recorded } = await fixture.estimateProbe("callCode");

        expect(chainGasOf(record)).to.equal(recorded.gasUsed);
    });

    it("adds the chain's price of a DELEGATECALL and of its input, as the gas used the gas test node recorded", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true
        });

        const { record, recorded } =
            await fixture.estimateProbe("delegateCall");

        expect(chainGasOf(record)).to.equal(recorded.gasUsed);
    });

    it("adds the chain's price of a STATICCALL and of its input, as the gas used the gas test node recorded", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true
        });

        const { record, recorded } = await fixture.estimateProbe("staticCall");

        expect(chainGasOf(record)).to.equal(recorded.gasUsed);
    });

    it("adds the chain's price of a cold EXTCODESIZE, as the gas used the gas test node recorded", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true
        });

        const { record, recorded } = await fixture.estimateProbe("extCodeSize");

        expect(chainGasOf(record)).to.equal(recorded.gasUsed);
    });

    it("adds the chain's price of SHA3 and of its input, as the gas used the gas test node recorded", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true
        });

        const { record, recorded } = await fixture.estimateProbe("sha3");

        expect(chainGasOf(record)).to.equal(recorded.gasUsed);
    });

    it("adds the chain's price of the words of CREATE2's init code, as the gas used the gas test node recorded", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true
        });

        const { record, recorded } = await fixture.estimateProbe("create2");

        expect(chainGasOf(record)).to.equal(recorded.gasUsed);
    });

    it("charges the proof size of a transaction to a contract with much code when that is more than its execution, as the gas used the gas test node recorded", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true
        });

        const { record, recorded } = await fixture.estimateProbe("proofSize");

        expect(chainGasOf(record)).to.equal(recorded.gasUsed);
        // the proof size's gas is far above the execution's
        if (record.local.kind !== "estimate" || !record.local.chain)
            throw new Error("Expected a simulated estimate");
        expect(record.local.chain.gas).to.be.greaterThan(
            10 * record.local.chain.execution
        );
    });

    it("charges twice Ethereum's price for ecrecover, as the gas used the gas test node recorded", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true
        });

        const { record, recorded } = await fixture.estimateProbe("ecrecover");

        expect(chainGasOf(record)).to.equal(recorded.gasUsed);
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

    it("charges 5 times Ethereum's price for bn128 addition, as the gas used the gas test node recorded", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true
        });

        const { record, recorded } = await fixture.estimateProbe("bn128Add");

        expect(chainGasOf(record)).to.equal(recorded.gasUsed);
    });

    it("charges 11 times Ethereum's price for bn128 multiplication, as the gas used the gas test node recorded", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true
        });

        const { record, recorded } = await fixture.estimateProbe("bn128Mul");

        expect(chainGasOf(record)).to.equal(recorded.gasUsed);
    });

    it("charges 12 times Ethereum's price for a bn128 pairing, as the gas used the gas test node recorded", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true
        });

        const { record, recorded } =
            await fixture.estimateProbe("bn128Pairing");

        expect(chainGasOf(record)).to.equal(recorded.gasUsed);
    });

    it("charges twice Ethereum's price for blake2f, as the gas used the gas test node recorded", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true
        });

        const { record, recorded } = await fixture.estimateProbe("blake2f");

        expect(chainGasOf(record)).to.equal(recorded.gasUsed);
    });
});
