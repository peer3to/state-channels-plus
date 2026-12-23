# E2E-AuditingDataAvailability.test.ts

Test file: [test/e2e/disputeValidation/E2E-AuditingDataAvailability.test.ts](../../../../../../../test/e2e/disputeValidation/E2E-AuditingDataAvailability.test.ts)

## Overview

The suite audits omitted and posted data from participant and pending peers with different local holdings. With omitted data, an auditor replays the unfinalized tail from the anchor state or from its own final head and accepts the dispute. The omission is allowed when the last milestone holds block zero, because the genesis state is known; a later check then decides the case. A missing signature of a pending participant makes the data required, and the availability counter comes before every later check. With posted data, a valid dispute is accepted, and a posted latest snapshot that breaks the balance invariant is killed.

Pending-join staging publishes the snapshot before the join, and both before the tail. The anchored tail fixture uses a 10-second `p2pTime` for that setup.

Blind pending-auditor staging disconnects the auditor before the participants finalize the withheld head, so neither gossip nor sync delivers it. The chain join and the real audit still run, the tests assert that the auditor never finalized that head, and the returned handle reconnects it.

## Tests

- `E11: a participant holding only the anchor state replays the unfinalized tail and accepts the dispute`: REQ-SP-9-V7XH7J.T6.P7, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P79
- `E11: a pending participant holding only the anchor state replays the unfinalized tail and accepts the dispute`: REQ-SP-9-V7XH7J.T6.P8, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P80
- `E12: with no anchor in the last milestone, a participant and a pending participant that never received the tail reconstruct the latest state from their own final head and accept the omitted-data dispute`: REQ-SP-9-V7XH7J.T6.P9, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P81
- `E13: a participant never signed → the last milestone holds the genesis block zero, omitting auditing data is allowed and the later invalid-state-proof check kills the dispute`: REQ-FP-7-4DD0D7.T7.P15, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P82
- `E13: the pending participant never signed → the availability counter kills the dispute before the later latest-state check`: REQ-FP-7-4DD0D7.T7.P16, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P83
- `E14: auditors audit a valid dispute with the posted data and accept it`: REQ-SP-9-V7XH7J.T6.P10, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P84
- `E14: the posted latest snapshot breaks the balance invariant; a pending auditor without a final block at the forged head → DisputeInvalidBalanceInvariant kills the dispute`: REQ-FP-7-4DD0D7.T7.P17, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P85
