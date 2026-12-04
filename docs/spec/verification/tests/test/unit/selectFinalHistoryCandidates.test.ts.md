# selectFinalHistoryCandidates.test.ts

Test file: [test/unit/selectFinalHistoryCandidates.test.ts](../../../../../../test/unit/selectFinalHistoryCandidates.test.ts)
Exercises: [selectFinalHistoryCandidates.ts](../../../../implementation/source/src/stateManager/dispute/selectFinalHistoryCandidates.ts.md)

## Overview

Calls `selectFinalHistoryCandidates` with factory blocks against three factory final points. Checks which blocks conflict (height, snapshot, fork, chain anchor) and, for chosen agreed blocks, which final points a regression measures from which agreed block. Calls `selectAgreedBlocks` with a three-block factory last milestone and chosen held snapshots, and checks which blocks are agreed blocks. Calls `selectAgreedBlock` with chosen agreed blocks and an evidence snapshot or none, and checks which block and snapshot the conflict names as B.

## Tests

- `a block at a final point's height commits another snapshot -> one conflict with its milestone, block index and height`: UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P1
- `a block at a final point's height commits that final point -> no conflict`: UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P2
- `a block at a height without a final point -> no conflict`: UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P3
- `a conflicting block at the chain anchor's height -> no conflict, and one above it -> a conflict`: UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P4
- `a block of another fork at a final point's height -> no conflict`: UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P5
- `agreed blocks at 6 and 9 -> F2 and F5 are each measured from 6 and F8 from 9, in hop order`: UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P9
- `an agreed block at a final point's height -> not measured from that point, only from the points below it`: UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P10
- `no agreed block -> no regression`: UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P11
- `the first block commits the evidence's snapshot and block 10 is held -> both, in run order`: UNIT-TEST-SELECT-AGREED-BLOCK-1-Q66JNG.P1
- `no snapshot of the first block, blocks 11 and 10 held -> blocks 10 and 11 with their snapshots, in run order`: UNIT-TEST-SELECT-AGREED-BLOCK-1-Q66JNG.P2
- `an evidence snapshot the first block does not commit, block 11 held -> block 11 alone`: UNIT-TEST-SELECT-AGREED-BLOCK-1-Q66JNG.P3
- `a held block of another fork -> skipped, the held block of the fork remains`: UNIT-TEST-SELECT-AGREED-BLOCK-1-Q66JNG.P4
- `no block held and no snapshot of the first block -> no agreed block`: UNIT-TEST-SELECT-AGREED-BLOCK-1-Q66JNG.P6
- `agreed blocks at indices 1 and 2 and an evidence snapshot -> the conflict's B is the lowest, index 1 with its snapshot`: UNIT-TEST-SELECT-AGREED-BLOCK-1-Q66JNG.P7
- `no agreed block and an evidence snapshot -> the first block with that snapshot, which the chain does not read or refuses`: UNIT-TEST-SELECT-AGREED-BLOCK-1-Q66JNG.P8
- `no agreed block and no evidence snapshot -> no agreed block, so no conflict is offered`: UNIT-TEST-SELECT-AGREED-BLOCK-1-Q66JNG.P9
