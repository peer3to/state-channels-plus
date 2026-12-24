# SyncExitTiming.test.ts

Test file: [test/unit/SyncExitTiming.test.ts](../../../../../../test/unit/SyncExitTiming.test.ts)
Exercises: [SyncPayloadVerifier.ts](../../../../implementation/source/src/rpc/network/services/spectate/SyncPayloadVerifier.ts.md), [SyncDryRun.ts](../../../../implementation/source/src/rpc/network/services/spectate/SyncDryRun.ts.md)

## Overview

A paid exit or the channel's close lands before the verification or between two chain reads of it. The cases check the verdict, the start of the accepted proof and the penalties. The balance cases serve a state above the deposits.

## Tests

- `an exit paid before verification aborts spectator sync before the balance read`: REQ-SYNC-9-NGJ447.T1.P5
- `an exit paid between the anchor and balance reads must not punish the responder`: REQ-SYNC-2-TNT4F4.T1.P5
- `an exit paid before verification, the proof covering the new anchor → accepted from there`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P149
- `an exit paid between the anchor and balance reads, the proof covering the new anchor → accepted from there`: INV-SYNC-2-AT3RXE.T1.P7, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P150
- `an exit paid before verification by a block that also takes in a deposit, the proof covering the new anchor → accepted from there`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P151
- `an exit paid before verification, the proof final above the new anchor → accepted from below the anchor`: UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P13
- `a second exit paid during the balance read at the anchor of a replay from below it → no verdict: not accepted, no abort, the responder not blacklisted`: UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P14
- `the channel closed before verification → the spectator aborts, the responder neither rejected nor blacklisted`: REQ-SYNC-9-NGJ447.T1.P8, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P152
- `the channel closes during the balance read → the spectator aborts, the responder neither rejected nor blacklisted`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P153
- `the channel closes after a synced spectator's proof at its own tip passed every check and before its merge → nothing is merged, no verdict on the responder; the spectator ends with the closed channel, not aborted`: UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P25
- `a state above the deposits, the anchor unmoved → rejected, the responder blacklisted`: INV-SYNC-3-A7A2ED.T1.P21, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P154
- `a state above the deposits, the anchor moved during the balance read to a block the proof covers → rejected, the responder blacklisted`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P155
- `a state above the deposits served below the anchor → the balance is judged at the anchor: rejected, the responder blacklisted`: REQ-SYNC-2-TNT4F4.T1.P4, UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P12
