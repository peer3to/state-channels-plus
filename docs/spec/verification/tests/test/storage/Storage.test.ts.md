# Storage.test.ts

Test file: [test/storage/Storage.test.ts](../../../../../../test/storage/Storage.test.ts)
Exercises: [Storage.ts](../../../../implementation/source/src/storage/Storage.ts.md)

## Overview

The suite exercises the `Storage` facade's participant union of two snapshots, with overlapping, disjoint,
absent and empty member sets, and shows that mutating a snapshot read through the facade leaves the
stored copy untouched. The reads by fork and height are in `StateProofModule` and its suite.

## Tests

- `modifying retrieved snapshot doesn't affect stored snapshot`: UNIT-TEST-STORAGE-FACADE-2-KRDP9Q.P1
- `unions overlapping snapshots and canonicalizes addresses without storing a result`: UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P17
- `preserves both sides of disjoint membership changes`: UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P18
- `accepts an absent previous snapshot`: UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P19
- `accepts an absent resulting snapshot`: UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P20
- `returns an empty union for absent or empty snapshots`: UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P21
