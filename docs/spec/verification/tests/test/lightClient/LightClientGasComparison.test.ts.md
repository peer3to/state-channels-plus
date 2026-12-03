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

- `simulates an estimate at the proven block with its intrinsic gas, and returns the node's answer unchanged`: REQ-LC-18-STFFP5.T1.P1
- `raises a call with much calldata to the EIP-7623 floor`: REQ-LC-18-STFFP5.T1.P2
- `charges the access list in the intrinsic gas`: REQ-LC-18-STFFP5.T1.P3
- `records the revert of a call as the simulation's outcome beside the node's error`: REQ-LC-18-STFFP5.T1.P4
- `records an estimate that carries value as not simulated, and the node still answers it`: REQ-LC-18-STFFP5.T1.P5
- `records a creation estimate as not simulated`: REQ-LC-18-STFFP5.T1.P6
- `records an estimate as failed when a proof is refused during its simulation, and the node still answers it`: REQ-LC-18-STFFP5.T1.P8
- `runs no simulation and keeps no record with the reads not compared`: REQ-LC-18-STFFP5.T1.P7
