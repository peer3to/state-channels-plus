# LightClientLocalEstimate.test.ts

Test file: [test/lightClient/LightClientLocalEstimate.test.ts](../../../../../../test/lightClient/LightClientLocalEstimate.test.ts)
Exercises: [LightClientRpcProvider.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/LightClientRpcProvider.ts.md)

## Overview

Every declaration starts a peer3 dev node of its own, with the light client endpoints, and builds the
SDK's chain access over a proxy to it. A probe transaction or a call of a number storage contract is sent
through `eth_estimateGas`, mostly with the reads not compared. The declaration with the revert has the node revert as well, then has the proxy answer the next request with an estimate, as a node whose pending block is past the light client's head does. The oracles are the answer, the gas used
that the gas test node recorded for the probe (`test/fixtures/lightClient/chainGasAnswers.ts`), the
error the node gives the same request directly, the number of `eth_estimateGas` requests the proxy saw, and
the provider's counts.

## Tests

- `answers an estimate with the simulation at the chain's prices, as the gas used the gas test node recorded, and asks the node nothing`: REQ-LC-20-D5P9W5.T1.P1
- `leaves an estimate that reverts locally to the node and counts it, answering with the error the node gives, or with the node's estimate when the node does not revert, as when the node's pending block is past the light client's head`: REQ-LC-20-D5P9W5.T1.P5, REQ-LC-20-D5P9W5.T1.P12
- `leaves an estimate of a call that reaches modexp to the node, whose price for it the light client does not know`: REQ-LC-20-D5P9W5.T1.P26
- `asks the node too with the reads compared, keeps its answer, and returns the simulation's`: REQ-LC-20-D5P9W5.T1.P11
- `returns the node's error for an estimate that reverts locally with the reads compared, and compares no read`: REQ-LC-20-D5P9W5.T1.P13
