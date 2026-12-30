// @spec-test-coverage-ignore: test-owned clock input; executable evidence belongs to the calling test declarations
import Clock from "@/Clock";
import {
    AbstractProvider,
    Block,
    type BlockTag,
    type Subscriber,
    type Subscription,
    UnmanagedSubscriber,
    ZeroAddress,
    ZeroHash
} from "ethers";

/** The blocks a staged chain has: enough for the Clock's whole sample. */
const STAGED_BLOCKS = 20;

/** A chain whose blocks are `blockTimeMs` apart, the latest of them sealed as the provider was made. */
class SteadyChainProvider extends AbstractProvider {
    private readonly latestTimestamp = Math.floor(Date.now() / 1000);

    constructor(private readonly blockTimeMs: number) {
        super();
    }
    override async getBlock(block: BlockTag): Promise<Block | null> {
        const number = block === "latest" ? STAGED_BLOCKS : Number(block);
        const age = ((STAGED_BLOCKS - number) * this.blockTimeMs) / 1000;
        return new Block(
            {
                hash: null,
                number,
                timestamp: this.latestTimestamp - age,
                parentHash: ZeroHash,
                nonce: "0x0000000000000000",
                difficulty: 0n,
                gasLimit: 0n,
                gasUsed: 0n,
                miner: ZeroAddress,
                extraData: "0x",
                baseFeePerGas: null,
                transactions: []
            },
            this
        );
    }
    /** The chain never grows: polling it for blocks would only keep the process alive. */
    override _getSubscriber({ type }: Subscription): Subscriber {
        return new UnmanagedSubscriber(type);
    }
}

/**
 * Has the Clock measure a block time of `blockTimeMs`. The Clock is the
 * process's: the caller puts it back with {@link restoreClock}.
 */
export async function stageBlockTime(blockTimeMs: number): Promise<void> {
    await Clock.init(new SteadyChainProvider(blockTimeMs));
}

/** Has the Clock measure the test chain again, after {@link stageBlockTime}. */
export async function restoreClock(): Promise<void> {
    // loaded here only: a child process of a test may stage a clock without Hardhat
    const { ethers } = await import("hardhat");
    await Clock.init(ethers.provider);
}
