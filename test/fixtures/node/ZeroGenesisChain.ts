// @spec-test-coverage-ignore: private chain staging; executable evidence belongs to its calling test declarations
import Clock from "@/Clock";
import { sleep } from "@/utils";
import { BrowserProvider } from "ethers";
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
 * A private chain (see {@link createZeroGenesisChain}) with blocks mined at
 * chosen timestamps, each announced at once with its timestamp, as the SDK's
 * RPC provider announces it; the chain is the test's own, so no other test
 * sees them.
 */
export class WatchedChain extends BrowserProvider {
    /** Mines one block with this timestamp and announces it. */
    async mineAt(timestamp: number): Promise<void> {
        await this.send("evm_mine", [timestamp]);
        await this.emit("block", await this.getBlockNumber(), timestamp);
    }

    /**
     * Mines a block `offset` seconds off the Clock at the start of a wall
     * second, once that time is past the head: the Clock sees it within that
     * second.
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
    }
}

/** Resolves at the start of wall second `second`. */
async function untilWallSecond(second: number): Promise<void> {
    await sleep(second * 1000 - Date.now());
}

export async function createWatchedChain(
    intervals: number[]
): Promise<WatchedChain> {
    return new WatchedChain(await startZeroGenesisChain(intervals));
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
