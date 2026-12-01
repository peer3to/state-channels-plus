# hopSigners.ts

> **Source:** [src/stateProof/hopSigners.ts](../../../../../../src/stateProof/hopSigners.ts)

## Requirements

- [`REQ-SP-3-SP1JG4` (A membership hop requires signatures from the union of the previous…)](../../../../specification/disputes/state-proofs.md#req-sp-3-sp1jg4)
- [`REQ-FIN-7-RTZWQZ` (The threshold is unanimous over the _relevant participant set_)](../../../../specification/protocol-model/finality.md#req-fin-7-rtzwqz)
- [`REQ-BLOCK-PIPE-11-DCHAJ2` (Signature admission by participant union)](../../../../specification/block-progression/block-processing.md#req-block-pipe-11-dchaj2)

## UNIT-TEST-HOP-SIGNERS-1-A5BQAM

The joiners of a consumed inbound run are the participants of its JOIN messages.

- Setup: Factory-built message blocks with JOIN messages over two blocks, and a message of another type that carries a JOIN payload
- Oracle: The factory's JOIN participants in order, and no other address

- [x] `UNIT-TEST-HOP-SIGNERS-1-A5BQAM.P1` — JOIN messages over several blocks give each joiner in order
- [x] `UNIT-TEST-HOP-SIGNERS-1-A5BQAM.P2` — a message of another type with a JOIN payload gives no joiner
