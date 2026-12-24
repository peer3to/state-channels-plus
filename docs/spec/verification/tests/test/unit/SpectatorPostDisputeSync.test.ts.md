# SpectatorPostDisputeSync.test.ts

Test file: [test/unit/SpectatorPostDisputeSync.test.ts](../../../../../../test/unit/SpectatorPostDisputeSync.test.ts)
Exercises: [InitialSync.ts](../../../../implementation/source/src/rpc/network/services/spectate/InitialSync.ts.md)

## Overview

A spectator connects while the channel's fork is reduced. Each participant's answer is staged: it serves, answers still syncing, serves the replaced fork, or disconnects. The cases read the order and time of the requests, the abort, the status and the blacklist. The last case uses a pending participant and an unreduced window.

## Tests

- `every participant answers still syncing in the first pass, then can serve → each is asked once, the first replier once more at least one agreement time after its reply, and the spectator syncs: no abort, no blacklist`: REQ-SYNC-10-J8A5X2.T1.P10, UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P7
- `every participant keeps answering still syncing → the first replier's second still-syncing answer aborts the spectator; nobody is blacklisted`: REQ-SYNC-10-J8A5X2.T1.P11, UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P8
- `the first replier is still syncing at its final ask but disconnected → the spectator aborts at once, no other participant is asked instead`: REQ-SYNC-10-J8A5X2.T1.P12, UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P9
- `the first participant answers still syncing and the next one serves → the next one is asked at once, not after an agreement time, and the spectator syncs; the first is not asked again`: UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P6
- `both connected participants answered still syncing, then a third one connects before the final ask → it is asked at once and the spectator syncs from it`: UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P10
- `the second participant of the first pass disconnects while its answer is awaited → the spectator aborts at once: the third participant is never asked and nobody is blacklisted`: UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P11
- `within the grace period the first participant serves the old fork with a chain block ahead of the spectator's head → ignored: the next one is asked at once and the spectator syncs from it; no abort, no blacklist, no strike`: UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P12
- `every participant serves the old fork within the grace period and the latest one after it → each is asked once, one of them again when the grace period ends, and the spectator syncs: no abort, no blacklist`: REQ-SYNC-10-J8A5X2.T1.P15, UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P13
- `the first participant serves the old fork within the grace period and the others answer still syncing → the pass asks it once more at once, then again when the grace period ends, before the final ask, and the spectator syncs from it: no abort, no blacklist`: UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P14
- `the first participant that served the old fork is disconnected when its grace period ends → it is skipped with no abort, another one is asked again and the spectator syncs from it`: UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P15
- `every participant answers still syncing and the sync deadline passes before the first replier's final ask → the spectator aborts once, asks nobody again and blacklists nobody`: UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P27
- `the first replier's final ask starts before the sync deadline and is answered after it → its result counts: the spectator syncs, no abort, no blacklist`: UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P28
- `every participant serves the old fork and the grace period ends after the initial sync's deadline → the spectator aborts once at the deadline, each participant asked once and nobody blacklisted`: UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P16
- `the participants serve the old fork within the grace period and again after it → the first one asked again is blacklisted and the spectator aborts at once without asking another`: REQ-SYNC-10-J8A5X2.T1.P16, UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P17
- `the first answer after the grace period serves the old fork → its sender is blacklisted and the spectator aborts at once without asking another`: REQ-SYNC-10-J8A5X2.T1.P4, UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P18
- `the successor's posted snapshot cleared the old fork's window, and a newer one is posted during the grace period → the grace period of the first answer stays: an old-fork answer after it is blacklisted and the spectator aborts`: UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P19
- `the reduced fork has an active dispute of its own → the spectator aborts at once on its first answer, which gets no verdict`: UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P20
- `a locally pending participant whose sync meets a window the chain has not reduced yet → the sync abstains once, without waiting or asking again; it stays pending and the responder is not blacklisted`: UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P21
