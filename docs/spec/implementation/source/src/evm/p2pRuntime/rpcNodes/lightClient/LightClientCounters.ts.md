# LightClientCounters.ts

> **Source:** [src/evm/p2pRuntime/rpcNodes/lightClient/LightClientCounters.ts](../../../../../../../../../src/evm/p2pRuntime/rpcNodes/lightClient/LightClientCounters.ts)

## Requirements

- [`REQ-LC-3-W7RRHM` (A failure of the light client is fatal, and no unproven answer takes its place)](../../../../../../../specification/runtime/light-client.md#req-lc-3-w7rrhm)
- [`REQ-LC-7-W8WDN3` (A push out of order or an ended subscription syncs again)](../../../../../../../specification/runtime/light-client.md#req-lc-7-w8wdn3)
- [`REQ-LC-9-KWXV43` (A read takes from the pushed partitions what they prove at its block, and asks…)](../../../../../../../specification/runtime/light-client.md#req-lc-9-kwxv43)
- [`REQ-LC-10-YCP80W` (The stages of each accepted pushed block are kept)](../../../../../../../specification/runtime/light-client.md#req-lc-10-ycp80w)
- [`REQ-LC-11-MTCBF9` (With the reads compared, each answer is checked against the endpoint's at its…)](../../../../../../../specification/runtime/light-client.md#req-lc-11-mtcbf9)
- [`REQ-LC-18-STFFP5` (With the reads compared, each gas estimate is simulated from proven state and…)](../../../../../../../specification/runtime/light-client.md#req-lc-18-stffp5)
- [`REQ-LC-19-40H4CC` (A simulated gas estimate runs with the chain's own prices)](../../../../../../../specification/runtime/light-client.md#req-lc-19-40h4cc)
