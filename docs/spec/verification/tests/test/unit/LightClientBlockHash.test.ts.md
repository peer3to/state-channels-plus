# LightClientBlockHash.test.ts

Test file: [test/unit/LightClientBlockHash.test.ts](../../../../../test/unit/LightClientBlockHash.test.ts)
Exercises: [LightClient.ts](../../../implementation/source/src/evm/p2pRuntime/rpcNodes/lightClient/LightClient.ts.md)

## Overview

A light client over a recorded chain that holds a hash for every block number 0 to 100, with a window of
three blocks and the call running on block 100, and a contract that returns BLOCKHASH of its input. The
oracles are the hash the call returns and the numbers the recorded chain was asked a hash for. Related cases are folded into one declaration of labelled assertions that run in turn, each case with its own light client over the recorded chain, so that a failure names its case.

## Tests

- `answers the hash of the blocks before the one it runs on from the chain's map, the previous one included, the hash of the block whose state it runs on and zero for a later block, asks the chain for the blocks inside its window and answers zero for older ones, and asks it for the genesis block's hash whatever the window`: REQ-LC-22-794TN8.T1.P5, REQ-LC-22-794TN8.T1.P6, REQ-LC-22-794TN8.T1.P7, REQ-LC-22-794TN8.T1.P8
- `fails the call when the chain's proof of a hash is refused`: REQ-LC-22-794TN8.T1.P9
- `answers another call while a call waits for the chain's proof of a block hash, then answers the waiting call with the proven hash`: REQ-LC-22-794TN8.T1.P13
- `answers a call that reads as many block hashes as one read proves, and leaves to the node a call that reads one more, without asking the chain for it`: REQ-LC-22-794TN8.T1.P11, REQ-LC-22-794TN8.T1.P12
- `estimates a call that reads a block hash with the gas its proven hash makes it use, asks the chain for the hash once, and runs it at the chain's prices once`: REQ-LC-22-794TN8.T1.P14
