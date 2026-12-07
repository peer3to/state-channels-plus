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

    it("answers the hash of the previous block and the one before, of the block the call reads at, of one more than 256 back, which Ethereum's BLOCKHASH does not, and zero for a later block, as the node does", async function () {
        fixture = await LightClientProviderFixture.start({
            comparesReads: true
        });
        const probe = await fixture.deployBlockHashProbe();
        await fixture.node.createBlocks(300);
        const latest = await fixture.node.provider.getBlockNumber();

        const previous = await hashes(fixture, probe, latest - 1);
        const before = await hashes(fixture, probe, latest - 2);

        expect(previous.answered, "previous block").to.equal(previous.held);
        expect(before.answered, "block before the previous").to.equal(
            before.held
        );
        expect(
            fixture.provider.readComparisons,
            "comparisons after the previous blocks"
        ).to.deep.equal({
            matched: 2,
            differed: 0,
            notCompared: 0
        });

        const current = await hashes(fixture, probe, latest);
        const later = await hashes(fixture, probe, latest + 1000);

        expect(current.held, "current block held").to.not.equal(ZeroHash);
        expect(current.answered, "current block").to.equal(current.held);
        expect(later.answered, "later block").to.equal(ZeroHash);
        expect(
            fixture.provider.readComparisons,
            "comparisons after the current and a later block"
        ).to.deep.equal({
            matched: 4,
            differed: 0,
            notCompared: 0
        });

        const { answered, held } = await hashes(fixture, probe, 10);

        expect(held, "block 10 held").to.not.equal(ZeroHash);
        expect(answered, "block more than 256 back").to.equal(held);
        expect(
            fixture.provider.readComparisons,
            "comparisons after the block more than 256 back"
        ).to.deep.equal({
            matched: 5,
            differed: 0,
            notCompared: 0
        });
        expect(fixture.provider.lightClientCounters.leftToNodes).to.equal(0);
    });
});
