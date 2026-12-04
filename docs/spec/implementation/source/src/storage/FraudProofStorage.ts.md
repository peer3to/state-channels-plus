# FraudProofStorage.ts

> **Source:** [src/storage/FraudProofStorage.ts](../../../../../../src/storage/FraudProofStorage.ts)

## Requirements

- [`REQ-DSTORE-3-ZNXSTM` (Content-addressed proofs with stable indexes)](../../../../specification/storage/dispute-evidence.md#req-dstore-3-znxstm)
- [`REQ-FP-10-2FZ8GT` (Two conflicting final histories)](../../../../specification/disputes/fraud-proofs.md#req-fp-10-2fz8gt)

## UNIT-TEST-FRAUD-PROOF-STORAGE-1-XJAHWS

Store and index

- Setup: Store proofs incl. repeats and multiple per participant
- Oracle: Round trips exact; repeats idempotent; index returns every stored proof, in insertion order, for exactly the indexed participants; index survives a re-store under a differing participant

- [x] `UNIT-TEST-FRAUD-PROOF-STORAGE-1-XJAHWS.P1` — store/read by hash
- [x] `UNIT-TEST-FRAUD-PROOF-STORAGE-1-XJAHWS.P2` — repeat idempotent
- [x] `UNIT-TEST-FRAUD-PROOF-STORAGE-1-XJAHWS.P3` — multiple proofs one participant
- [x] `UNIT-TEST-FRAUD-PROOF-STORAGE-1-XJAHWS.P4` — unindexed participant absent
- [x] `UNIT-TEST-FRAUD-PROOF-STORAGE-1-XJAHWS.P5` — index consistency on hash collision with a differing participant
