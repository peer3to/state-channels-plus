# LightClientRpcProvider.test.ts

Test file: [test/unit/LightClientRpcProvider.test.ts](../../../../../../test/unit/LightClientRpcProvider.test.ts)
Exercises: [LightClientRpcProvider.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/LightClientRpcProvider.ts.md)

## Overview

The suite builds the SDK's `LightClientRpcProvider` over one real `RpcNodeProvider` whose node is a test-owned scripted JSON-RPC endpoint (a WebSocket endpoint that answers by script, with the helpers `answerRequests`, `answerNextRequest`, `requestCount` and `requests`). No peer3 node and no proxy runs, and no proven read is started: the suite covers the paths that go to the endpoint. The oracles are the answer the provider returns, its counters, the requests the scripted node saw (`requestCount`, `subscribes`) and the logged entries of a recording logger. It needs no node, so it runs in the normal CI tier. The node-bound suite of the same provider is [LightClientProvider.test.ts](../lightClient/LightClientProvider.test.ts.md); its permutations stay assigned to it, so these declarations map to the implementation subject only. No requirement states the counts log at destroy or the error log of a channel that is not a hex value, and none was added. One declaration sends a pending read, a call with a gas price and a request that is no read in turn to the same node, and checks the request counts after each.

## Tests

- `answers a read with the node's answer, counts it unsupported and says once that the node lists no light client endpoints`: UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P1
- `treats a node that lists only one of the light client endpoints as without them`: UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P2
- `asks the node for every read when the node answers that it does not know rpc_methods`: UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P3
- `asks the node for every read when the node answers, as Hardhat does, that it does not support rpc_methods`: UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P4
- `counts the failure, logs an error and asks the node when the question of its methods failed, and asks again at the next read`: UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P5
- `sends the node a read at the pending block, a call with a gas price and a request that is no read, without asking which methods it serves or counting them`: UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P6, UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P7, UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P8
- `opens no subscription when a channel is followed on a node that lists no light client endpoints`: UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P9
- `subscribes the node to the lowercase contract and the channel's indexed topic when a channel is followed`: UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P10
- `logs an error and throws nothing when the channel to follow or unfollow is not a hex value`: UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P11
- `logs the counts once when it is destroyed, also when it is destroyed again`: UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P12
