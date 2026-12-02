# Storage.ts

> **Source:** [src/storage/Storage.ts](../../../../../../src/storage/Storage.ts)

## Requirements

- [`REQ-SNAPSTORE-2-Q7E6TQ` (Derived reads fail explicitly)](../../../../specification/storage/snapshots-and-states.md#req-snapstore-2-q7e6tq)
- [`REQ-IX-9-AV56NR` (Storage fidelity)](../../../../specification/interactions.md#req-ix-9-av56nr)
- [`REQ-STOR-6-SKP0KM` (Value semantics at the store boundary)](../../../../specification/storage/durability.md#req-stor-6-skp0km)
- [`REQ-GOSSIP-4-J5Z4DF` (Eligible transport contribution)](../../../../specification/peer-communication/block-gossip.md#req-gossip-4-j5z4df)
- [`REQ-STOR-1-D4XE73` (Complete durable set)](../../../../specification/storage/durability.md#req-stor-1-d4xe73)
  Partial: `Storage` keeps every store in memory, so nothing survives a restart ([`OQ-23-SDBGYB` (SDK restart and recovery semantics)](../../../open-questions.md#oq-23-sdbgyb)).
- [`REQ-STOR-2-TARP8S` (Commit-aligned durability)](../../../../specification/storage/durability.md#req-stor-2-tarp8s)
- [`REQ-STOR-4-MF6FT6` (Obligation-bounded retention)](../../../../specification/storage/durability.md#req-stor-4-mf6ft6)
- [`REQ-STOR-5-T6EQSA` (Isolation, integrity, and versioned encoding)](../../../../specification/storage/durability.md#req-stor-5-t6eqsa)
- [`REQ-SYNC-5-M7W6JX` (Install only from where the requester stands)](../../../../specification/peer-communication/synchronization.md#req-sync-5-m7w6jx)
- [`REQ-PROOFSTORE-8-R38KY5` (History pruning)](../../../../specification/storage/proof-store.md#req-proofstore-8-r38ky5)

## UNIT-TEST-STORAGE-FACADE-1-TF3MZ1

Derived reads join explicitly and fail explicitly

- Setup: Populate modules with linked and gapped fixtures; query the genesis state and the participant union
- Oracle: Complete joins return exact copies; each missing link yields explicit absence

- [x] `UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P6` — genesis machine-state full join
- [x] `UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P13` — missing machine state for genesis hash
- [x] `UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P17` — unions overlapping snapshots and canonicalizes addresses without storing a result
- [x] `UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P18` — preserves both sides of disjoint membership changes
- [x] `UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P19` — accepts an absent previous snapshot
- [x] `UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P20` — accepts an absent resulting snapshot
- [x] `UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P21` — returns an empty union for absent or empty snapshots

## UNIT-TEST-STORAGE-FACADE-2-KRDP9Q

Defensive copying

- Setup: Read a stored record, mutate the returned object, read again
- Oracle: Stored state is unaffected; successive reads are independent copies

- [x] `UNIT-TEST-STORAGE-FACADE-2-KRDP9Q.P1` — mutate returned snapshot
- [ ] `UNIT-TEST-STORAGE-FACADE-2-KRDP9Q.P2` — write-side aliasing (stored input later mutated by producer)
- [x] `UNIT-TEST-STORAGE-FACADE-2-KRDP9Q.P3` — mutate returned block
- [ ] `UNIT-TEST-STORAGE-FACADE-2-KRDP9Q.P4` — mutate returned state

## UNIT-TEST-STORAGE-FACADE-3-5EA2ND

The prune operations delete exactly their set across the block, snapshot and state stores.

- Setup: Store a fork genesis with its state and points 0..n, each with its own snapshot and state, through the real stores; optionally let two points, or a point and the genesis, hold one same state, a second fork's genesis hold a state of the first, or store the block of one point as a dispute audit does. Call `prunePoints` and `pruneFork`.
- Oracle: The returned counts and the held blocks, snapshots and states per height match the set; a state another held snapshot references stays.

- [x] `UNIT-TEST-STORAGE-FACADE-3-5EA2ND.P1` — `prunePoints` with points 1 (no state), 3 and 4 (with state) of points 0..4: snapshots 0 and 2 and states 0..2 are gone; the fork genesis stays without its state, another fork stays
- [x] `UNIT-TEST-STORAGE-FACADE-3-5EA2ND.P2` — `prunePoints` with a block a dispute audit replayed at point 1: its snapshot and state stay, the others are gone
- [x] `UNIT-TEST-STORAGE-FACADE-3-5EA2ND.P3` — `prunePoints` where a deleted point shares its state with a kept point: that state stays, the genesis state is gone
- [x] `UNIT-TEST-STORAGE-FACADE-3-5EA2ND.P4` — `prunePoints` with every point and the genesis kept with their states: nothing is deleted
- [x] `UNIT-TEST-STORAGE-FACADE-3-5EA2ND.P6` — `prunePoints` where a deleted point's state is the genesis state, the genesis kept with its state: the genesis state stays
- [x] `UNIT-TEST-STORAGE-FACADE-3-5EA2ND.P8` — `pruneFork` of a left fork: its blocks, snapshots (the genesis too) and states are gone; a state the next fork's genesis holds stays, and the next fork is untouched
- [x] `UNIT-TEST-STORAGE-FACADE-3-5EA2ND.P10` — `prunePoints`: the inbound and outbound message blocks, a queue entry, block calldata, a fraud proof, a proof-evidence record and the stored proof all stay
- [x] `UNIT-TEST-STORAGE-FACADE-3-5EA2ND.P11` — `pruneFork`: the same items all stay
