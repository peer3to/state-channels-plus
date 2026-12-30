# LightClientRpcProviderEstimate.test.ts

Test file: [test/unit/LightClientRpcProviderEstimate.test.ts](../../../../../../test/unit/LightClientRpcProviderEstimate.test.ts)
Exercises: [LightClientRpcProvider.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/LightClientRpcProvider.ts.md)

## Overview

The suite builds the SDK's `LightClientRpcProvider` over one real `RpcNodeProvider` whose node is the test-owned scripted JSON-RPC endpoint, which here also pushes the block and serves the read proof that `peer3CallProof` recorded and lists the light client endpoints. An `eth_estimateGas` to the recorded identity precompile is simulated from that proof; a value transfer from the zero address, a creation, and an endpoint without the light client methods are each sent on, and a proof that decides nothing fails the estimate. The oracles are the answer, the counters, the requests the scripted node saw and the failures reported fatal. No peer3 node runs, so it runs in the normal CI tier. A call that reverts locally and a call that reaches modexp need accounts the recorded proof lacks, so the provider's routing of those two is covered at the light client only.

## Tests

- `answers an estimate with the chain's gas of the simulation, asks the node no estimate, and counts it as answered from a proof`: REQ-LC-20-D5P9W5.T1.P19
- `sends the node an estimate from an account without the value, answers with its answer, and counts it as left to the node`: REQ-LC-20-D5P9W5.T1.P20
- `sends the node an estimate that names a gas cap, below the gas the call needs and above it, answers with its answer, and counts each as left to the node`: REQ-LC-20-D5P9W5.T1.P24
- `sends the node a creation, answers with its answer, and counts it as left to the node`: REQ-LC-20-D5P9W5.T1.P21
- `fails the estimate and ends the runtime once when the node's proof decides nothing, and asks the node no estimate`: REQ-LC-3-W7RRHM.T1.P9
- `sends the node an estimate and counts it unsupported when the node lists no light client endpoints`: REQ-LC-20-D5P9W5.T1.P23
- `logs with the counts how many estimates and calls it left to the node for each reason`: REQ-LC-23-SBA62Q.T1.P12
- `counts an estimate that runs out of gas as one that did not run to its end`: REQ-LC-23-SBA62Q.T1.P13
