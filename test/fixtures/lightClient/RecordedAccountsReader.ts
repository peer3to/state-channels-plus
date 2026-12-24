// @spec-test-coverage-ignore: shared fixture triggers production behavior; executable evidence belongs to its calling test declarations
import type { EvmNativeCustomPrecompile } from "@/evm/EvmCustomPrecompiles";
import type {
    AccountStateRead,
    BlockEnvironment,
    ProvenAccountState,
    ProvenBlock
} from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/AProvenStateReader";
import AProvenStateReader from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/AProvenStateReader";
import StorageProofError from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/StorageProofError";
import { Address } from "@ethereumjs/util";
import { BLOCK, ENVIRONMENT } from "@test/fixtures/lightClient/HeldProofReader";
import { lightClientOverReader } from "@test/fixtures/lightClient/PushedLightClientFixture";
import { recordingLogger } from "@test/fixtures/node/RpcNodesFixture";
import { getBytes } from "ethers";

/** What the recorded chain says of its blocks. */
export type RecordedChainOptions = {
    /** The number of the block the call runs on, in place of the recorded one's. */
    currentNumber?: bigint;
    /** The hash the chain holds for a block number. */
    blockHashes?: Record<number, string>;
    /** Whether its proofs of block hashes fail. */
    refusesBlockHashes?: boolean;
    /** Settles when the chain answers the proofs of block hashes asked for before then. */
    blockHashesAnswered?: Promise<void>;
};

/** What the chain holds of one account at the recorded block. */
export type RecordedAccount = {
    code: string;
    nonce?: bigint;
    balance?: bigint;
};

/**
 * A proven-state reader with no node, over the accounts a test records: an
 * account it does not hold is empty on the chain. Offline stand-in for the
 * node's proofs, at one block, as {@link HeldProofReader} is.
 */
export class RecordedAccountsReader extends AProvenStateReader {
    /** The numbers of the block hashes asked of the chain, in order. */
    readonly requestedBlockHashes: number[] = [];
    /** The requests for state asked of the chain, in order. */
    readonly requestedState: AccountStateRead[][] = [];
    /** By lowercase address. */
    private readonly accounts = new Map<string, RecordedAccount>();
    private readonly options: RecordedChainOptions;

    constructor(
        accounts: Record<string, RecordedAccount>,
        options: RecordedChainOptions = {}
    ) {
        super();
        this.options = options;
        for (const [address, account] of Object.entries(accounts))
            this.accounts.set(address.toLowerCase(), account);
    }

    async head(): Promise<ProvenBlock> {
        return BLOCK;
    }

    async environment(): Promise<BlockEnvironment> {
        return {
            ...ENVIRONMENT,
            number: this.options.currentNumber ?? ENVIRONMENT.number
        };
    }

    async blockHash(_block: ProvenBlock, number: number): Promise<string> {
        this.requestedBlockHashes.push(number);
        await this.options.blockHashesAnswered;
        if (this.options.refusesBlockHashes)
            throw new StorageProofError("The proof decides no block hash");
        // the hash a test records for the number, else the zero hash the chain answers for a number it holds none for
        return this.options.blockHashes?.[number] ?? `0x${"00".repeat(32)}`;
    }

    async read(
        _block: ProvenBlock,
        reads: AccountStateRead[]
    ): Promise<ProvenAccountState[]> {
        this.requestedState.push(reads);
        return reads.map(({ address, slots, account, code }) => {
            const held = this.accounts.get(address.toLowerCase());
            return {
                address,
                storage: slots.map(() => `0x${"00".repeat(32)}`),
                ...(account && {
                    account: {
                        nonce: held?.nonce ?? (held ? 1n : 0n),
                        balance: held?.balance ?? 0n
                    }
                }),
                ...(code && { code: held?.code ?? "0x" })
            };
        });
    }
}

/** A light client over the accounts `accounts` records, whose EVM runs `customPrecompiles`. */
export function lightClientOverAccounts(
    accounts: Record<string, RecordedAccount>,
    customPrecompiles: EvmNativeCustomPrecompile[] = [],
    reader = new RecordedAccountsReader(accounts),
    blockHashWindow?: number
) {
    const { logger } = recordingLogger("error");
    return lightClientOverReader(
        logger,
        reader,
        customPrecompiles,
        blockHashWindow
    );
}

/** An application precompile at `address` that answers every call with `answer`. */
export function answeringPrecompile(
    address: string,
    answer: string
): EvmNativeCustomPrecompile {
    return {
        address: Address.fromString(address),
        function: () => ({
            executionGasUsed: 0n,
            returnValue: getBytes(answer)
        })
    };
}

/** Code that STATICCALLs `target` with no data and returns what it returned. */
export function staticCallerCode(target: string): string {
    return `0x6000600060006000${push(target)}5afa503d600060003e3d6000f3`;
}

/**
 * Code that returns three words about `target`: its EXTCODESIZE, its
 * BALANCE and its EXTCODEHASH.
 */
export function accountProbeCode(target: string): string {
    return (
        "0x" +
        `${push(target)}3b600052` +
        `${push(target)}31602052` +
        `${push(target)}3f604052` +
        "60606000f3"
    );
}

/** PUSH20 of `address`. */
function push(address: string): string {
    return `73${address.slice(2)}`;
}
