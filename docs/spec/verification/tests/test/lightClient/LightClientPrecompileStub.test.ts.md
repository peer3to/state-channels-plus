# LightClientPrecompileStub.test.ts

Test file: [test/lightClient/LightClientPrecompileStub.test.ts](../../../../../../test/lightClient/LightClientPrecompileStub.test.ts)
Exercises: [LightClientState.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/lightClient/LightClientState.ts.md)

## Overview

The suite runs the SDK's chain access over a peer3 node of its own that stores the chain's revert stub at `0x…0800` and `0x…0101`; each case first reads the stub back from the node. The first leaves a call to each address to the node, and the oracles are the node's own answer for the same call and the counts, one left to the nodes after the first call and two after the second, none answered locally or failed. The second registers a precompile at `0x…0101` that answers the verifier calls recorded from Hardhat, which the node repository keeps, with the reads compared: each recorded call, a failing one included, ends as it does on the node, and every read is counted as matched with none left to the nodes. It runs only with `--lc-tests`, on a node binary that stores the stub at both addresses.

## Tests

- `leaves a call to 0x…0800 to the node because the node stores the stub there, and a call to 0x…0101 when nothing is registered there, with the node's answer`: REQ-LC-17-A7Y32V.T1.P13, REQ-LC-17-A7Y32V.T1.P14
- `runs a call to 0x…0101 locally when a precompile is registered there, and every recorded verifier call equals the node's answer with the reads compared`: REQ-LC-17-A7Y32V.T1.P15
