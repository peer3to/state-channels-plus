# AtomicDisputeSubmission.test.ts

Test file: [test/unit/AtomicDisputeSubmission.test.ts](../../../../../../test/unit/AtomicDisputeSubmission.test.ts)

## Overview

Five cases check when `dispute()` sends a dispute. Without a reason of its own, a dispute is sent only when this node knows a dispute window of the fork: with no known window nothing is uploaded and the peer cooperates again, with a known window the dispute goes out as a counter-view. A dispute whose timeout the chain refuses as too early keeps the timeout and the freeze and waits as a whole, also when it has another reason; a window that opens meanwhile ends the wait. The oracles read the recorded uploads and scheduled uploads, the stored timeout, the decoded dispute input and the peer's freeze.

## Tests

- `a dispute without a reason of its own and no known window is not sent, and cooperation resumes`: UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P27
- `a dispute without a reason of its own joins a window this node knows of: it is sent as a counter-view`: UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P28
- `a too-early timeout refusal keeps the timeout and the freeze; the same dispute waits for the time the chain names`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P66
- `a too-early timeout refusal of a dispute with another reason → the whole dispute waits, its timeout included`: REQ-DISPUTE-PIPE-17-F8JXF8.T1.P22, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P67
- `a window opens while a dispute with a too-early timeout waits → the dispute goes out at once`: REQ-DISPUTE-PIPE-17-F8JXF8.T1.P25
