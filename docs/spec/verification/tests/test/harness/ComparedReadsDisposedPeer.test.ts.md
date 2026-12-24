# ComparedReadsDisposedPeer.test.ts

Test file: [test/harness/ComparedReadsDisposedPeer.test.ts](../../../../../../test/harness/ComparedReadsDisposedPeer.test.ts)
Exercises: the harness check [test/fixtures/PeerTestHarness.ts](../../../../../../test/fixtures/PeerTestHarness.ts) (`differedComparedReads`); harness code has no source report.

## Overview

A live session disposes one peer and then asks for the compared light client reads that differed. The oracle is that the check answers from the peers still running and does not reject on the disposed one. The check is harness code, so the bullet stays `none`.

## Tests

- `asks only the peers still running for their compared reads, so a passing test that disposed a peer stays passed`: none
