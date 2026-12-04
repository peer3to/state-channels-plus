# LightClientLocalEstimate.test.ts

Test file: [test/lightClient/LightClientLocalEstimate.test.ts](../../../../../../test/lightClient/LightClientLocalEstimate.test.ts)
Exercises: [LightClientRpcProvider.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/LightClientRpcProvider.ts.md)

## Overview

Every declaration starts a peer3 dev node of its own, with the light client endpoints, and builds the
SDK's chain access over a proxy to it. A probe transaction or a call of a number storage contract is sent
through `eth_estimateGas`, mostly with the reads not compared. The oracles are the answer, the gas used
that the gas test node recorded for the probe (`test/fixtures/lightClient/chainGasAnswers.ts`), the
error the node gives the same request directly, the number of `eth_estimateGas` requests the proxy saw, and
the provider's counts.

## Tests

- `answers an estimate with the simulation at the chain's prices, as the gas used the gas test node recorded, and asks the node nothing`: REQ-LC-20-D5P9W5.T1.P1
- `answers a call to a contract with much code with an estimate that, with the headroom, covers the gas used the gas test node recorded, and is not below 0.95 of it`: REQ-LC-20-D5P9W5.T1.P2
- `answers a CALL with an estimate that, with the headroom, covers the gas used the gas test node recorded, and is not below 0.95 of it`: REQ-LC-20-D5P9W5.T1.P3
- `answers a call with much calldata with the EIP-7623 floor`: REQ-LC-20-D5P9W5.T1.P4
- `leaves an estimate that reverts locally to the node, answers with the error the node gives, and counts it`: REQ-LC-20-D5P9W5.T1.P5
- `leaves a creation to the node and counts it`: REQ-LC-20-D5P9W5.T1.P6
- `leaves a call that reaches modexp to the node, whose minimum price the local hardfork lacks, and counts it`: REQ-LC-20-D5P9W5.T1.P7
- `leaves a value transfer from an account without that balance to the node, which answers it`: REQ-LC-20-D5P9W5.T1.P8
- `leaves an estimate to the node and counts it when the node serves no light client endpoints`: REQ-LC-20-D5P9W5.T1.P9
- `leaves an estimate to the node, logs an error and counts the failure when a proof is refused`: REQ-LC-20-D5P9W5.T1.P10
- `asks the node too with the reads compared, keeps its answer, and returns the simulation's`: REQ-LC-20-D5P9W5.T1.P11
- `answers an estimate that reverts locally with the node's estimate when the node does not revert, as when the node's pending block is past the light client's head`: REQ-LC-20-D5P9W5.T1.P12
- `returns the node's error for an estimate that reverts locally with the reads compared, and compares no read`: REQ-LC-20-D5P9W5.T1.P13
