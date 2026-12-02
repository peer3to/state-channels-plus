# AgreementManagerPruning.test.ts

Test file: [test/unit/AgreementManagerPruning.test.ts](../../../../../../test/unit/AgreementManagerPruning.test.ts)
Exercises: [AgreementManager.ts](../../../../implementation/source/src/agreementManager/AgreementManager.ts.md), [StateProofModule.ts](../../../../implementation/source/src/stateProof/StateProofModule.ts.md)

## Overview

Each case runs a live in-process channel through the harness; one peer's held block, snapshot and
state per height (`heldHistoryAt`) is compared with the points kept outside the peer as it executed
them. The cases
let final points advance, post a snapshot to move the chain anchor, call the real
`reRootStoredProof` with a dispute mirrored on the fork (a real self-removal dispute,
waited for in the local diamond), move the channel to a reduced fork, sync a peer behind, and build
the peer's own dispute. They assert, per height,
which blocks, snapshots and states the peer holds, its stored proof, and its fork genesis.
One case delivers a late signature to a writer one signature short while a real self-removal dispute is mirrored on the active fork: the final point advances and the skipped history is still deleted. One re-root is at the stored final point after its state is deleted
(`stub.deleteStoredState`), where the record must stay byte-equal. One case deletes the points of the
tail and replays them from the final state, and compares every snapshot and the head state by hash. One
case stalls the final point (one participant drops every block while the others author a tail) and
checks that a live peer holds a state only at its final point and its head. The
reduced-fork case reads each honest peer's blocks and genesis of the left fork after it follows the
reduced fork and after the chain adopts a snapshot of the reduced fork. The own-dispute cases compare
the first block's snapshot of each milestone with the stored proof.

## Tests

- `final points advance over several blocks → the blocks, snapshots and states below the final point are gone; the final-point block with its snapshot and state, the tail blocks and snapshots, the head state and the fork genesis snapshot stay; no other tail state stays; the genesis state stays while the genesis is the anchor`: REQ-PROOFSTORE-8-R38KY5.T1.P2
- `the final point stalls while a participant drops every block and the others author an unfinalized tail → a live peer holds the state only at its final point and its head; every tail block and snapshot stays`: REQ-PROOFSTORE-8-R38KY5.T1.P32
- `a snapshot update moves the chain anchor → below it the blocks, snapshots and states are gone; the anchor block with its snapshot and state and the fork genesis snapshot stay; the genesis state is gone`: REQ-PROOFSTORE-8-R38KY5.T1.P3, REQ-STOR-4-MF6FT6.T1.P1, REQ-STOR-4-MF6FT6.T1.P3
- `a re-root while the local diamond mirrors a dispute on the fork → the old anchor's snapshot is deleted all the same`: REQ-PROOFSTORE-8-R38KY5.T1.P5, REQ-STOR-4-MF6FT6.T1.P2
- `a late signature advances the final point while the local diamond mirrors a dispute on the active fork → the blocks and states the new final hop skips are still deleted`: REQ-PROOFSTORE-8-R38KY5.T1.P16
- `a re-root at a snapshot no stored hop lies above (the stored final point) whose state is not in the state store → the stored proof restarts there from the final state it keeps: the anchor is the final point, no hop, the final point with its state, the tail and the head stay`: REQ-PROOFSTORE-4-XB8Z9W.T1.P4
- `a dispute reduces the fork → each honest peer holds no block of the left fork once it follows the reduced fork; after the next chain anchor of the reduced fork its genesis is gone too`: REQ-PROOFSTORE-8-R38KY5.T1.P11
- `an audit runs while the fork it audits is left and the chain anchor moves on → it ends without an error and the fork is released when it ends`: REQ-PROOFSTORE-8-R38KY5.T1.P29, UNIT-TEST-AGREEMENT-MANAGER-7-GJPZDX.P3
- `the snapshots and states of an unfinalized tail are lost → the rebuild replays them from the final state: each snapshot and the head state are held again as they were, and the head does not move`: REQ-PROOFSTORE-8-R38KY5.T1.P22
- `a sync install ahead of the own head → the installed final point, its hop and the blocks above it are held without a gap, and nothing below`: REQ-PROOFSTORE-8-R38KY5.T1.P23
- `a pruned participant's own dispute omits its auditing data → its stored proof holds the snapshot the first block of every milestone commits`: REQ-PROOFSTORE-8-R38KY5.T1.P27
- `a pruned participant has no final point above its anchor → its own proof starts at the anchor block, whose snapshot is its stored proof's anchor`: REQ-PROOFSTORE-8-R38KY5.T1.P28
