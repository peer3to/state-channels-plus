# balanceInvariant.test.ts

Test file: [test/e2e/disputeValidation/balanceInvariant.test.ts](../../../../../../../test/e2e/disputeValidation/balanceInvariant.test.ts)

## Overview

The suite checks balance audits on a channel with nonzero deposits. An honest dispute passes. Two sequential cases let a pending auditor audit a forged head and a real head in both orders; two concurrent cases hold all walks and release them in both orders. In every order `DisputeInvalidBalanceInvariant` kills the forged dispute once, the real-head disputes stand, the auditor's active proof is unchanged, and only the state of the real head is kept for the reduction. In the control the participants hold the real final block at the forged height: the same counter kills the dispute, and their conflicting-histories proof slashes every signer of both heads.

The colluders' own audits are recorded instead of run, so only the auditor's counters can land. The sequential and concurrent cases use a 15-second evidence time. Blind pending-auditor staging disconnects the auditor before the participants finalize the withheld head, so neither gossip nor sync delivers it. The chain join and the real audit still run, the tests assert that the auditor never finalized that head, and the returned handle reconnects it.

## Tests

- `an honest dispute with nonzero genesis deposits passes the local balance invariant`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-2-7H4K2D.P3, UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-1-DQQPHH.P1, REQ-MIRROR-1-XCY9CB.T2.P1
- `peer 2 uploads a dispute whose committed snapshot breaks the balance invariant, audited by a pending auditor without a final block at the forged head before peer 0's real-head dispute → the forged dispute is killed once with DisputeInvalidBalanceInvariant, the real-head dispute stands, the auditor's active proof is unchanged and the channel reduces to peer 1 and the auditor (forged audited first)`: REQ-DISPUTE-PIPE-5-RZZB48.T4.P11, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P128
- `peer 0's real-head dispute audited first by the pending auditor, then peer 2's forged-head dispute → the forged dispute is killed once with DisputeInvalidBalanceInvariant, the real-head dispute stands, the auditor's active proof is unchanged and the channel reduces to peer 1 and the auditor (real audited first)`: REQ-DISPUTE-PIPE-5-RZZB48.T4.P2, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P129
- `the pending auditor audits the forged-head and two real-head disputes at the same time, the forged walk released first → the forged dispute is killed once with DisputeInvalidBalanceInvariant, both real-head disputes stand, the auditor's active proof is unchanged and the channel reduces to peer 1 and the auditor`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P130
- `the pending auditor audits the forged-head and two real-head disputes at the same time, the real walks released first → the forged dispute is killed once with DisputeInvalidBalanceInvariant, both real-head disputes stand, the auditor's active proof is unchanged and the channel reduces to peer 1 and the auditor`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P131
- `control: the same forged head audited by participants that hold the real final block at that height → DisputeInvalidBalanceInvariant kills it once, and the participants' conflicting-histories proof slashes every signer of both heads`: REQ-DISPUTE-PIPE-5-RZZB48.T4.P1, REQ-DISPUTE-PIPE-5-RZZB48.T4.P5, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P132
