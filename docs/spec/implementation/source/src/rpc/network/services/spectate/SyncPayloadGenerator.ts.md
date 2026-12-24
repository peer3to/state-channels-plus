# SyncPayloadGenerator.ts

> **Source:** [src/rpc/network/services/spectate/SyncPayloadGenerator.ts](../../../../../../../../../src/rpc/network/services/spectate/SyncPayloadGenerator.ts)

## Requirements

- [`REQ-SYNC-1-T2589H` (Request target)](../../../../../../../specification/peer-communication/synchronization.md#req-sync-1-t2589h)
- [`REQ-SPC-3-AZBKR1` ("Still syncing" answer)](../../../../../../../specification/peer-communication/synchronization.md#req-spc-3-azbkr1)
- [`REQ-SYNC-7-C4NHG9` (Incoming-proof limits)](../../../../../../../specification/peer-communication/synchronization.md#req-sync-7-c4nhg9)
- [`INV-SYNC-2-AT3RXE` (Requester-anchored validation)](../../../../../../../specification/peer-communication/synchronization.md#inv-sync-2-at3rxe)
  Contradicts: the specification puts the outbound range from the on-chain tip to the genesis in every payload. `generate` sends it only for a successor fork ([`OQ-IMPL-SYNC-BOUNDARY-1-4AFPKM` (Same-fork outbound range in the sync payload)](../../../../../../open-questions.md#oq-impl-sync-boundary-1-4afpkm)).
- [`REQ-MIRROR-6-0WSB4V` (Replicated channel state is read from the chain, proven when the light client…)](../../../../../../../specification/enforcement/local-mirror.md#req-mirror-6-0wsb4v)
- [`REQ-SP-10-JMVHTB` (A peer keeps the blocks of its maintained proof, the snapshots of the proof's…)](../../../../../../../specification/disputes/state-proofs.md#req-sp-10-jmvhtb)

## UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD

Responder proving

- Setup: Request the latest state, a height, height zero, a height above the proof and another fork from responders with different local states and dispute windows
- Oracle: The payload always proves the latest fork; a height applies only when that fork is the requested one; a proof the responder cannot build yet is a still-syncing answer; a view behind the chain fails the request without a verdict on the requester; a malformed height is refused before any chain read

- [x] `UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P1` — latest-target success
- [x] `UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P2` — height-0 pin
- [x] `UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P3` — above-latest refused
- [ ] `UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P5` — malformed height cheap-rejected
- [x] `UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P6` — a responder whose disputed window is not yet locally readable: the request fails with an error reply and neither side blacklists the other
- [x] `UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P7` — pinned-target success
- [x] `UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P8` — same-fork payload emits an empty pre-genesis outbound segment while preserving the latest-fork outbound proof
- [x] `UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P9` — a recovered dispute window identifies a successor whose genesis is not installed; proof serving uses the computed genesis before installation
- [ ] `UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P10` — a disputed window whose disputes the responder holds but whose reduce consumed an inbound block its local diamond applied and its inbound storage lacks: the request fails with an error reply and the requester is not blacklisted
- [x] `UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P11` — a disputed window the responder reads from chain events but whose reduced head it never received (a spectator cut off before that block): the request fails with an error reply and the responder stores no fraud proof
- [x] `UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P12` — the reduction turns final and its inputs are deleted during the window computation: the payload follows the final result
- [x] `UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P13` — a successor's snapshot post clears the window during the computation: the payload is built again from the fresh chain snapshot
- [x] `UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P14` — every commitment of the window is killed: the request fails after one window read
- [x] `UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P15` — the own proof is above the admission limits: still syncing, no payload; back within the limits the payload is served
- [x] `UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P16` — the request names a left fork whose window is cleared on chain: the verified successor is served
- [x] `UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P17` — the request names a disputed fork at a height above the successor tip: the proven successor is served without that height
- [x] `UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P18` — a request during the responder's own unmerged sync: the canonical view is served at once, the synced tip after the merge
- [x] `UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P19` — a participant on a disputed fork whose sync of the successor is not merged: the successor computed from the window is served and neither side blacklists the other
