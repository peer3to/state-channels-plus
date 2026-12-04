# E2E-StoredProof.test.ts

Test file: [test/e2e/E2E-StoredProof.test.ts](../../../../../../test/e2e/E2E-StoredProof.test.ts)

## Overview

Three live-channel workflows check the stored proof's chain-driven writers on every peer. In the first,
three peers finalize blocks 0 and 1 and post a snapshot update: each peer's stored proof is re-rooted
at the posted snapshot, and a later final block advances it above that anchor. In the second, a
dispute moves a four-peer channel to a reduced fork: each honest peer's stored proof is on the new
fork, rooted at its installed genesis or at a later posted snapshot, with the state at its final
point; the old fork has no stored proof, and a final block on the new fork advances it. In the third,
a pending participant cut off below the head audits peer 0's honest self-removal dispute, its auditing
data posted, from the chain's dispute event; once the audit has notified the dispute, its stored proof
and view are the same as before the audit and the head's state is held only as the audit result. A
second case of that workflow reduces the window to the disputer's head and reads the auditor's reduce
data, found from the audit result.

## Tests

- `a snapshot update re-roots every peer's stored proof at the posted snapshot, and a later final block advances it above that anchor`: REQ-PROOFSTORE-4-XB8Z9W.T1.P2, REQ-PROOFSTORE-2-DBN7SY.T1.P4
- `a dispute moves the channel to a reduced fork → each honest peer's stored proof is on the new fork with its state, none on the old fork, and a final block advances it`: REQ-PROOFSTORE-5-ZH56D4.T1.P2
- `a pending participant below the head audits an honest dispute from its chain event, its auditing data posted → its stored proof and view stay byte for byte, and the head's state is kept only as the audit result`: REQ-PROOFSTORE-3-FDNJYN.T1.P7
- `a pending participant below the head audits an honest dispute from its chain event, its auditing data posted, and the window reduces to the disputer's head → its reduce data is found from the audit result`: REQ-SP-10-JMVHTB.T2.P23
