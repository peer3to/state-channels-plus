# LightClientLocalCalls.test.ts

Test file: [test/lightClient/LightClientLocalCalls.test.ts](../../../../../../test/lightClient/LightClientLocalCalls.test.ts)
Exercises: [LightClientRpcProvider.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/LightClientRpcProvider.ts.md)

## Overview

Every declaration starts a peer3 dev node of its own, with the light client endpoints, and builds the
SDK's chain access over a proxy to it. One declaration calls accounts through
`eth_call` with a value, three times in turn. The oracles are the answer or error the node gives the
same call directly, the number of `eth_call` requests the proxy saw, and the provider's counts.

## Tests

- `answers a call that carries value to an account the chain holds from proven state, as the node does, and with the node's out of fund error from an account without the value, and leaves to the node a call that carries value to an account that may not exist, and counts it`: REQ-LC-21-6C48MG.T1.P6, REQ-LC-21-6C48MG.T1.P7, REQ-LC-21-6C48MG.T1.P8
