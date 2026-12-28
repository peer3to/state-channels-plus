import Clock from "@/Clock";
import { sleep } from "@/utils";
import { wallSeconds } from "@test/fixtures/ExecutorTimestamp.fixture";
import {
    createWatchedChain,
    createZeroGenesisChain
} from "@test/fixtures/node/ZeroGenesisChain";
import { expect } from "chai";
import { BrowserProvider } from "ethers";
import { ethers, network } from "hardhat";

// A second real ethers provider over the same in-process hardhat network:
// distinct instance, live chain reads, no mocking.
function createSecondProvider(): BrowserProvider {
    return new BrowserProvider(network.provider);
}

/** Seconds between a private chain's blocks, the last block at the wall clock. */
const ONE_SECOND_BLOCKS = new Array<number>(10).fill(1);
const TWO_SECOND_BLOCKS = new Array<number>(10).fill(2);
const TEN_SECOND_BLOCKS = new Array<number>(10).fill(10);

describe("Clock", () => {
    it("initializes idempotently when real-provider calls overlap", async () => {
        await Promise.all([
            Clock.init(ethers.provider),
            Clock.init(ethers.provider),
            Clock.init(ethers.provider)
        ]);
        const firstTime = await Clock.getBlockchainTime();

        await Clock.init(ethers.provider);
        const secondTime = await Clock.getBlockchainTime();

        expect(secondTime.blockNumber).to.equal(firstTime.blockNumber);
        expect(Clock.getAverageOnChainBlockTime()).to.be.greaterThanOrEqual(0);
        expect(Clock.ownsProvider(ethers.provider)).to.equal(true);
    });

    it("re-initializes when a different provider arrives", async () => {
        await Clock.init(ethers.provider);
        const replacement = createSecondProvider();

        await Clock.init(replacement);

        expect(Clock.ownsProvider(replacement)).to.equal(true);
        expect(Clock.ownsProvider(ethers.provider)).to.equal(false);
        // Reads go through the new live provider, not the replaced one.
        const time = await Clock.getBlockchainTime();
        expect(time.blockNumber).to.be.greaterThanOrEqual(0);
    });

    it("destroys a released provider once a replacement takes over", async () => {
        const released = createSecondProvider();
        await Clock.init(released);
        Clock.releaseProvider(released);
        expect(released.destroyed).to.equal(false);

        await Clock.init(createSecondProvider());

        expect(released.destroyed).to.equal(true);
    });

    it("keeps a replaced provider its runtime still owns", async () => {
        const owned = createSecondProvider();
        await Clock.init(owned);

        await Clock.init(createSecondProvider());

        expect(owned.destroyed).to.equal(false);
        owned.destroy();
    });

    it("recovers with a live provider after a failed replacement", async () => {
        await Clock.init(ethers.provider);
        const destroyed = createSecondProvider();
        destroyed.destroy();

        let failed = false;
        try {
            await Clock.init(destroyed);
        } catch {
            failed = true;
        }
        expect(failed).to.equal(true);
        expect(Clock.ownsProvider(destroyed)).to.equal(false);

        const live = createSecondProvider();
        await Clock.init(live);
        expect(Clock.ownsProvider(live)).to.equal(true);
        const time = await Clock.getBlockchainTime();
        expect(time.blockNumber).to.be.greaterThanOrEqual(0);
    });

    it("measures a young chain's block time without its zero-timestamp genesis", async () => {
        const young = await createZeroGenesisChain([2, 2, 2]);

        await Clock.init(young);

        expect(Clock.getAverageOnChainBlockTime()).to.equal(2);
        young.destroy();
    });

    it("measures no block time on a chain one block past genesis", async () => {
        const fresh = await createZeroGenesisChain([]);

        await Clock.init(fresh);

        expect(Clock.getAverageOnChainBlockTime()).to.equal(0);
        fresh.destroy();
    });

    it("measures an older chain's block time over its last ten blocks", async () => {
        // blocks 1-5 are 10 s apart, blocks 5-15 2 s apart -> an uncapped window averages ~4.29
        const older = await createZeroGenesisChain([
            10, 10, 10, 10, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2
        ]);

        await Clock.init(older);

        expect(Clock.getAverageOnChainBlockTime()).to.equal(2);
        older.destroy();
    });

    it("spans blocks at the measured block time", async () => {
        const young = await createZeroGenesisChain([2, 2, 2]);

        await Clock.init(young);

        expect(Clock.getBlockSpanMs(3)).to.equal(6_000);
        young.destroy();
    });

    it("keeps the latest block its synchronization read", async () => {
        const young = await createZeroGenesisChain([2, 2, 2]);

        await Clock.init(young);

        const latest = await young.getBlock("latest");
        expect(Clock.getSyncedBlockchainTime()).to.deep.equal({
            timestamp: latest!.timestamp,
            blockNumber: latest!.number
        });
        young.destroy();
    });

    it("spans blocks at one second each before a block time is measured", async () => {
        const fresh = await createZeroGenesisChain([]);

        await Clock.init(fresh);

        expect(Clock.getBlockSpanMs(3)).to.equal(3_000);
        fresh.destroy();
    });

    it("settles overlapping different-provider initializations on one live owner", async () => {
        const first = createSecondProvider();
        const second = createSecondProvider();

        await Promise.all([Clock.init(first), Clock.init(second)]);

        // Exactly one of the two owns the singleton, and reads work on it.
        expect(
            Clock.ownsProvider(first) !== Clock.ownsProvider(second)
        ).to.equal(true);
        const time = await Clock.getBlockchainTime();
        expect(time.blockNumber).to.be.greaterThanOrEqual(0);
    });

    it("starts on a stale head's time and moves forward onto the next block", async () => {
        const chain = await createWatchedChain(TWO_SECOND_BLOCKS);
        await sleep(6_000);
        await Clock.init(chain);
        expect(Clock.getClockAdjustmentSeconds()).to.be.at.most(-5);
        const before = Clock.getTimeInSeconds();

        await chain.mineAt(wallSeconds());

        expect(Clock.getClockAdjustmentSeconds()).to.be.at.least(-2);
        expect(Clock.getTimeInSeconds()).to.be.at.least(before + 3);
        chain.destroy();
    });

    it("moves forward for a block more than one block time ahead of it, not for one exactly one ahead", async () => {
        const chain = await createWatchedChain(TEN_SECOND_BLOCKS);
        await Clock.init(chain);
        expect(Clock.getClockAdjustmentSeconds()).to.equal(0);

        await chain.mineAgainstClock(10);
        expect(Clock.getClockAdjustmentSeconds()).to.equal(0);

        // up to nine seconds late, the block is still more than one block time ahead
        await chain.mineAgainstClock(20);
        expect(Clock.getClockAdjustmentSeconds()).to.be.within(11, 20);
        chain.destroy();
    });

    it("never moves back for a block behind it", async () => {
        const chain = await createWatchedChain(ONE_SECOND_BLOCKS);
        await Clock.init(chain);

        await chain.mineAgainstClock(-5);

        expect(Clock.getClockAdjustmentSeconds()).to.equal(0);
        chain.destroy();
    });

    it("ignores a block announced without a valid timestamp and follows the next one", async () => {
        const chain = await createWatchedChain(ONE_SECOND_BLOCKS);
        await Clock.init(chain);
        const next = (await chain.getBlockNumber()) + 1;

        await chain.emit("block", next);
        await chain.emit("block", next, NaN);
        await chain.emit("block", next, Infinity);
        expect(Clock.getClockAdjustmentSeconds()).to.equal(0);

        await chain.mineAgainstClock(10);
        expect(Clock.getClockAdjustmentSeconds()).to.be.within(2, 10);
        chain.destroy();
    });

    it("leaves a replaced provider's blocks and follows the replacement's", async () => {
        const replaced = await createWatchedChain(TWO_SECOND_BLOCKS);
        await Clock.init(replaced);
        const chain = await createWatchedChain(TWO_SECOND_BLOCKS);
        await Clock.init(chain);
        expect(Clock.getClockAdjustmentSeconds()).to.equal(0);
        expect(await replaced.listenerCount("block")).to.equal(0);

        await replaced.mineAgainstClock(10);
        expect(Clock.getClockAdjustmentSeconds()).to.equal(0);

        await chain.mineAgainstClock(10);
        expect(Clock.getClockAdjustmentSeconds()).to.be.within(3, 10);
        replaced.destroy();
        chain.destroy();
    });
});
