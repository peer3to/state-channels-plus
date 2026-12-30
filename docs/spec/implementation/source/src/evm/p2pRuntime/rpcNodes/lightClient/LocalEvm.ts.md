# LocalEvm.ts

> **Source:** [src/evm/p2pRuntime/rpcNodes/lightClient/LocalEvm.ts](../../../../../../../../../src/evm/p2pRuntime/rpcNodes/lightClient/LocalEvm.ts)

## Requirements

- [`REQ-LC-9-KWXV43` (A read takes from the pushed partitions what they prove at its block, and asks…)](../../../../../../../specification/runtime/light-client.md#req-lc-9-kwxv43)
- [`REQ-LC-1-JT5PKT` (Reads at the latest block, or at the number of the block they would read, are…)](../../../../../../../specification/runtime/light-client.md#req-lc-1-jt5pkt)
- [`REQ-LC-23-SBA62Q` (What the chain access answers from proven state and what goes to the endpoint…)](../../../../../../../specification/runtime/light-client.md#req-lc-23-sba62q)
- [`REQ-LC-3-W7RRHM` (A failure of the light client is fatal, and no unproven answer takes its place)](../../../../../../../specification/runtime/light-client.md#req-lc-3-w7rrhm)
- [`REQ-LC-16-SH35JZ` (Plain reads do not wait for a call, and do not move its block)](../../../../../../../specification/runtime/light-client.md#req-lc-16-sh35jz)
- [`REQ-LC-17-A7Y32V` (The application's precompiles run locally)](../../../../../../../specification/runtime/light-client.md#req-lc-17-a7y32v)
- [`REQ-LC-18-STFFP5` (With the reads compared, each gas estimate is simulated from proven state and…)](../../../../../../../specification/runtime/light-client.md#req-lc-18-stffp5)
- [`REQ-LC-19-40H4CC` (A simulated gas estimate runs with the chain's own prices)](../../../../../../../specification/runtime/light-client.md#req-lc-19-40h4cc)
- [`REQ-LC-20-D5P9W5` (A gas estimate is answered from the simulation at the chain's prices)](../../../../../../../specification/runtime/light-client.md#req-lc-20-d5p9w5)
- [`REQ-LC-21-6C48MG` (A call with a gas limit, with value, or that fails without reverting is…)](../../../../../../../specification/runtime/light-client.md#req-lc-21-6c48mg)
- [`REQ-LC-22-794TN8` (BLOCKHASH answers as the chain does, from the hashes its state proves)](../../../../../../../specification/runtime/light-client.md#req-lc-22-794tn8)
