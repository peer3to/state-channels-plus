# FirstReadMemory.ts

> **Source:** [src/evm/p2pRuntime/rpcNodes/lightClient/FirstReadMemory.ts](../../../../../../../../../src/evm/p2pRuntime/rpcNodes/lightClient/FirstReadMemory.ts)

## Requirements

- [`REQ-LC-12-VPAAP0` (Named slots and keys a read had proven are kept current on the subscription of…)](../../../../../../../specification/runtime/light-client.md#req-lc-12-vpaap0)

## UNIT-TEST-LC-12-M19WAN

Telling which keys of a read are read again

- Setup: Keys read at chosen block numbers through `repeated`, as the state trie keys of real contract slots.
- Oracle: `repeated` returns only the keys read before at an earlier block within the last 64 blocks, in the case they were asked in; the keys it does not return are remembered as first reads at that block; reads older than the window, a forgotten key and a cleared memory are forgotten.

- [x] `UNIT-TEST-LC-12-M19WAN.P1` — the first read of a key
- [x] `UNIT-TEST-LC-12-M19WAN.P2` — a read of a key at a later block
- [x] `UNIT-TEST-LC-12-M19WAN.P3` — a read at the same block, which keeps the first read
- [x] `UNIT-TEST-LC-12-M19WAN.P4` — one read of a key read before and a key not
- [x] `UNIT-TEST-LC-12-M19WAN.P5` — the same key in two letter cases
- [x] `UNIT-TEST-LC-12-M19WAN.P6` — a read 63 blocks after the first, and one 64 blocks after
- [x] `UNIT-TEST-LC-12-M19WAN.P7` — a key new at each of a thousand blocks, then the newest and the oldest read again
- [x] `UNIT-TEST-LC-12-M19WAN.P8` — a read after the memory was cleared
- [x] `UNIT-TEST-LC-12-M19WAN.P9` — a read at an earlier block
- [x] `UNIT-TEST-LC-12-M19WAN.P10` — a key forgotten, and another kept
