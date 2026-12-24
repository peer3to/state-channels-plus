# LightClientSubscriptionsPause.test.ts

Test file: [test/unit/LightClientSubscriptionsPause.test.ts](../../../../../../test/unit/LightClientSubscriptionsPause.test.ts)
Exercises: [LightClientSubscriptions.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/lightClient/LightClientSubscriptions.ts.md)

## Overview

The suite runs the real `LightClientSubscriptions` over a scripted light client endpoint and a listener that holds the answer to each push. It pauses the subscriptions with one held, with one just refused, with a subscribe still unanswered, before another contract is followed, over two endpoints, or before the connection is dropped and opened again. The oracles are the subscribes, unsubscribes and watches the endpoint received and the messages the listener was handed. It needs no node, so it runs in the normal CI tier.

## Tests

- `ends each held subscription once and hands over nothing pushed after, then opens it again without a wait`: UNIT-TEST-LC-15-1FWXBT.P1
- `opens nothing for a push refused before the pause`: UNIT-TEST-LC-15-1FWXBT.P2
- `subscribes a contract followed during the pause only once it ends`: UNIT-TEST-LC-15-1FWXBT.P3
- `ends a subscription whose subscribe is answered during the pause, and hands over nothing of it`: UNIT-TEST-LC-15-1FWXBT.P4
- `opens a subscription again when its subscribe is answered only after the pause has ended`: UNIT-TEST-LC-15-1FWXBT.P5
- `has the node watch the keys watched before the pause again on the subscription opened after it`: UNIT-TEST-LC-15-1FWXBT.P6
- `ends the subscription on each of two endpoints, and opens one on each again after it`: UNIT-TEST-LC-15-1FWXBT.P7
- `subscribes on a connection that reopened during the pause only once it ends`: UNIT-TEST-LC-15-1FWXBT.P8
