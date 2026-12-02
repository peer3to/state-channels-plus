# LightClientRootService.test.ts

Test file: [test/unit/LightClientRootService.test.ts](../../../../../../test/unit/LightClientRootService.test.ts)
Exercises: [LightClientService.ts](../../../../implementation/source/src/rpc/internal/services/lightClient/LightClientService.ts.md)

## Overview

The suite starts the real light client root, in this thread, under a host root whose stand-in for the chain access answers what the root asks of the nodes: nothing, or the proofs recorded from a peer3 node. The test hands it the recorded pushes of a followed channel and drives it only through its RPC surface. The oracles are the recorded node's own values with the source each answer names, the refusal of a push no partition can take, the root's reading at the serving node it was last told, a start for an unknown chain, and the rejection of a read held at a node request when the root is disposed. It needs no node, so it runs in the normal CI tier.

## Tests

- `answers a read from the state its serving node pushed, and says no node proved any of it`: REQ-LC-13-A4P3HJ.T1.P1
- `answers a read that needs a node's proof, and says a node proved some of it`: REQ-LC-13-A4P3HJ.T1.P2
- `refuses a push its partition cannot take, with the error that refused it`: REQ-LC-14-A1TXP1.T1.P5
- `reads at the pushed state of the node it was last told serves it, between two reads`: REQ-LC-14-A1TXP1.T1.P1
- `fails a read in flight when the root is disposed`: REQ-LC-13-A4P3HJ.T1.P6
- `fails its start for a chain it does not know`: REQ-LC-13-A4P3HJ.T1.P5
