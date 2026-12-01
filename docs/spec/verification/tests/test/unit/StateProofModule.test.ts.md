# StateProofModule.test.ts

Test file: [test/unit/StateProofModule.test.ts](../../../../../../test/unit/StateProofModule.test.ts)
Exercises: [StateProofModule.ts](../../../../implementation/source/src/stateProof/StateProofModule.ts.md)

## Overview

Harness-session cases (staging in `test/fixtures/StateProofModuleStaging.ts`) on the own final points
and the proof of one of them. Two install a
factory-built stored proof of four hops at a peer whose mirrored anchor is block 2 and read the
listed and the provable heights. One queues a re-root of a real stored proof whose walk is held
(`stub.holdStoredProofWalkFrom`) and reads the held final point meanwhile; one reads it over a
stored proof without hops. Four call `tryProveFinalPoint` with the stored hops kept, unsigned or
removed and with other records of the real or the unsigned hops, counting the reads of those
records and checking the proved point by the canonical walk's final hash. The last releases a fork
with history pruning off and reads the block heights before and after.

## Tests

- `stored hops below and above the mirrored anchor → every hop point is listed, below the anchor too`: UNIT-TEST-STATE-PROOF-MODULE-1-Q9ZFKF.P1
- `stored hops below and above the mirrored anchor → only the points above the anchor are provable`: UNIT-TEST-STATE-PROOF-MODULE-1-Q9ZFKF.P2, REQ-PROOFSTORE-6-X7FT2K.T2.P1
- `a re-root waits in the write queue → the held final point is answered without it`: UNIT-TEST-STATE-PROOF-MODULE-1-Q9ZFKF.P3
- `a stored proof without hops → no held final point`: UNIT-TEST-STATE-PROOF-MODULE-1-Q9ZFKF.P4, REQ-PROOFSTORE-6-X7FT2K.T2.P2
- `the stored proof has a point at the height → its own hop proves it, no other record is read`: UNIT-TEST-STATE-PROOF-MODULE-2-PW7PY7.P1, REQ-PROOFSTORE-6-X7FT2K.T2.P3
- `the stored proof has a point at the height that does not prove from the anchor → no proof, no other record is read`: UNIT-TEST-STATE-PROOF-MODULE-2-PW7PY7.P2, REQ-PROOFSTORE-6-X7FT2K.T2.P4
- `the stored proof has no point at the height and the first other record there does not prove it → the next record's hops prove it`: UNIT-TEST-STATE-PROOF-MODULE-2-PW7PY7.P3, REQ-PROOFSTORE-6-X7FT2K.T2.P5
- `the height is the mirrored anchor's → no proof, no other record is read`: UNIT-TEST-STATE-PROOF-MODULE-2-PW7PY7.P4, REQ-PROOFSTORE-6-X7FT2K.T2.P6
- `pruning off, a left fork is released → released, its history is kept`: UNIT-TEST-STATE-PROOF-MODULE-3-YZWQQG.P1
