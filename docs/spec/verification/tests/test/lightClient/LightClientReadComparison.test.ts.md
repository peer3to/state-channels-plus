# LightClientReadComparison.test.ts

Test file: [test/lightClient/LightClientReadComparison.test.ts](../../../../../../test/lightClient/LightClientReadComparison.test.ts)
Exercises: [LightClientRpcProvider.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/LightClientRpcProvider.ts.md)

## Overview

Every declaration starts a peer3 dev node of its own, with the light client endpoints, and builds the
SDK's chain access over a proxy to it with `LIGHT_CLIENT_COMPARE_READS` set. The reads go through the
chain access as the runtime makes them. The oracles are the provider's comparison counts, the
requests the proxy saw (each compared read names its block by hash), the read's own answer, and the
logged errors and warnings. The proxy answers a compared call with another value, or fails a compared
read, to make the endpoint disagree or give no answer.

## Tests

- `asks the node each read it answers at the block that proved it, and finds them alike, a revert included`: REQ-LC-11-MTCBF9.T1.P1
- `compares a read at the number of the block that proved it with the node's answer at that block`: REQ-LC-11-MTCBF9.T1.P15
- `compares the latest block's header with the node's block of the same hash`: REQ-LC-11-MTCBF9.T1.P16
- `does not compare the base fee of the latest block's header, which the chain moves with its load`: REQ-LC-11-MTCBF9.T1.P18
- `counts the latest block's header as not compared, with a warning, when the node no longer has the block`: REQ-LC-11-MTCBF9.T1.P17
- `logs an error and counts a read the node answers otherwise at the same block, and keeps the proven answer`: REQ-LC-11-MTCBF9.T1.P2
- `counts a read the node gives no answer to at that block as not compared, with a warning`: REQ-LC-11-MTCBF9.T1.P3
- `names the block that proved the answer when it asks the node, after the chain has moved past it`: REQ-LC-11-MTCBF9.T1.P8
- `counts a call it answers with a value that the node answers with a revert as differed`: REQ-LC-11-MTCBF9.T1.P9
- `counts a call it answers with a revert that the node answers with a value as differed`: REQ-LC-11-MTCBF9.T1.P10
- `counts a revert the node answers with other revert data as differed`: REQ-LC-11-MTCBF9.T1.P11
- `counts a call the node fails without revert data as differed`: REQ-LC-11-MTCBF9.T1.P12
- `counts a read whose node connection ends before the node answers as not compared, with a warning`: REQ-LC-11-MTCBF9.T1.P13
- `counts a call at a block the node no longer has as not compared, with a warning`: REQ-LC-11-MTCBF9.T1.P14
