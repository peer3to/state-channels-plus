# reportFatal.ts

> **Source:** [src/utils/reportFatal.ts](../../../../../../src/utils/reportFatal.ts)

## Requirements

- [`REQ-CHAINOBS-8-RD871G` (Exhausted chain read is fatal)](../../../../specification/runtime/chain-observation.md#req-chainobs-8-rd871g)

## UNIT-TEST-REPORT-FATAL-1-ZWF8X5

A reported failure reaches the fatal handler although a caller catches it

- Setup: Call `reportFatal` with an error and catch the returned error
- Oracle: The runtime fatal handler receives the same error once; the function returns that error

- [ ] `UNIT-TEST-REPORT-FATAL-1-ZWF8X5.P1` — the fatal handler receives the error although the caller catches it
- [ ] `UNIT-TEST-REPORT-FATAL-1-ZWF8X5.P2` — the same error is returned
