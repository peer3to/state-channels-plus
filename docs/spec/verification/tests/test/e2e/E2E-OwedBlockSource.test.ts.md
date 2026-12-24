# E2E-OwedBlockSource.test.ts

Test file: [test/e2e/E2E-OwedBlockSource.test.ts](../../../../../../test/e2e/E2E-OwedBlockSource.test.ts)
Exercises: [BlockQueueManager.ts](../../../../implementation/source/src/stateManager/ingest/BlockQueueManager.ts.md), [SpectateService.ts](../../../../implementation/source/src/rpc/network/services/spectate/SpectateService.ts.md)

## Overview

A requester that misses a block asks its sender or its queued source for the proof. The cases vary the source (outsider, participant, leaver, pending joiner) and the served proof. They read the recorded sync verdicts, rejections, strikes, blacklist, abort and status of the requester.

## Tests

- `a spectator asks an outsider for a block it sent that the spectator missed; its valid proof carries the block above the final point, still to be processed, and leaves the outsider no participant at it → the outsider is blacklisted with no strike and the spectator stays SYNCED`: INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P33
- `an outsider re-sends a SYNCED spectator a block the spectator holds → no sync: the outsider is neither asked nor blacklisted, no strike, and the spectator stays SYNCED`: INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P34
- `a spectator asks an outsider for an unknown block it authored at the spectator's tip height; its valid proof meets the height and holds another block there, and the block, still to be processed, leaves the outsider no participant at it → the outsider is blacklisted with no strike, the block is not taken and the spectator stays SYNCED`: INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P35
- `a spectator asks an outsider for a block it sent that the spectator missed; its valid proof ends below the block's height → rejected as below the request: the outsider is blacklisted with no strike and the spectator stays SYNCED`: INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P36
- `a spectator's queue timeout asks a participant for its block that the participant's later finality compacted away; its newer proof meets the height → the obsolete block is dropped, the participant gets no strike or blacklist and the spectator stays SYNCED`: REQ-SYNC-1-T2589H.T1.P18
- `a spectator's queue timeout asks a participant for its queued block; the participant's proof carries it as an intermediate block of a final run whose adjacent snapshots the requester does not hold → the proof covers it as final history: no blacklist, no strike, no abort, SYNCED`: INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P37
- `a spectator's queue timeout asks a leaver for its queued exit block; the leaver's proof carries it as final history and the requester does not hold the snapshot before it → the proof covers it as final history: no blacklist, no strike, no abort, SYNCED`: INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P38
- `a spectator's queue timeout asks a pending joiner for the block it sent from before its join; its valid proof carries the block above the final point, still to be processed, but the joiner is no participant at it → the joiner is blacklisted with no strike and the spectator aborts`: INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P39
- `a spectator asks an outsider for a block it sent that the spectator missed; its proof does not decode → rejected as undecodable: the outsider is blacklisted with no strike and the spectator stays SYNCED`: INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P40
- `a spectator's queue timeout asks a participant for its queued block; its proof does not verify → the participant is blacklisted with no strike and the spectator aborts`: REQ-BLOCK-PIPE-4-CF52J6.T1.P2
- `a participant asks an outsider for an unknown block it authored at the participant's tip height; its valid proof meets the height, and the block, still to be processed, leaves the outsider no participant at it → the outsider is blacklisted with no strike, the participant stays PARTICIPATING`: INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P41
- `a participant asks an outsider for an unknown block it authored; the outsider answers with more milestone snapshots than milestones → rejected: the outsider is blacklisted with no strike, the participant keeps running and stays PARTICIPATING`: INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P43
- `a participant asks an outsider for an unknown block it authored; the outsider answers with 524,289 bytes that are no sync payload → rejected for the size, before decoding: the outsider is blacklisted with no strike, the participant keeps running and stays PARTICIPATING`: INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P44, REQ-SYNC-7-C4NHG9.T1.P16
- `a participant asks an outsider for an unknown block it authored; the outsider's answer, within the size limit, names the same bytes so often that it describes 4 million messages → rejected as undecodable: the outsider is blacklisted with no strike, the participant keeps running and stays PARTICIPATING`: INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P45
- `a participant's queue timeout asks the other participant for its queued block; its proof does not verify → that participant is blacklisted with no strike, the requester stays PARTICIPATING`: INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P42
