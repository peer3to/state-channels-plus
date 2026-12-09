// @spec-test-coverage-ignore: fixture support; executable evidence belongs to its calling test declarations.
import { slotWallet, SLOT_STRIDE } from "@test/harness/core/slotAccounts";
import { slotNodeOrOwn } from "@test/utils/nodeInfra";
import { ethers, NonceManager, type Signer } from "ethers";

/** What `withPlainWallet` hands a test. */
export type PlainWalletDeployment = {
    /**
     * A plain ethers wallet through a `JsonRpcProvider`: it fills every nonce
     * from the provider's cached pending read, as a consumer's deploy wallet
     * does. It sends nothing but the deploy under test.
     */
    wallet: ethers.HDNodeWallet;
    /** Another account, with its own nonce counter, for what a test deploys first. */
    setup: Signer;
    /** The wallet's mined transaction count, read past the provider's cache. */
    minedNonce: () => Promise<number>;
};

/**
 * Runs `use` on the slot node (its own interval-mined node in a direct Hardhat
 * run, like the slot nodes). Nothing else in the suite sends from the two
 * accounts of its slot it uses.
 */
export async function withPlainWallet(
    use: (deployment: PlainWalletDeployment) => Promise<void>
): Promise<void> {
    const node = await slotNodeOrOwn({ env: { E2E_INTERVAL_MINING: "1" } });
    const provider = new ethers.JsonRpcProvider(node.url);
    try {
        const wallet = slotWallet(SLOT_STRIDE - 3, provider);
        await use({
            wallet,
            setup: new NonceManager(slotWallet(SLOT_STRIDE - 4, provider)),
            minedNonce: async () =>
                Number(
                    await provider.send("eth_getTransactionCount", [
                        wallet.address,
                        "latest"
                    ])
                )
        });
    } finally {
        provider.destroy();
        node.stop();
    }
}
