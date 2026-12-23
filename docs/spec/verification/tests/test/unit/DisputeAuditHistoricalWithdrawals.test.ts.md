# DisputeAuditHistoricalWithdrawals.test.ts

Test file: [test/unit/DisputeAuditHistoricalWithdrawals.test.ts](../../../../../../test/unit/DisputeAuditHistoricalWithdrawals.test.ts)

## Overview

The suite audits a dispute whose committed outbound head is behind the chain's outbound head, because later withdrawals landed on chain. The auditor computes the withdrawn sum at the committed head from the outbound blocks between the two heads. Cases cover an honest state, a state that claims one unit less withdrawn (with and without the outbound block in the auditor's store) and a state that does not conserve the deposits. The accusing case also reads the evidence of the stored `DisputeInvalidBalanceInvariant` proof, the kill on chain and the slash of the disputer.

## Tests

- `later withdrawals on chain, the auditor holds the outbound block between the two heads -> the honest state is not accused`: UNIT-TEST-DISPUTE-LATEST-STATE-AUDIT-1-A5KVT7.P1
- `the state claims one unit less withdrawn than the chain at the committed head -> DisputeInvalidBalanceInvariant carries the outbound block between the two heads, and the chain kills the dispute and slashes its disputer for it`: REQ-FP-7-4DD0D7.T3.P99, UNIT-TEST-DISPUTE-LATEST-STATE-AUDIT-1-A5KVT7.P2
- `the same state, but the auditor does not hold the outbound block between the two heads -> no accusation`: UNIT-TEST-DISPUTE-LATEST-STATE-AUDIT-1-A5KVT7.P3
- `the auditor does not hold the outbound block between the two heads, but the state does not conserve the deposits -> DisputeInvalidBalanceInvariant`: UNIT-TEST-DISPUTE-LATEST-STATE-AUDIT-1-A5KVT7.P4
