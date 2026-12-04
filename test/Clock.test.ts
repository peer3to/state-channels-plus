import Clock from "@/Clock";
import { sleep } from "@/utils";
import { createZeroGenesisChain } from "@test/fixtures/node/ZeroGenesisChain";
import { waitFor } from "@test/utils/waitFor";
import { expect } from "chai";
import { BrowserProvider } from "ethers";
import { ethers, network } from "hardhat";

// A second real ethers provider over the same in-process hardhat network:
// distinct instance, live chain reads, no mocking.
function createSecondProvider(): BrowserProvider {
    return new BrowserProvider(network.provider);
}

const wallSeconds = () => Math.floor(Date.now() / 1000);

// A private chain (see createZeroGenesisChain) whose new blocks the Clock
// sees within 100 ms. Its last block is at the wall clock.
async function createWatchedChain(
    intervals: number[]
): Promise<BrowserProvider> {
    const chain = await createZeroGenesisChain(intervals);
    chain.pollingInterval = 100;
    return chain;
}

// The private chain mines one block with this timestamp: the chain is the
// test's own, so no other test sees it.
async function mineAt(
    chain: BrowserProvider,
    timestamp: number
): Promise<void> {
    await chain.send("evm_mine", [timestamp]);
}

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

    it("takes its adjustment from the next block when it starts on a stale head", async () => {
        // 2 s blocks, then a 6 s stall before the Clock starts
        const chain = await createWatchedChain([2, 2, 2, 2, 2, 2, 2, 2, 2, 2]);
        await sleep(6_000);

        // the chain resumes one second into the start
        const resumed = sleep(1_000).then(() => mineAt(chain, wallSeconds()));
        await Clock.init(chain);
        await resumed;

        expect(Math.abs(Clock.getClockAdjustmentSeconds())).to.be.at.most(1);
        chain.destroy();
    });

    it("keeps a stale head's adjustment when no block comes within two block intervals and moves forward on the next block", async () => {
        const chain = await createWatchedChain([2, 2, 2, 2, 2, 2, 2, 2, 2, 2]);
        await sleep(6_000);

        const started = Date.now();
        await Clock.init(chain);

        // the start waited out two 2 s intervals, then kept the head
        expect(Date.now() - started).to.be.at.least(4_000);
        expect(Clock.getClockAdjustmentSeconds()).to.be.at.most(-5);
        const before = Clock.getTimeInSeconds();

        await mineAt(chain, wallSeconds());
        await waitFor(() => Clock.getClockAdjustmentSeconds() >= -1, 5_000, 50);
        expect(Clock.getTimeInSeconds()).to.be.at.least(before + 5);
        chain.destroy();
    });

    it("keeps the wall clock on a fresh head and leaves it for a new block within one block interval", async () => {
        const chain = await createWatchedChain([2, 2, 2, 2, 2, 2, 2, 2, 2, 2]);
        const started = Date.now();
        await Clock.init(chain);
        // a fresh head: the wall clock stands, with no wait for a new block
        expect(Date.now() - started).to.be.below(4_000);
        const adjustment = Clock.getClockAdjustmentSeconds();
        expect(adjustment).to.equal(0);
        const head = await chain.getBlockNumber();

        await mineAt(chain, wallSeconds() + 1);
        await sleep(500);

        // the block was checked, and left the adjustment as it was
        expect(await chain.getBlockNumber()).to.equal(head + 1);
        expect(Clock.getClockAdjustmentSeconds()).to.equal(adjustment);
        chain.destroy();
    });

    it("holds its time instead of going back when a new block is more than two block intervals behind it", async () => {
        // 1 s blocks: a block more than 2 s behind the clock moves it back
        const chain = await createWatchedChain([1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
        const lastTimestamp = wallSeconds();
        await Clock.init(chain);
        expect(Math.abs(Clock.getClockAdjustmentSeconds())).to.be.at.most(1);
        await sleep(5_000);
        const before = Clock.getTimeInSeconds();

        // the next block may be one second after the last one
        await mineAt(chain, lastTimestamp + 1);
        await waitFor(() => Clock.getClockAdjustmentSeconds() <= -2, 5_000, 50);

        expect(Clock.getTimeInSeconds()).to.equal(before);
        chain.destroy();
    });

    it("stops checking new blocks once its provider is released", async () => {
        const chain = await createWatchedChain([2, 2, 2, 2, 2, 2, 2, 2, 2, 2]);
        await sleep(6_000);
        await Clock.init(chain);
        const adjustment = Clock.getClockAdjustmentSeconds();
        expect(adjustment).to.be.at.most(-5);

        Clock.releaseProvider(chain);
        await mineAt(chain, wallSeconds());
        await sleep(500);

        expect(Clock.getClockAdjustmentSeconds()).to.equal(adjustment);
        chain.destroy();
    });
});
