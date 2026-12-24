# SyncDisputeMutex.test.ts

Test file: [test/unit/SyncDisputeMutex.test.ts](../../../../../../test/unit/SyncDisputeMutex.test.ts)
Exercises: [SyncDryRun.ts](../../../../implementation/source/src/rpc/network/services/spectate/SyncDryRun.ts.md), [SpectateService.ts](../../../../implementation/source/src/rpc/network/services/spectate/SpectateService.ts.md)

## Overview

A sync's dry run is held between two blocks while live work or a dispute runs. The cases read the canonical view during the hold and the result of the sync after it.

## Tests

- `a live block, an external read and an application transaction's stamp run between two blocks of a sync's dry run on the canonical view, which holds none of the replayed blocks; the sync then merges to the tip`: REQ-SYNC-5-YRPESM.T1.P4, UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P16
- `a dispute that lands during a spectator's sync and that only the dry run's next block finds → the spectator aborts, nothing of the proof reaches its view, and the responder gets no verdict`: REQ-SYNC-9-NGJ447.T1.P3, UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P10
- `a dispute event during a spectator's sync aborts the spectator between two blocks of the dry run, which starts no later block; nothing of the proof reaches its view and the responder gets no verdict`: UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P11
- `a participant disputes while its sync's dry run is in flight → the dispute does not wait for the sync and is built from the canonical view without the replayed block; the sync then takes nothing into the frozen proof and gives the responder no verdict`: REQ-SYNC-6-0SX5EG.T1.P3, UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P15
