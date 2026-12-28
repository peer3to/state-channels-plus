# DisputeStorage.ts

> **Source:** [src/storage/DisputeStorage.ts](../../../../../../src/storage/DisputeStorage.ts)

## Requirements

- [`REQ-DSTORE-1-5AQYJX` (Dispute confirmation merge)](../../../../specification/storage/dispute-evidence.md#req-dstore-1-5aqyjx)
- [`REQ-DSTORE-2-H1DAGX` (Own-dispute guard)](../../../../specification/storage/dispute-evidence.md#req-dstore-2-h1dagx)
- [`REQ-STOR-4-MF6FT6` (Obligation-bounded retention)](../../../../specification/storage/durability.md#req-stor-4-mf6ft6)
- [`REQ-SP-14-AECZR6` (The proof freezes when this peer stops signing on the fork to submit its own…)](../../../../specification/disputes/state-proofs.md#req-sp-14-aeczr6)
- [`REQ-DISPUTE-AGREE-3-W2G7HF` (Commit to one outcome)](../../../../specification/disputes/dispute-processing.md#req-dispute-agree-3-w2g7hf)

## UNIT-TEST-DISPUTE-STORAGE-1-82MB79

Confirmation merge

- Setup: Store signed disputes and confirmations with overlapping signature sets in varied orders
- Oracle: Sets merge monotonically and idempotently; signed dispute unchanged; decode round-trips

- [x] `UNIT-TEST-DISPUTE-STORAGE-1-82MB79.P1` — bare signed dispute creates empty set
- [ ] `UNIT-TEST-DISPUTE-STORAGE-1-82MB79.P2` — merge order permutations
- [ ] `UNIT-TEST-DISPUTE-STORAGE-1-82MB79.P3` — duplicate confirmation no-op
- [ ] `UNIT-TEST-DISPUTE-STORAGE-1-82MB79.P4` — decoded dispute matches

## UNIT-TEST-DISPUTE-STORAGE-2-94R6XV

Fork flags and fork deletion

- Setup: Set/read flags and store disputes across forks; delete one fork
- Oracle: Per-fork isolation; absent reads false; a deletion removes the disputes and the flag of its fork alone

- [ ] `UNIT-TEST-DISPUTE-STORAGE-2-94R6XV.P1` — set/read disputed flag
- [ ] `UNIT-TEST-DISPUTE-STORAGE-2-94R6XV.P2` — per-fork isolation
- [ ] `UNIT-TEST-DISPUTE-STORAGE-2-94R6XV.P3` — unset default
- [ ] `UNIT-TEST-DISPUTE-STORAGE-2-94R6XV.P4` — set/read own-dispute flag
- [ ] `UNIT-TEST-DISPUTE-STORAGE-2-94R6XV.P5` — a stored dispute is found by its fork, and a fork with none has none
- [ ] `UNIT-TEST-DISPUTE-STORAGE-2-94R6XV.P6` — a fork deletion removes its disputes and its own-dispute flag and keeps those of another fork
- [x] `UNIT-TEST-DISPUTE-STORAGE-2-94R6XV.P7` — an accepted dispute keeps the signed outcome, and a fork deletion drops both
