# LightClientPrecompileStub.test.ts

Test file: [test/lightClient/LightClientPrecompileStub.test.ts](../../../../../../test/lightClient/LightClientPrecompileStub.test.ts)
Exercises: [LightClientState.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/lightClient/LightClientState.ts.md)

## Overview

The suite runs the SDK's chain access over a peer3 node of its own that stores the chain's revert stub at `0x…0800` and `0x…0101`; each case first reads the stub back from the node. The first two leave a call to the node, and the oracles are the node's own answer for the same call and the counts, one left to the nodes and none answered locally or failed. The third registers a precompile at `0x…0101` that answers the verifier calls recorded from Hardhat, which the node repository keeps, with the reads compared: each recorded call, a failing one included, ends as it does on the node, and every read is counted as matched with none left to the nodes. It runs only with `--lc-tests`, on a node binary that stores the stub at both addresses.

A second group registers precompiles of the page's kind that start at the first call: one that starts a child root, counted as a worker of the test's thread before and after the first call that runs it and after the provider ends, and one whose start fails until the test lets it, which the node answers while the failed count rises, and which the next call starts again.

## Tests

- `leaves a call to 0x…0800 to the node because the node stores the stub there`: REQ-LC-17-A7Y32V.T1.P13
- `leaves a call to 0x…0101 to the node when nothing is registered there, and the answer is the node's`: REQ-LC-17-A7Y32V.T1.P14
- `runs a call to 0x…0101 locally when a precompile is registered there, and every recorded verifier call equals the node's answer with the reads compared`: REQ-LC-17-A7Y32V.T1.P15
- `starts the child root of a registered precompile at the first call that runs it, not when the light client starts, and ends it with the provider`: REQ-LC-17-A7Y32V.T1.P20
- `leaves the call to the nodes when the precompile did not start, counts it failed, and runs the next call locally`: REQ-LC-17-A7Y32V.T1.P21
