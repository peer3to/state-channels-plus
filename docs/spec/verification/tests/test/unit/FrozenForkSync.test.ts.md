# FrozenForkSync.test.ts

Test file: [test/unit/FrozenForkSync.test.ts](../../../../../../test/unit/FrozenForkSync.test.ts)
Exercises: [SpectateService.ts](../../../../implementation/source/src/rpc/network/services/spectate/SpectateService.ts.md), [SyncPayloadVerifier.ts](../../../../implementation/source/src/rpc/network/services/spectate/SyncPayloadVerifier.ts.md)

## Overview

A participant whose fork is frozen by its own dispute, or a spectator that meets an active dispute, receives a valid proof. The cases check the frozen proof, the recorded verdict and which check decides first.

## Tests

- `a valid higher proof for a frozen fork is discarded: the proof and its blocks stay unchanged, the requested height above it gives no sync and no verdict on the responder`: UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P13
- `a valid proof above a frozen fork's head that ends below the requested height is rejected: the responder is blacklisted for 'proved height is below request', the frozen proof stays unchanged`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P158
- `a valid proof of a fork the chain disputes, served to a spectator that does not know the dispute for an explicit target above the height it proves → the spectator aborts on the active dispute before any other check, no verdict on the responder`: REQ-SYNC-9-NGJ447.T1.P1, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P156
- `a valid proof whose verified history conflicts with the requester's retained block, served for an explicit target above the height it proves → rejected for 'proved height is below request' before the conflict check, the responder blacklisted, the spectator aborts`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P157
- `a sync of a frozen fork still adopts the newer chain anchor: the frozen proof starts at the anchor and stays frozen, the requester's own dispute stays`: UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P14
