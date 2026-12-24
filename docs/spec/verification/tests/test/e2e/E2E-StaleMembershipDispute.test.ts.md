# E2E-StaleMembershipDispute.test.ts

Test file: [test/e2e/E2E-StaleMembershipDispute.test.ts](../../../../../../test/e2e/E2E-StaleMembershipDispute.test.ts)

## Overview

One adversarial scenario on a four-peer channel with a real participant leave. Peer 3's dispute construction is stubbed to append a state-proof head block that the departed peer authors and that names the stale snapshot from before the leave. Peer 3 then submits a self-removal dispute. Participant-timeout checks are suppressed, so no unrelated dispute uses the window. The honest peers have pruned the stale snapshot and cannot prove the author offense from it. They find the fault in the replay, store `DisputeInvalidBlockInStateProofApplyFraudProof`, and the kill slashes the disputer on chain, independent of any later reduction.

## Tests

- `departed author + stale resulting snapshot in a stateProof → the pruned stale snapshot cannot prove the author offense, so the replay counter (DisputeInvalidBlockInStateProofApplyFraudProof) kills it on-chain`: REQ-DIS-3-C4KYSF.T1.P16
