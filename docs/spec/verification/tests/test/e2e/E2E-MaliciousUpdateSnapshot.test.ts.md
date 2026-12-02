# E2E-MaliciousUpdateSnapshot.test.ts

Test file: [test/e2e/E2E-MaliciousUpdateSnapshot.test.ts](../../../../../../test/e2e/E2E-MaliciousUpdateSnapshot.test.ts)

## Overview

The suite attacks `updateStateSnapshotSameFork` with colluded snapshots built through the
harness's `byzantine.postFraudulentSnapshot` mutator, which lets a test rewrite the snapshot data
and outbound message block before the (otherwise honest) posting flow submits them on-chain. Two
tests assert the contract-side guards via decoded custom errors: an outbound exit inflated beyond
total deposits reverts with `CantWithdrawMoreThanDeposits` carrying both the funded deposit total
and the forged withdrawal total, and an outbound block whose message
sum exceeds the snapshot's claimed `totalWithdrawals` reverts with
`ErrorOutboundMessageBlocksInvalid`. The third test covers the case the contract cannot see: all
peers collude on a state-machine state with one balance inflated by 1 and the snapshot (committing
only the state hash) lands on-chain. No colluder's own record holds that snapshot, so each one's
re-root to it is a conflict and each participant aborts. A fresh spectator then connects with no
live peer: it aborts and never installs a state. The colluders are not queried after their abort.
Since no live peer serves the inflated state, the spectator no longer reaches the sync's
balance-invariant check, and `REQ-SYNC-2-TNT4F4.T1.P2` has no test here. Oracles are decoded revert
names, the on-chain snapshot commitment, the colluders' aborts and the spectator's abort, closed
host and zero state installs; the dispute-side balance-invariant check is owned by
`test/e2e/disputeValidation/balanceInvariant`.
The two revert tests exercise only the beyond-cap side of their bounds, so boundary-sweep
permutations (exact cap, zero, maximum) stay unassigned.
The third case spawns its spectator spawn-only (`createSpectatorPeer`, `connectSpectator`) after
the colluders abort, and keeps the created spectator's root handle so its abort cleanup stays
observable after its port closes.

## Tests

- `colluded over-withdrawal → updateStateSnapshotSameFork reverts with CantWithdrawMoreThanDeposits`: INV-MSG-4-6E5G7V.T1.P3, INV-LIF-5-ENQB91.T1.P3
- `outbound block messages sum exceeds snapshot.totalWithdrawals → updateStateSnapshotSameFork reverts with ErrorOutboundMessageBlocksInvalid`: INV-MSG-3-PCR3KT.T1.P3
- `colluded inflated stateMachineState balance → updateStateSnapshotSameFork succeeds, every colluder aborts on its own re-root conflict, and a spectator aborts without installing a state`: REQ-PROOFSTORE-4-XB8Z9W.T2.P1
