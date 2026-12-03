# selectFinalHistoryCandidates.test.ts

Test file: [test/unit/selectFinalHistoryCandidates.test.ts](../../../../../../test/unit/selectFinalHistoryCandidates.test.ts)
Exercises: [selectFinalHistoryCandidates.ts](../../../../implementation/source/src/stateManager/dispute/selectFinalHistoryCandidates.ts.md)

## Overview

Calls `selectFinalHistoryCandidates` with factory blocks against three factory final points. Checks which blocks conflict (height, snapshot, fork, chain anchor) and which final points a regression measures from G. Calls `selectAgreedBlock` with a three-block factory last milestone and chosen held snapshots, and checks which block is the agreed block B.

## Tests

- `a block at a final point's height commits another snapshot -> one conflict with its milestone, block index and height`: UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P1
- `a block at a final point's height commits that final point -> no conflict`: UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P2
- `a block at a height without a final point -> no conflict`: UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P3
- `a conflicting block at the chain anchor's height -> no conflict, and one above it -> a conflict`: UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P4
- `a block of another fork at a final point's height -> no conflict`: UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P5
- `the last milestone's first block is above the latest final point -> it is G and the latest final point alone is measured`: UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P6
- `the last milestone's first block is at or below the latest final point -> every final point below it is measured, fewest hops first`: UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P7
- `the last milestone's first block does not decode -> no G and no final point to measure`: UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P8
- `the first block commits the evidence's snapshot -> B is G at index 0, even when a later block is held`: UNIT-TEST-SELECT-AGREED-BLOCK-1-Q66JNG.P1
- `no snapshot of G, blocks 10 and 11 held -> B is the lowest held block, index 1 with its snapshot`: UNIT-TEST-SELECT-AGREED-BLOCK-1-Q66JNG.P2
- `an evidence snapshot G does not commit, block 11 held -> B is block 11, not G`: UNIT-TEST-SELECT-AGREED-BLOCK-1-Q66JNG.P3
- `a held block of another fork -> skipped, B is the next held block of the fork`: UNIT-TEST-SELECT-AGREED-BLOCK-1-Q66JNG.P4
- `no block held and the evidence's snapshot not G's -> the first block with that snapshot, which the chain refuses`: UNIT-TEST-SELECT-AGREED-BLOCK-1-Q66JNG.P5
- `no block held and no snapshot of G -> no agreed block`: UNIT-TEST-SELECT-AGREED-BLOCK-1-Q66JNG.P6
