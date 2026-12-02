# balanceInvariant.test.ts

Test file: [test/e2e/disputeValidation/balanceInvariant.test.ts](../../../../../../../test/e2e/disputeValidation/balanceInvariant.test.ts)

## Overview

The forged-head case uses the approved 15-second evidence window for the balance-invariant audit.

The suite checks balance audits and conflicting final blocks on a channel with nonzero deposits.
Peer 2 uploads a dispute whose committed snapshot breaks the balance invariant. A pending auditor
that holds no final block at the forged head kills it with `DisputeInvalidBalanceInvariant`, and the
honest peers store that fraud proof. In the control, participants that hold the real final block at
that height kill the same forged head with `DisputeConflictsWithFinalState`, which slashes exactly
the three participants, who signed both heads. An honest dispute with nonzero genesis deposits
passes the local balance invariant.

Blind pending-auditor staging persistently disconnects the auditor before the participants finalize the withheld head. This excludes both gossip and sync delivery; the chain join and real audit still run, and tests retain the assertion that the auditor never finalized that head. The returned restoration handle explicitly reconnects it.

## Tests

- `an honest dispute with nonzero genesis deposits passes the local balance invariant`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-2-7H4K2D.P3, UNIT-TEST-LOCAL-DIAMOND-2-G8M3VQ.P1, REQ-MIRROR-1-XCY9CB.T2.P1
- `peer 2 uploads a dispute whose committed snapshot breaks the balance invariant; a pending auditor without a final block at the forged head → DisputeInvalidBalanceInvariant kills it`: REQ-DISPUTE-PIPE-5-RZZB48.T4.P1, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P128
- `control: the same forged head audited by participants that hold the real final block at that height → DisputeConflictsWithFinalState kills it and slashes exactly the three participants, who signed both heads`: REQ-DISPUTE-PIPE-5-RZZB48.T4.P5, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P132
