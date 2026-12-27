# StateApplicationServiceAnchorAdoption.test.ts

Test file: [test/unit/StateApplicationServiceAnchorAdoption.test.ts](../../../../../../test/unit/StateApplicationServiceAnchorAdoption.test.ts)
Exercises: [StateApplicationService.ts](../../../../implementation/source/src/stateManager/snapshotUpdate/StateApplicationService.ts.md)

## Overview

Each case gives a node a chain snapshot of its fork that is ahead of its proof or conflicts with it (staging in
`test/fixtures/AnchorAdoptionStaging.ts`), for a participant, a pending participant, a spectator, a leaver and a former
participant. The leaver cases differ in how the exit block came to exist: a leave call, the application alone, or a
forced exit. The oracles are the fatal error or the abort, the status, the retained proof and the end of the leave.

## Tests

- `a participant that cannot follow a conflicting on-chain anchor fails fatally and keeps its proof`: UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P21
- `a participant behind a live on-chain anchor fails fatally and keeps its proof`: REQ-SP-15-MZCRY7.T1.P4, UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P22
- `a pending participant whose JOIN the chain holds fails fatally on a conflicting anchor`: UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P23
- `a spectator aborts on an anchor that conflicts with its retained history`: UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P24
- `a spectator aborts on an anchor ahead of the history its sync supplied`: UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P25
- `a leaver holding its exit block adopts an anchor ahead of its tip that drops it with no fatal failure, keeps its proof, and its leave completes`: REQ-SP-15-MZCRY7.T1.P6, REQ-LIF-10-QR8NQ9.T1.P47, UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P26
- `a former participant whose leave completed on an anchor ahead of its tip gets the event of that same snapshot → it is an ordinary spectator behind the chain: it aborts, not fatal`: REQ-LIF-10-QR8NQ9.T1.P51, UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P27
- `a leaver whose application wrote its exit on its own turn without leaveChannel() adopts an anchor ahead of its tip that drops it with no fatal failure, and its leave completes`: UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P28
- `a leaver whose exit followed the tail-limit force exit adopts an anchor ahead of its tip that drops it with no fatal failure, and its leave completes`: UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P29
- `a participant whose requested leave has no exit block yet fails fatally on an anchor ahead of its tip that drops it`: UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P30
- `a leaver holding its exit block fails fatally on a conflicting anchor that drops it`: UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P31
