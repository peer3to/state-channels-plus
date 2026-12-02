# sizeTrigger.ts

> **Source:** [src/stateManager/snapshotUpdate/sizeTrigger.ts](../../../../../../../src/stateManager/snapshotUpdate/sizeTrigger.ts)

## Requirements

- [`REQ-PROOFSTORE-11-JKK01Y` (A snapshot update when the stored proof grows)](../../../../../specification/storage/proof-store.md#req-proofstore-11-jkk01y)

## UNIT-TEST-SIZE-TRIGGER-1-P35154

The bound of the size-triggered snapshot update and the participant that posts it, decided from plain inputs.

- Setup: Call `isSnapshotPostDue` with hop counts 0, 1 and 2 and encoded sizes on both sides of half a cap; call `isSnapshotPoster` with three factory addresses, an empty list and a final height
- Oracle: Due only at two hops or more above half the cap; the poster is the participant at the height modulo the count, and nobody without participants

- [x] `UNIT-TEST-SIZE-TRIGGER-1-P35154.P1` — two hops one byte above half the cap: due
- [x] `UNIT-TEST-SIZE-TRIGGER-1-P35154.P2` — two hops at exactly half the cap: not due
- [x] `UNIT-TEST-SIZE-TRIGGER-1-P35154.P3` — one hop far above half the cap: not due
- [x] `UNIT-TEST-SIZE-TRIGGER-1-P35154.P4` — no hop: not due
- [x] `UNIT-TEST-SIZE-TRIGGER-1-P35154.P5` — the participant at the height modulo the count: poster
- [x] `UNIT-TEST-SIZE-TRIGGER-1-P35154.P6` — another participant: not poster
- [x] `UNIT-TEST-SIZE-TRIGGER-1-P35154.P7` — no participant: nobody posts
