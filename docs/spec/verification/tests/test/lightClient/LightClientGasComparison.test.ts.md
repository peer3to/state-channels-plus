# LightClientGasComparison.test.ts

Test file: [test/lightClient/LightClientGasComparison.test.ts](../../../../../../test/lightClient/LightClientGasComparison.test.ts)
Exercises: [LightClientRpcProvider.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/LightClientRpcProvider.ts.md)

## Overview

Every declaration starts a peer3 dev node of its own, with the light client endpoints, and builds the
SDK's chain access over a proxy to it, with `LIGHT_CLIENT_COMPARE_READS` set except in the last one. A
`SimpleNumberStorage` contract is called through `eth_estimateGas` as the runtime sends it. The oracles are
the answer the provider returns against the node's own answer to the same request, the provider's gas
comparison counts, and the kept records: the node's answer, the number of the proven block, and the
simulation's intrinsic gas, gas used and floor. A call with 20,068 bytes of calldata makes the floor the
larger term, and the failed simulation has the proxy answer the block's first proof with an empty one.

## Tests

- `keeps the node's answer next to the simulation at the proven block, with its intrinsic gas, and answers with the simulation`: REQ-LC-18-STFFP5.T1.P1
- `raises a call with much calldata to the EIP-7623 floor`: REQ-LC-18-STFFP5.T1.P2
- `charges the access list in the intrinsic gas`: REQ-LC-18-STFFP5.T1.P3
- `records the revert of a call as the simulation's outcome beside the node's error`: REQ-LC-18-STFFP5.T1.P4
- `simulates an estimate that carries value with it, and flags the record`: REQ-LC-18-STFFP5.T1.P5
- `records an estimate whose sender's proven balance is short of the value as its own outcome, not as a failure`: REQ-LC-18-STFFP5.T1.P9
- `simulates an estimate asked at the pending block at the proven block`: REQ-LC-18-STFFP5.T1.P10
- `records a creation estimate as not simulated`: REQ-LC-18-STFFP5.T1.P6
- `records an estimate as failed when a proof is refused during its simulation, and the node still answers it`: REQ-LC-18-STFFP5.T1.P8
- `keeps no record and asks the node nothing with the reads not compared`: REQ-LC-18-STFFP5.T1.P7
