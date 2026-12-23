# EventHandlerEvidence.test.ts

Test file: [EventHandlerEvidence.test.ts](../../../../../../test/unit/EventHandlerEvidence.test.ts)
Exercises: [DisputeManager.ts.md](../../../../implementation/source/src/disputeManager/DisputeManager.ts.md)

## Overview

Each case runs real audits of real committed disputes on a four-peer math channel; the race and
sequential cases stage one invalid state transition. After a valid audit, `EventHandler` asks
`DisputeManager.shouldAddOwnEvidence`, which compares the node's own dispute with the audited one. The
auditing peer's own dispute initiation is suppressed, so it only audits. A record-only probe
(`recordEvidenceComparisons`, backed by the node-only `EvidenceComparisonRecorder` under
`test/fixtures/customRpc/harnessControl/services/stub/node/`) wraps `shouldAddOwnEvidence` (the
audits, with their answers) and the `constructDispute` calls made inside it (the comparisons, with
their outcome: `pending`, `resolved`, or `rejected`, the error name, and the built dispute's hash),
and counts the other `constructDispute` calls (the builds of `dispute`). Every call is forwarded.
The probe can apply one fault to the next comparison: `comparisonError` rejects it,
`unrecoverableInboundRun` makes the real `constructDispute` find its inbound run unrecoverable, so
the error propagates rather than becoming a no-evidence answer, `hold` parks it until the test releases it to run for
real (`forward`) or to reject (`fail`), and `holdBuilt` parks it after its real construction until
the test releases it to return that construction or to reject. `repeatLastAudit` asks `shouldAddOwnEvidence` again with the
last audit's fork and dispute. The oracles are the recorded comparisons and audits per peer, the
auditor's `onDisputeCommitted` count (audits that completed), the auditor's recorded uploads, the
committed dispute a peer observes, and the expected detached errors.

The race case lets two disputers upload concurrently: each disputer audits the other's dispute and
records no comparison, and the auditor records one comparison for each of its two audits. The sequential cases
upload the second dispute only after the first comparison settled. The higher-state cases keep peer 2 away before block one, so its view is the genesis,
and let it upload its genesis-state self-removal dispute; the auditor (peer 0) is further, so
its own dispute adds evidence. In the upload-retry case the auditor's first upload fails once at
send and a second dispute lands after it. The unchanged-inputs case holds the auditor's comparison and
releases it as is: `dispute` builds once more and the committed dispute has the compared dispute's hash.
There is no case for adding signatures to the unchanged latest block or
for a newer block arriving during a held build. The kill case keeps a positive comparison while the auditor's initiation is suppressed,
then a reasonless dispute makes the auditor kill it in its own multicall: `dispute` builds once and
lists the killed submitter's slash. The exiting case sets the auditor's force-exit flag before the
genesis dispute: the audit answers yes with no comparison and the committed dispute is a
self-removal, built once. The kill-replacement case holds the comparison against one dispute while
another participant kills the spam dispute of the same fork, lets a replacement comparison settle,
and only then fails the dropped one. The no-comparison-kept case asks again before and after the window's
`DisputeReducedResultCommitted`: each question compares again. The late-event case handles a dispute event
after the kill period: the invalid dispute is kept and its reduction is scheduled, with no kill, no upload and no slash.

## Tests

- `disputers never compare; a non-disputer compares each of two audited disputes of the fork on its own`: REQ-DISPUTE-PIPE-6-6FZB9M.T1.P7, UNIT-TEST-DISPUTE-MANAGER-7-Q63JZM.P1, UNIT-TEST-DISPUTE-MANAGER-7-Q63JZM.P2
- `a failed comparison is not kept: the next audit compares again`: UNIT-TEST-DISPUTE-MANAGER-7-Q63JZM.P3
- `a comparison ended by missing own auditing data is not kept: the next audit compares again`: none
- `a leaving node audits a valid dispute: it disputes at once with its self-removal, building its dispute once and comparing nothing`: UNIT-TEST-DISPUTE-MANAGER-7-Q63JZM.P13
- `a counter-dispute is built once more from current storage and, with unchanged inputs, equals the dispute its comparison built`: UNIT-TEST-DISPUTE-MANAGER-7-Q63JZM.P10
- `a kill of another dispute follows a kept positive comparison: dispute(kill) builds its own dispute with the killed submitter's slash instead of the compared one`: UNIT-TEST-DISPUTE-MANAGER-7-Q63JZM.P12
- `a comparison dropped by a kill fails later without touching its replacement; asked again, the audit compares again`: UNIT-TEST-DISPUTE-MANAGER-7-Q63JZM.P9
- `no comparison is kept: asked again before and after the committed reduced result, the fork compares again`: UNIT-TEST-DISPUTE-MANAGER-7-Q63JZM.P7
- `a dispute event handled after the kill period, the audit finds the dispute invalid → no dispute fraud proof and no upload is sent, nobody is slashed; the dispute is kept and its reduction scheduled`: UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P46
