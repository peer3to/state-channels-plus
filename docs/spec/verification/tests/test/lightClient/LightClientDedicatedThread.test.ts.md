# LightClientDedicatedThread.test.ts

Test file: [test/lightClient/LightClientDedicatedThread.test.ts](../../../../../../test/lightClient/LightClientDedicatedThread.test.ts)
Exercises: [LightClientRpcProvider.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/LightClientRpcProvider.ts.md)

## Overview

The suite runs the SDK's chain access over a peer3 node of its own behind a proxy, with the placement the run sets. One case holds the proof request of a call and reads a followed contract's storage from pushed state meanwhile. Another ends the light client root's worker as a crash does, using the SDK's own workers kept by the test, with a followed channel: the oracles are the error log, a new worker for the next read, and the followed channel's reads answered from pushed state again after the endpoints sync it into the new root. The unit suite `LightClientRpcProviderWorkerDeath` owns the worker that ends with a read in flight and the one that ends before the chain access records the root. One case registers a precompile that leaves a rejection nothing handles in the worker, and reads through it twice: the oracles are the error the chain access logs with the worker's own message, no log of an ended root, no new worker, and the second read answered by the same root, with nothing left to the nodes and nothing failed. It runs only with `--lc-tests`.

## Tests

- `answers a read from pushed state while a call waits for a node's proof`: REQ-LC-13-A4P3HJ.T1.P10
- `starts the light client root in a worker when the configuration names no placement`: REQ-LC-13-A4P3HJ.T1.P12
- `keeps the light client root in the thread of the chain access when the placement is off`: REQ-LC-13-A4P3HJ.T1.P13
- `has the nodes sync the followed channel into the new root after the worker of the light client died`: REQ-LC-15-X13XBD.T1.P2
- `logs an error the worker of the light client reports and goes on with the same root`: REQ-LC-15-X13XBD.T1.P3
