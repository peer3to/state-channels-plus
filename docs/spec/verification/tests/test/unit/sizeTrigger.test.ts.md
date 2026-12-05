# sizeTrigger.test.ts

Test file: [test/unit/sizeTrigger.test.ts](../../../../../../test/unit/sizeTrigger.test.ts)
Exercises: [sizeTrigger.ts](../../../../implementation/source/src/stateManager/snapshotUpdate/sizeTrigger.ts.md)

## Overview

Calls `isSnapshotPostDue` with hand-picked hop counts and encoded sizes against a 1,024-byte cap,
on both sides of half the cap, for one hop and for two.

## Tests

- `two hops one byte above half the upload cap -> due`: UNIT-TEST-SIZE-TRIGGER-1-P35154.P1
- `two hops at exactly half the upload cap -> not due`: REQ-PROOFSTORE-11-JKK01Y.T1.P2, UNIT-TEST-SIZE-TRIGGER-1-P35154.P2
- `one hop one byte above half the upload cap -> due: the hop count does not matter`: UNIT-TEST-SIZE-TRIGGER-1-P35154.P3
- `one hop at exactly half the upload cap -> not due`: REQ-PROOFSTORE-11-JKK01Y.T1.P7, UNIT-TEST-SIZE-TRIGGER-1-P35154.P8
- `no hop -> not due`: UNIT-TEST-SIZE-TRIGGER-1-P35154.P4
