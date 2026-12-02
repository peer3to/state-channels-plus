# LightClientSubscriptionsHandOver.test.ts

Test file: [test/unit/LightClientSubscriptionsHandOver.test.ts](../../../../../../test/unit/LightClientSubscriptionsHandOver.test.ts)
Exercises: [LightClientSubscriptions.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/lightClient/LightClientSubscriptions.ts.md)

## Overview

The suite runs the real `LightClientSubscriptions` over a scripted light client endpoint and a listener that holds the answer to each push until the test gives it. Two pushes arrive back to back; the oracles are which messages the listener was handed and when, and, when the first is answered as refused, the second subscribe the endpoint receives. It needs no node, so it runs in the normal CI tier.

## Tests

- `hands the next push over only after the listener answered the one before it`: REQ-LC-14-A1TXP1.T1.P3
- `opens the subscription again when the answer to a push refuses it, and hands over nothing it pushed after`: REQ-LC-14-A1TXP1.T1.P4
