// @spec-test-coverage-ignore: shared fixture triggers production behavior; executable evidence belongs to its calling test declarations
import type { EvmNativeCustomPrecompile } from "@/evm/EvmCustomPrecompiles";
import type {
    AccountStateRead,
    BlockEnvironment,
    ProvenAccountState,
    ProvenBlock
} from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/AProvenStateReader";
import AProvenStateReader from "@/evm/p2pRuntime/rpcNodes/lightClient/proof/AProvenStateReader";
import { Address } from "@ethereumjs/util";
import { BLOCK, ENVIRONMENT } from "@test/fixtures/lightClient/HeldProofReader";
import { lightClientOverReader } from "@test/fixtures/lightClient/PushedLightClientFixture";
import { recordingLogger } from "@test/fixtures/node/RpcNodesFixture";
import { getBytes } from "ethers";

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
    /** By lowercase address. */
    private readonly accounts = new Map<string, RecordedAccount>();

    constructor(accounts: Record<string, RecordedAccount>) {
        super();
        for (const [address, account] of Object.entries(accounts))
            this.accounts.set(address.toLowerCase(), account);
    }

    async head(): Promise<ProvenBlock> {
        return BLOCK;
    }

    async environment(): Promise<BlockEnvironment> {
        return ENVIRONMENT;
    }

    async read(
        _block: ProvenBlock,
        reads: AccountStateRead[]
    ): Promise<ProvenAccountState[]> {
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
    customPrecompiles: EvmNativeCustomPrecompile[] = []
) {
    const { logger } = recordingLogger("error");
    return lightClientOverReader(
        logger,
        new RecordedAccountsReader(accounts),
        customPrecompiles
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
