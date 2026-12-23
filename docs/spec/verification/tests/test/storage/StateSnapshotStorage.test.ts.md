# StateSnapshotStorage.test.ts

Test file: [test/storage/StateSnapshotStorage.test.ts](../../../../../../test/storage/StateSnapshotStorage.test.ts)
Exercises: [StateSnapshotStorage.ts](../../../../implementation/source/src/storage/StateSnapshotStorage.ts.md)

## Overview

The suite calls `StateSnapshotStorage` directly with factory snapshots, one of them rebuilt as a
genesis. A store round-trips under the computed hash, and a genesis store also registers the fork.
Absent hashes and unknown forks return `undefined`, and a snapshot that is not a genesis never enters
the genesis index. The deletion cases remove a snapshot by hash, keep a genesis on that path, remove
the genesis with its fork mapping, and delete unknown items. A repeated store and a conflicting
genesis registration are not exercised.

## Tests

- `should store snapshot with computed hash`: UNIT-TEST-STATE-SNAPSHOT-STORAGE-1-51QZE2.P1, INV-SNAPSTORE-1-DPHPJE.T1.P1
- `should store genesis snapshot and auto-add to genesis mapping`: REQ-SNAPSTORE-1-AJW0HJ.T1.P1, UNIT-TEST-STATE-SNAPSHOT-STORAGE-1-51QZE2.P2
- `should get snapshot by hash`: none
- `should return undefined for non-existent snapshot hash`: INV-SNAPSTORE-1-DPHPJE.T1.P3, UNIT-TEST-STATE-SNAPSHOT-STORAGE-1-51QZE2.P5
- `should get genesis snapshot by forkId`: none
- `should return undefined for non-existent genesis forkId`: UNIT-TEST-STATE-SNAPSHOT-STORAGE-1-51QZE2.P6
- `deleteStateSnapshot removes a non-genesis snapshot`: UNIT-TEST-STATE-SNAPSHOT-STORAGE-1-51QZE2.P7
- `deleteStateSnapshot keeps a fork's genesis`: UNIT-TEST-STATE-SNAPSHOT-STORAGE-1-51QZE2.P8
- `deleteGenesis removes the genesis snapshot and its fork mapping`: UNIT-TEST-STATE-SNAPSHOT-STORAGE-1-51QZE2.P9
- `deleting an unknown snapshot or genesis is a no-op`: UNIT-TEST-STATE-SNAPSHOT-STORAGE-1-51QZE2.P10
- `should identify genesis snapshot correctly`: none
- `should not non-genesis snapshots in genesis mapping`: UNIT-TEST-STATE-SNAPSHOT-STORAGE-1-51QZE2.P4
