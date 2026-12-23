# StateApplicationService.ts

> **Source:** [src/stateManager/snapshotUpdate/StateApplicationService.ts](../../../../../../../src/stateManager/snapshotUpdate/StateApplicationService.ts)

## Requirements

- [`REQ-TJOIN-3-DCZKS6` (Verified synchronization and membership)](../../../../../specification/peer-communication/targeted-channel-join.md#req-tjoin-3-dczks6)
- [`REQ-DISPUTE-PIPE-3-PHE3SQ` (Deterministic reduction)](../../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-3-phe3sq)
- [`REQ-DISPUTE-PIPE-4-3YVDSA` (Atomic recovery)](../../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-4-3yvdsa)
  Partial: the staged install writes the candidate into the VM before its commit, so a reader outside the state mutex can see the new VM state together with the old fork ([`FIND-STATE-2-4BH3Y1`](../../../../../audit/open-findings.md#find-state-2-4bh3y1)).
- [`REQ-GOSSIP-4-J5Z4DF` (Eligible transport contribution)](../../../../../specification/peer-communication/block-gossip.md#req-gossip-4-j5z4df)
- [`REQ-SP-15-MZCRY7` (A newer same-fork chain anchor becomes the start of the maintained proof, also…)](../../../../../specification/disputes/state-proofs.md#req-sp-15-mzcry7)
- [`REQ-DISPUTE-PIPE-15-ZS77M3` (Audit disputes that precede the fork installation)](../../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-15-zs77m3)
- [`REQ-DISPUTE-PIPE-16-QBR5E3` (Dispute a retained slash on the successor)](../../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-16-qbr5e3)

## UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR

Canonical snapshot application

- Setup: Install a fork's genesis and latest state through the existing owner; deliver a same-fork chain snapshot ahead of the local proof, or against it, to each membership status
- Oracle: Storage, active fork, and local status update atomically before readiness is reported; an anchor on the local history is followed; a leaver whose exit block the anchor covers completes its leave; any other participant or pending participant fails fatally with its proof kept; a spectator aborts

- [x] `UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P1` — a genesis install stores a height-zero snapshot for the fork and makes the fork active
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
- [x] `UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P18` — a read of a sync install that fails after its VM write restores the VM to the pre-install state, keeps the fork, and rejects the sync with that error and no verdict on the responder
- [x] `UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P21` — a participant with a conflicting anchor fails fatally and keeps its proof
- [x] `UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P22` — a participant behind the anchor fails fatally and keeps its proof
- [x] `UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P23` — a pending participant with a conflicting anchor fails fatally
- [x] `UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P24` — a spectator with a conflicting anchor aborts
- [x] `UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P25` — a spectator behind the anchor aborts
- [x] `UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P26` — a leaver that holds its exit block adopts an anchor ahead of its tip that drops it: no fatal failure, its proof kept, its leave completes
- [x] `UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P27` — a former participant whose leave completed gets the event of that snapshot: it aborts as a spectator behind the chain
- [x] `UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P28` — a leaver whose exit the application wrote without a leave call adopts an anchor ahead of its tip that drops it, and its leave completes
- [x] `UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P29` — a leaver whose exit followed a forced exit adopts an anchor ahead of its tip that drops it, and its leave completes
- [x] `UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P30` — a participant whose requested leave has no exit block fails fatally on an anchor ahead of its tip that drops it
- [x] `UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P31` — a leaver that holds its exit block fails fatally on a conflicting anchor
