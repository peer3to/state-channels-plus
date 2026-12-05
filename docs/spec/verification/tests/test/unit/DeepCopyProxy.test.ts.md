# DeepCopyProxy.test.ts

Test file: [test/unit/DeepCopyProxy.test.ts](../../../../../../test/unit/DeepCopyProxy.test.ts)
Exercises: [DeepCopyProxy.ts](../../../../implementation/source/src/utils/DeepCopyProxy.ts.md)

## Overview

The suite wraps a small store that yields factory-built blocks one at a time with `deepCopyProxy`. It
mutates the first and the second yielded block, by adding two real signatures of fresh factory
wallets on its hash, and reads the stored one again, deletes a block after
the walk started, breaks out of a walk, and walks an empty store.

## Tests

- `the first yielded block is mutated → the stored block does not change`: REQ-STOR-6-SKP0KM.T1.P4
- `a block is deleted after the walk started → the walk does not yield it`: UNIT-TEST-DEEP-COPY-PROXY-1-WWX3NZ.P5
- `the second yielded block is mutated → the stored block does not change`: UNIT-TEST-DEEP-COPY-PROXY-1-WWX3NZ.P6
- `the caller breaks out of the walk → the walk is finished`: UNIT-TEST-DEEP-COPY-PROXY-1-WWX3NZ.P7
- `nothing is stored → nothing is yielded`: UNIT-TEST-DEEP-COPY-PROXY-1-WWX3NZ.P8
