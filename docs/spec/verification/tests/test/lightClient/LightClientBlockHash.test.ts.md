# LightClientBlockHash.test.ts

Test file: [test/lightClient/LightClientBlockHash.test.ts](../../../../../../test/lightClient/LightClientBlockHash.test.ts)
Exercises: [LightClientRpcProvider.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/LightClientRpcProvider.ts.md)

## Overview

Every declaration starts a peer3 dev node of its own, with the light client endpoints, deploys a contract
that returns BLOCKHASH of its input, and has the node seal blocks at once (`engine_createBlock`). The
chain access calls the contract for the number of a block. The oracles are the hash the node gives
that block, the provider's read comparison counts (the node is asked the call at the block that proved it),
and the requests the proxy saw.

## Tests

- `answers the hash of the previous block and the one before, as the node does`: REQ-LC-22-794TN8.T1.P1
- `answers the hash of a block more than 256 back, which Ethereum's BLOCKHASH does not, as the node does`: REQ-LC-22-794TN8.T1.P2
- `answers the hash of the block the call reads at as the node does, and zero for a later block`: REQ-LC-22-794TN8.T1.P3
- `asks the node for nothing but its comparison when it answers a block hash`: REQ-LC-22-794TN8.T1.P4
