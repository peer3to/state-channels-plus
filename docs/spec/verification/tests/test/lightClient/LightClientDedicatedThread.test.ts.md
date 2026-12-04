# LightClientDedicatedThread.test.ts

Test file: [test/lightClient/LightClientDedicatedThread.test.ts](../../../../../../test/lightClient/LightClientDedicatedThread.test.ts)
Exercises: [LightClientRpcProvider.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/LightClientRpcProvider.ts.md)

## Overview

The suite runs the SDK's chain access over a peer3 node of its own behind a proxy, with the placement the run sets. One case holds the proof request of a call and reads a followed contract's storage from pushed state meanwhile. The others end the light client root's worker as a crash does, using the SDK's own workers kept by the test, with a read in flight and with a followed channel: the oracles are the node's answers to the read in flight, the counts and the error log, a new worker for the next read, and the followed channel's reads answered from pushed state again after the endpoints sync it into the new root. One case ends the worker as the host root is reported ready to its owner, before the chain access records the root: the oracles are the endpoint's answer to the first read with a failure counted, and a new worker, answering from proof, for the next. One case registers a precompile that leaves a rejection nothing handles in the worker, and reads through it twice: the oracles are the error the chain access logs with the worker's own message, no log of an ended root, no new worker, and the second read answered by the same root, with nothing left to the nodes and nothing failed. It runs only with `--lc-tests`.

## Tests

- `answers a read from pushed state while a call waits for a node's proof`: REQ-LC-13-A4P3HJ.T1.P10
- `starts the light client root in a worker when the configuration names no placement`: REQ-LC-13-A4P3HJ.T1.P12
- `keeps the light client root in the thread of the chain access when the placement is off`: REQ-LC-13-A4P3HJ.T1.P13
- `answers a read in flight from the nodes when the worker of the light client dies, and starts a new one for the next read`: REQ-LC-15-X13XBD.T1.P1
- `starts a new root for the next read when the worker of the light client died before the provider recorded the root`: REQ-LC-15-X13XBD.T1.P4
- `has the nodes sync the followed channel into the new root after the worker of the light client died`: REQ-LC-15-X13XBD.T1.P2
- `logs an error the worker of the light client reports and goes on with the same root`: REQ-LC-15-X13XBD.T1.P3
