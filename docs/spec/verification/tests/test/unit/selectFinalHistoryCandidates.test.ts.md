# selectFinalHistoryCandidates.test.ts

Test file: [test/unit/selectFinalHistoryCandidates.test.ts](../../../../../../test/unit/selectFinalHistoryCandidates.test.ts)
Exercises: [selectFinalHistoryCandidates.ts](../../../../implementation/source/src/stateManager/dispute/selectFinalHistoryCandidates.ts.md)

## Overview

Calls `selectFinalHistoryCandidates` with factory blocks against three factory final points. Checks which blocks conflict (height, snapshot, fork, chain anchor) and which final points a regression measures from G.

## Tests

- `a block at a final point's height commits another snapshot -> one conflict with its milestone, block index and height`: UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P1
- `a block at a final point's height commits that final point -> no conflict`: UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P2
- `a block at a height without a final point -> no conflict`: UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P3
- `a conflicting block at the chain anchor's height -> no conflict, and one above it -> a conflict`: UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P4
- `a block of another fork at a final point's height -> no conflict`: UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P5
- `the last milestone's first block is above the latest final point -> it is G and the latest final point alone is measured`: UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P6
- `the last milestone's first block is at or below the latest final point -> every final point below it is measured, fewest hops first`: UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P7
- `the last milestone's first block does not decode -> no G and no final point to measure`: UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P8
