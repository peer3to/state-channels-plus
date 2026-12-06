# ReductionExecutor.test.ts

Test file: [test/unit/ReductionExecutor.test.ts](../../../../../../test/unit/ReductionExecutor.test.ts)
Exercises: [ReductionExecutor.ts](../../../../implementation/source/src/stateManager/reduction/ReductionExecutor.ts.md)

## Overview

A single regression test for the reduction path's dispute-recovery gap: a dispute commitment can
land on-chain before the observer's `onDisputeCommitted` handler stores the struct, and
`tryReduce` firing in that gap used to throw "Missing Dispute in storage". The test runs a real
4-peer channel through the harness session, holds every reduction entry point and the observer's
incoming dispute-committed events, stages a genuine invalid-transition dispute from the other
peers, waits out the kill period, and then calls `reductionManager.tryReduce` by hand via
`execOnHost`. The oracles assert the staged gap is real (at least one on-chain window commitment
missing locally), that `tryReduce` recovers via `EventSyncService.loadSynchronizedWindowCommitments` instead
of throwing, that every commitment is stored afterwards, and — the substantive check — that
`getSyncedForkDisputes` hands reduction the complete on-chain window, not just the subset whose
events arrived; the released peers then complete the reduction for real. The other planned
executor permutations (concurrent convergence, empty-window escalation, supersession, provider
failure) are not exercised here and remain with the dispute e2e flows or unassigned.
The case where someone else's reduction meets an unavailable run stages the lagging peer as a synced
spectator: a participant's audit of the window throws on the unavailable run, so only a spectator reaches
the reduction check with it missing. It is not challenged, while a participant that holds the run
challenges the same claim.

Adoption-retry cases suppress unrelated writer timeout checks before releasing the reduction. The successor stays idle while adoption is deliberately failed and retried; no second timeout dispute changes the expected target fork. The exact chain fork and two-attempt assertions remain.

The failed re-dispatch case makes every re-dispatched dispute log fail in its handler and checks that
the attempt rejects with that handler failure and leaves the fork unchanged. It retains its event and
reduction-timer holds until harness disposal, so late on-chain events cannot restart a reduction during
teardown.

The out-of-gas resend case stages a reducible disputed fork, suppresses timeout checks, and
installs `underfundFirstReducePost` on the reducer: its first reduce multicall is sent with gas
for its calldata and little else, so it is mined and reverts out of gas, and later sends run for
real. After the reduction tasks are released, the test waits until the chain snapshot leaves the
source fork, asserts that the chain fork equals the reduced fork the chain records for the source
fork, and settles detached work, which fails the test on any rejected detached promise. It also reads
the recorded reduce receipts: their statuses are `[0, 1]`, so the first send was mined with a failure
and the resend was mined successfully. The adoption on the chain is the oracle that the executor
treated the mined resend as mined.

The settled-adoption cases stage a reducible disputed fork that only peer 0 reduces, with every timeout check suppressed. Peer 0's multicalls are recorded and its adopt-only post is parked at its send after it was prepared against the successor fork; peer 0's reduction timers are held again so it never reduces the successor. A successor participant other than peer 0 and the next writer broadcasts an invalid block, and the honest participants open the successor's dispute window. The disputed-fork case releases the post at once. The not-latest-fork case first lets another honest participant reduce the successor and waits until that reduction's challenge period expired, so the parked post targets an older fork the chain reaches on its way to the later one. Each case asserts the real revert name from the released send, settles detached work with no error, finds no `adoptReducedFork-*` retry scheduled and exactly one adopt-only post recorded, and reads the chain snapshot still on the source fork.

Two cases hand-drive the reduction of a synced spectator without reduce data, with its own reduction entry points held: one cut off before the window's reduced head, one whose applied inbound run is unavailable. Each attempt returns without a throw, leaves the spectator OPENED and its runtime closes, while the participants still reduce. Another reducer's committed reduction is not challenged by such a spectator. The participant case holds a participant's InboundMessagesProcessed handler, records its dispute audit instead of running it (the audit would throw on the unavailable run) and suppresses its own dispute; the hand-driven attempt returns without a throw, the participant stays PARTICIPATING with its runtime open, and a `reduction-<fork>` task is scheduled `chainFallbackTime` out.

## Tests

- `inbound run unavailable on a spectator → the attempt aborts it cleanly without a throw, and the participants still reduce`: UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P24
- `someone else's reduction while the run is unavailable → not challenged, no throw`: none
- `reduced head the spectator never received → the attempt aborts it cleanly without a throw, and the participants still reduce`: UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P27
- `inbound run unavailable on a participant → the attempt reschedules after chainFallbackTime, the participant keeps its status`: UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P26
- `someone else's reduction while the reduced head is not held → not challenged, no throw`: UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P25
- `unreadable dispute window → the attempt defers instead of aborting`: none
- `a re-dispatched dispute log that fails → the attempt rejects with that failure`: none
- `unreadable dispute window → the reduction is not challenged`: none
- `the reduce lands alone and a failed adopt-only post is retried once → the chain adopts the reduced fork`: UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P17
- `the reduce is mined out of gas and its resend lands → the reduced fork is adopted and nothing is reported as failed`: UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P19
- `the adopt-only post and its one retry both fail → no third attempt, the failure surfaces, the reduce stays recorded`: UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P18
- `a held adoption of the successor refused because a later reduction is final → settled, not retried`: UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P21
- `a held adoption of the successor refused because the successor is disputed → settled, not retried`: UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P22
- `committed dispute missing locally → recovers via event replay, then reduces`: UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P2
- `a reduce the node refuses at submission, the reducer unable to pay its fee, is logged and not fatal and is sent again on the next block; once the reducer can pay, the resend lands and the chain adopts the reduced fork`: UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P28
- `a reduce the node refuses at submission whose result another reducer lands meanwhile → the resend is not sent, and nothing fails`: UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P29, REQ-DISPUTE-PIPE-4-3YVDSA.T1.P20
- `a fork adoption post the node refuses at submission, the reduce having left the reducer unable to pay its fee, is logged and not fatal and is sent again on the next block keeping its retry: the resend fails for another reason and is retried once after chainFallbackTime; once the reducer can pay, the chain adopts the reduced fork`: UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P30, REQ-DISPUTE-PIPE-4-3YVDSA.T1.P21
- `a reduce mined without revert data whose resend the node refuses at submission, the reducer unable to pay its fee, is logged and not fatal: no fork adoption post follows, and the reduce is sent again on the next block; once the reducer can pay, the chain adopts the reduced fork`: UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P31
