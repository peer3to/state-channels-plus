# E2E-SizeTriggeredSnapshot.test.ts

Test file: [test/e2e/E2E-SizeTriggeredSnapshot.test.ts](../../../../../../test/e2e/E2E-SizeTriggeredSnapshot.test.ts)

## Overview

Four peers with a 2,048-byte dispute upload cap. Peer 3 leaves with its own exit post suppressed;
the other three author three blocks to a final point above the exit and keep their posts live. The
test waits for a snapshot update event at each remaining peer and for the leaver to reach SYNCED,
then reads the chain snapshot: it is on the fork and no longer lists the leaver, and each remaining
peer's stored proof is anchored at its hash with at most one hop. It does not check that a dispute
built afterwards fits the cap.

## Tests

- `a leaver whose own exit post never lands, then a final point above its exit -> the remaining members' stored proof passes the bound, their size-triggered posts land its final point, every remaining peer re-roots on it and the exit lands`: REQ-PROOFSTORE-11-JKK01Y.T1.P6
