// @distributed-requires: lightClient
import { LightClientProviderFixture } from "@test/fixtures/lightClient/LightClientProviderFixture";
import { expect } from "chai";
import { toBeHex, ZeroHash } from "ethers";

describe("Light client BLOCKHASH", function () {
    let fixture: LightClientProviderFixture | undefined;

    afterEach(async function () {
        await fixture?.stop();
        fixture = undefined;
    });

    /** The hash the node gives block `number` and the one the call asks the chain access for. */
    async function hashes(
        started: LightClientProviderFixture,
        probe: string,
        number: number
    ): Promise<{ answered: string; held: string }> {
        const answered = await started.provider.call({
            to: probe,
            data: toBeHex(number, 32)
        });
        const block = await started.node.provider.send("eth_getBlockByNumber", [
            toBeHex(number),
            false
        ]);
        return { answered, held: block?.hash ?? ZeroHash };
    }

    it("answers the hash of the previous block and the one before, as the node does", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true
        });
        const probe = await fixture.deployBlockHashProbe();
        await fixture.node.createBlocks(3);
        const latest = await fixture.node.provider.getBlockNumber();

        const previous = await hashes(fixture, probe, latest - 1);
        const before = await hashes(fixture, probe, latest - 2);

        expect(previous.answered).to.equal(previous.held);
        expect(before.answered).to.equal(before.held);
        expect(fixture.provider.readComparisons).to.deep.equal({
            matched: 2,
            differed: 0,
            notCompared: 0
        });
        expect(fixture.provider.lightClientCounters.leftToNodes).to.equal(0);
    });

    it("answers the hash of a block more than 256 back, which Ethereum's BLOCKHASH does not, as the node does", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true
        });
        const probe = await fixture.deployBlockHashProbe();
        await fixture.node.createBlocks(300);

        const { answered, held } = await hashes(fixture, probe, 10);

        expect(held).to.not.equal(ZeroHash);
        expect(answered).to.equal(held);
        expect(fixture.provider.readComparisons).to.deep.equal({
            matched: 1,
            differed: 0,
            notCompared: 0
        });
    });

    it("answers the hash of the block the call reads at as the node does, and zero for a later block", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true
        });
        const probe = await fixture.deployBlockHashProbe();
        await fixture.node.createBlocks(3);
        const latest = await fixture.node.provider.getBlockNumber();

        const current = await hashes(fixture, probe, latest);
        const later = await hashes(fixture, probe, latest + 1000);

        expect(current.held).to.not.equal(ZeroHash);
        expect(current.answered).to.equal(current.held);
        expect(later.answered).to.equal(ZeroHash);
        expect(fixture.provider.readComparisons.differed).to.equal(0);
        expect(fixture.provider.readComparisons.matched).to.equal(2);
    });

    it("asks the node for nothing but its comparison when it answers a block hash", async function () {
        fixture = await LightClientProviderFixture.start();
        const probe = await fixture.deployBlockHashProbe();
        await fixture.node.createBlocks(3);
        const latest = await fixture.node.provider.getBlockNumber();

        await hashes(fixture, probe, latest - 1);

        expect(fixture.forwardedCount("eth_call")).to.equal(0);
        const { fromPushedState, withFallbackRead } =
            fixture.provider.lightClientCounters;
        expect(fromPushedState + withFallbackRead).to.equal(1);
    });
});
