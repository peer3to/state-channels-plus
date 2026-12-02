# SizeTriggeredSnapshotPost.test.ts

Test file: [test/unit/SizeTriggeredSnapshotPost.test.ts](../../../../../../test/unit/SizeTriggeredSnapshotPost.test.ts)
Exercises: [SnapshotUpdateService.ts](../../../../implementation/source/src/stateManager/snapshotUpdate/SnapshotUpdateService.ts.md)

## Overview

Runs `postWhenStoredProofGrown` host-side on one peer and asserts its outcome. The one-hop case is a
three-peer channel with a 1,024-byte cap whose record is checked to hold one hop above half the cap;
it also checks that the chain snapshot stays at genesis. The two-hop cases stage four peers with a
2,048-byte cap: peer 3 leaves with its own exit post suppressed and the others author a final point
above the exit, with every post suppressed, so each record holds the exit hop and the last hop. The
poster is found with `isSnapshotPoster` from the record's final point. A member's top-up on chain
gives the pending-inbound case. For the disputed-fork case a non-poster builds its dispute under a
raised local cap (no dispute that carries the two hops fits 2,048 bytes), strips its milestones, and
uploads it: it fits the chain's cap and opens the window.

## Tests

- `one hop above half the upload cap -> not due: nothing is posted`: REQ-PROOFSTORE-11-JKK01Y.T1.P1, UNIT-TEST-SIZE-TRIGGERED-POST-1-B9CG33.P1
- `two hops above half the upload cap, a member that does not post this final point -> not poster`: REQ-PROOFSTORE-11-JKK01Y.T1.P3, UNIT-TEST-SIZE-TRIGGERED-POST-1-B9CG33.P2
- `two hops above half the upload cap, the poster, an inbound block on chain its final point has not consumed -> pending inbound: nothing is sent`: REQ-PROOFSTORE-11-JKK01Y.T1.P4, UNIT-TEST-SIZE-TRIGGERED-POST-1-B9CG33.P3
- `two hops above half the upload cap, the poster, a dispute window on the fork -> disputed fork: nothing is sent`: REQ-PROOFSTORE-11-JKK01Y.T1.P5, UNIT-TEST-SIZE-TRIGGERED-POST-1-B9CG33.P4
