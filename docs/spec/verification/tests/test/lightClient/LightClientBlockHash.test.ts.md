# LightClientBlockHash.test.ts

Test file: [test/lightClient/LightClientBlockHash.test.ts](../../../../../../test/lightClient/LightClientBlockHash.test.ts)
Exercises: [LightClientRpcProvider.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/LightClientRpcProvider.ts.md)

## Overview

The declaration starts a peer3 dev node of its own, with the light client endpoints, deploys a contract
that returns BLOCKHASH of its input, and has the node seal 300 blocks at once (`engine_createBlock`). The
chain access calls the contract for the number of a block, five times in turn. The oracles are the hash the node gives
that block, and the provider's read comparison counts (the node is asked the call at the block that proved it): 2, 4 and 5 matched after the successive groups.

## Tests

- `answers the hash of the previous block and the one before, of the block the call reads at, of one more than 256 back, which Ethereum's BLOCKHASH does not, and zero for a later block, as the node does`: REQ-LC-22-794TN8.T1.P1, REQ-LC-22-794TN8.T1.P2, REQ-LC-22-794TN8.T1.P3
