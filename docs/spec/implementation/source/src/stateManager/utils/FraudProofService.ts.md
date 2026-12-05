# FraudProofService.ts

> **Source:** [src/stateManager/utils/FraudProofService.ts](../../../../../../../src/stateManager/utils/FraudProofService.ts)

## Requirements

- [`REQ-BLOCK-PIPE-2-PCXNT6` (Complete pre-execution validation)](../../../../../specification/block-progression/block-processing.md#req-block-pipe-2-pcxnt6)
- [`REQ-BLOCK-PIPE-8-N529VH` (Evidence precedes escalation)](../../../../../specification/block-progression/block-processing.md#req-block-pipe-8-n529vh)
- [`REQ-FP-10-2FZ8GT` (Two conflicting final histories)](../../../../../specification/disputes/fraud-proofs.md#req-fp-10-2fz8gt)

## UNIT-TEST-FRAUD-PROOF-SERVICE-1-RF6J18

Proof packaging

- Setup: Build each proof type from fixture deviations
- Oracle: Structs verify under the corresponding canonical handler; stored under content keys; a double-sign batch stores one proof per named signer, each holding that signer's own signature on both blocks

- [ ] `UNIT-TEST-FRAUD-PROOF-SERVICE-1-RF6J18.P1` — double-sign proof round-trips through the mirrored handler
- [ ] `UNIT-TEST-FRAUD-PROOF-SERVICE-1-RF6J18.P2` — invalid-transition proof round-trips through the mirrored handler
- [ ] `UNIT-TEST-FRAUD-PROOF-SERVICE-1-RF6J18.P3` — wrong-genesis proof round-trips through the mirrored handler
- [ ] `UNIT-TEST-FRAUD-PROOF-SERVICE-1-RF6J18.P4` — invalid-timestamp proof round-trips through the mirrored handler
- [ ] `UNIT-TEST-FRAUD-PROOF-SERVICE-1-RF6J18.P5` — forged-inbound-block proof round-trips through the mirrored handler
- [x] `UNIT-TEST-FRAUD-PROOF-SERVICE-1-RF6J18.P6` — double-sign proofs for two signers of both blocks → one stored proof per signer, each with that signer's own signature on each block
- [x] `UNIT-TEST-FRAUD-PROOF-SERVICE-1-RF6J18.P7` — double-sign proofs for no signer → none is stored
