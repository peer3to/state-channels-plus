# SyncWindowLineage.ts

> **Source:** [src/rpc/network/services/spectate/SyncWindowLineage.ts](../../../../../../../../../src/rpc/network/services/spectate/SyncWindowLineage.ts)

## Requirements

- [`INV-SYNC-1-XCQZ28` (Nothing trusted on receipt)](../../../../../../../specification/peer-communication/synchronization.md#inv-sync-1-xcqz28)
- [`REQ-SYNC-4-AWHFPA` (No rejection for a dispute window the chain has not resolved)](../../../../../../../specification/peer-communication/synchronization.md#req-sync-4-awhfpa)
- [`INV-SYNC-3-A7A2ED` (Fail-closed with caller-owned consequence)](../../../../../../../specification/peer-communication/synchronization.md#inv-sync-3-a7a2ed)
  Partial: a reduction call that fails without revert data gives no verdict; whether a valid reduction fits the endpoint's call gas cap is open ([`FIND-SYNC-REDUCTION-GAS-1-AJE985`](../../../../../../../audit/open-findings.md#find-sync-reduction-gas-1-aje985)).
- [`INV-ENFDIS-1-1K65DT` (Commitment-exact reduction)](../../../../../../../specification/enforcement/dispute-window.md#inv-enfdis-1-1k65dt)
- [`INV-SYNC-4-Z6HER7` (Read-only trust establishment)](../../../../../../../specification/peer-communication/synchronization.md#inv-sync-4-z6her7)
- [`REQ-MIRROR-7-W4ADP7` (Only an answer decides a chain read)](../../../../../../../specification/enforcement/local-mirror.md#req-mirror-7-w4adp7)

## UNIT-TEST-SPECTATE-SERVICE-3-2QP6RF

Chain reduction call outcome

- Setup: Stage a reducible disputed window, take the responder's payload and call `simulateReduceAndFinalize` with the served or altered inputs; the chain reduces the window first where a case needs it
- Oracle: `Committed` when the window exists and is unreduced at the call's block, `Final` when it is reduced to the claimed fork, `Missing` when it does not exist; a revert throws the chain's error; the call commits nothing

- [x] `UNIT-TEST-SPECTATE-SERVICE-3-2QP6RF.P1` — served inputs on an expired unreduced window give `Committed`, and the chain window stays unreduced
- [x] `UNIT-TEST-SPECTATE-SERVICE-3-2QP6RF.P2` — a window the chain reduced to the expected fork gives `Final`
- [x] `UNIT-TEST-SPECTATE-SERVICE-3-2QP6RF.P3` — a window the chain reduced to another fork than expected throws `RaceConditionReductionExpectationDoesntMatch` and the chain keeps its fork
- [x] `UNIT-TEST-SPECTATE-SERVICE-3-2QP6RF.P4` — disputes that name a fork without a dispute window give `Missing`
- [x] `UNIT-TEST-SPECTATE-SERVICE-3-2QP6RF.P5` — disputes that name a channel without a dispute window give `Missing`
- [x] `UNIT-TEST-SPECTATE-SERVICE-3-2QP6RF.P6` — an inbound list with a fabricated successor throws `ErrorDisputeInboundMessageBlocksInvalid`
- [x] `UNIT-TEST-SPECTATE-SERVICE-3-2QP6RF.P7` — an unreduced window in its kill period throws `RaceConditionDisputeKillPeriodNotExpired`

## UNIT-TEST-SYNC-WINDOW-LINEAGE-1-0VCHCF

Served window judgement

- Setup: Serve a dispute window with altered, missing, doubled or killed reduce inputs, or let the chain reduce it between the reads
- Oracle: An input the chain does not commit is rejected; a killed dispute is left out of the reduction; a revert past the kill period is suspected; nothing of a refused window is stored

- [x] `UNIT-TEST-SYNC-WINDOW-LINEAGE-1-0VCHCF.P1` — a window served with a killed dispute next to surviving ones: only the survivors are reduced and the sync is accepted
- [x] `UNIT-TEST-SYNC-WINDOW-LINEAGE-1-0VCHCF.P2` — a window past its kill period served with only the killed dispute: suspected, the fork stays
- [x] `UNIT-TEST-SYNC-WINDOW-LINEAGE-1-0VCHCF.P3` — an unresolved window with two reduce inputs: rejected
- [x] `UNIT-TEST-SYNC-WINDOW-LINEAGE-1-0VCHCF.P4` — an unresolved window without a reduce input: rejected
- [x] `UNIT-TEST-SYNC-WINDOW-LINEAGE-1-0VCHCF.P5` — a reduce input without disputes: rejected
- [x] `UNIT-TEST-SYNC-WINDOW-LINEAGE-1-0VCHCF.P6` — a final window with another reduced fork than the chain recorded: rejected as `reduced fork mismatch`
- [x] `UNIT-TEST-SYNC-WINDOW-LINEAGE-1-0VCHCF.P7` — the chain reduces the window after the chain view was read and the payload claims another successor: the reduction call reverts, the responder is suspected
- [x] `UNIT-TEST-SYNC-WINDOW-LINEAGE-1-0VCHCF.P8` — the window disappears from the chain between the chain view and the reduction call: abstained
