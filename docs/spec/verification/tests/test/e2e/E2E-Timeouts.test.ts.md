# E2E-Timeouts.test.ts

Test file: [test/e2e/E2E-Timeouts.test.ts](../../../../../../test/e2e/E2E-Timeouts.test.ts)

## Overview

The suite exercises liveness enforcement end to end through the `MathTestSession` harness: a peer
whose turn it is to author stalls (via `timeoutSetup` staging) or is disconnected, and the
remaining peers must detect the missed slot, post calldata when the chain-fallback path demands
it, and open timeout disputes. The oracles are harness-level observations: which peers initiated
and committed disputes (`dispute.initiatedWait`/`didNotInitiate`/`committedWait`), whether
calldata was posted on-chain, which participant each peer recorded in `TimeoutStorage`
(`storedTimeout`), and continued sync among survivors. The junk-calldata tests drive the forced
timeout: rejected calldata at the next height indicts its poster, while junk calldata at the
current height combined with a silent next author times out the non-authoring peer on every
observer. A liveness test confirms a mid-transaction disconnect of a non-author neither stalls the
survivors nor spawns a dispute. Dispute content validation is owned by the disputeValidation
suites. After atomization, the one-scenario timeout-detection permutations this suite drives end
to end — the self skip, the normal timeout claim, and the forced claim on a calldata commitment
without an accepted block — are assigned below; the scheduling-boundary permutations (due-time
boundaries, predecessor-post reschedules, per-fork retention) remain with the dedicated
`StateManager`/`TimeoutStorage` unit suites, whose oracles they need. In the previous-producer mismatch case, the predecessor posts another block at its height while the observer's first upload is held: the real contract refuses the upload, and the rebuilt timeout with the posted state commits. In the late-post case, the predecessor posts its block after the next writer's deadline: the chain refuses the post, and the timeout commits unchanged. In the late-learned cases the predecessor posts in time and the observer's post event is held. One holds the observer's check at its window read, delivers the post there and compares the only claim's minimum with the post. The other opens a real window between the two deadlines and runs the check with the post stored and not applied.

## Tests

- `should handle timeout when next peer to write does not author a block`: UNIT-TEST-STATE-MANAGER-3-32QM46.P5
- `should demonstrate timeout creates disputes`: UNIT-TEST-STATE-MANAGER-3-32QM46.P3
- `should handle timeout when non-author peer disconnects (calldata posting)`: none
- `should handle timeout when author peer disconnects`: none
- `should create forced timeout when peer posts junk calldata that is rejected`: UNIT-TEST-STATE-MANAGER-3-32QM46.P6
- `junk calldata lands while the timeout dispute is in flight → the pipeline rejects it and the forced timeout commits`: REQ-DISPUTE-PIPE-12-F85KF2.T1.P2
- `authentic junk failing its state transition is posted while the timeout dispute is in flight → the frozen disputers force the timeout and prove no fault`: REQ-DISPUTE-PIPE-12-F85KF2.T1.P8
- `authentic calldata not linked to the head, posted at the writer's own turn → the forced timeout commits and no honest peer is slashed`: REQ-DISPUTE-PIPE-12-F85KF2.T1.P3, UNIT-TEST-CALLDATACOMMITTED-STRATEGY-1-24K7DZ.P22
- `bad-signature junk posted for the writer's next turn, then silence at that turn → the forced timeout commits`: REQ-DISPUTE-PIPE-12-F85KF2.T1.P7
- `should handle timeout when previous peer posted junk calldata and next peer doesn't author block`: none
- `M6 the predecessor posts another block at its height while the timeout uploads → the chain refuses the upload, and the rebuilt timeout commits`: REQ-DISPUTE-PIPE-10-BT8YAR.T1.P18
- `M7 the predecessor posts its block after the next writer's deadline → the chain refuses the post, and the timeout goes out unchanged`: REQ-DISPUTE-PIPE-10-BT8YAR.T1.P20
- `M8 the observer learns the predecessor's post while it builds the timeout → the check runs again with the moved deadline, and only that timeout goes out`: REQ-DISPUTE-PIPE-10-BT8YAR.T1.P27
- `M9 a window opened before the deadline the predecessor's post moved → the observer stores no timeout, checks no more and uploads nothing`: REQ-DISPUTE-PIPE-10-BT8YAR.T1.P23
- `should maintain liveness when peer disconnects mid-transaction`: none
