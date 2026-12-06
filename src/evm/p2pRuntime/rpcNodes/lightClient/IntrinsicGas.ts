import type { EVM } from "@ethereumjs/evm";

/** One entry of a transaction's EIP-2930 access list. */
export type AccessListEntry = { address: string; storageKeys: string[] };

/** EIP-7623: gas the calldata costs at least, per token. */
const FLOOR_GAS_PER_TOKEN = 10n;
/** EIP-7623: tokens of one zero byte; a non-zero byte is {@link NON_ZERO_BYTE_TOKENS}. */
const ZERO_BYTE_TOKENS = 1n;
const NON_ZERO_BYTE_TOKENS = 4n;

/**
 * The gas a call transaction with `data` and `accessList` costs before its
 * execution: the base cost, the calldata and the access list. The EVM's
 * `Common` holds the prices of the chain's hardfork; the package has no
 * helper for them outside its transaction classes, which this package does
 * not depend on.
 */
export function intrinsicGas(
    common: EVM["common"],
    data: Uint8Array,
    accessList: readonly AccessListEntry[] = []
): bigint {
    const zero = common.param("gasPrices", "txDataZero");
    const nonZero = common.param("gasPrices", "txDataNonZero");
    let gas = common.param("gasPrices", "tx");
    for (const byte of data) gas += byte === 0 ? zero : nonZero;
    for (const { storageKeys } of accessList)
        gas +=
            common.param("gasPrices", "accessListAddressCost") +
            common.param("gasPrices", "accessListStorageKeyCost") *
                BigInt(storageKeys.length);
    return gas;
}

/**
 * EIP-7623: the least gas a call transaction with `data` uses, whatever its
 * execution costs.
 */
export function calldataFloor(common: EVM["common"], data: Uint8Array): bigint {
    let tokens = 0n;
    for (const byte of data)
        tokens += byte === 0 ? ZERO_BYTE_TOKENS : NON_ZERO_BYTE_TOKENS;
    return common.param("gasPrices", "tx") + FLOOR_GAS_PER_TOKEN * tokens;
}
