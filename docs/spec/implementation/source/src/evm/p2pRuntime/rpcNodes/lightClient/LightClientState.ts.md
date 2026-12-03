# LightClientState.ts

> **Source:** [src/evm/p2pRuntime/rpcNodes/lightClient/LightClientState.ts](../../../../../../../../../src/evm/p2pRuntime/rpcNodes/lightClient/LightClientState.ts)

## Requirements

- [`REQ-LC-1-JT5PKT` (Reads at the latest block, or at the number of the block they would read, are…)](../../../../../../../specification/runtime/light-client.md#req-lc-1-jt5pkt)
- [`REQ-LC-23-SBA62Q` (What the chain access answers from proven state and what goes to the endpoint…)](../../../../../../../specification/runtime/light-client.md#req-lc-23-sba62q)
- [`REQ-LC-5-MM0BM9` (A followed channel is subscribed on every connection)](../../../../../../../specification/runtime/light-client.md#req-lc-5-mm0bm9)
- [`REQ-LC-9-KWXV43` (A read takes from the pushed partitions what they prove at its block)](../../../../../../../specification/runtime/light-client.md#req-lc-9-kwxv43)
- [`REQ-LC-16-SH35JZ` (Plain reads do not wait for a call, and do not move its block)](../../../../../../../specification/runtime/light-client.md#req-lc-16-sh35jz)
- [`REQ-LC-17-A7Y32V` (The application's precompiles run locally)](../../../../../../../specification/runtime/light-client.md#req-lc-17-a7y32v)
- [`REQ-LC-21-6C48MG` (A call with a gas limit, with value, or that fails without reverting is…)](../../../../../../../specification/runtime/light-client.md#req-lc-21-6c48mg)
- [`REQ-LC-22-794TN8` (BLOCKHASH answers as the chain does, from the hashes its state proves)](../../../../../../../specification/runtime/light-client.md#req-lc-22-794tn8)
