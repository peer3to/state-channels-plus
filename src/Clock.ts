import { ethers } from "ethers";

/** A block's timestamp, in seconds, and its number. */
export type BlockchainTime = { timestamp: number; blockNumber: number };

/** Takes the Clock's adjustment ({@link Clock.getClockAdjustmentSeconds}). */
type AdjustmentFollower = (adjustmentSeconds: number) => void;

class Clock {
    private static instance: Clock | undefined;
    private static initialization: Promise<void> | undefined;
    /** Called with the installed Clock's adjustment each time it changes. */
    private static readonly adjustmentFollowers = new Set<AdjustmentFollower>();
    private clockAdjustmentSeconds: number;
    private provider: ethers.Provider;
    private averageBlockTime: number | undefined; // in seconds
    /** The latest block the last synchronization pass read. */
    private syncedBlock: BlockchainTime | undefined;
    /** Set once no runtime owns `provider`: it is destroyed when replaced. */
    private providerReleased = false;
    /**
     * A new block more than one block time ahead of the clock moves it
     * forward onto the block. The clock never moves back.
     */
    private readonly onBlock = (_blockNumber: number, timestamp: number) => {
        // no time: a node's malformed head, or a provider that is not the SDK's, which announces the number only
        if (!Number.isSafeInteger(timestamp)) return;
        const behind = timestamp - this.timeInSeconds();
        if (behind <= this.averageBlockTime!) return;
        this.clockAdjustmentSeconds += behind;
        Clock.announceAdjustment();
    };

    private constructor(runner: ethers.Provider) {
        this.provider = runner;
        this.clockAdjustmentSeconds = 0;
    }

    /**
     * Synchronizes to `provider`'s chain and then follows its new blocks; a
     * provider that announces a block without its timestamp is not followed.
     */
    public static async init(provider: ethers.Provider): Promise<void> {
        // A fresh session brings a fresh provider and may have destroyed the
        // old one; re-initialize instead of serving stale chain reads. Keep
        // the old instance serving until the replacement has synced: code
        // already running in this process (e.g. an in-flight spectate sync)
        // reads the clock concurrently, and a hard "not initialized" throw
        // there aborts live work over a sub-second adjustment refresh.
        if (Clock.instance && Clock.instance.provider !== provider) {
            Clock.initialization = undefined;
        }
        if (!Clock.initialization) {
            const instance = new Clock(provider);
            Clock.initialization = instance
                .syncClock()
                .then(() => provider.on("block", instance.onBlock))
                .then(() => {
                    const replaced = Clock.instance;
                    Clock.instance = instance;
                    Clock.announceAdjustment();
                    // a destroyed provider has no listeners left to remove
                    void replaced?.provider
                        .off("block", replaced.onBlock)
                        .catch(() => undefined);
                    // a provider only the Clock still used is now unused
                    if (
                        replaced?.providerReleased &&
                        replaced.provider !== provider
                    )
                        replaced.provider.destroy();
                })
                .catch((error) => {
                    Clock.initialization = undefined;
                    throw error;
                });
        }
        await Clock.initialization;
    }
    public static isInitialized(): boolean {
        return Clock.instance !== undefined;
    }
    public static ownsProvider(provider: ethers.Provider): boolean {
        return Clock.instance?.provider === provider;
    }
    /**
     * The runtime that owned `provider` is gone. The Clock keeps reading
     * through it and destroys it once a new provider replaces it.
     */
    public static releaseProvider(provider: ethers.Provider): void {
        if (Clock.instance?.provider === provider)
            Clock.instance.providerReleased = true;
    }
    public static getTimeInSeconds(): number {
        return Clock.getInstance().timeInSeconds();
    }
    /**
     * The adjustment from wall time to estimated chain time:
     * `floor(wallTime / 1000) + adjustment`.
     */
    public static getClockAdjustmentSeconds(): number {
        return Clock.getInstance().clockAdjustmentSeconds;
    }
    /**
     * For a context without this singleton (a contract-executor worker) to
     * keep the same time: calls `follower` with the adjustment now and each
     * time it changes. Returns the call that stops this.
     */
    public static followAdjustment(follower: AdjustmentFollower): () => void {
        follower(Clock.getClockAdjustmentSeconds());
        Clock.adjustmentFollowers.add(follower);
        return () => void Clock.adjustmentFollowers.delete(follower);
    }
    public static getAverageOnChainBlockTime(): number {
        const averageBlockTime = Clock.getInstance().averageBlockTime;
        if (averageBlockTime === undefined) {
            throw new Error("CLock - Average block time not set");
        }
        return averageBlockTime;
    }

