# AgreementManager.ts

> **Source:** [src/agreementManager/AgreementManager.ts](../../../../../../src/agreementManager/AgreementManager.ts)

## Requirements

- [`REQ-SP-2-ST4JJ4` (Proofs connect the trusted start through required final membership hops to the…)](../../../../specification/disputes/state-proofs.md#req-sp-2-st4jj4)
- [`REQ-SP-10-JMVHTB` (After successful synchronization, persist the verified start and retained…)](../../../../specification/disputes/state-proofs.md#req-sp-10-jmvhtb)
- [`REQ-PROOFSTORE-9-H50Z18` (The tail and the head)](../../../../specification/storage/proof-store.md#req-proofstore-9-h50z18)
  Contradicts: sync's `stageVerifiedProof` can retain unexecuted proof support that contaminates installed history; an audit keeps only its audit result (the latest snapshot and, when held, its state) through `persistAuditResult` instead ([`FIND-PROOF-PERSISTENCE-1-HYC9DS`](../../../../audit/open-findings.md#find-proof-persistence-1-hyc9ds)).
- [`REQ-IX-4-BB35GC`](../../../../specification/disputes/README.md#req-ix-4-bb35gc)
- [`REQ-FIN-7-RTZWQZ` (The threshold is unanimous over the _relevant participant set_)](../../../../specification/protocol-model/finality.md#req-fin-7-rtzwqz)
- [`REQ-FP-7-4DD0D7` (A valid dispute fraud proof applied within the kill period kills the committed…)](../../../../specification/disputes/fraud-proofs.md#req-fp-7-4dd0d7)
- [`REQ-PROOFSTORE-6-X7FT2K` (Readers use the stored proof)](../../../../specification/storage/proof-store.md#req-proofstore-6-x7ft2k)
- [`REQ-SYNC-5-M7W6JX` (Install only from where the requester stands)](../../../../specification/peer-communication/synchronization.md#req-sync-5-m7w6jx)

## UNIT-TEST-AGREEMENT-MANAGER-2-FY9GCX

Reduction inbound evidence

- Setup: Build reduce data with a complete store, a dropped recoverable event, an unrecoverable range, a reduced head the node never received, and a reduced head whose snapshot the node stored without its state
- Oracle: Complete data passes; chain recovery restores dropped events; exhaustion or an unheld reduced head returns unavailable before local reduction, never a throw

- [ ] `UNIT-TEST-AGREEMENT-MANAGER-2-FY9GCX.P1` — complete local range
- [ ] `UNIT-TEST-AGREEMENT-MANAGER-2-FY9GCX.P2` — missing event recovered from chain
- [ ] `UNIT-TEST-AGREEMENT-MANAGER-2-FY9GCX.P3` — recovery exhaustion returns unavailable for retry
- [x] `UNIT-TEST-AGREEMENT-MANAGER-2-FY9GCX.P4` — a non-genesis reduced head whose snapshot the node never received returns unavailable for retry, not a throw
- [ ] `UNIT-TEST-AGREEMENT-MANAGER-2-FY9GCX.P5` — a non-genesis reduced head whose snapshot the node stored without its state (a verified proof hop) returns unavailable for retry, not a throw
