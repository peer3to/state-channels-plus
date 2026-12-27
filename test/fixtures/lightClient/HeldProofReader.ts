// @spec-test-coverage-ignore: shared fixture triggers production behavior; executable evidence belongs to its calling test declarations
import type {
    AccountStateRead,
    BlockEnvironment,
    ProvenAccountState,
    ProvenBlock
} from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/AProvenStateReader";
import AProvenStateReader from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/AProvenStateReader";

/** The one block the readers of the light client fixtures prove at. */
export const BLOCK: ProvenBlock = {
    number: 1,
    hash: `0x${"11".repeat(32)}`,
    ethereumBlockHash: `0x${"11".repeat(32)}`,
    stateRoot: `0x${"22".repeat(32)}`
};

export const ENVIRONMENT: BlockEnvironment = {
    header: {
        hash: BLOCK.ethereumBlockHash,
        parentHash: `0x${"00".repeat(32)}`,
        number: "0x1",
        timestamp: "0x1",
        nonce: `0x${"00".repeat(8)}`,
        difficulty: "0x0",
        gasLimit: "0x1c9c380",
        gasUsed: "0x0",
        miner: `0x${"00".repeat(20)}`,
        extraData: "0x",
        stateRoot: `0x${"00".repeat(32)}`,
        receiptsRoot: `0x${"00".repeat(32)}`,
        baseFeePerGas: "0x0"
    },
    number: 1n,
    timestamp: 1n,
    coinbase: `0x${"00".repeat(20)}`,
    gasLimit: 30_000_000n,
    difficulty: 0n,
    prevRandao: `0x${"00".repeat(32)}`,
    baseFeePerGas: 0n
};

/** One request the reader holds for the test to settle. */
export type HeldRequest = {
    reads: AccountStateRead[];
    resolve(proven: ProvenAccountState[]): void;
    reject(error: Error): void;
};

/**
 * A proven-state reader with no node: a request that names `heldAddress` is
 * held until the test settles it, and any other is answered with empty
 * accounts at once. Offline stand-in for the node's proofs, at one block.
 */
export class HeldProofReader extends AProvenStateReader {
    /** Every request, in the order asked; one for another address is answered at once. */
    readonly requests: HeldRequest[] = [];
    private readonly heldAddress: string;
    private waiting: { count: number; wake(): void }[] = [];

    constructor(heldAddress: string) {
        super();
        this.heldAddress = heldAddress.toLowerCase();
    }

    async head(): Promise<ProvenBlock> {
        return BLOCK;
    }

    async environment(): Promise<BlockEnvironment> {
        return ENVIRONMENT;
    }

    // an offline chain keeps no block hashes
    async blockHash(): Promise<string> {
        return `0x${"00".repeat(32)}`;
    }

    read(
        _block: ProvenBlock,
        reads: AccountStateRead[]
    ): Promise<ProvenAccountState[]> {
        const isHeld = reads.some(
            (read) => read.address.toLowerCase() === this.heldAddress
        );
        const request = new Promise<ProvenAccountState[]>((resolve, reject) => {
            this.requests.push({ reads, resolve, reject });
        });
        if (!isHeld)
            this.requests[this.requests.length - 1].resolve(
                reads.map(({ address, slots, account, code }) => ({
                    address,
                    storage: slots.map(() => `0x${"00".repeat(32)}`),
                    ...(account && { account: { nonce: 0n, balance: 0n } }),
                    ...(code && { code: "0x" })
                }))
            );
        this.waiting = this.waiting.filter((waiter) => {
            if (this.requests.length < waiter.count) return true;
            waiter.wake();
            return false;
        });
        return request;
    }

    /** Resolves once `count` requests were asked. */
    async requested(count: number): Promise<void> {
        if (this.requests.length >= count) return;
        await new Promise<void>((wake) => this.waiting.push({ count, wake }));
    }
}
