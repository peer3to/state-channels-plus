# BlockStorage.ts

> **Source:** [src/storage/BlockStorage.ts](../../../../../../src/storage/BlockStorage.ts)

## Requirements

- [`INV-BLKSTORE-1-MK4W8D` (Index consistency)](../../../../specification/storage/blocks.md#inv-blkstore-1-mk4w8d)
- [`REQ-BLKSTORE-1-KYHTWT` (Same-coordinate conflict is not resolved here)](../../../../specification/storage/blocks.md#req-blkstore-1-kyhtwt)
- [`REQ-BLKSTORE-2-VWXP2C` (Monotone signature merge)](../../../../specification/storage/blocks.md#req-blkstore-2-vwxp2c)
  Contradicts: Timestamp clause violated here: unconditional overwrite in setter and merge — later replaces earlier; earliest-wins holds only upstream, so a later calldata copy bypasses it. See [`OQ-IMPL-BLOCKSTORAGE-TIMESTAMP-1-SMXDZS`](../../../open-questions.md#oq-impl-blockstorage-timestamp-1-smxdzs).
- [`REQ-STOR-6-SKP0KM` (Value semantics at the store boundary)](../../../../specification/storage/durability.md#req-stor-6-skp0km)
- [`REQ-PROOFSTORE-8-R38KY5` (History pruning)](../../../../specification/storage/proof-store.md#req-proofstore-8-r38ky5)

## UNIT-TEST-BLOCK-STORAGE-1-FY94TH

Index consistency and a second block at taken coordinates

- Setup: Store, merge, delete via both key forms; attempt same-coordinate different-block stores
- Oracle: Both indexes agree for the block at the coordinates; a second block there is found by its hash only, with the first intact; equal store merges

- [x] `UNIT-TEST-BLOCK-STORAGE-1-FY94TH.P1` — store/read via both keys
- [x] `UNIT-TEST-BLOCK-STORAGE-1-FY94TH.P2` — delete via hash key removes both
- [x] `UNIT-TEST-BLOCK-STORAGE-1-FY94TH.P3` — a second body at taken coordinates: found by its hash, the first one keeps the coordinates
- [x] `UNIT-TEST-BLOCK-STORAGE-1-FY94TH.P4` — equal body merges signatures
- [x] `UNIT-TEST-BLOCK-STORAGE-1-FY94TH.P5` — delete via coordinate key removes both

## UNIT-TEST-BLOCK-STORAGE-2-K77ECA

Timestamp semantics

- Setup: Set timestamps by hash and coordinates; merge copies carrying timestamps in both orders
- Oracle: Documents current overwrite behavior vs the earliest-wins requirement (expected-fail until the engineer decision)

- [x] `UNIT-TEST-BLOCK-STORAGE-2-K77ECA.P1` — earlier-then-later
- [ ] `UNIT-TEST-BLOCK-STORAGE-2-K77ECA.P2` — later-then-earlier
- [ ] `UNIT-TEST-BLOCK-STORAGE-2-K77ECA.P3` — merge-carried timestamp vs setter

## UNIT-TEST-BLOCK-STORAGE-32-DHXM4N

Block merge and lookup mutations

- Setup: Use factory-built copies and explicit storage keys; check timestamp values, missing-target booleans and merged signatures through public lookup/mutation methods.
- Oracle: Each variation below states its observable result; preserve all unrelated stored state and lifecycle policy.

- [x] `UNIT-TEST-BLOCK-STORAGE-32-DHXM4N.P1` — sets a zero timestamp through the hash overload
- [x] `UNIT-TEST-BLOCK-STORAGE-32-DHXM4N.P2` — sets a timestamp through the coordinate overload
- [x] `UNIT-TEST-BLOCK-STORAGE-32-DHXM4N.P3` — returns false for absent timestamp targets in both overloads
- [x] `UNIT-TEST-BLOCK-STORAGE-32-DHXM4N.P4` — updates the timestamp through explicit storage keys
- [x] `UNIT-TEST-BLOCK-STORAGE-32-DHXM4N.P5` — duplicate storage insertion keeps time when the incoming copy has none

## UNIT-TEST-BLOCK-STORAGE-33-1C8V5X

The snapshot hashes of a fork, and the fork delete that removes exactly its blocks.

- Setup: Store blocks 0..n of a fork, a second block at taken coordinates, and a second fork; call `getStateSnapshotHashes` and `deleteFork`.
- Oracle: The returned snapshot hashes and the held blocks per fork.

- [x] `UNIT-TEST-BLOCK-STORAGE-33-1C8V5X.P1` — `getStateSnapshotHashes`: the snapshot hashes of the fork's blocks, also of a second block at taken coordinates, not of another fork's
- [x] `UNIT-TEST-BLOCK-STORAGE-33-1C8V5X.P2` — `deleteFork`: every block of the fork is gone, also a second one at taken coordinates, and another fork's blocks stay
