# StateProofStorage.ts

> **Source:** [src/storage/StateProofStorage.ts](../../../../../../src/storage/StateProofStorage.ts)

## Requirements

- [`INV-BLKSTORE-1-MK4W8D` (Index consistency)](../../../../specification/storage/blocks.md#inv-blkstore-1-mk4w8d)
- [`REQ-BLKSTORE-1-KYHTWT` (Same-coordinate conflict is not resolved here)](../../../../specification/storage/blocks.md#req-blkstore-1-kyhtwt)
- [`REQ-BLKSTORE-2-VWXP2C` (Monotone signature merge)](../../../../specification/storage/blocks.md#req-blkstore-2-vwxp2c)
- [`REQ-BLKSTORE-3-S9V2KC` (The tip is the proof's last block)](../../../../specification/storage/blocks.md#req-blkstore-3-s9v2kc)
- [`REQ-STOR-6-SKP0KM` (Value semantics at the store boundary)](../../../../specification/storage/durability.md#req-stor-6-skp0km)
- [`REQ-SP-10-JMVHTB` (A peer keeps the blocks of its maintained proof, the snapshots of the proof's…)](../../../../specification/disputes/state-proofs.md#req-sp-10-jmvhtb)

## UNIT-TEST-BLOCK-STORAGE-1-FY94TH

Index consistency and conflict refusal

- Setup: Store a block, store it again with other signatures, delete it by hash, and store another block at its coordinates
- Oracle: The hash index and the coordinate index always agree; a conflicting store throws and the original stays; a store of an equal block merges its signatures

- [x] `UNIT-TEST-BLOCK-STORAGE-1-FY94TH.P1` — store/read via both keys
- [x] `UNIT-TEST-BLOCK-STORAGE-1-FY94TH.P2` — delete via hash key removes both
- [x] `UNIT-TEST-BLOCK-STORAGE-1-FY94TH.P3` — a conflicting block is refused with an error and the original stays
- [x] `UNIT-TEST-BLOCK-STORAGE-1-FY94TH.P4` — equal body merges signatures

## UNIT-TEST-BLOCK-STORAGE-2-K77ECA

Timestamp semantics

- Setup: Store or merge copies that carry an on-chain timestamp, in both orders
- Oracle: A later written timestamp replaces the earlier one; a copy without a timestamp changes nothing

- [x] `UNIT-TEST-BLOCK-STORAGE-2-K77ECA.P1` — earlier-then-later
- [ ] `UNIT-TEST-BLOCK-STORAGE-2-K77ECA.P2` — later-then-earlier
- [ ] `UNIT-TEST-BLOCK-STORAGE-2-K77ECA.P3` — merge-carried timestamp vs setter

## UNIT-TEST-BLOCK-STORAGE-3-ZPT4BN

Tip and next height

- Setup: Store proofs with one or more milestones, and read a fork that has no proof
- Oracle: The tip is the last block of the last milestone; the next height is one above the tip, and 0 for a fork not held

- [x] `UNIT-TEST-BLOCK-STORAGE-3-ZPT4BN.P1` — the tip is the last block of the last milestone
- [x] `UNIT-TEST-BLOCK-STORAGE-3-ZPT4BN.P5` — a fork without a proof: no tip, next height 0
- [x] `UNIT-TEST-BLOCK-STORAGE-3-ZPT4BN.P6` — the next height follows the tip

## UNIT-TEST-BLOCK-STORAGE-32-DHXM4N

Block lookup and mutation by hash

- Setup: Use factory-built copies; set timestamps and add signatures by block hash, then read the block by hash and by coordinates
- Oracle: The change is visible through both lookups; a hash that is not stored changes nothing; all other stored state stays

- [x] `UNIT-TEST-BLOCK-STORAGE-32-DHXM4N.P1` — sets a zero timestamp by hash
- [x] `UNIT-TEST-BLOCK-STORAGE-32-DHXM4N.P2` — a timestamp set by hash is read through the coordinates
- [x] `UNIT-TEST-BLOCK-STORAGE-32-DHXM4N.P3` — a timestamp for an absent block stores nothing
- [x] `UNIT-TEST-BLOCK-STORAGE-32-DHXM4N.P4` — signatures added by hash are seen through the coordinates
- [x] `UNIT-TEST-BLOCK-STORAGE-32-DHXM4N.P5` — duplicate storage insertion keeps time when the incoming copy has none

## UNIT-TEST-STATE-PROOF-STORAGE-1-C7Z1N2

Proof record and held points

- Setup: Store, replace and delete a fork's proof record; read held points by snapshot hash and blocks by a list of hashes
- Oracle: One record for each fork; a deletion of the record keeps the blocks; only the blocks of the last milestone are held points; a list read returns the retained blocks alone

- [ ] `UNIT-TEST-STATE-PROOF-STORAGE-1-C7Z1N2.P1` — a stored record reads back and a later one replaces it
- [x] `UNIT-TEST-STATE-PROOF-STORAGE-1-C7Z1N2.P2` — a deletion of the record leaves the blocks in place
- [ ] `UNIT-TEST-STATE-PROOF-STORAGE-1-C7Z1N2.P3` — the final block and each tail block of the last milestone are held points and the blocks of earlier milestones are not
- [x] `UNIT-TEST-STATE-PROOF-STORAGE-1-C7Z1N2.P4` — a list read returns only the retained blocks
