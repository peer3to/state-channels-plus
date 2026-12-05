# chooseFinalHistoryCounter.test.ts

Test file: [test/unit/chooseFinalHistoryCounter.test.ts](../../../../../../test/unit/chooseFinalHistoryCounter.test.ts)
Exercises: [chooseFinalHistoryCounter.ts](../../../../implementation/source/src/stateManager/dispute/chooseFinalHistoryCounter.ts.md)

## Overview

Calls `chooseFinalHistoryCounter` with built counters of known slash sets and encoded sizes. Checks the largest fitting slash set wins, the earliest wins a tie, a counter too large to send loses to a smaller one that fits, the largest is returned when none fits, and a counter with an empty slash set is never chosen.

## Tests

- `no counter -> undefined`: UNIT-TEST-CHOOSE-FINAL-HISTORY-COUNTER-1-XDC8KN.P1
- `only counters with an empty slash set -> undefined, no kill`: UNIT-TEST-CHOOSE-FINAL-HISTORY-COUNTER-1-XDC8KN.P6
- `a fitting counter with an empty slash set and an oversized one that slashes -> the oversized one, too large to send`: UNIT-TEST-CHOOSE-FINAL-HISTORY-COUNTER-1-XDC8KN.P7
- `two fitting counters -> the one that slashes more addresses, though it comes later`: REQ-FP-7-4DD0D7.T11.P13, UNIT-TEST-CHOOSE-FINAL-HISTORY-COUNTER-1-XDC8KN.P2
- `two fitting counters with equal slash sets -> the earlier one`: REQ-FP-7-4DD0D7.T11.P28, UNIT-TEST-CHOOSE-FINAL-HISTORY-COUNTER-1-XDC8KN.P3
- `the larger slash set does not fit one transaction -> the smaller one that fits`: UNIT-TEST-CHOOSE-FINAL-HISTORY-COUNTER-1-XDC8KN.P4
- `no counter fits one transaction -> the one with the largest slash set, too large to send`: UNIT-TEST-CHOOSE-FINAL-HISTORY-COUNTER-1-XDC8KN.P5
