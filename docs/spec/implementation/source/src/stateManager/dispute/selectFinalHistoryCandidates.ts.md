# selectFinalHistoryCandidates.ts

> **Source:** [src/stateManager/dispute/selectFinalHistoryCandidates.ts](../../../../../../../src/stateManager/dispute/selectFinalHistoryCandidates.ts)

## Requirements

- [`REQ-FP-7-4DD0D7` (A valid dispute fraud proof applied within the kill period kills the committed…)](../../../../../specification/disputes/fraud-proofs.md#req-fp-7-4dd0d7)

## UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P

The conflict and regression candidates of one dispute proof against one final history, read in one pass.

- Setup: Call `selectFinalHistoryCandidates` with factory blocks at chosen forks and heights against factory final points at heights 2, 5 and 8
- Oracle: The conflicts by milestone index, block index and height; G by its hash; the measured final points by their hashes

- [x] `UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P1` — a block at a final point's height commits another snapshot: one conflict with its indices and height
- [x] `UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P2` — a block at a final point's height commits that final point: no conflict
- [x] `UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P3` — a block at a height without a final point: no conflict
- [x] `UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P4` — a conflicting block at the chain anchor's height: no conflict; one above it: a conflict
- [x] `UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P5` — a block of another fork: no conflict
- [x] `UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P6` — G above the latest final point: only that point is measured
- [x] `UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P7` — G at or below the latest final point: every final point below G, fewest hops first
- [x] `UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P8` — G does not decode: no G and no final point measured
