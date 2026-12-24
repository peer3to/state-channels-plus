# StateSnapshotStorage.ts

> **Source:** [src/storage/StateSnapshotStorage.ts](../../../../../../src/storage/StateSnapshotStorage.ts)

## Requirements

- [`INV-SNAPSTORE-1-DPHPJE` (Content addressing)](../../../../specification/storage/snapshots-and-states.md#inv-snapstore-1-dphpje)
- [`REQ-SNAPSTORE-1-AJW0HJ` (Genesis index consistency)](../../../../specification/storage/snapshots-and-states.md#req-snapstore-1-ajw0hj)
- [`REQ-SNAPSTORE-3-VR0VBM` (Genesis identity outlives genesis state)](../../../../specification/storage/snapshots-and-states.md#req-snapstore-3-vr0vbm)

## UNIT-TEST-STATE-SNAPSHOT-STORAGE-1-51QZE2

Content addressing and genesis index

- Setup: Store snapshots (genesis and not), repeat stores, delete by hash and by fork, query both indexes
- Oracle: Round trips exact; repeats idempotent; genesis index maps fork id to its genesis only; a genesis goes only with its fork; absence explicit

- [x] `UNIT-TEST-STATE-SNAPSHOT-STORAGE-1-51QZE2.P1` — round trip by hash
- [x] `UNIT-TEST-STATE-SNAPSHOT-STORAGE-1-51QZE2.P2` — genesis registration and lookup
- [ ] `UNIT-TEST-STATE-SNAPSHOT-STORAGE-1-51QZE2.P3` — repeat store idempotent
- [x] `UNIT-TEST-STATE-SNAPSHOT-STORAGE-1-51QZE2.P4` — non-genesis not indexed
- [x] `UNIT-TEST-STATE-SNAPSHOT-STORAGE-1-51QZE2.P5` — absent snapshot hash
- [x] `UNIT-TEST-STATE-SNAPSHOT-STORAGE-1-51QZE2.P6` — absent genesis fork id
- [x] `UNIT-TEST-STATE-SNAPSHOT-STORAGE-1-51QZE2.P7` — a delete by hash removes a snapshot that is not a genesis
- [x] `UNIT-TEST-STATE-SNAPSHOT-STORAGE-1-51QZE2.P8` — a delete by hash keeps a fork genesis
- [x] `UNIT-TEST-STATE-SNAPSHOT-STORAGE-1-51QZE2.P9` — a genesis delete removes the snapshot and its fork mapping
- [x] `UNIT-TEST-STATE-SNAPSHOT-STORAGE-1-51QZE2.P10` — a delete of an unknown snapshot or fork changes nothing
