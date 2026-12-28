# DisputeKillAndDispute.test.ts

Test file: [test/unit/DisputeKillAndDispute.test.ts](../../../../../../test/unit/DisputeKillAndDispute.test.ts)

## Overview

The suite checks how an auditor answers an invalid dispute. The kill and the auditor's own dispute go in one transaction of independent calls, kill first, and the replacement lists the slash of the killed submitter. An auditor whose dispute is already accepted sends its kill alone. An auditor with more evidence than a valid dispute uploads its own view once.

Slow-auditor cases (staging in `test/fixtures/DisputeAuditStaging.ts`) release a held bundle or upload after another auditor's kill and replacement landed. The refusal is read from the mined receipt as the lost evidence race: the marker rolls back, no kill goes alone and the event pipeline has no failed block.

Missed-evidence cases hold the uploads of two peers until the evidence period closed. The upload is fatal when only a lower state stands in the window, and ends quietly when the other peer's equal view landed in time. Two cases hold the dispute event instead, so the audit itself ends after the period: the same two ends come before any upload. Two cases repeat this with a leaving peer that started its own dispute first. One case compares a dispute with prepared disputes through the chain's reduction, without an upload.

Fatal cases check an upload that the chain refuses with an error that no handler takes, with a reason string, or without revert data, and an auditor that cannot build its own dispute. With a decodable refusal the kill of the bundle still lands; without revert data the whole bundle reverts. `dispute()` rejects, no kill goes alone, and after an upload refused with an unhandled error or a reason string the proof stays frozen.

## Tests

- `U127: the initial dispute names a state below the peer's view -> the first audit finds more evidence and the peer's own dispute lands at once`: REQ-DISPUTE-PIPE-6-6FZB9M.T3.P1, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P41
- `U128: the initial dispute already represents the peer's state; a later lower-state dispute compared on its own shows the peer's higher view, and the peer submits its view once`: REQ-DISPUTE-PIPE-6-6FZB9M.T3.P2, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P42
- `the only standing dispute has a lower state, and the upload of the peer's higher view reaches the chain after the evidence period → the dispute is fatal`: REQ-DISPUTE-PIPE-17-F8JXF8.T1.P15
- `another participant's dispute with the same view landed in time → the late upload of that view ends quietly and is not sent again`: REQ-DISPUTE-PIPE-17-F8JXF8.T1.P16
- `the audit of the only standing dispute, with a lower state, ends after the evidence period → fatal before any upload: the reduction would miss the auditor's higher view`: REQ-DISPUTE-PIPE-17-F8JXF8.T1.P20
- `the evidence upload of the only higher view is refused at submission, the auditor unable to pay its fee, and its resend runs after the evidence period → the resend uploads nothing and is fatal: the reduction would miss the auditor's higher view`: REQ-DISPUTE-PIPE-4-3YVDSA.T1.P27
- `a force-join dispute that joins the waiting resend of a refused evidence upload of the only higher view, run after the evidence period → the resend uploads nothing and is fatal as for the evidence upload alone: not every joined attempt is a force join`: REQ-DISPUTE-PIPE-4-3YVDSA.T1.P29
- `the evidence upload of the only higher view, bundled with a stored fraud proof, is refused at submission, the auditor unable to pay its fee, and its resend runs after the evidence period → no upload is sent: the fraud proof goes alone and slashes its offender, and the missed deadline is fatal: the reduction would miss the auditor's higher view`: REQ-DISPUTE-PIPE-4-3YVDSA.T1.P28
- `the audit of the only standing dispute, with a lower state, ends after the evidence period while the auditor holds a stored fraud proof → no upload is sent: the fraud proof goes alone and slashes its offender, and the missed deadline is fatal`: REQ-DISPUTE-PIPE-4-3YVDSA.T1.P30
- `the audits end after the evidence period and another participant's dispute carried the same view in time → they end quietly and nothing is uploaded`: REQ-DISPUTE-PIPE-17-F8JXF8.T1.P21
- `a leaving peer's first dispute carries the only higher view and reaches the chain after the evidence period of another peer's lower dispute → the dispute is fatal`: REQ-DISPUTE-PIPE-17-F8JXF8.T1.P17
- `a leaving peer's late first dispute, whose view another participant's dispute carried in time → it ends quietly although its self-removal is missing`: REQ-DISPUTE-PIPE-17-F8JXF8.T1.P18
- `the latest block and the timeout of a refused dispute stand in two disputes → its view is missing next to either one alone and not next to both; another proof of the same timeout is no difference`: REQ-DISPUTE-PIPE-17-F8JXF8.T1.P19
- `U129: the initial dispute is invalid -> the auditor's kill and its own dispute go in one transaction, kill first, carrying the killed submitter's slash, and land without another valid dispute`: REQ-DISPUTE-PIPE-6-6FZB9M.T3.P3, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P43
- `a peer that already disputed audits an invalid dispute -> its kill goes out alone and lands`: UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P16
- `a peer learns of a kill but not of the slash made with it, live and through event catch-up → it neither blacklists nor disconnects the killed submitter and marks no slash; the slash event alone does`: none
- `U129: the replacement counts the killed submitter's slash -> before the bundle lands that slash is not on chain; the bundle lands the kill first and a fresh audit of the replacement passes`: REQ-DISPUTE-PIPE-6-6FZB9M.T3.P4, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P44
- `a slow auditor's kill and dispute come after another auditor's kill and replacement closed the evidence period → the chain takes the satisfied kill and refuses the upload as the lost evidence race: the marker rolls back, no kill goes alone, and its event pipeline stays alive`: REQ-DISPUTE-PIPE-6-6FZB9M.T1.P12, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P48
- `a kill lands while a slow auditor's kill and dispute is in flight → its upload is refused as the lost evidence race, the replacement it queued is not sent once the evidence period closed, and neither stops the node`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P49
- `the chain refuses the upload of a kill-and-dispute bundle with a custom error no dispute handler takes (ErrorDisputerNotMsgSender) → dispute() rejects fatally with our proof still frozen; the kill of the bundle landed and none goes alone`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P53
- `the upload of a kill-and-dispute bundle reverts without revert data → the chain cannot tell it from a lack of gas and reverts the whole bundle: dispute() rejects fatally, nothing of the bundle landed and no kill goes alone`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P54
- `the upload of a kill-and-dispute bundle reverts with a reason string (Error(string)), which no dispute handler takes → dispute() rejects fatally with our proof still frozen; the kill of the bundle landed and none goes alone`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P68
- `an auditor that keeps no provable proof of the fork kills an invalid dispute inside the evidence period → its own dispute is required and cannot be built: dispute() rejects fatally, nothing is uploaded and the kill does not go alone`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P69
