# LightClientDedicatedThread.test.ts

Test file: [test/lightClient/LightClientDedicatedThread.test.ts](../../../../../../test/lightClient/LightClientDedicatedThread.test.ts)
Exercises: [LightClientRpcProvider.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/LightClientRpcProvider.ts.md)

## Overview

The suite runs the SDK's chain access over a peer3 node of its own behind a proxy, with the placement the run sets. One case holds the proof request of a call and reads a followed contract's storage from pushed state meanwhile. The unit suite `LightClientRpcProviderWorkerDeath` owns the worker that dies, hangs, reports an error or does not start. It runs only with `--lc-tests`.

## Tests

- `answers a read from pushed state while a call waits for a node's proof`: REQ-LC-13-A4P3HJ.T1.P10
- `starts the light client root in a worker when the configuration names no placement`: REQ-LC-13-A4P3HJ.T1.P12
- `keeps the light client root in the thread of the chain access when the placement is off`: REQ-LC-13-A4P3HJ.T1.P13
