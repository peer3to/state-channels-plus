# Storage.test.ts

Test file: [test/storage/Storage.test.ts](../../../../../../test/storage/Storage.test.ts)
Exercises: [participantUtils.ts](../../../../implementation/source/src/utils/participantUtils.ts.md)

## Overview

The suite calls `getParticipantsUnion` with factory snapshots and no store. It checks a union of
overlapping lists with mixed address case, disjoint lists, an absent previous or resulting snapshot,
and absent or empty lists. The read of the same union from held snapshots is in
[StateProofModule](../unit/StateProofModule.test.ts.md).

## Tests

- `unions overlapping snapshots and canonicalizes addresses`: UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P17
- `preserves both sides of disjoint membership changes`: UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P18
- `accepts an absent previous snapshot`: UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P19
- `accepts an absent resulting snapshot`: UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P20
- `returns an empty union for absent or empty snapshots`: UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P21
