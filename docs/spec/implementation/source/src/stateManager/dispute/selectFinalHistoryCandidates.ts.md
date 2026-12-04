# selectFinalHistoryCandidates.ts

> **Source:** [src/stateManager/dispute/selectFinalHistoryCandidates.ts](../../../../../../../src/stateManager/dispute/selectFinalHistoryCandidates.ts)

## Requirements

- [`REQ-FP-7-4DD0D7` (A valid dispute fraud proof applied within the kill period kills the committed…)](../../../../../specification/disputes/fraud-proofs.md#req-fp-7-4dd0d7)

## UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P

The conflict and regression candidates of one dispute proof against one final history, read in one pass.

- Setup: Call `selectFinalHistoryCandidates` with factory blocks at chosen forks and heights against factory final points at heights 2, 5 and 8, and chosen agreed blocks
- Oracle: The conflicts by milestone index, block index and height; each measured final point by its height with the index of the agreed block it is measured from

- [x] `UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P1` — a block at a final point's height commits another snapshot: one conflict with its indices and height
- [x] `UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P2` — a block at a final point's height commits that final point: no conflict
- [x] `UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P3` — a block at a height without a final point: no conflict
- [x] `UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P4` — a conflicting block at the chain anchor's height: no conflict; one above it: a conflict
- [x] `UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P5` — a block of another fork: no conflict
- [x] `UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P9` — two agreed blocks: each final point below them is measured from the lowest agreed block above it, in hop order
- [x] `UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P10` — an agreed block at a final point's height: that point is not measured, the points below it are
- [x] `UNIT-TEST-SELECT-FINAL-HISTORY-CANDIDATES-1-AXFR5P.P11` — no agreed block: no regression

## UNIT-TEST-SELECT-AGREED-BLOCK-1-Q66JNG

The agreed blocks of the final-history kills: the blocks of the dispute's last milestone whose snapshot this peer can name, in run order, for the regression (`selectAgreedBlocks`), and the one block B the conflict names (`selectAgreedBlock`).

- Setup: Call `selectAgreedBlocks` with a factory last milestone of blocks 9, 10 and 11 of one fork, each committing its own factory snapshot, a first-block snapshot or none, and a chosen set of held block snapshots; call `selectAgreedBlock` with chosen agreed blocks and an evidence first-block snapshot or none
- Oracle: The returned indexes with the hashes of their snapshots, or undefined

- [x] `UNIT-TEST-SELECT-AGREED-BLOCK-1-Q66JNG.P1` — the first block commits the given snapshot and a later block is held: both, in run order
- [x] `UNIT-TEST-SELECT-AGREED-BLOCK-1-Q66JNG.P2` — no snapshot of the first block, two later blocks held: both, in run order
- [x] `UNIT-TEST-SELECT-AGREED-BLOCK-1-Q66JNG.P3` — a given snapshot the first block does not commit and a later block held: the later block alone
- [x] `UNIT-TEST-SELECT-AGREED-BLOCK-1-Q66JNG.P4` — a held block of another fork: skipped
- [x] `UNIT-TEST-SELECT-AGREED-BLOCK-1-Q66JNG.P6` — no block held and no snapshot of the first block: none
- [x] `UNIT-TEST-SELECT-AGREED-BLOCK-1-Q66JNG.P7` — `selectAgreedBlock` with agreed blocks at indexes 1 and 2: the conflict's B is the lowest, index 1 with its snapshot, not the evidence snapshot
- [x] `UNIT-TEST-SELECT-AGREED-BLOCK-1-Q66JNG.P8` — `selectAgreedBlock` with no agreed block and an evidence first-block snapshot: index 0 with that snapshot
- [x] `UNIT-TEST-SELECT-AGREED-BLOCK-1-Q66JNG.P9` — `selectAgreedBlock` with no agreed block and no evidence snapshot: undefined, so no conflict is offered
