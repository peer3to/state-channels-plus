// @spec-test-coverage-ignore: shared peer wallet builder; executable evidence belongs to its calling test declarations
import { compareAddresses } from "@/rpc/network/services/openChannelNegotiation/OpenChannelNegotiationHelpers";
import type { Address } from "@/types/types";
import { hexlify, randomBytes, Wallet } from "ethers";

/**
 * A random wallet whose address sorts on `side` of `address`. A test account
 * can sort so low that only one random address in a hundred is below it, so the
 * search uses plain keys: `Wallet.createRandom()` also derives each key from a
 * mnemonic, and the search then blocks the thread for a second.
 */
export function orderedPeerWallet(
    side: "below" | "above",
    address: Address
): Wallet {
    for (;;) {
        const wallet = new Wallet(hexlify(randomBytes(32)));
        const order = compareAddresses(wallet.address, String(address));
        if (side === "below" ? order < 0 : order > 0) return wallet;
    }
}
