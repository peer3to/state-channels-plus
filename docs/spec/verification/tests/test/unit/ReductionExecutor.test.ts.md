# ReductionExecutor.test.ts

Test file: [test/unit/ReductionExecutor.test.ts](../../../../../../test/unit/ReductionExecutor.test.ts)
Exercises: [ReductionExecutor.ts](../../../../implementation/source/src/stateManager/reduction/ReductionExecutor.ts.md)

## Overview

The suite runs reductions on real channels, holds the reduction entry points and starts one attempt by hand through `execOnHost` or releases one peer's reduction task.

Missing-data cases: a participant that lacks the reduced head's state or its inbound run fails fatally and schedules no retry, while the others still reduce. A spectator in the same condition ends without a throw. Neither case challenges another peer's reduction. A dispute committed on chain but missing locally is recovered through event replay before the reduction. An unreadable dispute window defers the attempt, and a re-dispatched dispute log that fails makes the attempt reject with that failure.

Send cases: the reduce is sent alone and the adopt-only post follows. A reduce mined out of gas is sent again and lands (receipt statuses `[0, 1]`). A failed adopt-only post is sent one more time; a second failure surfaces and the reduction stays recorded. A held adopt-only post that the chain refuses because a later reduction is final, or because the successor is disputed, is settled with no retry.

Timeout checks of unrelated writers are suppressed, so no second dispute changes the expected fork.

## Tests

- `inbound run unavailable on a spectator → the attempt aborts it cleanly without a throw, and the participants still reduce`: UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P24
- `reduced head the spectator never received → the attempt aborts it cleanly without a throw, and the participants still reduce`: UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P27
- `someone else's reduction while the run is unavailable → not challenged, no throw`: none
- `reduced head a participant never received → the attempt fails fatally, and the others still reduce`: UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P33
- `inbound run unavailable on a participant → the attempt fails fatally and schedules no retry`: UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P26
- `someone else's reduction while the reduced head is not held → not challenged, no throw`: UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P25
- `unreadable dispute window → the attempt defers instead of aborting`: none
- `a re-dispatched dispute log that fails → the attempt rejects with that failure`: none
- `unreadable dispute window → the reduction is not challenged`: none
- `the reduce lands alone and a failed adopt-only post is retried once → the chain adopts the reduced fork`: UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P17
- `the reduce is mined out of gas and its resend lands → the reduced fork is adopted and nothing is reported as failed`: UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P19
- `the adopt-only post and its one retry both fail, with another request while the retry is pending → that request posts nothing, no third attempt, the failure surfaces, the reduce stays recorded`: UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P18
- `a new adoption request after the post and its retry both failed → one more post, and the chain adopts the reduced fork`: UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P36
- `a held adoption of the successor refused because a later reduction is final → settled, not retried`: UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P21
- `a held adoption of the successor refused because the successor is disputed → settled, not retried`: UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P22
- `committed dispute missing locally → recovers via event replay, then reduces`: UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P2
- `a reduce the node refuses at submission, the reducer unable to pay its fee, is logged and not fatal and is sent again on the next block; once the reducer can pay, the resend lands and the chain adopts the reduced fork`: UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P37
- `a reduce the node refuses at submission whose result another reducer lands meanwhile → the resend is not sent, and nothing fails`: UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P38, REQ-DISPUTE-PIPE-4-3YVDSA.T1.P20
- `a fork adoption post the node refuses at submission, the reduce having left the reducer unable to pay its fee, is logged and not fatal and is sent again on the next block keeping its retry: the resend fails for another reason and is retried once after chainFallbackTime; once the reducer can pay, the chain adopts the reduced fork`: UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P39, REQ-DISPUTE-PIPE-4-3YVDSA.T1.P23
- `a reduce mined without revert data whose resend the node refuses at submission, the reducer unable to pay its fee, is logged and not fatal: no fork adoption post follows, and the reduce is sent again on the next block; once the reducer can pay, the chain adopts the reduced fork`: UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P40, UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P50
