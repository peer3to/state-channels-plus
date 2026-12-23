# ChainAheadInvariants.test.ts

Test file: [test/unit/ChainAheadInvariants.test.ts](../../../../../../test/unit/ChainAheadInvariants.test.ts)
Exercises: [EventHandler.ts](../../../../implementation/source/src/eventHandlers/EventHandler.ts.md), [MembershipService.ts](../../../../implementation/source/src/stateManager/membership/MembershipService.ts.md), [SpectateService.ts](../../../../implementation/source/src/rpc/network/services/spectate/SpectateService.ts.md)

## Overview

Each case puts the chain ahead of the node or against it (staging in `test/fixtures/ChainAheadStaging.ts`). The groups
are a chain snapshot that seats a synced spectator, a sync below the requester's anchor, a snapshot
event of an unknown fork, of a fork the node left or of a closing snapshot, a membership refresh behind the chain's snapshot, and an opening event
handled after newer state. A participant or pending participant must fail fatally with its view unchanged, and a
spectator must abort or, for an old opening event, ignore it. A closing snapshot ends a participant's membership, and the delayed event of a
left fork is ignored. The oracles are the detached fatal error, the status, the
fork and next height, the abort record and the other peer's blacklist state.

## Tests

- `a SYNCED spectator's sync finds itself seated by the chain's snapshot → fatal, nothing installed, no abort, no verdict on the responder`: REQ-SYNC-12-VYJAZG.T1.P5
- `a participant → fatal, its view unchanged, no verdict on the responder`: REQ-SYNC-9-NGJ447.T1.P6
- `a pending participant → fatal, its view unchanged, no verdict on the responder`: none
- `a participant gets a snapshot of an unknown fork that lists it → fatal, its fork and view unchanged`: REQ-LIF-17-9A230C.T1.P6, UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P38
- `a pending participant whose JOIN the chain holds gets a snapshot of an unknown fork → fatal, its fork unchanged`: UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P39
- `a spectator gets a snapshot of an unknown fork → it aborts, not fatal`: UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P40
- `a spectator gets a closing snapshot it does not hold → it aborts, not fatal`: REQ-LIF-17-9A230C.T1.P8, UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P41
- `a participant gets the event of a closing snapshot it does not hold → its membership ends once, not fatal, not aborted`: REQ-LIF-17-9A230C.T1.P9
- `a participant syncs after the channel closed on chain and before it handles the closing snapshot's event → abstained, its view unchanged, no verdict on the responder`: REQ-SYNC-9-NGJ447.T1.P9
- `a participant that reduced its fork gets the delayed event of that fork's anchor while the chain still holds it → ignored: it stays on the successor`: REQ-LIF-17-9A230C.T1.P4
- `a participant gets a new snapshot of a fork it left and the chain does not dispute → fatal, it stays on the successor`: REQ-LIF-17-9A230C.T1.P5
- `a spectator gets a new snapshot of a fork it left and the chain does not dispute → it aborts, not fatal`: REQ-LIF-17-9A230C.T1.P10
- `a spectator's membership refresh for an absent sender finds the chain's snapshot ahead → it aborts at once: no sync request, the block neither queued nor applied`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P101
- `a participant's membership refresh for an absent sender finds the chain's snapshot ahead → fatal: the block is neither queued nor applied`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P102
- `an initial participant handles a newer snapshot's event before the opening → the opening is fatal and never installed`: REQ-CHAINOBS-9-VMTKPA.T1.P2, UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P42
- `a repeated opening event reaches an initial participant whose final point is above genesis → fatal, its view unchanged`: UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P43
- `a repeated opening event reaches an initial participant still at genesis → fatal, its view unchanged`: UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P44
- `the opening event reaches a synced spectator whose final point is above genesis → ignored, its view unchanged`: REQ-CHAINOBS-9-VMTKPA.T1.P3, UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P45
