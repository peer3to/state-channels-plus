# sizeTrigger.ts

> **Source:** [src/stateManager/snapshotUpdate/sizeTrigger.ts](../../../../../../../src/stateManager/snapshotUpdate/sizeTrigger.ts)

## Requirements

- [`REQ-PROOFSTORE-11-JKK01Y` (A snapshot update when the stored proof grows)](../../../../../specification/storage/proof-store.md#req-proofstore-11-jkk01y)

## UNIT-TEST-SIZE-TRIGGER-1-P35154

The bound of the size-triggered snapshot update, decided from plain inputs.

- Setup: Call `isSnapshotPostDue` with hop counts 0, 1 and 2 and encoded sizes on both sides of half a cap
- Oracle: Due exactly when the hops encode to more than half the cap, whatever their count

- [x] `UNIT-TEST-SIZE-TRIGGER-1-P35154.P1` — two hops one byte above half the cap: due
- [x] `UNIT-TEST-SIZE-TRIGGER-1-P35154.P2` — two hops at exactly half the cap: not due
- [x] `UNIT-TEST-SIZE-TRIGGER-1-P35154.P3` — one hop one byte above half the cap: due
- [x] `UNIT-TEST-SIZE-TRIGGER-1-P35154.P4` — no hop: not due
- [x] `UNIT-TEST-SIZE-TRIGGER-1-P35154.P8` — one hop at exactly half the cap: not due
