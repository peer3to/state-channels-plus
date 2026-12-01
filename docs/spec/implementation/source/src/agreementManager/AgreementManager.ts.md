# AgreementManager.ts

> **Source:** [src/agreementManager/AgreementManager.ts](../../../../../../src/agreementManager/AgreementManager.ts)

## Requirements

- [`REQ-SP-2-ST4JJ4` (Proofs connect the trusted start through required final membership hops to the…)](../../../../specification/disputes/state-proofs.md#req-sp-2-st4jj4)
- [`REQ-SP-3-SP1JG4` (A membership hop requires signatures from the union of the previous…)](../../../../specification/disputes/state-proofs.md#req-sp-3-sp1jg4)
- [`REQ-MIRROR-3-THD7K8` (Cache, never authority)](../../../../specification/enforcement/local-mirror.md#req-mirror-3-thd7k8)
- [`REQ-SP-9-RNXP56` (Both synchronization and dispute audit try the peer's latest finalized state,…)](../../../../specification/disputes/state-proofs.md#req-sp-9-rnxp56)
- [`REQ-SP-10-JMVHTB` (After successful synchronization, persist the verified start and retained…)](../../../../specification/disputes/state-proofs.md#req-sp-10-jmvhtb)
- [`REQ-PROOFSTORE-9-H50Z18` (The tail and the head)](../../../../specification/storage/proof-store.md#req-proofstore-9-h50z18)
  Contradicts: sync's `stageVerifiedProof` can retain unexecuted proof support that contaminates installed history; an audit writes its verified material to proof evidence through `persistAuditEvidence` instead ([`FIND-PROOF-PERSISTENCE-1-HYC9DS`](../../../../audit/open-findings.md#find-proof-persistence-1-hyc9ds)).
- [`REQ-IX-4-BB35GC`](../../../../specification/disputes/README.md#req-ix-4-bb35gc)
- [`REQ-FIN-7-RTZWQZ` (The threshold is unanimous over the _relevant participant set_)](../../../../specification/protocol-model/finality.md#req-fin-7-rtzwqz)
- [`REQ-BLOCK-PIPE-11-DCHAJ2` (Signature admission by participant union)](../../../../specification/block-progression/block-processing.md#req-block-pipe-11-dchaj2)
- [`REQ-FP-7-4DD0D7` (A valid dispute fraud proof applied within the kill period kills the committed…)](../../../../specification/disputes/fraud-proofs.md#req-fp-7-4dd0d7)
- [`REQ-PROOFSTORE-6-X7FT2K` (Readers use the stored proof)](../../../../specification/storage/proof-store.md#req-proofstore-6-x7ft2k)
- [`REQ-PROOFSTORE-7-B5PW2P` (Proof evidence outside block history)](../../../../specification/storage/proof-store.md#req-proofstore-7-b5pw2p)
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

## UNIT-TEST-AGREEMENT-MANAGER-3-ZBC869

A failed recovery of a genesis-hop inbound run is remembered per fork and upper inbound hash, so later signer-admission checks of the same hop do not rescan chain logs.

- Setup: A spectator that holds no inbound run below its synced point and cannot fetch one; stored-block merges whose copies add stray never-member signatures; a chain-log query counter. For the fork and bound cases: a never-member signature on the block at a peer's local final point, judged against hop ends whose upper inbound hash names a run the chain never held, on the disputed fork and its successor
- Oracle: Each stray signature is stripped and the copy is `DUPLICATE`; the chain-log query count after the second merge equals the count after the first; a remembered miss is judged without a chain-log query; the same upper hash on another fork is queried, and that fork's miss makes the first fork query again; after 257 misses the oldest is queried again and the second oldest is not

- [x] `UNIT-TEST-AGREEMENT-MANAGER-3-ZBC869.P1` — a second never-member signer of the same stored block after the genesis hop's recovery failed: no new chain-log scan
- [x] `UNIT-TEST-AGREEMENT-MANAGER-3-ZBC869.P2` — after a fork change, the same hop's recovery scans the chain logs again
- [x] `UNIT-TEST-AGREEMENT-MANAGER-3-ZBC869.P3` — past 256 remembered misses, the oldest is forgotten and its hop is scanned again

## UNIT-TEST-AGREEMENT-MANAGER-5-3PCACH

The final points a conflict counter rests on: the stored proof's own points, and audit evidence points only at heights where the stored proof has none, from records that agree with it.

- Setup: A writer one signature short on its block, whose final point stays below it, audits for real a peer's dispute whose final point is that block; and a factory-built stored proof installed with factory-built audit evidence records, their hop blocks signed by the session's peers, that hold other snapshots at its final heights (the audit refuses such a record when it is written)
- Oracle: The heights and snapshot hashes that `getEvidenceFinalPoints` returns, against the writer's own points or the hops the factory built, and the chain's walk of `tryBuildFinalProofAt`'s proof at each returned height

- [x] `UNIT-TEST-AGREEMENT-MANAGER-5-3PCACH.P1` — an agreeing record's points at the stored proof's own heights are not returned; its point above them is, and is proved exactly
- [x] `UNIT-TEST-AGREEMENT-MANAGER-5-3PCACH.P2` — a record with another snapshot at one of the stored proof's heights adds no point; an agreeing record still adds its point

## UNIT-TEST-AGREEMENT-MANAGER-7-GJPZDX

The proof evidence of a fork the chain anchor left lives until the node no longer executes or audits that fork.

- Setup: A pending auditor that holds a dispute's reduced head only as audit evidence gets an anchor event on its fork and then one on another fork while it still executes the first; four peers adopt a snapshot, a dispute reduces the channel to the next fork while one honest peer's reduction attempts are held, the adoption reaches that peer, its reduction is released, and the chain adopts a snapshot of the next fork; an audit of a dispute on the left fork is parked before its walk across all that
- Oracle: The left fork's reduce data and its proof evidence records at the held peer right after the anchor left the fork, and its record count after the next anchor event

- [x] `UNIT-TEST-AGREEMENT-MANAGER-7-GJPZDX.P1` — the anchor leaves the fork the auditor still executes: the reduced head held only as audit evidence still gives reduce data
- [x] `UNIT-TEST-AGREEMENT-MANAGER-7-GJPZDX.P2` — the anchor leaves the fork while the held peer still executes it: its records stay; after it follows the reduced fork, the next anchor event drops them all
- [x] `UNIT-TEST-AGREEMENT-MANAGER-7-GJPZDX.P3` — an audit of the left fork runs: the fork is held, the audit ends without an error, and the fork is released when it ends
