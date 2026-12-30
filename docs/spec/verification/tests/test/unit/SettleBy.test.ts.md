# SettleBy.test.ts

Test file: [test/unit/SettleBy.test.ts](../../../../../../test/unit/SettleBy.test.ts)
Exercises: [settleBy.ts](../../../../implementation/source/src/utils/settleBy.ts.md)

## Overview

The suite gives `settleBy` promises that settle before the deadline, never, or with a failure. The oracle is the boolean it returns, or the failure it passes on.

## Tests

- `says the work settled when it does before the deadline, also when the deadline has passed and the work is already done`: UNIT-TEST-SETTLE-BY-1-FH4V6A.P1
- `says the work did not settle when it still runs at the deadline`: UNIT-TEST-SETTLE-BY-1-FH4V6A.P2
- `rejects with the work's failure when it fails before the deadline`: UNIT-TEST-SETTLE-BY-1-FH4V6A.P3
