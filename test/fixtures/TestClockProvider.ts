// @spec-test-coverage-ignore: test-owned clock input; executable evidence belongs to executor tests
import Clock from "@/Clock";
import {
    AbstractProvider,
    Block,
    BlockTag,
    Network,
    Provider,
    ZeroAddress,
    ZeroHash
} from "ethers";

/** Shifts real chain block timestamps without changing the chain or Clock internals. */
export class TestClockProvider extends AbstractProvider {
    constructor(
        private readonly source: Provider,
        private readonly adjustmentSeconds: number
    ) {
        super();
    }
    override async _detectNetwork(): Promise<Network> {
        return this.source.getNetwork();
    }
    override async getBlock(
        block: BlockTag,
        prefetchTxs?: boolean
    ): Promise<Block | null> {
        const actual = await this.source.getBlock(block, prefetchTxs);
        if (!actual) return null;
        return new Proxy(actual, {
            get: (target, key, receiver) =>
                key === "timestamp"
                    ? target.timestamp + this.adjustmentSeconds
                    : Reflect.get(target, key, receiver)
        });
    }
}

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
}

/** Has the Clock measure a block time of `blockTimeMs`. */
export async function stageBlockTime(blockTimeMs: number): Promise<void> {
    await Clock.init(new SteadyChainProvider(blockTimeMs));
}
