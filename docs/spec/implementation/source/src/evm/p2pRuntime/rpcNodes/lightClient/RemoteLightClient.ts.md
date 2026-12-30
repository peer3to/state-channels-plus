# RemoteLightClient.ts

> **Source:** [src/evm/p2pRuntime/rpcNodes/lightClient/RemoteLightClient.ts](../../../../../../../../../src/evm/p2pRuntime/rpcNodes/lightClient/RemoteLightClient.ts)

## Requirements

- [`REQ-LC-3-W7RRHM` (A failure of the light client is fatal, and no unproven answer takes its place)](../../../../../../../specification/runtime/light-client.md#req-lc-3-w7rrhm)
- [`REQ-LC-13-A4P3HJ` (The light client runs in a root of its own, one per participant, in the thread…)](../../../../../../../specification/runtime/light-client.md#req-lc-13-a4p3hj)
- [`REQ-LC-18-STFFP5` (With the reads compared, each gas estimate is simulated from proven state and…)](../../../../../../../specification/runtime/light-client.md#req-lc-18-stffp5)
- [`REQ-LC-21-6C48MG` (A call with a gas limit, with value, or that fails without reverting is…)](../../../../../../../specification/runtime/light-client.md#req-lc-21-6c48mg)
