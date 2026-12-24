# DisputeLatestStateAudit.ts

> **Source:** [src/stateManager/dispute/DisputeLatestStateAudit.ts](../../../../../../../src/stateManager/dispute/DisputeLatestStateAudit.ts)

## Requirements

- [`REQ-DISPUTE-PIPE-2-MJRJV1` (Ordered complete verification)](../../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-2-mjrjv1)
- [`REQ-DISPUTE-PIPE-5-RZZB48` (Mirrored canonical audit)](../../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-5-rzzb48)
- [`REQ-FP-7-4DD0D7` (A valid dispute fraud proof applied before the kill-period end marks the…)](../../../../../specification/disputes/fraud-proofs.md#req-fp-7-4dd0d7)
- [`REQ-DIS-11-WQK8P2` (A dispute MUST list on-chain slashes only of participants of its latest state…)](../../../../../specification/disputes/disputes.md#req-dis-11-wqk8p2)

## UNIT-TEST-DISPUTE-LATEST-STATE-AUDIT-1-A5KVT7

Balance invariant of a state below the chain's outbound head

- Setup: Audit a dispute whose latest state is right, short by one withdrawn unit, or does not conserve the deposits, after later withdrawals moved the chain's outbound head; the auditor holds or lacks the outbound block between the two heads
- Oracle: `DisputeInvalidBalanceInvariant` is stored exactly when the auditor can prove a wrong total, and it carries the outbound blocks between the two heads

- [x] `UNIT-TEST-DISPUTE-LATEST-STATE-AUDIT-1-A5KVT7.P1` — a right state with later withdrawals on chain is not accused
- [x] `UNIT-TEST-DISPUTE-LATEST-STATE-AUDIT-1-A5KVT7.P2` — a state one unit short at its own outbound head: the counter carries the outbound block between the two heads, and the chain kills the dispute and slashes its disputer
- [x] `UNIT-TEST-DISPUTE-LATEST-STATE-AUDIT-1-A5KVT7.P3` — the same state without the outbound block between the two heads: no accusation
- [x] `UNIT-TEST-DISPUTE-LATEST-STATE-AUDIT-1-A5KVT7.P4` — a state that does not conserve the deposits, without the outbound block between the two heads: `DisputeInvalidBalanceInvariant`
