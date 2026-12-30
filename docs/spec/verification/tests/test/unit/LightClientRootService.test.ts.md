# LightClientRootService.test.ts

Test file: [test/unit/LightClientRootService.test.ts](../../../../../../test/unit/LightClientRootService.test.ts)
Exercises: [LightClientService.ts](../../../../implementation/source/src/rpc/internal/services/lightClient/LightClientService.ts.md)

## Overview

The suite starts the real light client root, in this thread, under a host root whose stand-in for the chain access answers what the root asks of the nodes: nothing, or the proofs recorded from a peer3 node. The test hands it the recorded pushes of a followed channel and drives it only through its RPC surface. The oracles are the recorded node's own values with the source each answer names, the failure of a push that proves nothing, the answer to one out of order, the root's waiting while the serving node it was last told has pushed nothing, a start for an unknown chain, and the rejection of a read held at a node request when the root is disposed. Two cases register fixture precompiles at the address of a contract the recorded proof holds: one answers the call in this thread, where the chain holds other code; the other starts a child root, a worker, under the light client root, and the test reads the owner, the child's registration, the thread's worker count and, after disposal, the child's closed state and the count back where it started. It needs no node, so it runs in the normal CI tier.

Registered precompiles are started by the first call that reaches them: the cases count the child roots and the workers of the thread before and after a call, send two first calls together to a precompile that starts slowly, and make a precompile's start fail and then succeed.

## Tests

- `answers a read from the state its serving node pushed, and says no node proved any of it`: REQ-LC-13-A4P3HJ.T1.P1
- `leaves to the node a read at a block older than the newest pushed one, and says why: another block`: REQ-LC-23-SBA62Q.T1.P10
- `answers a read that needs a node's proof, and says a node proved some of it`: REQ-LC-13-A4P3HJ.T1.P2
- `fails a read in flight when the root is disposed`: REQ-LC-13-A4P3HJ.T1.P6
- `fails its start for a chain it does not know`: REQ-LC-13-A4P3HJ.T1.P5
- `runs a registered precompile in its EVM, in this thread, where the chain holds the code of a contract`: REQ-LC-17-A7Y32V.T1.P1
- `starts no child root of a registered precompile before its first call, and ends none when the root is disposed without one`: REQ-LC-17-A7Y32V.T1.P16
- `starts the child root of a registered precompile under its own root at the first call, answers through it, and ends it with the root`: REQ-LC-17-A7Y32V.T1.P4, REQ-LC-17-A7Y32V.T1.P17
- `starts a registered precompile once for two first calls that come together`: REQ-LC-17-A7Y32V.T1.P18
- `fails the call whose precompile did not start, and starts it again at the next call`: REQ-LC-17-A7Y32V.T1.P19
- `fails a push that proves nothing it carries, and answers a push that follows no sync as out of order`: REQ-LC-14-A1TXP1.T1.P5
- `holds a read while the node it was last told serves it has pushed nothing, and reads the first node's pushed state once that serves again`: REQ-LC-14-A1TXP1.T1.P1
