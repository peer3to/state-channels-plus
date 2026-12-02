# E2E-DisputeConflictsWithFinalState.test.ts

Test file: [test/e2e/disputeValidation/E2E-DisputeConflictsWithFinalState.test.ts](../../../../../../../test/e2e/disputeValidation/E2E-DisputeConflictsWithFinalState.test.ts)

## Overview

Audits conflicting final heads from real peers, including a pending auditor. Checks conflict counters and the resulting dispute kills and slashes. After each kill, the peers that observed it mirror exactly the on-chain slash set in their local diamonds, and Charlie has not blacklisted a disputer the kill did not slash. In the control case every sync of pending Charlie after his first one fails, so the anchor post does not bring him to the anchor state.

## Tests

- `the colluders' omitted-data dispute that forks right after the chain anchor is killed on chain by pending Charlie's DisputeConflictsWithFinalState from his own final state at a tail block of their last milestone, and exactly the colluders that signed that block or a block linked after it are slashed; the colluder that signed none of them is not`: REQ-FP-7-4DD0D7.T5.P20, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P195
- `the colluders' omitted-data dispute also carries a forged final point at pending Charlie's final height as the first block of an earlier milestone, authored by colluder 1 and confirmed by colluder 2 → its counter slashes nobody, since the chain cannot check that milestone's threshold; Charlie's DisputeConflictsWithFinalState kill lands at the tail block of the last milestone instead and slashes exactly its signers and those of the blocks linked after it, not colluder 2`: REQ-FP-7-4DD0D7.T11.P22
- `control: the participants' real history from the chain anchor, audited by a pending auditor that holds no conflicting final block and lacks the anchor state → no conflict counter, the tail is not judged: no throw, no counter, true`: REQ-SP-9-RNXP56.T4.P5, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P38
