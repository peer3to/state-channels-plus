# disputes.ts

> **Source:** [src/types/disputes.ts](../../../../../../src/types/disputes.ts)

## Requirements

- [`REQ-DATA-1-1KNRQS` (Decoders reject malformed, truncated, trailing, out-of-range, wrong-tag, and…)](../../../../specification/protocol-model/data-types.md#req-data-1-1knrqs)
- [`REQ-DISPUTE-PIPE-9-TDWQPV` (Existing-window state contributions)](../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-9-tdwqpv)
- [`REQ-PROOFSTORE-9-H50Z18` (The tail and the head)](../../../../specification/storage/proof-store.md#req-proofstore-9-h50z18)
- [`REQ-FP-10-2FZ8GT` (Two conflicting final histories)](../../../../specification/disputes/fraud-proofs.md#req-fp-10-2fz8gt)

## UNIT-TEST-DISPUTE-INPUT-CODEC-1-CWJV98

Signed input encoding

- Setup: Encode and decode factory-built nested dispute confirmation; toggle the boolean after signing.
- Oracle: Both values round-trip and the signature binds the original value.

- [x] `UNIT-TEST-DISPUTE-INPUT-CODEC-1-CWJV98.P1` — signed nested encoding binds and round-trips the boolean