    /**
     * Wall milliseconds `blocks` take at the measured block time. Before a
     * block time is measured, a block counts as one second.
     */
    public static getBlockSpanMs(blocks: number): number {
        const averageBlockTime = Clock.instance?.averageBlockTime;
        return blocks * (averageBlockTime || 1) * 1000;
    }

    /**
     * The latest block the clock was synchronized to, without reading the
     * chain again.
     */
    public static getSyncedBlockchainTime(): BlockchainTime {
        const syncedBlock = Clock.getInstance().syncedBlock;
        if (!syncedBlock) throw new Error("Clock not synchronized");
        return syncedBlock;
    }

    public static async getBlockchainTime(): Promise<BlockchainTime> {
        const provider = Clock.getInstance().provider;
        const latestBlock = await provider.getBlock("latest");
        if (!latestBlock) throw new Error("Could not get latest block");
        return {
            timestamp: latestBlock.timestamp,
            blockNumber: latestBlock.number
        };
    }

    public static async getBlockchainNetwork() {
        const provider = Clock.getInstance().provider;
        return await provider.getNetwork();
    }

    private static announceAdjustment(): void {
        const adjustmentSeconds = Clock.getClockAdjustmentSeconds();
        for (const follower of Clock.adjustmentFollowers)
            follower(adjustmentSeconds);
    }

    private static getInstance(): Clock {
        if (!Clock.instance) throw new Error("Clock not initialized!");
        return Clock.instance;
    }
    private timeInSeconds(): number {
        return Math.floor(Date.now() / 1000) + this.clockAdjustmentSeconds;
    }
    private async syncClock() {
        const currentTime = this.timeInSeconds();

        const latestBlock = await this.provider.getBlock("latest");
        if (!latestBlock) throw new Error("Could not get latest block");
        const latestTimestamp = latestBlock.timestamp;
        this.syncedBlock = {
            timestamp: latestTimestamp,
            blockNumber: latestBlock.number
        };

        const difference = latestTimestamp - currentTime;

        // genesis has no block interval (timestamp 0 on the parachain) -> measure from block 1
        const blockCnt = Math.min(latestBlock.number - 1, 10);
        if (blockCnt <= 0) {
            this.averageBlockTime = 0;
            this.clockAdjustmentSeconds += difference;
            return;
        }
        const pastBlock = await this.provider.getBlock(
            latestBlock.number - blockCnt
        );
        if (!pastBlock) throw new Error("Could not get past block");
        const pastTimestamp = pastBlock.timestamp;

        this.averageBlockTime = (latestTimestamp - pastTimestamp) / blockCnt;
        // console.log(
        //     `Average block time calculated: ${this.averageBlockTime}s over ${blockCnt} blocks`,
        //     `past block timestamp: ${pastTimestamp}, latest block timestamp: ${latestTimestamp}`,
        //     `current time: ${currentTime}, difference: ${difference}s`
        // );
        if (!this.averageBlockTime) {
            this.clockAdjustmentSeconds += difference;
            return;
        }
        if (Math.abs(difference) > this.averageBlockTime) {
            this.clockAdjustmentSeconds += difference;
            await this.syncClock(); // Recursively call syncClock until condition is satisfied
        }
    }
}

export default Clock;
