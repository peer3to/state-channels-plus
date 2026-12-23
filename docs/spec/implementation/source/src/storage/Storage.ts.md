# Storage.ts

> **Source:** [src/storage/Storage.ts](../../../../../../src/storage/Storage.ts)

## Requirements

- [`REQ-IX-9-AV56NR` (Storage fidelity)](../../../../specification/interactions.md#req-ix-9-av56nr)
- [`REQ-STOR-6-SKP0KM` (Value semantics at the store boundary)](../../../../specification/storage/durability.md#req-stor-6-skp0km)
- [`REQ-GOSSIP-4-J5Z4DF` (Eligible transport contribution)](../../../../specification/peer-communication/block-gossip.md#req-gossip-4-j5z4df)
- [`REQ-STOR-1-D4XE73` (Complete durable set)](../../../../specification/storage/durability.md#req-stor-1-d4xe73)
  Partial: `Storage` keeps every store in memory, so nothing survives a restart ([`OQ-23-SDBGYB` (SDK restart and recovery semantics)](../../../open-questions.md#oq-23-sdbgyb)).
- [`REQ-STOR-2-TARP8S` (Commit-aligned durability)](../../../../specification/storage/durability.md#req-stor-2-tarp8s)
- [`REQ-STOR-4-MF6FT6` (Obligation-bounded retention)](../../../../specification/storage/durability.md#req-stor-4-mf6ft6)
- [`REQ-STOR-5-T6EQSA` (Isolation, integrity, and versioned encoding)](../../../../specification/storage/durability.md#req-stor-5-t6eqsa)

## UNIT-TEST-STORAGE-FACADE-2-KRDP9Q

Defensive copying

- Setup: Read a stored record, mutate the returned object, read again
- Oracle: Stored state is unaffected; successive reads are independent copies

- [x] `UNIT-TEST-STORAGE-FACADE-2-KRDP9Q.P1` — mutate returned snapshot
- [ ] `UNIT-TEST-STORAGE-FACADE-2-KRDP9Q.P2` — write-side aliasing (stored input later mutated by producer)
- [x] `UNIT-TEST-STORAGE-FACADE-2-KRDP9Q.P3` — mutate returned block
- [ ] `UNIT-TEST-STORAGE-FACADE-2-KRDP9Q.P4` — mutate returned state
