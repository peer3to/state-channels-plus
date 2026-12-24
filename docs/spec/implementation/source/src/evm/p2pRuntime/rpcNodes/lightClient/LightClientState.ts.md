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

## UNIT-TEST-LC-STATE-1-S5QDGP

The EVM's view of proven state

- Setup: One `LightClientState` driven only through its public methods and the inherited `StateManager` calls the EVM makes; filled with chosen proven accounts, code and slots, from a node or a pushed partition, or by a `proveMissing` the test records; no reader, no node and no EVM run.
- Oracle: The accounts, words and code it returns, `takeMisses`, `takeUsedNodeProof` and `takeUnprovenCredit`, and the errors it throws, and what it asks to have proven.

- [x] `UNIT-TEST-LC-STATE-1-S5QDGP.P1` — an account not proven yet is proven when the EVM first reads it, its nonce, balance and code asked for together, and is answered with what was proven
- [x] `UNIT-TEST-LC-STATE-1-S5QDGP.P2` — the nonce, balance and code hash of a proven account are answered once it is filled
- [x] `UNIT-TEST-LC-STATE-1-S5QDGP.P3` — a proven account that holds nothing is answered as absent, with no miss
- [x] `UNIT-TEST-LC-STATE-1-S5QDGP.P4` — a proven account without code is answered with the empty code hash
- [x] `UNIT-TEST-LC-STATE-1-S5QDGP.P5` — a local-only address is answered as absent and nothing is asked for it
- [x] `UNIT-TEST-LC-STATE-1-S5QDGP.P6` — a plain read of a slot not proven yet is answered as zero and recorded once as missing, and with the proven word once it is filled
- [x] `UNIT-TEST-LC-STATE-1-S5QDGP.P7` — a storage key that is not 32 bytes is refused
- [x] `UNIT-TEST-LC-STATE-1-S5QDGP.P8` — a slot the call wrote is answered before the proven one
- [x] `UNIT-TEST-LC-STATE-1-S5QDGP.P9` — code not proven yet is proven when the EVM first reads it; a plain read of it is answered as empty and recorded as missing
- [x] `UNIT-TEST-LC-STATE-1-S5QDGP.P10` — the nonce and balance of an account not proven yet are answered as zero and recorded as missing
- [x] `UNIT-TEST-LC-STATE-1-S5QDGP.P11` — a value the EVM read is asked for once, and leaves nothing missing for a plain read
- [x] `UNIT-TEST-LC-STATE-1-S5QDGP.P12` — code that is the chain's precompile stub at an address the application registered no precompile at is refused
- [x] `UNIT-TEST-LC-STATE-1-S5QDGP.P13` — the precompile stub is served at an address the application registered a precompile at
- [x] `UNIT-TEST-LC-STATE-1-S5QDGP.P14` — a use of node-proven state is reported once, for an account, code or slot a node proved, and not for a pushed one
- [x] `UNIT-TEST-LC-STATE-1-S5QDGP.P15` — state a pushed partition proved again is no longer node-proven
- [x] `UNIT-TEST-LC-STATE-1-S5QDGP.P16` — a use of node-proven state the caller marked is reported
- [x] `UNIT-TEST-LC-STATE-1-S5QDGP.P17` — a credit to an account that holds nothing is noted once, and a credit to one that holds something is not
- [x] `UNIT-TEST-LC-STATE-1-S5QDGP.P18` — no credit is noted when the account written holds no balance
- [x] `UNIT-TEST-LC-STATE-1-S5QDGP.P19` — an account the call wrote is answered before the proven one
- [x] `UNIT-TEST-LC-STATE-1-S5QDGP.P20` — code the call created is answered before the proven code
- [x] `UNIT-TEST-LC-STATE-1-S5QDGP.P21` — a revert goes back to the code the call had created at its checkpoint, not to none
- [x] `UNIT-TEST-LC-STATE-1-S5QDGP.P22` — a commit keeps the code the call created
- [x] `UNIT-TEST-LC-STATE-1-S5QDGP.P23` — a reset drops what the call wrote and keeps the proven state
- [x] `UNIT-TEST-LC-STATE-1-S5QDGP.P24` — telling the state the block moved forgets the proven state and the misses and keeps what the call wrote
- [x] `UNIT-TEST-LC-STATE-1-S5QDGP.P25` — clearing its caches forgets the proven state
- [x] `UNIT-TEST-LC-STATE-1-S5QDGP.P26` — setting the block tag keeps the proven state
- [x] `UNIT-TEST-LC-STATE-1-S5QDGP.P27` — copying the state and serving a proof are refused
- [x] `UNIT-TEST-LC-STATE-1-S5QDGP.P28` — a slot not proven yet is proven when the EVM first reads it, and counts as node-proven state used
- [x] `UNIT-TEST-LC-STATE-1-S5QDGP.P29` — an EVM read whose proof fails fails with that proof's error, for a slot, an account and code
- [x] `UNIT-TEST-LC-STATE-1-S5QDGP.P30` — an EVM read of state not proven yet outside a call fails
