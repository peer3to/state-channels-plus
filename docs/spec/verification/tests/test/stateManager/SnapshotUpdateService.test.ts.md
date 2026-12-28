# SnapshotUpdateService.test.ts

Test file: [test/stateManager/SnapshotUpdateService.test.ts](../../../../../../test/stateManager/SnapshotUpdateService.test.ts)
Exercises: [SnapshotUpdateService.ts](../../../../implementation/source/src/stateManager/snapshotUpdate/SnapshotUpdateService.ts.md)

## Overview

The suite drives the real `SnapshotUpdateService` instance inside each peer's worker realm via
`execOnHost`, against live channels staged by the harness (plain four-peer sessions, pre-dispute
setups with byzantine blocks, and full final-dispute resolutions). The oracles inspect the
prepared update itself: `canPost`, the calldata count, and — for the terminal case — the parsed
`updateStateSnapshotFork` transaction and its target fork. The cases cover the zero-generation
no-op on an undisputed fork, a `postStateSnapshotWait` that resolves and changes the on-chain snapshot, a mined post whose returned snapshot (decoded from the host) has the chain's new snapshot hash and the chain snapshot's participants, a post
held at its send while a dispute commits that rejects with the chain's disputed-fork refusal, an admission gate (a current
dispute without a final reduced result blocks fork calldata, and the post resolves `undefined`), a walk to a final reduced fork this peer has not installed yet that waits the same way and, once the held reduction is released (in `finally`, so a failed step leaves no paused reduction) and the fork is installed, posts one fork update that moves the chain snapshot to that fork (the other peers send no snapshot post, their reduction's fork adoption post included, and the chain snapshot is checked to still be on the disputed fork before that post), a same-fork post whose snapshot has not
consumed the on-chain inbound head that rejects with the chain's pending-inbound refusal and changes no snapshot, a two-member channel that both
members' exits closed on chain, where a record-only probe on the member's outbound storage and agreement manager shows that the
same-fork preparation returns no calldata with `canPost` false, reads no outbound block range and no state proof, and the
post resolves `undefined`, and a walk across two finalized
dispute windows that assembles exactly one terminal fork update targeting the second resolution's
fork. The proof-growth cases request posts through the service itself. They race a dispute or another peer's equal post,
make the final proof lack its signatures, hold a post while further requests arrive, move the final point during the
preparation, and replace the fork during it. The oracles are the recorded posts, the chain snapshot and the
node's later progress. On-chain acceptance of the posted snapshot and outbound-range assembly details are out of
scope here.

## Tests

- `returns an admissible no-op when the on-chain fork is not disputed`: UNIT-TEST-SNAPSHOT-UPDATE-SERVICE-1-A4B38N.P4
- `submits a prepared snapshot`: UNIT-TEST-SNAPSHOT-UPDATE-SERVICE-1-A4B38N.P5
- `a mined post resolves with the snapshot the chain now holds`: UNIT-TEST-SNAPSHOT-UPDATE-SERVICE-1-A4B38N.P19
- `rejects with the disputed-fork refusal when a dispute commits between preparation and send`: UNIT-TEST-SNAPSHOT-UPDATE-SERVICE-1-A4B38N.P9
- `the proof growth's final snapshot post that loses the race to a dispute committed between preparation and send ends quietly`: UNIT-TEST-SNAPSHOT-UPDATE-SERVICE-1-A4B38N.P25
- `another peer posts the same final snapshot while the proof growth's post is on its way → the refused post ends quietly and the peer goes on from that snapshot`: REQ-LIF-14-A6EXF8.T1.P2, UNIT-TEST-SNAPSHOT-UPDATE-SERVICE-1-A4B38N.P26
- `a pending participant's proof growth requests a snapshot post → it posts its final snapshot, and the chain holds it`: REQ-LIF-14-A6EXF8.T1.P3
- `the service's snapshot post whose final proof lacks its signatures → the chain refuses it as an invalid state proof: the post rejects with that refusal and the chain keeps its snapshot`: UNIT-TEST-SNAPSHOT-UPDATE-SERVICE-1-A4B38N.P27
- `the proof growth's snapshot post whose final proof lacks its signatures → the chain refuses it as an invalid state proof: the post ends quietly with no fatal error, the chain keeps its snapshot, and the peer goes on producing blocks and posts its next snapshot`: REQ-LIF-14-A6EXF8.T1.P4, UNIT-TEST-SNAPSHOT-UPDATE-SERVICE-1-A4B38N.P28
- `the proof growth's snapshot post the node refuses at submission, the peer unable to pay its fee → logged, not fatal: the post ends quietly and nothing is posted; once the peer can pay, the next growth request posts the snapshot`: REQ-LIF-14-A6EXF8.T1.P6, UNIT-TEST-SNAPSHOT-UPDATE-SERVICE-1-A4B38N.P35
- `the proof growth's request that joins an exit snapshot post the node refuses at submission, the peer unable to pay its fee → both callers log the refusal and end quietly: nothing is posted and nothing is fatal`: REQ-LIF-14-A6EXF8.T1.P7, UNIT-TEST-SNAPSHOT-UPDATE-SERVICE-1-A4B38N.P36
- `repeated proof growth requests while its final snapshot post is on its way share that post; a request after it completed posts again`: UNIT-TEST-SNAPSHOT-UPDATE-SERVICE-1-A4B38N.P29
- `a newer final point's request while the older final point's post is on its way shares that post; once it ended, a request posts the newer final point; further requests for the posted final point post nothing`: REQ-LIF-14-A6EXF8.T1.P1, UNIT-TEST-SNAPSHOT-UPDATE-SERVICE-1-A4B38N.P30
- `a final snapshot post that submitted nothing (its fork is disputed with no reduced result) drops no later request for the same final point`: UNIT-TEST-SNAPSHOT-UPDATE-SERVICE-1-A4B38N.P31
- `a final snapshot post requested at one final point submits the newer final point it finds when it prepares; a later request posts nothing`: UNIT-TEST-SNAPSHOT-UPDATE-SERVICE-1-A4B38N.P32
- `a final snapshot post whose fork a reduction replaced and cleaned up during its preparation ends quietly: the post resolves, no fatal rejection`: UNIT-TEST-SNAPSHOT-UPDATE-SERVICE-1-A4B38N.P33
- `an unrelated preparation failure of a final snapshot post whose fork a reduction replaced and cleaned up stays fatal: the post rejects with it`: UNIT-TEST-SNAPSHOT-UPDATE-SERVICE-1-A4B38N.P34
- `blocks fork calldata while the current dispute has no final reduced result`: UNIT-TEST-SNAPSHOT-UPDATE-SERVICE-1-A4B38N.P6, UNIT-TEST-SNAPSHOT-UPDATE-SERVICE-1-A4B38N.P20
- `a walk to a final reduced fork this peer has not installed yet waits: no fork calldata, the post resolves undefined; after the install the post adopts that fork`: UNIT-TEST-SNAPSHOT-UPDATE-SERVICE-1-A4B38N.P21, UNIT-TEST-SNAPSHOT-UPDATE-SERVICE-1-A4B38N.P22
- `once the channel is closed on chain, the same-fork preparation returns nothing to post without reading its state proof or reading local outbound blocks, and the post resolves undefined`: UNIT-TEST-SNAPSHOT-UPDATE-SERVICE-1-A4B38N.P23
- `a same-fork post whose snapshot has not consumed the on-chain inbound head reverts with the pending-inbound refusal`: UNIT-TEST-SNAPSHOT-UPDATE-SERVICE-1-A4B38N.P7
- `walks two finalized dispute windows and prepares one terminal fork update`: UNIT-TEST-SNAPSHOT-UPDATE-SERVICE-1-A4B38N.P1, REQ-DISPUTE-PIPE-6-6FZB9M.T1.P6
