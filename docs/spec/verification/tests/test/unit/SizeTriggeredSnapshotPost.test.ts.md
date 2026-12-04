# SizeTriggeredSnapshotPost.test.ts

Test file: [test/unit/SizeTriggeredSnapshotPost.test.ts](../../../../../../test/unit/SizeTriggeredSnapshotPost.test.ts)
Exercises: [SnapshotUpdateService.ts](../../../../implementation/source/src/stateManager/snapshotUpdate/SnapshotUpdateService.ts.md)

## Overview

Runs `postWhenStoredProofGrown` host-side and asserts its outcome. Every case suppresses the
automatic size trigger, so only the direct call posts. The one-hop case is a three-peer channel
with a 1,024-byte cap whose record is checked to hold one hop above half the cap and a final point
above the chain anchor; the post lands and the chain snapshot is that final point. The two-hop cases
stage four peers with a 2,048-byte cap: peer 3 leaves with its own exit post suppressed and the
others author a final point above the exit, with every post suppressed, so each record holds the
exit hop and the last hop. In the race case the three remaining members, checked to share one final
point, get their posts back and run the post at once: one lands, the other two return refused, and
the chain snapshot is that final point. A member's top-up on chain gives the pending-inbound case.
For the disputed-fork case another member builds its dispute under a raised local cap (no dispute
that carries the two hops fits 2,048 bytes), strips its milestones, and uploads it: it fits the
chain's cap and opens the window.

## Tests

- `one hop above half the upload cap -> due: this member posts its final point, and the chain anchor is that final point`: REQ-PROOFSTORE-11-JKK01Y.T1.P1, UNIT-TEST-SIZE-TRIGGERED-POST-1-B9CG33.P1
- `two hops above half the upload cap, every remaining member posts the same final point at once -> one post lands, the others are refused, and the chain anchor is that final point`: REQ-PROOFSTORE-11-JKK01Y.T1.P3, UNIT-TEST-SIZE-TRIGGERED-POST-1-B9CG33.P2
- `two hops above half the upload cap, an inbound block on chain its final point has not consumed -> pending inbound: nothing is sent`: REQ-PROOFSTORE-11-JKK01Y.T1.P4, UNIT-TEST-SIZE-TRIGGERED-POST-1-B9CG33.P3
- `two hops above half the upload cap, a dispute window on the fork -> disputed fork: nothing is sent`: REQ-PROOFSTORE-11-JKK01Y.T1.P5, UNIT-TEST-SIZE-TRIGGERED-POST-1-B9CG33.P4
