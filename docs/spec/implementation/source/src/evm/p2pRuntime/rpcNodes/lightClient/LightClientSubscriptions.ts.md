# LightClientSubscriptions.ts

> **Source:** [src/evm/p2pRuntime/rpcNodes/lightClient/LightClientSubscriptions.ts](../../../../../../../../../src/evm/p2pRuntime/rpcNodes/lightClient/LightClientSubscriptions.ts)

## Requirements

- [`REQ-LC-5-MM0BM9` (A followed channel is subscribed on every connection)](../../../../../../../specification/runtime/light-client.md#req-lc-5-mm0bm9)
- [`REQ-LC-7-W8WDN3` (A refused or ended subscription syncs again and is made known)](../../../../../../../specification/runtime/light-client.md#req-lc-7-w8wdn3)
- [`REQ-LC-12-VPAAP0` (Keys a read had proven are kept current on the subscription of the contract…)](../../../../../../../specification/runtime/light-client.md#req-lc-12-vpaap0)
- [`REQ-LC-14-A1TXP1` (What the chain access tells the root is taken in the order it was told)](../../../../../../../specification/runtime/light-client.md#req-lc-14-a1txp1)
- [`REQ-LC-15-X13XBD` (A root that ends is made known, reads fall back, and the next read starts a new…)](../../../../../../../specification/runtime/light-client.md#req-lc-15-x13xbd)

## UNIT-TEST-LC-14-7D91NA

Notifications that arrive before the subscribe's answer

- Setup: A `LightClientSubscriptions` over a real `RpcNodeProvider` connected to a test-owned WebSocket endpoint that holds each subscribe until the test answers it and pushes `lightClient_storage` notifications on request, before the answer or instead of it; a listener that records what is delivered to each contract's subscription.
- Oracle: The pushes delivered to the subscription are the ones kept while its subscribe waited for its id, for the id the answer names: at most four unknown ids, at most 64 notifications per id, in order; nothing of a notification that arrived with no subscribe waiting, of a refused subscribe, or of an id an earlier answer did not name.

- [x] `UNIT-TEST-LC-14-7D91NA.P1` — a notification that arrives while no subscribe waits for its id is not kept
- [x] `UNIT-TEST-LC-14-7D91NA.P2` — the notifications that arrive before the answer are replayed in order
- [x] `UNIT-TEST-LC-14-7D91NA.P3` — the fifth unknown id's notifications are refused
- [x] `UNIT-TEST-LC-14-7D91NA.P4` — the 65th notification of one id is dropped and the first 64 are replayed
- [x] `UNIT-TEST-LC-14-7D91NA.P5` — a refused subscribe, made again, replays nothing of the refused attempt
- [x] `UNIT-TEST-LC-14-7D91NA.P6` — the buffer is empty after a replay: a later subscribe is not given what an earlier one left
