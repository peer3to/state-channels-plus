# LightClientRpcProvider.test.ts

Test file: [test/unit/LightClientRpcProvider.test.ts](../../../../../../test/unit/LightClientRpcProvider.test.ts)
Exercises: [LightClientRpcProvider.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/LightClientRpcProvider.ts.md)

## Overview

The suite builds the SDK's `LightClientRpcProvider` over one real `RpcNodeProvider` whose node is a test-owned scripted JSON-RPC endpoint (a WebSocket endpoint that answers by script, with the helpers `answerRequests`, `answerNextRequest`, `requestCount` and `requests`). No peer3 node and no proxy runs. The endpoint also pushes and proves the recorded block of `peer3CallProof`, or pushes the recorded messages of a followed channel. The suite covers the paths that go to the endpoint, the failures that end the runtime, and the waits for a pushed block. The oracles are the answer the provider returns or the failure it rejects with, the failures reported fatal, its counters, the requests the scripted node saw (`requestCount`, `subscribes`) and the logged entries of a recording logger. It needs no node, so it runs in the normal CI tier. The node-bound suite of the same provider is [LightClientProvider.test.ts](../lightClient/LightClientProvider.test.ts.md); the declarations that repeat its cases map to the implementation subject only. No requirement states the counts log at destroy, and none was added. One declaration sends a pending read, a call with a gas price and a request that is no read in turn to the same node, and checks the request counts after each.

## Tests

- `answers a read with the node's answer, counts it unsupported and says once that the node lists no light client endpoints`: UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P1
- `treats a node that lists only one of the light client endpoints as without them`: UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P2
- `asks the node for every read when the node answers that it does not know rpc_methods`: UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P3
- `asks the node for every read when the node answers, as Hardhat does, that it does not support rpc_methods`: UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P4
- `fails the read and ends the runtime once when the node keeps answering the question of its methods with an error, and asks the node no read`: REQ-LC-3-W7RRHM.T1.P8
- `sends the node a read at the pending block, a call with a gas price and a request that is no read, without asking which methods it serves or counting them`: UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P6, UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P7, UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P8
- `opens no subscription when a channel is followed on a node that lists no light client endpoints`: UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P9
- `subscribes the node to the lowercase contract and the channel's indexed topic when a channel is followed`: UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P10
- `logs the counts once when it is destroyed, also when it is destroyed again`: UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P12
- `logs the counts once when its runtime ends and leaves it to the Clock, also when it is destroyed later`: UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P13
- `logs the counts once with a read it answered while it closed`: UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P14
- `answers the newest block's number and a proven read from the light client, following no contract when it was told none, and asks the node neither`: REQ-LC-1-JT5PKT.T1.P37, REQ-LC-5-MM0BM9.T1.P20
- `fails the read and ends the runtime once when the node's proof does not decide it, and asks the node no read`: REQ-LC-3-W7RRHM.T1.P7
- `ends the runtime once when a push proves nothing it carries, and fails the read that waits for it`: REQ-LC-7-W8WDN3.T1.P9
- `subscribes again after a push out of order, answers from the push that follows, and ends nothing`: REQ-LC-7-W8WDN3.T1.P10
- `holds a read below a block any answer of the node showed, and an event of a block, until that block is pushed and verified`: REQ-LC-1-JT5PKT.T1.P39, REQ-LC-25-4X9H5A.T1.P3
- `asks the node for its methods again after an error, and answers the read from the light client once it lists the endpoints`: REQ-LC-4-E29Y46.T1.P11
- `hands on no event that waits for its block when the light client fails, also once that block is pushed`: REQ-LC-25-4X9H5A.T1.P6
- `asks for the endpoints again once the socket reopened, and subscribes no node that then lists none`: REQ-LC-4-E29Y46.T1.P12
- `has the node that reached the highest block shown answer a request the light client leaves to the nodes`: REQ-LC-23-SBA62Q.T1.P14
- `has the serving node answer at its own head when it lists no light client endpoints`: REQ-LC-23-SBA62Q.T1.P15
- `fails a read that waits for its comparison when another read ends the light client meanwhile`: REQ-LC-3-W7RRHM.T1.P13
- `fails an estimate a node still works on when a read ends the light client meanwhile`: REQ-LC-3-W7RRHM.T1.P14
- `fails an estimate with the failure of the light client when a node reverts it after a read ended the light client`: REQ-LC-3-W7RRHM.T1.P14
- `fails the read and ends the runtime once when no node gives the proof it needs, logs the failure once and asks the node no read`: REQ-LC-3-W7RRHM.T1.P12
- `asks a node that connected again for the latest state only once it pushed a head at the highest block shown`: REQ-LC-23-SBA62Q.T1.P18
- `hands an event that waits for its block to no listener added after the last one was removed`: REQ-LC-25-4X9H5A.T1.P7
- `has the node that has the block an estimate names answer it, below the highest block shown`: REQ-LC-23-SBA62Q.T1.P16
- `has the node that reached the highest block shown answer an estimate the light client declines with the reads compared`: REQ-LC-23-SBA62Q.T1.P17
- `cancels a read of a block no node reached, and ends nothing, when it is destroyed while it asks the nodes for their block numbers`: REQ-CHAINOBS-5-CKK3ZN.T1.P19
- `has the node answer a call that sends more than a 256-bit value, and ends nothing`: UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P15
- `has the next node serve the light client when the first keeps failing the question of its methods, and ends nothing`: REQ-LC-4-E29Y46.T1.P14
- `fails the read and ends the runtime once when both nodes keep failing the question of their methods, and asks neither the read`: REQ-LC-3-W7RRHM.T1.P16
- `answers a read from the proof of the second node when the first refuses to prove, and ends nothing`: REQ-LC-3-W7RRHM.T1.P15
- `asks a node it passed over for its methods again once the other node is gone, and answers from the light client on it`: REQ-LC-4-E29Y46.T1.P15
- `asks a node it passed over for its methods again once its socket reopened, and subscribes it`: REQ-LC-4-E29Y46.T1.P16
- `asks every node it passed over again once the serving node is gone, and ends nothing while one of them lists its endpoints`: REQ-LC-4-E29Y46.T1.P17
- `knows the network of a connected node as soon as it is built, without a retry`: UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P16
- `answers two reads from the light client when the socket reopens while the node fails the question of its methods, and ends nothing`: REQ-LC-4-E29Y46.T1.P18
