# E2E-HistoryPruning.test.ts

Test file: [test/e2e/E2E-HistoryPruning.test.ts](../../../../../../test/e2e/E2E-HistoryPruning.test.ts)

## Overview

Two cases
finalize blocks, post a snapshot and finalize more before they act: a new spectator then syncs from
the pruned participants, or honest peers dispute an invalid transition and the dispute reduces to
the next fork; the chain then adopts two snapshots of that fork, after which every honest peer holds
neither the left fork's genesis nor any of its blocks, and the channel finalizes one more block. The side-chain case stages the seated-joiner history and posts the colluders' bypass
dispute; the joiner's real audit stores and sends the final-point regression kill. The own-upload
case leaves the writer without one signature on its block, so the silenced peer's final point is
later and its pruning removes the state at the writer's final point; the writer goes offline, the
others author one more block, and the writer's own self-removal dispute omits its auditing data.
The fall-behind case runs three peers, with the hashes kept outside the peers as they executed them as the reference; after
five final blocks a pruned participant that is not the next writer stops receiving blocks and
calldata with writer-timeout checks off, the next writer authors one block, and the pruned peer then
runs the real sync request toward it.
Oracles are each peer's held blocks and stored proof, counters, recorded kills and uploads, chain
dispute logs, slashes, the peers' local fork, and the sync outcome with the requester's rejections,
blacklist and held heights. One case sends every old block again from a
peer, one delivers the signature a final block misses late, and one stops the next writer past a chain
anchor and follows the timeout to the reduced fork. Two cases run four peers with every snapshot post
and timeout check off, and suppress one peer's broadcast while the fourth leaves, so the others
store the exit hop without its signature: one delivers that signature late on the exit hop's block,
and one has a member run the real sync request toward that peer with a payload served two final
points earlier; both compare the stored proof's anchor, final point and hop heights, and the
sender's strikes and blacklist or the sync outcome.

## Tests

- `past several final points and a chain anchor advance, every participant keeps no block below its final point, and a new spectator syncs from the pruned peers and follows the channel`: REQ-PROOFSTORE-8-R38KY5.T1.P7, REQ-STOR-4-MF6FT6.T1.P4
- `past several final points and a chain anchor advance, honest peers dispute an invalid transition: no auditor stores a counter, the dispute reduces to the next fork and every honest peer follows it; once the chain adopts snapshots of that fork, every honest peer deletes the left fork's history and the channel goes on`: REQ-PROOFSTORE-8-R38KY5.T1.P8
- `the colluders' dispute that hops from the chain anchor above seated Charlie's final point without his JOIN is still killed by Charlie's DisputeFinalPointRegression, and exactly Alice and Bob are slashed`: REQ-PROOFSTORE-8-R38KY5.T1.P9, REQ-STOR-4-MF6FT6.T1.P5
- `an auditor whose state at the disputer's final point is pruned (its own final point and latest state are later) stores no counter for that proof, sends no kill, and its own dispute upload lands on chain`: REQ-PROOFSTORE-8-R38KY5.T1.P10
- `a participant that pruned the history its final hop skips falls behind and syncs from a peer whose proof hops over those heights → the served head is installed, nothing is a conflict, the responder is neither rejected nor blacklisted, and the pruned heights stay deleted`: REQ-PROOFSTORE-8-R38KY5.T1.P15
- `a peer sends again every block below and at a pruned participant's final point → nothing is stored, no counter is kept, the sender stays connected and the channel goes on`: REQ-PROOFSTORE-8-R38KY5.T1.P24
- `the signature missing on a participant's final block reaches it late → the stored proof takes it: its last hop's run ends at the final block, and the sender stays connected`: REQ-PROOFSTORE-8-R38KY5.T1.P25
- `the signature missing on an exit hop's block below the final point reaches a member late → its stored proof takes it on that hop, whose run ends at the hop block, and the sender stays connected`: REQ-PROOFSTORE-8-R38KY5.T1.P34
- `a member syncs from a peer whose proof ends below its final point and holds the signature its exit hop lacks → its stored proof takes the smaller exit hop and keeps its final point, and the responder is not penalized`: REQ-PROOFSTORE-3-FDNJYN.T1.P5
- `the next writer of a channel pruned past a chain anchor stays silent → the others time it out with no counter stored, and the reduced fork leaves it out and goes on`: REQ-PROOFSTORE-8-R38KY5.T1.P26
