# E2E-KillAndDispute.test.ts

Test file: [test/e2e/E2E-KillAndDispute.test.ts](../../../../../../test/e2e/E2E-KillAndDispute.test.ts)

## Overview

The suite submits invalid disputes and follows the real audit transactions. An auditor's kill and its own dispute land in one transaction, kill first, and the reduction completes from that dispute. A bundle mined after the kill period has no effect: the chain ignores its kill and refuses its upload, and the refusal is not fatal. Two cases send the challenge alone, inside the kill period and after it: the first kills the dispute and slashes its submitter, the second changes nothing and the dispute stays committed.

## Tests

- `E49: an invalid opener is killed and the auditor's own dispute lands in the same transaction, kill first, with the killed submitter's slash as its reason; reduction completes from it`: REQ-DISPUTE-PIPE-6-6FZB9M.T4.P1, INV-ENFDIS-1-1K65DT.T1.P3
- `E49 ext: a kill-then-dispute bundle mined after the kill period → the chain ignores its kill and refuses its upload, whose listed slash was never made; nobody is slashed, nothing more is sent, and the refusal is not fatal`: REQ-DISPUTE-PIPE-5-RZZB48.T3.P1
- `E22: an audit that completes inside the kill window kills the invalid dispute in time: the challenge lands before the period ends and slashes the submitter`: REQ-FP-7-4DD0D7.T7.P1
- `E22: a kill the node refuses at submission, the auditor unable to pay its fee → not fatal and sent again on the next block, and the invalid dispute is not kept meanwhile; once the auditor can pay, the kill lands inside the kill period and slashes the submitter`: REQ-DISPUTE-PIPE-4-3YVDSA.T1.P19
- `E22: a challenge that lands after the kill period ends is ignored: no kill, no slash, and the invalid dispute stays committed`: REQ-DISPUTE-PIPE-5-RZZB48.T3.P2
