# LightClientChain.ts

> **Source:** [src/evm/p2pRuntime/rpcNodes/lightClient/LightClientChain.ts](../../../../../../../../../src/evm/p2pRuntime/rpcNodes/lightClient/LightClientChain.ts)

## Requirements

- [`REQ-CHAINOBS-2-2NCSQ3` (One endpoint per request, with failover)](../../../../../../../specification/runtime/chain-observation.md#req-chainobs-2-2ncsq3)
- [`REQ-LC-23-SBA62Q` (What the chain access answers from proven state and what goes to the endpoint…)](../../../../../../../specification/runtime/light-client.md#req-lc-23-sba62q)
- [`REQ-LC-12-VPAAP0` (Keys a read had proven are kept current on the subscription of the contract…)](../../../../../../../specification/runtime/light-client.md#req-lc-12-vpaap0)
- [`REQ-LC-13-A4P3HJ` (The light client runs in a root of its own, one per participant, in the thread…)](../../../../../../../specification/runtime/light-client.md#req-lc-13-a4p3hj)
- [`REQ-LC-17-A7Y32V` (The application's precompiles run locally)](../../../../../../../specification/runtime/light-client.md#req-lc-17-a7y32v)
- [`REQ-LC-19-40H4CC` (Each simulated gas estimate also runs with the chain's own prices and is kept…)](../../../../../../../specification/runtime/light-client.md#req-lc-19-40h4cc)
- [`REQ-LC-22-794TN8` (BLOCKHASH answers as the chain does, from the hashes its state proves)](../../../../../../../specification/runtime/light-client.md#req-lc-22-794tn8)
