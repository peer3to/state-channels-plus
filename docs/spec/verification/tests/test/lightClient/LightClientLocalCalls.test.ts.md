# LightClientLocalCalls.test.ts

Test file: [test/lightClient/LightClientLocalCalls.test.ts](../../../../../../test/lightClient/LightClientLocalCalls.test.ts)
Exercises: [LightClientRpcProvider.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/LightClientRpcProvider.ts.md)

## Overview

Every declaration starts a peer3 dev node of its own, with the light client endpoints, and builds the
SDK's chain access over a proxy to it. A probe contract of the gas tests, or an account, is called through
`eth_call` with a gas limit, fee fields or value. The oracles are the answer or error the node gives the
same call directly, the number of `eth_call` requests the proxy saw, and the provider's counts.

## Tests

- `answers a call with a gas limit well above what it needs from proven state, as the node does`: REQ-LC-21-6C48MG.T1.P1
- `answers a call whose proof size's gas is above its gas limit with the node's out of gas error`: REQ-LC-21-6C48MG.T1.P2
- `leaves to the node a call that needs gas within 5% of its gas limit, and counts it`: REQ-LC-21-6C48MG.T1.P3
- `leaves to the node a call with a gas limit that reaches modexp, and counts it`: REQ-LC-21-6C48MG.T1.P4
- `answers a call with fee fields at zero locally, and sends the node one with a fee above zero`: REQ-LC-21-6C48MG.T1.P5
- `answers a call that carries value to an account the chain holds from proven state, as the node does`: REQ-LC-21-6C48MG.T1.P6
- `leaves to the node a call that carries value to an account that may not exist, and counts it`: REQ-LC-21-6C48MG.T1.P7
- `answers a call from an account without the value with the node's out of fund error`: REQ-LC-21-6C48MG.T1.P8
