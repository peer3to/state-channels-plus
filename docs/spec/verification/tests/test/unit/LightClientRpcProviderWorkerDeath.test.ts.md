# LightClientRpcProviderWorkerDeath.test.ts

Test file: [test/unit/LightClientRpcProviderWorkerDeath.test.ts](../../../../../../test/unit/LightClientRpcProviderWorkerDeath.test.ts)
Exercises: [LightClientRpcProvider.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/LightClientRpcProvider.ts.md)

## Overview

The suite builds the SDK's `LightClientRpcProvider` with the light client root in a real worker, over one real `RpcNodeProvider` whose node is a test-owned scripted JSON-RPC endpoint that lists the light client endpoints and can hold the answers to a method. The SDK's own workers are kept by the test and ended as a crash ends them. No peer3 node runs: a read fails at the root and the scripted endpoint answers it. The oracles are the answer the provider returns, its counters, the error log, the number of workers started and the subscribes the endpoint received. One case ends the worker with a read in flight; one follows a channel and counts the subscriptions opened again by the new root; one ends the worker as the host root is reported ready to its owner, after the root handed itself over and before the provider records it; one ends the worker at every start, on a chain whose block time is 2 s, and counts the workers started and the errors logged while the restart wait runs and after it. It needs no node, so it runs in the normal CI tier. The node-bound cases of the same requirement stay in [LightClientDedicatedThread.test.ts](../lightClient/LightClientDedicatedThread.test.ts.md).

## Tests

- `answers a read in flight from the node, counts it failed and logs the loss of the root, then starts a new root for the next read`: REQ-LC-15-X13XBD.T1.P1
- `has the nodes sync a followed channel again when a new root starts after the worker of the light client died`: REQ-LC-15-X13XBD.T1.P2
- `starts a new root at the next read when the worker dies before the provider has recorded the root`: REQ-LC-15-X13XBD.T1.P4
- `starts a root again at the next read after one failed start, and after a second failed start in a row leaves reads to the nodes for one block time before starting the next`: REQ-LC-15-X13XBD.T1.P5
- `answers a call from the node when the worker of the light client hangs, ending its root once it misses a ping after four block times, then starts a new root for the next read`: REQ-LC-15-X13XBD.T1.P6
- `keeps a root whose read waits on the node for longer than four block times, as the root answers each ping`: REQ-LC-15-X13XBD.T1.P7
