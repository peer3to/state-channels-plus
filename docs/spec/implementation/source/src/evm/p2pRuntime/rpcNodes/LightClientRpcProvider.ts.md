# LightClientRpcProvider.ts

> **Source:** [src/evm/p2pRuntime/rpcNodes/LightClientRpcProvider.ts](../../../../../../../../src/evm/p2pRuntime/rpcNodes/LightClientRpcProvider.ts)

## Requirements

- [`REQ-LC-9-KWXV43` (A read takes from the pushed partitions what they prove at its block, and asks…)](../../../../../../specification/runtime/light-client.md#req-lc-9-kwxv43)
- [`REQ-LC-10-YCP80W` (The stages of each accepted pushed block are kept)](../../../../../../specification/runtime/light-client.md#req-lc-10-ycp80w)
- [`REQ-LC-1-JT5PKT` (Reads at the latest block, or at the number of the block they would read, are…)](../../../../../../specification/runtime/light-client.md#req-lc-1-jt5pkt)
- [`REQ-LC-23-SBA62Q` (What the chain access answers from proven state and what goes to the endpoint…)](../../../../../../specification/runtime/light-client.md#req-lc-23-sba62q)
- [`REQ-LC-3-W7RRHM` (A failure of the light client is fatal, and no unproven answer takes its place)](../../../../../../specification/runtime/light-client.md#req-lc-3-w7rrhm)
- [`REQ-LC-4-E29Y46` (The light client is on when the endpoint serves it)](../../../../../../specification/runtime/light-client.md#req-lc-4-e29y46)
- [`REQ-LC-5-MM0BM9` (A followed channel is subscribed on the connection of the serving endpoint)](../../../../../../specification/runtime/light-client.md#req-lc-5-mm0bm9)
- [`REQ-LC-7-W8WDN3` (A push out of order or an ended subscription syncs again)](../../../../../../specification/runtime/light-client.md#req-lc-7-w8wdn3)
- [`REQ-LC-11-MTCBF9` (With the reads compared, each answer is checked against the endpoint's at its…)](../../../../../../specification/runtime/light-client.md#req-lc-11-mtcbf9)
- [`REQ-LC-12-VPAAP0` (Named slots and keys a read had proven are kept current on the subscription of…)](../../../../../../specification/runtime/light-client.md#req-lc-12-vpaap0)
- [`REQ-LC-13-A4P3HJ` (The light client runs in a root of its own, one per participant, in the thread…)](../../../../../../specification/runtime/light-client.md#req-lc-13-a4p3hj)
- [`REQ-LC-14-A1TXP1` (What the chain access tells the root is taken in the order it was told)](../../../../../../specification/runtime/light-client.md#req-lc-14-a1txp1)
- [`REQ-LC-15-X13XBD` (A root that ends, does not start, reports an error or does not answer a ping in…)](../../../../../../specification/runtime/light-client.md#req-lc-15-x13xbd)
- [`REQ-LC-17-A7Y32V` (The application's precompiles run locally)](../../../../../../specification/runtime/light-client.md#req-lc-17-a7y32v)
- [`REQ-LC-18-STFFP5` (With the reads compared, each gas estimate is simulated from proven state and…)](../../../../../../specification/runtime/light-client.md#req-lc-18-stffp5)
- [`REQ-LC-19-40H4CC` (A simulated gas estimate runs with the chain's own prices)](../../../../../../specification/runtime/light-client.md#req-lc-19-40h4cc)
- [`REQ-LC-20-D5P9W5` (A gas estimate is answered from the simulation at the chain's prices)](../../../../../../specification/runtime/light-client.md#req-lc-20-d5p9w5)
- [`REQ-LC-21-6C48MG` (A call with a gas limit, with value, or that fails without reverting is…)](../../../../../../specification/runtime/light-client.md#req-lc-21-6c48mg)
- [`REQ-CHAINOBS-8-RD871G` (Exhausted chain read is fatal)](../../../../../../specification/runtime/chain-observation.md#req-chainobs-8-rd871g)
- [`REQ-LC-24-FWD539` (The whole storage of the state machine contract comes with the pushes)](../../../../../../specification/runtime/light-client.md#req-lc-24-fwd539)
- [`REQ-LC-25-4X9H5A` (An event is handed on only after its block is pushed and verified)](../../../../../../specification/runtime/light-client.md#req-lc-25-4x9h5a)

## UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN

The provider's own paths to the node, with no node of the chain

- Setup: One `LightClientRpcProvider` over a real `RpcNodeProvider` whose node is a test-owned scripted JSON-RPC endpoint that answers `rpc_methods`, reads and subscriptions by script and records each request; no peer3 node, no proxy; a recording logger.
- Oracle: The answer the provider returns, its counters, the requests the scripted node recorded (`requestCount`, `subscribes`) and the logged entries.

- [x] `UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P1` — a read the node answers while it lists one or no light client endpoint is answered with the node's answer, counted unsupported, and the missing endpoints are said once
- [x] `UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P2` — a node that lists only one of the two light client endpoints is treated as without them
- [x] `UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P3` — a node that answers that it does not know `rpc_methods` is asked every read, with no error logged
- [x] `UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P4` — a node that answers, as Hardhat does, that it does not support `rpc_methods` is asked every read, with no error logged
- [x] `UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P6` — a read at the pending block goes to the node without the question of its methods and is not counted
- [x] `UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P7` — a call with a gas price goes to the node without the question of its methods
- [x] `UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P8` — a request that is no read goes to the node as a plain provider sends it
- [x] `UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P9` — following a channel opens no subscription on a node that lists no light client endpoints
- [x] `UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P10` — following a channel subscribes the node to the lowercase contract and the channel's indexed topic
- [x] `UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P12` — destroying the provider logs its counts once, also when it is destroyed again
- [x] `UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P13` — a provider the Clock keeps logs its counts when its runtime ends, and not again when it is destroyed later
- [x] `UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P14` — the counts of a provider that closes include a read answered while it closed
- [x] `UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P15` — a call whose `value` does not fit in 256 bits: the node answers it, the light client goes on answering, and nothing fatal is reported
- [x] `UNIT-TEST-LC-RPC-PROVIDER-1-YXC1DN.P16` — a provider built over a connected node knows its network at once, with no retry of the network detection
