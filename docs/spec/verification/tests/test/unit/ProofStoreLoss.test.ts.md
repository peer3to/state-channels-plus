# ProofStoreLoss.test.ts

Test file: [test/unit/ProofStoreLoss.test.ts](../../../../../../test/unit/ProofStoreLoss.test.ts)
Exercises: [ProofStore.ts](../../../../implementation/source/src/stateProof/ProofStore.ts.md)

## Overview

Each case runs real peers, makes one final block above the genesis, and removes the snapshot of that
final point from one peer's store. A normal prune never removes it, so the peer must treat the loss as
an internal failure. The oracles are the recorded dispute uploads of the damaged peer, the error of
its sync payload, and the snapshot the chain holds after its post. The removed item is a snapshot and
not a block; the case of a missing block is not staged here.

## Tests

- `our own dispute → fatal, nothing uploaded`: REQ-SP-8-FBJVPV.T2.P14, UNIT-TEST-PROOF-STORE-2-B96075.P1
- `a sync answer → the generation throws, no shorter proof is served`: REQ-SP-8-FBJVPV.T2.P15, UNIT-TEST-PROOF-STORE-2-B96075.P2
- `a snapshot post → the complete proof in memory is still posted and the chain's snapshot is the final point; this node's handling of its own post's event then fails on the lost snapshot`: UNIT-TEST-PROOF-STORE-2-B96075.P3
