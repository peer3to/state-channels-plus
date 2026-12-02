# keys.ts

> **Source:** [keys.ts](../../../../../../src/storage/keys.ts)

## Requirements

- [`REQ-CDSTORE-1-ECWBNY` (Coordinate-keyed calldata with exact matching)](../../../../specification/storage/calldata-and-timeouts.md#req-cdstore-1-ecwbny)

## UNIT-TEST-KEYS-32-FMYDFT

Coordinate encoding

- Setup: Use real fork hashes and zero/positive heights; output equals the original colon-joined representation and separates coordinates.
- Oracle: Each variation below states its observable result; preserve all unrelated stored state and lifecycle policy.

- [x] `UNIT-TEST-KEYS-32-FMYDFT.P1` — preserves zero-height coordinates
- [x] `UNIT-TEST-KEYS-32-FMYDFT.P2` — separates positive heights and fork identities
