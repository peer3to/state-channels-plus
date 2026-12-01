// @spec-test-coverage-ignore: fixture support; executable evidence belongs to its calling test declarations.
import { slotAccountIndex, SLOT_STRIDE } from "@test/harness/core/slotAccounts";
import {
    startHardhatNode,
    waitForHardhatNode,
    type NodeHandle
} from "@test/utils/nodeInfra";
import { ethers } from "ethers";

const HARDHAT_MNEMONIC =
    "test test test test test test test test test test test junk";

/** The slot account at `localIndex`, connected to `provider`. */
function slotWallet(
    localIndex: number,
    provider: ethers.Provider
): ethers.HDNodeWallet {
    return ethers.HDNodeWallet.fromPhrase(
        HARDHAT_MNEMONIC,
        undefined,
        `m/44'/60'/0'/0/${slotAccountIndex(localIndex)}`
    ).connect(provider);
}

/**
 * Runs `use` with a plain ethers wallet on the slot node (its own node in a
 * direct Hardhat run) through a `JsonRpcProvider`: a signer that fills every
 * nonce from the provider's cached pending read, as a consumer's deploy wallet
 * does. `setup` is a second account for the contracts a test needs first, so
 * the wallet sends nothing but the deploy under test. Nothing else in the
 * suite sends from these two accounts of its slot.
 */
export async function withPlainWallet(
    use: (
        wallet: ethers.HDNodeWallet,
        setup: ethers.HDNodeWallet
    ) => Promise<void>
): Promise<void> {
    let node: NodeHandle | undefined;
    let url = process.env.HARDHAT_NODE_URL;
    if (url) await waitForHardhatNode(url);
    else {
        node = await startHardhatNode();
        url = node.url;
    }
    const provider = new ethers.JsonRpcProvider(url);
    try {
        await use(
            slotWallet(SLOT_STRIDE - 3, provider),
            slotWallet(SLOT_STRIDE - 4, provider)
        );
    } finally {
        provider.destroy();
        node?.stop();
    }
}

/** The number of transactions `wallet`'s account has had mined. */
export function minedNonce(wallet: ethers.HDNodeWallet): Promise<number> {
    return wallet.provider!.getTransactionCount(wallet.address, "latest");
}
