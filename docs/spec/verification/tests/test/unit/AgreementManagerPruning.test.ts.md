# AgreementManagerPruning.test.ts

Test file: [test/unit/AgreementManagerPruning.test.ts](../../../../../../test/unit/AgreementManagerPruning.test.ts)
Exercises: [AgreementManager.ts](../../../../implementation/source/src/agreementManager/AgreementManager.ts.md), [StateProofModule.ts](../../../../implementation/source/src/stateProof/StateProofModule.ts.md)

## Overview

Each case runs a live in-process channel through the harness with `PRUNE_HISTORY` set by the
session config or turned on for one peer with the `stub.setHistoryPruning` control; one peer that
prunes nothing serves the block, snapshot and state hashes per height (`heldHistoryAt`). The cases
let final points advance, post a snapshot to move the chain anchor, call the real
`reRootStoredProof` with and without a dispute mirrored on the fork (a real self-removal dispute,
waited for in the local diamond), and move the channel to a reduced fork. They assert, per height,
which blocks, snapshots and states the pruning peer holds, its stored proof, and its fork genesis.
One case delivers a late signature to a writer one signature short while a real self-removal dispute is mirrored on the active fork: the final point advances and the skipped history is still deleted. One re-root runs with pruning off, and one at the stored final point after its state is deleted
(`stub.deleteStoredState`), where the record must stay byte-equal. The first reduced-fork case
records each honest peer's block heights before the dispute: the reduction's adoption does not clear
the dispute data, so the left fork stays disputed in the local diamond and each peer keeps exactly
those blocks and its genesis. The second has the chain adopt a snapshot of the reduced fork, waits
for each honest peer's forwarded `onChannelStorageCleared`, then has the chain adopt one more and
records the real `tryReleaseLeftFork` calls (`stub.recordLeftForkReleases`, forwarded): each peer's
local diamond no longer disputes the left fork, the release ran for it, and its genesis and every
block of it are gone while the reduced fork's genesis stays.

## Tests

- `pruning on, final points advance over several blocks → the blocks and states between the anchor and the final point are gone; their snapshots, the final-point block with its state and the tail stay`: REQ-PROOFSTORE-8-R38KY5.T1.P2
- `pruning off (the default), final points advance over several blocks → every block, snapshot and state stays`: REQ-PROOFSTORE-8-R38KY5.T1.P1
- `pruning on, a snapshot update moves the chain anchor → below it the blocks, snapshots and states are gone; the anchor block with its snapshot and state and the fork genesis with its state stay`: REQ-PROOFSTORE-8-R38KY5.T1.P3, REQ-STOR-4-MF6FT6.T1.P1, REQ-STOR-4-MF6FT6.T1.P3
- `pruning on, a re-root while the local diamond mirrors a dispute on the fork → nothing below the new anchor is deleted`: REQ-PROOFSTORE-8-R38KY5.T1.P5, REQ-STOR-4-MF6FT6.T1.P2
- `pruning on, a re-root with no dispute mirrored on the fork → the history below the new anchor is deleted`: REQ-PROOFSTORE-8-R38KY5.T1.P4
- `pruning on, a late signature advances the final point while the local diamond mirrors a dispute on the active fork → the blocks and states the new final hop skips are still deleted`: REQ-PROOFSTORE-8-R38KY5.T1.P16
- `pruning off, a re-root with no dispute mirrored on the fork → the anchor moves and nothing below it is deleted`: REQ-PROOFSTORE-8-R38KY5.T1.P14
- `pruning on, a re-root at a snapshot no stored hop lies above (the stored final point) whose state is not held → the stored proof is kept unchanged and nothing below that snapshot is deleted`: REQ-PROOFSTORE-4-XB8Z9W.T1.P4
- `pruning on, a dispute moves the chain anchor from a fork it was adopted on to a reduced fork → the left fork is still disputed in the local diamond, so each honest peer keeps its genesis and the blocks it held when it left`: REQ-PROOFSTORE-8-R38KY5.T1.P6
- `pruning on, the chain anchor left a fork still disputed in the local diamond and every honest peer follows the reduced fork, then the chain adopts snapshots of that fork → each honest peer's local diamond clears the left fork's dispute, and the first anchor event after that releases the left fork and deletes its genesis and all its blocks`: REQ-PROOFSTORE-8-R38KY5.T1.P11
