# LightClientRpcProviderWorkerDeath.test.ts

Test file: [test/unit/LightClientRpcProviderWorkerDeath.test.ts](../../../../../../test/unit/LightClientRpcProviderWorkerDeath.test.ts)
Exercises: [LightClientRpcProvider.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/LightClientRpcProvider.ts.md)

## Overview

The suite builds the SDK's `LightClientRpcProvider` with the light client root in a real worker, over one real `RpcNodeProvider` whose node is a test-owned scripted JSON-RPC endpoint that lists the light client endpoints and can hold the answers to a method. The SDK's own workers are kept by the test and ended as a crash ends them. No peer3 node runs. The oracles are the failure each read ends with, the failures reported fatal, the error log, the number of workers started and the requests the endpoint saw. One case ends the worker with a read in flight, one with none, and one as the host root is reported ready to its owner, before the provider records the root. One case registers a precompile that leaves a rejection nothing handles in the worker. The cases that hang the worker register a precompile that keeps its thread busy, in the call or after its answer, with a short agreement time; the case of a start that does not end holds what starts the root, with a short bound. Two cases dispose the runtime's owner and read again. It needs no node, so it runs in the normal CI tier.

## Tests

- `fails a read in flight and ends the runtime once when the worker dies, without asking the node the read or starting a new worker`: REQ-LC-15-X13XBD.T1.P20
- `ends the runtime once when the worker dies with no read in flight`: REQ-LC-15-X13XBD.T1.P21
- `ends the runtime once when the worker reports an error nothing in it handled, though the worker lives on`: REQ-LC-15-X13XBD.T1.P3
- `ends the runtime once when the worker dies before the provider has recorded the root`: REQ-LC-15-X13XBD.T1.P22
- `ends the runtime once when the worker does not start in its bound`: REQ-LC-15-X13XBD.T1.P23
- `ends the runtime once when the worker does not answer a ping within the agreement time, and fails every read in flight before the worker comes back`: REQ-LC-15-X13XBD.T1.P24
- `lets the root's owner be disposed while a call hangs the worker, fails the call and reports nothing fatal`: REQ-LC-15-X13XBD.T1.P16
- `lets the root's owner be disposed when the worker hangs with no request in flight, and reports nothing fatal`: REQ-LC-15-X13XBD.T1.P17
- `has the node answer the reads made after the runtime disposed the light client, and reports nothing fatal`: REQ-LC-3-W7RRHM.T1.P10
- `has the node answer the first read when the runtime was disposed before it, and starts no worker`: REQ-LC-3-W7RRHM.T1.P11
- `keeps a root whose read waits on the node for longer than the agreement time, as the root answers each ping`: REQ-LC-15-X13XBD.T1.P7
- `keeps a root whose answer to a ping goes unread because this thread is busy for longer than the agreement time`: REQ-LC-15-X13XBD.T1.P12
- `asks the node for its endpoints again when its socket reopened while the worker started, and leaves the read to it once it lists none`: REQ-LC-4-E29Y46.T1.P13
