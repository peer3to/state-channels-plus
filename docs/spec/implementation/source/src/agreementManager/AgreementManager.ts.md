# AgreementManager.ts

> **Source:** [src/agreementManager/AgreementManager.ts](../../../../../../src/agreementManager/AgreementManager.ts)

## Requirements

- [`REQ-SP-2-ST4JJ4` (Proofs connect the trusted start through required final membership hops to the…)](../../../../specification/disputes/state-proofs.md#req-sp-2-st4jj4)
- [`REQ-SP-3-SP1JG4` (A membership hop requires signatures from the union of the previous…)](../../../../specification/disputes/state-proofs.md#req-sp-3-sp1jg4)
- [`REQ-MIRROR-3-THD7K8` (Cache, never authority)](../../../../specification/enforcement/local-mirror.md#req-mirror-3-thd7k8)
- [`REQ-SP-9-RNXP56` (Both synchronization and dispute audit try the peer's latest finalized state,…)](../../../../specification/disputes/state-proofs.md#req-sp-9-rnxp56)
- [`REQ-SP-10-JMVHTB` (After successful synchronization, persist the verified start and retained…)](../../../../specification/disputes/state-proofs.md#req-sp-10-jmvhtb)
- [`REQ-PROOFSTORE-9-H50Z18` (The tail and the head)](../../../../specification/storage/proof-store.md#req-proofstore-9-h50z18)
  Contradicts: sync's `stageVerifiedProof` can retain unexecuted proof support that contaminates installed history; an audit keeps only its audit result (the latest snapshot and, when held, its state) through `persistAuditResult` instead ([`FIND-PROOF-PERSISTENCE-1-HYC9DS`](../../../../audit/open-findings.md#find-proof-persistence-1-hyc9ds)).
- [`REQ-IX-4-BB35GC`](../../../../specification/disputes/README.md#req-ix-4-bb35gc)
- [`REQ-FIN-7-RTZWQZ` (The threshold is unanimous over the _relevant participant set_)](../../../../specification/protocol-model/finality.md#req-fin-7-rtzwqz)
- [`REQ-BLOCK-PIPE-11-DCHAJ2` (Signature admission by participant union)](../../../../specification/block-progression/block-processing.md#req-block-pipe-11-dchaj2)
- [`REQ-FP-7-4DD0D7` (A valid dispute fraud proof applied within the kill period kills the committed…)](../../../../specification/disputes/fraud-proofs.md#req-fp-7-4dd0d7)
- [`REQ-PROOFSTORE-6-X7FT2K` (Readers use the stored proof)](../../../../specification/storage/proof-store.md#req-proofstore-6-x7ft2k)
- [`REQ-SYNC-5-M7W6JX` (Install only from where the requester stands)](../../../../specification/peer-communication/synchronization.md#req-sync-5-m7w6jx)
- [`REQ-PROOFSTORE-8-R38KY5` (History pruning)](../../../../specification/storage/proof-store.md#req-proofstore-8-r38ky5)

## UNIT-TEST-AGREEMENT-MANAGER-2-FY9GCX

Reduction inbound evidence

- Setup: Build reduce data with a complete store, a dropped recoverable event, an unrecoverable range, a reduced head the node never received, and a reduced head whose snapshot the node stored without its state
- Oracle: Complete data passes; chain recovery restores dropped events; exhaustion or an unheld reduced head returns unavailable before local reduction, never a throw

- [ ] `UNIT-TEST-AGREEMENT-MANAGER-2-FY9GCX.P1` — complete local range
- [ ] `UNIT-TEST-AGREEMENT-MANAGER-2-FY9GCX.P2` — missing event recovered from chain
- [ ] `UNIT-TEST-AGREEMENT-MANAGER-2-FY9GCX.P3` — recovery exhaustion returns unavailable for retry
- [x] `UNIT-TEST-AGREEMENT-MANAGER-2-FY9GCX.P4` — a non-genesis reduced head whose snapshot the node never received returns unavailable for retry, not a throw
- [ ] `UNIT-TEST-AGREEMENT-MANAGER-2-FY9GCX.P5` — a non-genesis reduced head whose snapshot the node stored without its state (a verified proof hop) returns unavailable for retry, not a throw

## UNIT-TEST-AGREEMENT-MANAGER-7-GJPZDX

The audit results and other data of a fork the chain anchor left live until the node no longer executes or audits that fork (`releaseLeftForks`).

- Setup: A pending auditor that holds a dispute's reduced head only as its audit result gets an anchor event on its fork and then one on another fork while it still executes the first; four peers adopt a snapshot, a dispute reduces the channel to the next fork while one honest peer's reduction attempts are held, the adoption reaches that peer, its reduction is released, and the chain adopts a snapshot of the next fork; an audit of a dispute on the left fork is parked before its walk across all that
- Oracle: The left fork's reduce data, and the left fork's data at the held peer right after the anchor left the fork and after the next anchor event

- [x] `UNIT-TEST-AGREEMENT-MANAGER-7-GJPZDX.P1` — the anchor leaves the fork the auditor still executes: the reduced head held only as its audit result still gives reduce data
- [x] `UNIT-TEST-AGREEMENT-MANAGER-7-GJPZDX.P2` — the anchor leaves the fork while the held peer still executes it: its data stays; after it follows the reduced fork, the next anchor event prunes it
- [x] `UNIT-TEST-AGREEMENT-MANAGER-7-GJPZDX.P3` — an audit of the left fork runs: the fork is held, the audit ends without an error, and the fork is released when it ends
