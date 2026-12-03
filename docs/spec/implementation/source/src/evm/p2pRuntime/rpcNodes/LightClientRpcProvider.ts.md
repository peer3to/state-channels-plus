# LightClientRpcProvider.ts

> **Source:** [src/evm/p2pRuntime/rpcNodes/LightClientRpcProvider.ts](../../../../../../../../src/evm/p2pRuntime/rpcNodes/LightClientRpcProvider.ts)

## Requirements

- [`REQ-LC-9-KWXV43` (A read takes from the pushed partitions what they prove at its block)](../../../../../../specification/runtime/light-client.md#req-lc-9-kwxv43)
- [`REQ-LC-10-YCP80W` (The stages of each accepted pushed block are kept)](../../../../../../specification/runtime/light-client.md#req-lc-10-ycp80w)
- [`REQ-LC-1-JT5PKT` (Reads at the latest block, or at the number of the block they would read, are…)](../../../../../../specification/runtime/light-client.md#req-lc-1-jt5pkt)
- [`REQ-LC-23-SBA62Q` (What the chain access answers from proven state and what goes to the endpoint…)](../../../../../../specification/runtime/light-client.md#req-lc-23-sba62q)
- [`REQ-LC-3-W7RRHM` (A failed read falls back to the endpoint and is made known)](../../../../../../specification/runtime/light-client.md#req-lc-3-w7rrhm)
- [`REQ-LC-4-E29Y46` (The light client is on when the endpoint serves it)](../../../../../../specification/runtime/light-client.md#req-lc-4-e29y46)
- [`REQ-LC-5-MM0BM9` (A followed channel is subscribed on every connection)](../../../../../../specification/runtime/light-client.md#req-lc-5-mm0bm9)
- [`REQ-LC-7-W8WDN3` (A refused or ended subscription syncs again and is made known)](../../../../../../specification/runtime/light-client.md#req-lc-7-w8wdn3)
- [`REQ-LC-11-MTCBF9` (With the reads compared, each answer is checked against the endpoint's at its…)](../../../../../../specification/runtime/light-client.md#req-lc-11-mtcbf9)
- [`REQ-LC-12-VPAAP0` (Keys a read had proven are kept current on the subscription of the contract…)](../../../../../../specification/runtime/light-client.md#req-lc-12-vpaap0)
- [`REQ-LC-13-A4P3HJ` (The light client runs in a root of its own, one per participant, in the thread…)](../../../../../../specification/runtime/light-client.md#req-lc-13-a4p3hj)
- [`REQ-LC-14-A1TXP1` (What the chain access tells the root is taken in the order it was told)](../../../../../../specification/runtime/light-client.md#req-lc-14-a1txp1)
- [`REQ-LC-15-X13XBD` (A root that ends is made known, reads fall back, and the next read starts a new…)](../../../../../../specification/runtime/light-client.md#req-lc-15-x13xbd)
- [`REQ-LC-17-A7Y32V` (The application's precompiles run locally)](../../../../../../specification/runtime/light-client.md#req-lc-17-a7y32v)
- [`REQ-LC-18-STFFP5` (With the reads compared, each gas estimate is simulated from proven state and…)](../../../../../../specification/runtime/light-client.md#req-lc-18-stffp5)
- [`REQ-LC-19-40H4CC` (Each simulated gas estimate also runs with the chain's own prices and is kept…)](../../../../../../specification/runtime/light-client.md#req-lc-19-40h4cc)
- [`REQ-LC-20-D5P9W5` (A gas estimate is answered from the simulation at the chain's prices)](../../../../../../specification/runtime/light-client.md#req-lc-20-d5p9w5)
- [`REQ-LC-21-6C48MG` (A call with a gas limit, with value, or that fails without reverting is…)](../../../../../../specification/runtime/light-client.md#req-lc-21-6c48mg)
