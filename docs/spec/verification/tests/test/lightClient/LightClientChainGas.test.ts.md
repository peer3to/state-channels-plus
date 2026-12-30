# LightClientChainGas.test.ts

Test file: [test/lightClient/LightClientChainGas.test.ts](../../../../../../test/lightClient/LightClientChainGas.test.ts)
Exercises: [LightClientRpcProvider.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/LightClientRpcProvider.ts.md)

## Overview

The declaration starts a peer3 dev node of its own, with the light client endpoints, and builds the
SDK's chain access over a proxy to it with `LIGHT_CLIENT_COMPARE_READS` set. It sends one probe
transaction to a precompile through `eth_estimateGas`: a bn128 pairing, the live-node anchor of the chain's prices. The other prices run with no node in `test/unit/LightClientChainGasPrices.test.ts`.
The oracle is the gas of the simulation with the chain's prices, which must equal the gas used that the
gas test node (peer3-parachain with its PR #9) recorded for the same probe, in
`test/fixtures/lightClient/chainGasAnswers.ts` with the node's commit.

## Tests

- `charges 12 times Ethereum's price for a bn128 pairing, as the gas used the gas test node recorded`: REQ-LC-19-40H4CC.T1.P14
