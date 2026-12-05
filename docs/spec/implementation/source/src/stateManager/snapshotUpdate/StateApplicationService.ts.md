# StateApplicationService.ts

> **Source:** [src/stateManager/snapshotUpdate/StateApplicationService.ts](../../../../../../../src/stateManager/snapshotUpdate/StateApplicationService.ts)

## Requirements

- [`REQ-TJOIN-3-DCZKS6` (Verified synchronization and membership)](../../../../../specification/peer-communication/targeted-channel-join.md#req-tjoin-3-dczks6)
- [`REQ-DISPUTE-PIPE-3-PHE3SQ` (Deterministic reduction)](../../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-3-phe3sq)
- [`REQ-DISPUTE-PIPE-4-3YVDSA` (Atomic recovery)](../../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-4-3yvdsa)
- [`REQ-PROOFSTORE-9-H50Z18` (The tail and the head)](../../../../../specification/storage/proof-store.md#req-proofstore-9-h50z18)
  Partial: the staged install writes the candidate into the VM before its commit, so a reader outside the state mutex can see the new VM state together with the old fork ([`FIND-STATE-2-4BH3Y1`](../../../../../audit/open-findings.md#find-state-2-4bh3y1)).
- [`REQ-GOSSIP-4-J5Z4DF` (Eligible transport contribution)](../../../../../specification/peer-communication/block-gossip.md#req-gossip-4-j5z4df)
- [`INV-PROOFSTORE-1-0N80S6` (The proof write and the state install are one step)](../../../../../specification/storage/proof-store.md#inv-proofstore-1-0n80s6)
- [`REQ-PROOFSTORE-5-ZH56D4` (Reset on a fork change)](../../../../../specification/storage/proof-store.md#req-proofstore-5-zh56d4)

## UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR

Canonical snapshot application

- Setup: Apply genesis and participant/non-participant snapshots through the existing owner
- Oracle: Storage, active fork, and local status update atomically before readiness is reported; the reduction path commits nothing when a read rejects

- [x] `UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P1` — genesis height-zero storage and active fork
- [x] `UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P2` — participant status
- [x] `UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P3` — observer status
- [x] `UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P7` — a `getParticipants` rejection after the canonical `setState` aborts the state manager without committing
- [x] `UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P8` — a `getNextToWrite` rejection after the canonical `setState` aborts the state manager without committing
- [x] `UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P9` — a reduced genesis that drops the signer keeps the status while the chain still lists it, and `SYNCED` follows the chain's snapshot
- [x] `UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P10` — snapshot preparation preserves the complete previous cache for concurrent intake until publication
- [x] `UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P11` — successful reduction replaces the old-fork cache with its committed genesis participants
- [x] `UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P13` — successful same-fork snapshot replacement publishes its participant set atomically
- [x] `UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P14` — failed snapshot inspection restores the VM without publishing eligibility
- [x] `UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P15` — failed chain membership inspection restores VM state without publishing storage, fork or eligibility
- [x] `UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P18` — a sync install whose commit callback throws after the VM write restores the VM to the pre-install state, keeps the fork and stored state, and rethrows the error
