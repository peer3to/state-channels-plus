# LightClientPlainReads.test.ts

Test file: [test/unit/LightClientPlainReads.test.ts](../../../../../../test/unit/LightClientPlainReads.test.ts)
Exercises: [LightClient.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/lightClient/LightClient.ts.md)

## Overview

The suite builds the real `LightClient` over a reader with no node whose proof requests the test holds and settles, and the recorded pushes of a followed channel. One case starts a call that runs a counting loop and, a few hundred microtask turns later, a plain read; the oracle is the order they settle in. The other holds a call's proof request while a push moves the pushed block on and a plain read moves with it; the oracle is the call's answer at its own block and the requests the reader saw, none of them asked twice. It needs no node, so it runs in the normal CI tier.

## Tests

- `answers a plain read while a call runs in the EVM`: REQ-LC-16-SH35JZ.T1.P1
- `keeps the EVM state at the block of a call waiting for a proof while a plain read moves to a newer block`: REQ-LC-16-SH35JZ.T1.P2
