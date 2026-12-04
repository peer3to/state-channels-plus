# LightClientBlockHash.test.ts

Test file: [test/unit/LightClientBlockHash.test.ts](../../../../../test/unit/LightClientBlockHash.test.ts)
Exercises: [LightClient.ts](../../../implementation/source/src/evm/p2pRuntime/rpcNodes/lightClient/LightClient.ts.md)

## Overview

A light client over a recorded chain that holds a hash for every block number 0 to 100, with a window of
three blocks and the call running on block 100, and a contract that returns BLOCKHASH of its input. The
oracles are the hash the call returns and the numbers the recorded chain was asked a hash for.

## Tests

- `answers the hash of the blocks before the one it runs on from the chain's map, the previous one included`: REQ-LC-22-794TN8.T1.P5
- `answers the hash of the block whose state it runs on, and zero for a later block without asking the chain`: REQ-LC-22-794TN8.T1.P6
- `asks the chain for the blocks inside its window, and answers zero for older ones without asking`: REQ-LC-22-794TN8.T1.P7
- `asks the chain for the genesis block's hash, which it keeps whatever the window`: REQ-LC-22-794TN8.T1.P8
- `fails the call when the chain's proof of a hash is refused`: REQ-LC-22-794TN8.T1.P9
- `answers a call that reads as many block hashes as one read proves`: REQ-LC-22-794TN8.T1.P11
- `leaves to the node a call that reads one block hash more than one read proves, without asking the chain for it`: REQ-LC-22-794TN8.T1.P12
