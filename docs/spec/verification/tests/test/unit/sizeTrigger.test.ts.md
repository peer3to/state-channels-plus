# sizeTrigger.test.ts

Test file: [test/unit/sizeTrigger.test.ts](../../../../../../test/unit/sizeTrigger.test.ts)
Exercises: [sizeTrigger.ts](../../../../implementation/source/src/stateManager/snapshotUpdate/sizeTrigger.ts.md)

## Overview

Calls `isSnapshotPostDue` with hand-picked hop counts and encoded sizes against a 1,024-byte cap,
on both sides of half the cap, and `isSnapshotPoster` with three factory addresses at final
height 7 (7 modulo 3 names the second participant).

## Tests

- `two hops one byte above half the upload cap -> due`: UNIT-TEST-SIZE-TRIGGER-1-P35154.P1
- `two hops at exactly half the upload cap -> not due`: REQ-PROOFSTORE-11-JKK01Y.T1.P2, UNIT-TEST-SIZE-TRIGGER-1-P35154.P2
- `one hop far above half the upload cap -> not due: the next final point brings one hop back`: UNIT-TEST-SIZE-TRIGGER-1-P35154.P3
- `no hop -> not due`: UNIT-TEST-SIZE-TRIGGER-1-P35154.P4
- `the participant at the final height modulo the participant count -> poster`: UNIT-TEST-SIZE-TRIGGER-1-P35154.P5
- `another participant -> not poster`: UNIT-TEST-SIZE-TRIGGER-1-P35154.P6
- `no participant -> nobody posts`: UNIT-TEST-SIZE-TRIGGER-1-P35154.P7
