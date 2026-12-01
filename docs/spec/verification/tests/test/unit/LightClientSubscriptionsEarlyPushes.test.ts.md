# LightClientSubscriptionsEarlyPushes.test.ts

Test file: [test/unit/LightClientSubscriptionsEarlyPushes.test.ts](../../../../../../test/unit/LightClientSubscriptionsEarlyPushes.test.ts)
Exercises: [LightClientSubscriptions.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/lightClient/LightClientSubscriptions.ts.md)

## Overview

The suite builds the real `LightClientSubscriptions` over a real `RpcNodeProvider` connected to a test-owned
WebSocket endpoint (`ScriptedLightClientNode`). The endpoint holds each subscribe and pushes notifications
as the test says. The oracle is what the subscription of the followed contract is handed: the notifications that
arrived before the subscribe's answer and were kept for the id it names, bounded to four unknown ids and 64
notifications per id. A live push after the answer shows when the answer was handled. The suite needs no
live node, so it runs in the normal CI tier.

## Tests

- `keeps no notification that arrives while no subscribe waits for its id`: UNIT-TEST-LC-14-7D91NA.P1
- `replays the notifications that arrive before the subscribe's answer, in order`: UNIT-TEST-LC-14-7D91NA.P2
- `refuses the notifications of the fifth unknown id that arrives before the subscribe's answer`: UNIT-TEST-LC-14-7D91NA.P3
- `replays the first 64 of 65 notifications that arrive for one id before the subscribe's answer`: UNIT-TEST-LC-14-7D91NA.P4
- `replays nothing of a refused subscribe when it is made again`: UNIT-TEST-LC-14-7D91NA.P5
- `replays nothing of an id the earlier subscribe's answer did not name`: UNIT-TEST-LC-14-7D91NA.P6
