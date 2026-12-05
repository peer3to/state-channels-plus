# LinkedInboundRun.test.ts

Test file: [test/unit/LinkedInboundRun.test.ts](../../../../../../test/unit/LinkedInboundRun.test.ts)
Exercises: [SpectateService.ts](../../../../implementation/source/src/rpc/network/services/spectate/SpectateService.ts.md)

## Overview

Pure cases on `getLinkedInboundRun`: factory-built message blocks linked from a random lower head,
cut at an upper head computed from an encoded block, started from another block, broken in the
middle, never reaching the upper head, or missing. The result is compared with the hand-picked
prefix, an empty run, or undefined.

## Tests

- `both inbound heads equal → an empty run, whatever was served`: UNIT-TEST-SPECTATE-SERVICE-3-DR93SK.P1
- `a run linked from the lower head that passes the upper head → only the blocks up to the upper head`: UNIT-TEST-SPECTATE-SERVICE-3-DR93SK.P2
- `a run whose first block names another block below it → unlinked at the lower end, undefined`: UNIT-TEST-SPECTATE-SERVICE-3-DR93SK.P3
- `a run linked from the lower head that never reaches the upper head → unlinked at the upper end, undefined`: UNIT-TEST-SPECTATE-SERVICE-3-DR93SK.P4
- `a run with a block that does not link to the one before it, below the upper head → undefined`: UNIT-TEST-SPECTATE-SERVICE-3-DR93SK.P5
- `no run served while the inbound heads differ → missing, undefined`: UNIT-TEST-SPECTATE-SERVICE-3-DR93SK.P6
