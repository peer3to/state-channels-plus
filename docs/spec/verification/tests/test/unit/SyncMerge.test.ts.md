# SyncMerge.test.ts

Test file: [test/unit/SyncMerge.test.ts](../../../../../../test/unit/SyncMerge.test.ts)
Exercises: [SpectateService.ts](../../../../implementation/source/src/rpc/network/services/spectate/SpectateService.ts.md), [SyncDryRun.ts](../../../../implementation/source/src/rpc/network/services/spectate/SyncDryRun.ts.md)

## Overview

A verified sync is held before its merge while the canonical view changes. The cases check what the merge takes, the role's consequence of a conflict, signing and relaying, the order of contract events, and that a refused proof leaves nothing behind.

## Tests

- `a live block of the same author at a synced height, accepted while the verified sync waits for its merge → the accepted block stays, the author's double signing aborts the spectator, no verdict on the responder`: REQ-SYNC-11-79QHQY.T1.P1, REQ-SYNC-11-79QHQY.T1.P6, UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P26
- `a participant accepts a live block of the same author at a synced height while its verified sync waits for its merge → the accepted block stays, the conflicting-histories proof is stored and disputed with, no verdict on the responder`: REQ-SYNC-11-79QHQY.T1.P2, REQ-SYNC-11-79QHQY.T1.P5, UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P27
- `a retained block at a synced height that shares no signer with the synced history → the sync takes nothing and abstains, the retained block stays, the spectator keeps spectating`: UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P17
- `a spectator holds another unfinalized block 1 and the served proof starts at final block 2 → the sync installs block 2 and drops the held block: no conflict, no abort, nobody blacklisted`: REQ-SYNC-11-79QHQY.T1.P7, UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P28
- `a participant's next block → the sync abstains and takes, signs and relays nothing; its author's timeout is forced at once, the responder is not blacklisted`: UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P15
- `a pending joiner's sync reaches it above a valid tail block → the sync abstains and keeps nothing, the joiner stays pending and signs nothing, the responder is not blacklisted`: UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P16
- `its event arrives after the merge → the sync verified against the earlier snapshot succeeds and the proof starts at the new anchor; the late event changes nothing`: UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P29
- `its event arrives before the merge and is ahead of the spectator's canonical tip → the spectator aborts, the sync merges nothing and gives no verdict`: REQ-SP-15-MZCRY7.T1.P3, UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P30
- `its event arrives before the merge and the spectator holds that block → the merge takes the tail and keeps the newer start`: UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P31
- `a pending joiner's join and its own exit within one sync → the join seats it and ends, the exit is committed, and once final the leave ends once on chain, with no dispute`: REQ-LIF-18-RXK98D.T1.P2, UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P32
- `an invalid tail block past the bound → the whole proof is rejected: neither its final point nor the valid blocks within the bound are kept`: UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P9
- `two synced blocks → nothing before the merge, then each block's events once in block order, then one turn notice; a later live copy of the tip publishes nothing`: REQ-SDK-ARCH-3-WHTDWX.T1.P8, UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P33
- `a rejected proof whose first tail block passed the dry run → no event is published`: REQ-SDK-ARCH-3-WHTDWX.T1.P10
- `the sync is rejected for a later block → nothing of the proof is taken, and the canonical pipeline applies the posted block once, also when its event arrives later`: UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P18
- `a participant syncs two blocks posted on chain, the next writer after the second only → it signs the first, not the second, and relays both`: UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P34
- `a participant syncs the same two blocks without a chain post → it signs and relays both`: UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P35
