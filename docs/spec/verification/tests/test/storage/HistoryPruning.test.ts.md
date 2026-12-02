# HistoryPruning.test.ts

Test file: [test/storage/HistoryPruning.test.ts](../../../../../../test/storage/HistoryPruning.test.ts)
Exercises: [Storage.ts](../../../../implementation/source/src/storage/Storage.ts.md)

## Overview

The suite builds a real `Storage` and stores one or two fork histories through the real stores
(`PruningStaging.storeForkHistory`): a fork genesis with its state and points 0..n, each with its
own block, snapshot and state; some cases let two points, a point and the genesis, or a
second fork's genesis share one state. It then calls each store's deletes and the two
`Storage` prune operations, and asserts the returned counts or hashes and, per height, which blocks,
snapshots and states stay. Two cases also store the items pruning never touches (an inbound and an
outbound message block, a proof-origin queue entry, block calldata, a fraud proof, a proof-evidence
record and the stored proof), run one prune operation each and read every item back unchanged.

## Tests

- `getStateSnapshotHashes → the snapshot hashes of the fork's blocks, also of a second block at taken coordinates, not of another fork's`: UNIT-TEST-BLOCK-STORAGE-33-1C8V5X.P1
- `deleteFork → every block of the fork is gone, also a second one at taken coordinates, and another fork's blocks stay`: UNIT-TEST-BLOCK-STORAGE-33-1C8V5X.P2
- `deleteSnapshotsExcept the genesis, 2 and 3 → the fork's snapshots 0 and 1 are gone and their state hashes returned; the kept ones and another fork's snapshots stay`: UNIT-TEST-STATE-SNAPSHOT-STORAGE-2-HXYQSW.P1
- `deleteFork → every snapshot of the fork, its genesis too, is gone and their state hashes returned; another fork's snapshots stay`: UNIT-TEST-STATE-SNAPSHOT-STORAGE-2-HXYQSW.P2
- `getReferencedStateHashes with excluded snapshots → the state hashes of every other held snapshot, the genesis included`: UNIT-TEST-STATE-SNAPSHOT-STORAGE-2-HXYQSW.P3
- `deleteStateMachineState → true and the state is gone; a second delete is false; other states stay`: UNIT-TEST-STATE-MACHINE-STATE-STORAGE-2-9YS74X.P1
- `points 1 (no state) and 3, 4 (with state) kept of points 0..4 → snapshots 0 and 2 and states 0..2 are gone, the fork genesis stays without its state, another fork stays`: UNIT-TEST-STORAGE-FACADE-3-5EA2ND.P1
- `the block of a dispute proof an audit replayed at point 1 → its snapshot and state stay, the others are gone`: UNIT-TEST-STORAGE-FACADE-3-5EA2ND.P2
- `a deleted point whose state is also a kept point's → that state stays, the genesis state is gone`: UNIT-TEST-STORAGE-FACADE-3-5EA2ND.P3
- `a left fork → its blocks, snapshots (the genesis too), and states are gone; a state the next fork's genesis also holds stays, and the next fork is untouched`: UNIT-TEST-STORAGE-FACADE-3-5EA2ND.P8
- `prunePoints → the message blocks, the queue entry, the block calldata, the fraud proof, the proof evidence and the stored proof all stay`: UNIT-TEST-STORAGE-FACADE-3-5EA2ND.P10
- `pruneFork → the message blocks, the queue entry, the block calldata, the fraud proof, the proof evidence and the stored proof all stay`: UNIT-TEST-STORAGE-FACADE-3-5EA2ND.P11
- `a deleted point whose state is also the fork genesis state, the genesis kept with its state → the genesis state stays`: UNIT-TEST-STORAGE-FACADE-3-5EA2ND.P6
- `every point and the genesis kept with their states → nothing is deleted`: UNIT-TEST-STORAGE-FACADE-3-5EA2ND.P4
