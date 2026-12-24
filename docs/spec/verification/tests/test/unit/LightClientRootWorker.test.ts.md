# LightClientRootWorker.test.ts

Test file: [test/unit/LightClientRootWorker.test.ts](../../../../../../test/unit/LightClientRootWorker.test.ts)
Exercises: [LightClientRoot.ts](../../../../implementation/source/src/rpc/internal/roots/LightClientRoot.ts.md)

## Overview

The suite runs the same root in a real worker thread, behind a host root in this thread, with the recorded pushes and proofs of the root service suite. The oracles are the recorded values and sources; the serving node the root was last told, sent without awaiting before the read that follows; the rejection of a read in flight at disposal; and, with a minimal owner root above the host root, a clean disposal in both orders with the count of the thread's workers back to where it started. Two cases register fixture precompiles at the address of a contract the recorded proof holds: one answers the call in the worker, which it reports, where the chain holds other code; the other starts a child root, a worker of its own, under the root in the worker and answers with what the child echoed. The count of the worker's own workers is not read from this thread. It needs no node, so it runs in the normal CI tier.

## Tests

- `answers a read from the state its serving node pushed`: REQ-LC-13-A4P3HJ.T1.P3
- `answers a read that needs a node's proof through the host root`: REQ-LC-13-A4P3HJ.T1.P4
- `sees the serving node it was told before a read that follows, with nothing awaited between`: REQ-LC-14-A1TXP1.T1.P2
- `fails a read in flight when the root is disposed`: REQ-LC-13-A4P3HJ.T1.P7
- `serves and disposes under its owner when the host root is disposed first`: REQ-LC-13-A4P3HJ.T1.P8
- `serves and disposes when the owner's disposal comes first`: REQ-LC-13-A4P3HJ.T1.P9
- `runs a registered precompile in the worker's EVM, where the chain holds the code of a contract`: REQ-LC-17-A7Y32V.T1.P2
- `starts the child root of a registered precompile under the root in the worker, and answers through it`: REQ-LC-17-A7Y32V.T1.P3
- `fails the start of a root whose worker reports nothing in its bound, with its owner free to be disposed while the worker still runs`: REQ-LC-15-X13XBD.T1.P14
