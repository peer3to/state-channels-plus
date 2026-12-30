# LightClientSubscriptionsContract.test.ts

Test file: [test/unit/LightClientSubscriptionsContract.test.ts](../../../../../../test/unit/LightClientSubscriptionsContract.test.ts)
Exercises: [LightClientSubscriptions.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/lightClient/LightClientSubscriptions.ts.md)

## Overview

The suite runs the real `LightClientSubscriptions` over a scripted light client endpoint, follows a contract for itself with and without whole contracts and keys, then others, and a topic beside it. The oracles are the address, topics, whole contracts and keys of each subscribe the endpoint received, the watches it was asked for, the warnings, and the subscriptions it was asked to end. It needs no node, so it runs in the normal CI tier.

## Tests

- `asks for the whole storage of the contracts named with it, and asks again when they change`: REQ-LC-24-FWD539.T1.P1
- `ends the subscription of the contract followed before it, and keeps that contract when a topic of it is followed`: REQ-LC-24-FWD539.T1.P2, REQ-LC-12-VPAAP0.T1.P22
- `opens its subscription with the keys the contract is followed with, and watches those past one call's keys after the first message`: REQ-LC-12-VPAAP0.T1.P12
- `warns when the node does not watch the keys past one call's keys, and has the next read of one watch it again`: REQ-LC-12-VPAAP0.T1.P13
- `asks again when the contract is followed with other keys`: REQ-LC-12-VPAAP0.T1.P25
