/**
 * An `eth_call` or `eth_estimateGas` the light client runs, as it crosses to
 * the light client root. Each optional field of the request has a presence
 * flag; a field whose flag is false holds zeros.
 */
export const LightClientCallEthersType = `tuple(
  bool hasFrom,
  address from,
  address to,
  bytes data,
  bool hasValue,
  uint256 value,
  bool hasGas,
  uint256 gas,
  bool hasFees,
  tuple(bool gasPrice, bool maxFeePerGas, bool maxPriorityFeePerGas) fees,
  bool hasAccessList,
  tuple(address account, bytes32[] storageKeys)[] accessList
)`;

/** A quantity crossing to or from the light client root: a balance, a nonce or the chain id. */
export const LightClientQuantityEthersType = `tuple(uint256 quantity)`;

export type LightClientCallStruct = {
    hasFrom: boolean;
    from: string;
    to: string;
    data: string;
    hasValue: boolean;
    value: bigint;
    hasGas: boolean;
    gas: bigint;
    hasFees: boolean;
    fees: {
        gasPrice: boolean;
        maxFeePerGas: boolean;
        maxPriorityFeePerGas: boolean;
    };
    hasAccessList: boolean;
    accessList: { account: string; storageKeys: string[] }[];
};

export type LightClientQuantityStruct = { quantity: bigint };
