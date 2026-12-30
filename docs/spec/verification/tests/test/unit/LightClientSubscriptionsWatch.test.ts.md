# LightClientSubscriptionsWatch.test.ts

Test file: [test/unit/LightClientSubscriptionsWatch.test.ts](../../../../../../test/unit/LightClientSubscriptionsWatch.test.ts)
Exercises: [LightClientSubscriptions.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/lightClient/LightClientSubscriptions.ts.md)

## Overview

The suite runs the real `LightClientSubscriptions` over a scripted light client endpoint with one subscription held, and asks for a watch before its first message was taken, then of one key more than one call takes, then of as many as it takes. The oracles are the answer and the watch requests the endpoint received. It needs no node, so it runs in the normal CI tier.

## Tests

- `asks for a watch of as many keys as one call takes, and for none of one key more or before the subscription's first message`: REQ-LC-12-VPAAP0.T1.P8, UNIT-TEST-LC-12-2AFZ1Y.P1, UNIT-TEST-LC-12-2AFZ1Y.P2, UNIT-TEST-LC-12-2AFZ1Y.P3
