# FraudProofService.ts

> **Source:** [src/stateManager/utils/FraudProofService.ts](../../../../../../../src/stateManager/utils/FraudProofService.ts)

## Requirements

- [`REQ-BLOCK-PIPE-8-N529VH` (Evidence precedes escalation)](../../../../../specification/block-progression/block-processing.md#req-block-pipe-8-n529vh)

## UNIT-TEST-FRAUD-PROOF-SERVICE-1-RF6J18

Proof packaging

- Setup: Build each proof type from fixture deviations; give two conflicting runs with and without a common signer
- Oracle: Structs verify under the corresponding canonical handler; stored under content keys

- [ ] `UNIT-TEST-FRAUD-PROOF-SERVICE-1-RF6J18.P1` — double-sign proof round-trips through the mirrored handler
- [ ] `UNIT-TEST-FRAUD-PROOF-SERVICE-1-RF6J18.P2` — invalid-transition proof round-trips through the mirrored handler
- [ ] `UNIT-TEST-FRAUD-PROOF-SERVICE-1-RF6J18.P3` — wrong-genesis proof round-trips through the mirrored handler
- [ ] `UNIT-TEST-FRAUD-PROOF-SERVICE-1-RF6J18.P4` — invalid-timestamp proof round-trips through the mirrored handler
- [ ] `UNIT-TEST-FRAUD-PROOF-SERVICE-1-RF6J18.P5` — forged-inbound-block proof round-trips through the mirrored handler
- [ ] `UNIT-TEST-FRAUD-PROOF-SERVICE-1-RF6J18.P13` — conflicting-histories proof round-trips through the mirrored handler and lists exactly the signers the chain slashes
- [ ] `UNIT-TEST-FRAUD-PROOF-SERVICE-1-RF6J18.P14` — conflicting histories whose counterpart is pruned, or that no signer signed on both sides, build no proof
