import { ethers } from "ethers";

/**
 * Block intervals a starting Clock waits for a new block when the head it
 * read is off the wall clock by more than one interval: the head may be
 * stale (a stalled chain or RPC node), and a live chain makes a new block
 * within that time.
 */
const NEW_BLOCK_WAIT_INTERVALS = 2;

const wallSeconds = () => Math.floor(Date.now() / 1000);

class Clock {
    private static instance: Clock | undefined;
    private static initialization: Promise<void> | undefined;
    private clockAdjustmentSeconds: number;
    private provider: ethers.Provider;
    private averageBlockTime: number | undefined; // in seconds
    /** Set once no runtime owns `provider`: it is destroyed when replaced. */
    private providerReleased = false;
    /** The newest block the adjustment was checked against. */
    private checkedBlockNumber = -1;
    /**
     * The latest time read: a backward correction holds the clock here until
     * the wall clock passes it.
     */
    private latestTimeInSeconds = 0;
    /** Ends the start's wait for a new block. */
    private newBlockChecked = () => {};
    /** Checks the adjustment against each new block the provider announces. */
    private readonly onBlock = (blockNumber: number) =>
        void this.checkBlock(blockNumber);

    private constructor(runner: ethers.Provider) {
        this.provider = runner;
        this.clockAdjustmentSeconds = 0;
    }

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
                .then(() => {
                    const replaced = Clock.instance;
                    Clock.instance = instance;
                    if (replaced) void replaced.stopBlockChecks();
                    // a provider only the Clock still used is now unused
                    if (
                        replaced?.providerReleased &&
                        replaced.provider !== provider
                    )
                        replaced.provider.destroy();
                })
                .catch((error) => {
                    Clock.initialization = undefined;
                    void instance.stopBlockChecks();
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
        if (Clock.instance?.provider !== provider) return;
        Clock.instance.providerReleased = true;
        void Clock.instance.stopBlockChecks();
    }
    /** Estimated chain time; never earlier than a time it returned before. */
    public static getTimeInSeconds(): number {
        const clock = Clock.getInstance();
        clock.latestTimeInSeconds = Math.max(
            clock.latestTimeInSeconds,
            wallSeconds() + clock.clockAdjustmentSeconds
        );
        return clock.latestTimeInSeconds;
    }
    /**
     * The adjustment from wall time to estimated chain time, for a context
     * without this singleton (a contract-executor worker) to keep the same
     * perception: `floor(wallTime / 1000) + adjustment`.
     */
    public static getClockAdjustmentSeconds(): number {
        return Clock.getInstance().clockAdjustmentSeconds;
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

    public static async getBlockchainTime(): Promise<{
        timestamp: number;
        blockNumber: number;
    }> {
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

    private static getInstance(): Clock {
        if (!Clock.instance) throw new Error("Clock not initialized!");
        return Clock.instance;
    }
    private async syncClock() {
        const currentTime = wallSeconds();

        const latestBlock = await this.provider.getBlock("latest");
        if (!latestBlock) throw new Error("Could not get latest block");
        const latestTimestamp = latestBlock.timestamp;

        const difference = latestTimestamp - currentTime;

        // genesis has no block interval (timestamp 0 on the parachain) -> measure from block 1
        const blockCnt = Math.min(latestBlock.number - 1, 10);
        if (blockCnt <= 0) {
            this.averageBlockTime = 0;
        } else {
            const pastBlock = await this.provider.getBlock(
                latestBlock.number - blockCnt
            );
            if (!pastBlock) throw new Error("Could not get past block");
            this.averageBlockTime =
                (latestTimestamp - pastBlock.timestamp) / blockCnt;
        }
        this.checkedBlockNumber = latestBlock.number;
        await this.provider.on("block", this.onBlock);
        if (!this.averageBlockTime) {
            this.clockAdjustmentSeconds = difference;
            return;
        }
        //TODO - think - should it be 2* or 1* or something else?
        if (Math.abs(difference) <= this.averageBlockTime) return;
        // the head may be stale: it stands unless a new block corrects it in time
        this.clockAdjustmentSeconds = difference;
        let timer: ReturnType<typeof setTimeout> | undefined;
        await new Promise<void>((resolve) => {
            this.newBlockChecked = resolve;
            timer = setTimeout(
                resolve,
                NEW_BLOCK_WAIT_INTERVALS * this.averageBlockTime! * 1000
            );
        });
        clearTimeout(timer);
    }

    /**
     * Moves the adjustment to a new block's timestamp when the clock is
     * behind it by more than one block interval (at least the timestamps'
     * one second), or ahead of it by more than two. Forward is safe: the
     * chain already holds that time. A late-announced block looks older
     * than it is, so a backward step needs the wider margin, and
     * `getTimeInSeconds` holds still instead of going back.
     */
    private async checkBlock(blockNumber: number): Promise<void> {
        if (blockNumber <= this.checkedBlockNumber) return;
        this.checkedBlockNumber = blockNumber;
        const announcedAt = wallSeconds();
        // a failed read leaves the check to the next block
        const block = await this.provider
            .getBlock(blockNumber)
            .catch(() => null);
        if (!block) return;
        const difference =
            block.timestamp - announcedAt - this.clockAdjustmentSeconds;
        const tolerance = Math.max(this.averageBlockTime ?? 0, 1);
        if (difference > tolerance || difference < -2 * tolerance)
            this.clockAdjustmentSeconds += difference;
        this.newBlockChecked();
    }

    private async stopBlockChecks(): Promise<void> {
        // a destroyed provider has no listeners left to remove
        await this.provider.off("block", this.onBlock).catch(() => undefined);
    }
}

export default Clock;
