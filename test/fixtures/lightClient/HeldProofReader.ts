// @spec-test-coverage-ignore: shared fixture triggers production behavior; executable evidence belongs to its calling test declarations
import type {
    AccountStateRead,
    BlockEnvironment,
    ProvenAccountState,
    ProvenBlock
} from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/AProvenStateReader";
import AProvenStateReader from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/AProvenStateReader";
import { toBeHex } from "ethers";

/** The block a node pushed to the light clients of the fixtures unless a test names another. */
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
    /** The block the proof is asked at. */
    block: ProvenBlock;
    reads: AccountStateRead[];
    resolve(proven: ProvenAccountState[]): void;
    reject(error: Error): void;
};

/**
 * A proven-state reader with no node: a request that names one of `held` is
 * held until the test settles it, and any other is answered with empty
 * accounts at once. Offline stand-in for the node's proofs, at one block.
 */
export class HeldProofReader extends AProvenStateReader {
    /** Every request, in the order asked; one for another address is answered at once. */
    readonly requests: HeldRequest[] = [];
    /** Lowercase addresses. */
    private readonly held: ReadonlySet<string>;
    /** What the node answers for every block hash: an offline chain keeps none. */
    blockHashAnswer: string | Promise<string> = `0x${"00".repeat(32)}`;
    /** How often a block hash was asked. */
    blockHashesAsked = 0;
    private waiting: { count: number; wake(): void }[] = [];

    constructor(...held: string[]) {
        super();
        this.held = new Set(held.map((address) => address.toLowerCase()));
    }

    async blockHash(): Promise<string> {
        this.blockHashesAsked++;
        return this.blockHashAnswer;
    }

    read(
        block: ProvenBlock,
        reads: AccountStateRead[]
    ): Promise<ProvenAccountState[]> {
        const isHeld = reads.some((read) =>
            this.held.has(read.address.toLowerCase())
        );
        const request = new Promise<ProvenAccountState[]>((resolve, reject) => {
            this.requests.push({ block, reads, resolve, reject });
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

    /** The first request from request `from` on that asks for the account, code or a slot of `address`; waits for it. */
    async requestFor(
        address: string,
        kind: "account" | "code" | "slot",
        from = 0
    ): Promise<HeldRequest> {
        for (let count = from + 1; ; count++) {
            await this.requested(count);
            const request = this.requests[count - 1];
            const [read] = request.reads;
            if (read.address.toLowerCase() !== address.toLowerCase()) continue;
            if (kind === "slot" ? read.slots.length > 0 : read[kind])
                return request;
        }
    }

    /** Answers `request` with an account of nonce 1 and no balance, and `code` as its code. */
    answerAccount(request: HeldRequest, code: string): void {
        request.resolve(
            request.reads.map((read) => ({
                address: read.address,
                storage: [],
                ...(read.account && { account: { nonce: 1n, balance: 0n } }),
                ...(read.code && { code })
            }))
        );
    }

    /** Answers `request` for one slot with `value`. */
    answerSlot(request: HeldRequest, value: number): void {
        request.resolve(
            request.reads.map(({ address }) => ({
                address,
                storage: [toBeHex(value, 32)]
            }))
        );
    }
}
