import { Address, ChecksumAddress } from "@/types/types";
import { Address as EthereumJsAddress } from "@ethereumjs/util";
import { ethers } from "ethers";

export type EthereumJsEvmAddress = EthereumJsAddress;

/** Convert any address-like value into a lowercased ethereumjs EVM `Address`. */
export function toEthereumJsEvmAddress(
    address: EthereumJsEvmAddress | Address | string
): EthereumJsEvmAddress {
    return EthereumJsAddress.fromString(address.toString().toLowerCase());
}

export function getChecksumAddress(address: Address): ChecksumAddress {
    return ethers.getAddress(address.toString());
}

/** The numeric order of two addresses: negative when `a` is the lower one. */
export const compareAddresses = (a: Address, b: Address): number => {
    const aBig = BigInt(getChecksumAddress(a));
    const bBig = BigInt(getChecksumAddress(b));
    if (aBig < bBig) return -1;
    if (aBig > bBig) return 1;
    return 0;
};

export function addressesEqual(a: Address, b: Address): boolean {
    return getChecksumAddress(a) === getChecksumAddress(b);
}
