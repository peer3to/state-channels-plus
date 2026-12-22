# settleBy.ts

> **Source:** [src/utils/settleBy.ts](../../../../../../src/utils/settleBy.ts)

## Requirements

- [`REQ-LOG-11-F5TJQC` (An aborting runtime uploads its logs before it disposes)](../../../../specification/runtime/log-collection.md#req-log-11-f5tjqc)

## UNIT-TEST-SETTLE-BY-1-FH4V6A

Whether the work settled by its deadline

- Setup: Promises that settle before the deadline, are already settled when the deadline has passed, never settle, or fail.
- Oracle: The boolean returned, or the work's own failure.

- [x] `UNIT-TEST-SETTLE-BY-1-FH4V6A.P1` — work that settles before the deadline, or is done when a passed deadline is given: true
- [x] `UNIT-TEST-SETTLE-BY-1-FH4V6A.P2` — work still running at the deadline: false
- [x] `UNIT-TEST-SETTLE-BY-1-FH4V6A.P3` — work that fails before the deadline: its failure
