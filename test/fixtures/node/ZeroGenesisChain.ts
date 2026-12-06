// @spec-test-coverage-ignore: private chain staging; executable evidence belongs to its calling test declarations
import Clock from "@/Clock";
import { sleep } from "@/utils";
import { type Block, type BlockTag, BrowserProvider } from "ethers";
import { config } from "hardhat";
import { createProvider } from "hardhat/internal/core/providers/construction";

// A private in-process chain whose genesis has timestamp 0, as on the
// parachain, then block 1 and one block per entry of `intervals` (seconds
// after the previous block), the last one at the wall clock.
export async function createZeroGenesisChain(
    intervals: number[]
): Promise<BrowserProvider> {
    return new BrowserProvider(await startZeroGenesisChain(intervals));
}

/**
 * A private chain (see {@link createZeroGenesisChain}) whose new blocks a
 * listener sees within 100 ms, with blocks mined at chosen timestamps; the
 * chain is the test's own, so no other test sees them.
 */
export class WatchedChain extends BrowserProvider {
    /** Heights whose read by number answers no block, as a lagging node does. */
    readonly missingBlocks = new Set<number>();

    // Overrides BrowserProvider.getBlock: a height in missingBlocks answers
    // no block, as a lagging node does.
    override async getBlock(
        block: BlockTag,
        prefetchTxs?: boolean
    ): Promise<Block | null> {
        if (typeof block === "number" && this.missingBlocks.has(block))
            return null;
        return super.getBlock(block, prefetchTxs);
    }

    /** Mines one block with this timestamp. */
    async mineAt(timestamp: number): Promise<void> {
        await this.send("evm_mine", [timestamp]);
    }

    /**
     * Mines a block `offset` seconds off the Clock at the start of a wall
     * second, once that time is past the head, and announces it at once:
     * the Clock checks it within that second (the poll's later
     * announcement of the same height is a no-op).
     */
    async mineAgainstClock(offset: number): Promise<void> {
        const head = await this.getBlock("latest");
        if (!head) throw new Error("Private chain has no head");
        const adjustment = Clock.getClockAdjustmentSeconds();
        const second = Math.max(
            Math.floor(Date.now() / 1000) + 1,
            head.timestamp + 1 - offset - adjustment
        );
        await untilWallSecond(second);
        await this.mineAt(second + adjustment + offset);
        await this.emit("block", head.number + 1);
    }
}

/** Resolves at the start of wall second `second`. */
export async function untilWallSecond(second: number): Promise<void> {
    await sleep(second * 1000 - Date.now());
}

export async function createWatchedChain(
    intervals: number[]
): Promise<WatchedChain> {
    const chain = new WatchedChain(await startZeroGenesisChain(intervals));
    chain.pollingInterval = 100;
    return chain;
}

async function startZeroGenesisChain(intervals: number[]) {
    const chain = await createProvider(
        {
            ...config,
            networks: {
                ...config.networks,
                hardhat: {
                    ...config.networks.hardhat,
                    initialDate: new Date(0).toISOString(),
                    mining: { ...config.networks.hardhat.mining, auto: true }
                }
            }
        },
        "hardhat"
    );
    let timestamp =
        Math.floor(Date.now() / 1000) - intervals.reduce((a, b) => a + b, 0);
    await chain.request({ method: "evm_mine", params: [timestamp] });
    for (const interval of intervals) {
        timestamp += interval;
        await chain.request({ method: "evm_mine", params: [timestamp] });
    }
    return chain;
}
