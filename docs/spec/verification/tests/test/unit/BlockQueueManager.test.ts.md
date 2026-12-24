# BlockQueueManager.test.ts

Test file: [test/unit/BlockQueueManager.test.ts](../../../../../../test/unit/BlockQueueManager.test.ts)
Exercises: [BlockQueueManager.ts](../../../../implementation/source/src/stateManager/ingest/BlockQueueManager.ts.md)

## Overview

Real sessions and domain objects exercise the public component or network boundary. The assertions check the state, counts, side effects and failure outcomes named below. Supporting fixtures trigger production methods; they do not replace protocol logic.

Harness sessions with real peers, real chain and the real queue: the suite proves that a work item
proved committed on the base layer keeps the chain-committed validation context for as long as it
is in the queue. The first case parks the observer's queue drain, has the next writer post
authentic calldata whose `previousBlockHash` does not link to the head, then injects the same block
as a gossip copy attributed to another peer, so one entry carries both copies. Releasing the drain
must produce both consequences at once: the gossip source is blacklisted (the live consequence for
a malformed link) and a `timeoutParticipantAfterPostedBlockRejected` check is requested for the
poster (the chain-only consequence) — a pair only the merged chain-committed routing can produce.
The second case posts the same kind of calldata for a height above the next one: nothing is
requested while the entry is parked above the head, and after one honest block is authored the
restored entry is judged in the same context and the request appears. Timeout scheduling itself is
recorded rather than run, so no dispute is submitted by either case.

A shutdown case runs host-side on a live peer with a future queued block. The
peer aborts with its teardown held after the disposal cut-off and before the runtime's releases; the real
queue timeout then fires and probes its source in the aborted runtime (one sync request), and
the source's spectate request count stays at zero one second later. Any detached failure fails the
test through the session teardown.

A drain case holds a fresh spectator's sync with the channel tip in its payload, suppresses its
queue timeouts, and ingests a copy of that tip and of the next block authored meanwhile; both queue
on the spectator's unsynced fork. Released, the sync stores the tip and its drain dequeues the stored
copy; the spectator must still apply the next block and hold no queued entry for it.

The past-block cases (staging in `test/fixtures/PastBlockStaging.ts`) run on an observer that finalized blocks one to
three and pruned the ones below its final point, so a height below the next one is empty. The genuine pruned block,
re-ingested as a network copy, is dropped at intake: not queued or stored, no sync request, no blacklist, no
fraud proof. A full copy of the stored block 2, whose stored copy keeps only its author's signature, still merges
its confirmation signatures. A crafted live entry at the empty height, run through `onBlockConfirmation`
(`runBlockIngest`), is settled before validation: no deviation hook fires, nothing is restored, disconnected or
disputed. The same entry under the dispute strategy is ignored the same way.

Two more past-block cases cover the queue expiry and the restore. An early requester whose gossip
is dropped holds no block after three final blocks; its queue timeouts, queued-entry executions and
queue drains are held. The genuine block 1, ingested from its author, queues above the next height 1. The requester then installs peer 0's served compact sync proof: the next height is 4 and the
queued height holds no block, while the entry is still queued. Run, the held queue timeout drops the entry
itself: no queued execution is scheduled, no sync request is recorded, the entry is not queued or
stored, and no peer is blacklisted or has a fraud proof. In the second case the entry is dequeued
and handed to the real `restoreQueuedEntry`, as a strategy hook does: it is processed with the
connection kept, it is not queued again, and no second queue timeout is armed. Without the past
check at expiry the entry goes to queued execution; without it at restore the entry is queued
again.

Two cases stage a real window still in its kill period, through which a source or an absent sender proves its fork.
The sync gives no verdict: the peer is asked once, is not blacklisted, and the block is not queued.

The freeze cases commit a dispute on the current fork while blocks are queued or arrive. No queue timeout runs
while the fork is frozen; an unfreeze gives each block a full agreement time, and a reduction clears the queue. An
absent sender is asked once and its block is not queued without a proof.

The failed-read cases let one chain read of the queue timeout, the drain, the validation or the intake fail, by no
answer, a revert or an internal error. The oracles are the fatal report, the queue, and the source's
blacklist state. An internal failure of the intake's eligibility refresh is fatal too.

The waiting cases stage three states of the queue.

- Milestone bound: the observer's bound is lowered to three blocks and one participant is offline. The next writer's block is posted or expires.
- Freeze: the peer's own dispute marker, or its real dispute held in construction, pauses the fork. The marker is then dropped.
- Absent sender: a synced spectator sends a block, and its join lands while the observer checks its proof. Normal validation is shown with a
  second block of one author at one height. The frozen case ends while the block waits.

## Tests

- `a queue timeout firing after the runtime aborted sends its source no probe`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P43
- `a block on the current fork frozen as disputed, from a sender absent from the membership view → the sender must prove it first, as on an undisputed fork: one sync, and with no proof it is not queued, with no blacklist`: REQ-BLOCK-PIPE-12-Z0T6BY.T1.P7, UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P72
- `a participant's block whose fork is frozen as disputed between its sender admission and the intake's queue write → queued: the freeze keeps the fork's queue for the unfreeze`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P73
- `an internal failure of the queue timeout's disputed-fork check, no failed chain read → fatal through the runtime's error funnel; the entry is not put back and its source gets no verdict`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P74, REQ-BLOCK-PIPE-6-XQ0RTT.T1.P10
- `a queue timeout's disputed-fork chain read that no RPC provider answers → fatal through the runtime's error funnel; the entry is not put back for a recheck and its source gets no verdict`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P63, REQ-MIRROR-6-0WSB4V.T2.P13
- `a queue drain's disputed-fork chain read that no RPC provider answers → fatal through the runtime's error funnel; the dequeued block is not put back and its source gets no verdict`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P62
- `a queue drain's disputed-fork read that reverts, an internal failure → fatal through the runtime's error funnel; the dequeued block is not put back and its source gets no verdict`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P75, REQ-BLOCK-PIPE-6-XQ0RTT.T1.P11
- `a disputed-fork check that passes in the queue drain and gets no answer from any RPC provider in the block's validation → fatal through the runtime's error funnel; the dequeued block is not put back and no further drain follows`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P64, REQ-MIRROR-6-0WSB4V.T2.P12
- `a block confirmation that fails with an error that is no chain read → fatal through the runtime's error funnel; the dequeued block is not put back and no further drain follows`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P66
- `a commitment read of the block's validation that no RPC provider answers → fatal through the runtime's error funnel; the dequeued block is not put back and not applied`: REQ-MIRROR-7-W4ADP7.T1.P6
- `a timestamp check of the block's validation that no RPC provider answers → fatal through the runtime's error funnel; the dequeued block is not put back and not applied`: REQ-MIRROR-7-W4ADP7.T1.P7
- `a calldata recovery read of the block's validation that no RPC provider answers → fatal through the runtime's error funnel; the dequeued block is not put back and not applied`: REQ-MIRROR-7-W4ADP7.T1.P62
- `an inbound message block check of the block's validation whose chain read no RPC provider answers → fatal through the runtime's error funnel; the dequeued block is not put back and not judged`: REQ-MIRROR-7-W4ADP7.T1.P40
- `an author check whose chain read of the participants fails throws a chain read failure, and answers when the read does`: REQ-MIRROR-7-W4ADP7.T1.P41
- `an author check whose chain read of the participants reverts is an answer: the revert propagates`: REQ-MIRROR-7-W4ADP7.T1.P42
- `the participant strategy's wrong-genesis read of the chain's snapshot that gets no answer fails with the chain read failure`: REQ-MIRROR-7-W4ADP7.T1.P47
- `the participant strategy's wrong-genesis read of the chain's snapshot that reverts is an answer: the revert propagates`: REQ-MIRROR-7-W4ADP7.T1.P48
- `the spectating strategy's wrong-genesis read of the chain's snapshot that gets no answer fails with the chain read failure`: REQ-MIRROR-7-W4ADP7.T1.P49
- `the spectating strategy's wrong-genesis read of the chain's snapshot that reverts is an answer: the revert propagates`: REQ-MIRROR-7-W4ADP7.T1.P50
- `a timestamp check of the block's validation that reverts is an answer, not a chain read failure: the executor throws the revert, which is fatal as any internal failure, and the dequeued block stays out of the queue`: REQ-MIRROR-7-W4ADP7.T1.P8
- `a drain that dequeues a stored copy still drains the queued next block`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P47
- `a source probe whose proof goes through a window still in its kill period gets no verdict: the source is asked once and not blacklisted, and the block is dropped`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P76
- `an absent sender's gossip whose proof goes through a window still in its kill period gets no verdict: the sender is asked once and not blacklisted, and nothing is queued`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P77
- `sync succeeds but the sender is still absent: blacklisted with no queue entry`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P36
- `an intake-gate sync whose payload fails validation blacklists the sender through the sync with no queue entry`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P59, REQ-GOSSIP-4-J5Z4DF.T1.P48
- `an oversized verified eligibility cache does not expand the N-source allowance`: REQ-QSTORE-2-VYWJAQ.T1.P39, UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P14
- `deployment cache separates a small maximum from default and reuses the small deployment`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P21
- `eligible source bypasses refresh and sync before queue retention`: REQ-GOSSIP-4-J5Z4DF.T1.P1, UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P23
- `wrong channel is rejected before sender refresh or retention, and its sender is blacklisted`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P24
- `forged author is rejected before sender refresh or retention, and its sender is blacklisted`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P25
- `an unknown copy whose source eligibility read no RPC provider answers is fatal: the existing honest contribution is kept, the sender is not blacklisted and no sync is asked`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P28, REQ-MIRROR-7-W4ADP7.T1.P65
- `an internal failure of the source eligibility refresh at intake is fatal: the sender is not blacklisted, nothing is queued and no sync is asked`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P78, REQ-GOSSIP-2-9PMMNH.T2.P3
- `malformed block confirmations of peers, of any shape, are no internal failure: each sender is blacklisted and the runtime keeps running`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P85, REQ-GOSSIP-2-9PMMNH.T2.P5
- `an authentic block of exactly the chain's dispute cap is queued; one ABI word more and it is dropped and its sender blacklisted`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P88, REQ-GOSSIP-6-79B0PE.T1.P1
- `with a configured MAX_BLOCK_BYTES that value is the limit: a block of exactly it is queued, one ABI word more is dropped and its sender blacklisted`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P89, REQ-GOSSIP-6-79B0PE.T1.P2
- `an authentic block with junk confirmation signatures or with coordinates above the safe integers is no internal failure: the runtime keeps running`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P86, REQ-GOSSIP-2-9PMMNH.T2.P5
- `the merge of a stored block's copy that throws an internal error → fatal through the runtime's error funnel; its source gets no verdict`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P87, REQ-BLOCK-PIPE-6-XQ0RTT.T1.P12
- `an expired queued block that both participant sources prove → each source is asked once and keeps its connection, and the entry runs once: one stored merge, one processed notification`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P79
- `an expired queued block that one participant source proves and the other answers with an undecodable payload → the failing source is blacklisted, the proving one is not, and the spectator aborts without running the entry`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P80
- `a second queued block expires while the source of the first is being asked → it waits in the queue with no second sync, and the one answer that proves both catches the spectator up`: REQ-BLOCK-PIPE-4-CF52J6.T1.P18, UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P90
- `a second queued block expires while the source of the first is being asked, and the answer does not reach it → its own source is asked only after that round, and the spectator catches up`: REQ-BLOCK-PIPE-4-CF52J6.T1.P19, UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P91
- `two queued blocks expire and their only source fails the one request → the source is asked once and spends one strike, and both blocks are dropped`: REQ-BLOCK-PIPE-4-CF52J6.T1.P20, UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P92
- `the queue is paused and resumed while an expired block waits for the source of another → the block gets a full agreement time again: its source is not asked at the end of that round`: REQ-BLOCK-PIPE-4-CF52J6.T1.P21, UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P93
- `an expired queued block's probe whose sync application throws on the requester's side → the internal failure is fatal, the source gets no verdict and the entry is not run`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P81
- `sync with no sender transport ends intake with a counted close, no blacklist and no queued block`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P34
- `an absent sender still in its own initial sync answers the intake sync for its block's height that it is still syncing: blacklisted with no strike, no queued block, the participant requester stays participating`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P60, REQ-SPC-3-AZBKR1.T1.P8
- `a queued block's source still in its own initial sync answers the expiry probe for the block's height that it is still syncing: blacklisted with no strike, the participant requester stays participating`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P61, REQ-SPC-3-AZBKR1.T1.P9, REQ-BLOCK-PIPE-4-CF52J6.T1.P14
- `a block queued before a freeze and one that arrives during it → no timeout runs while frozen; after the unfreeze each gets a full agreement time, no source is asked and both stay queued`: REQ-BLOCK-PIPE-12-Z0T6BY.T1.P1, UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P82
- `a block queued on a fork that is disputed and reduced → the reduction clears it: nothing stays queued or paused, and its source is never asked`: REQ-BLOCK-PIPE-12-Z0T6BY.T1.P6, UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P83
- `the queue timeout of a block that an initial participant got before its opening event → not fatal, its source is neither asked nor blacklisted and the block stays queued; the opening's install then applies it`: REQ-BLOCK-PIPE-14-64VHKK.T1.P1, REQ-BLOCK-PIPE-14-64VHKK.T1.P2, UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P84
- `a posted block for the next height at a full last milestone → kept in the queue and not executed`: REQ-BLOCK-PIPE-18-TKZPGQ.T1.P2
- `a queued block that reaches its expiry at a full last milestone → kept in the queue and not executed, its source neither asked nor blacklisted`: REQ-BLOCK-PIPE-18-TKZPGQ.T1.P3
- `a queued block above the next height that reaches its expiry at a full last milestone → kept in the queue with a new timeout, its source neither asked nor blacklisted`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P94
- `a late signature that makes the tip final at a full last milestone → merged, the proof compacts below the bound and the kept posted block runs`: REQ-BLOCK-PIPE-18-TKZPGQ.T1.P4
- `a posted block of the next writer during a freeze → kept with its posting time and not executed; after the unfreeze it runs`: REQ-BLOCK-PIPE-12-Z0T6BY.T1.P3
- `a late signature for a stored block of a frozen proof → held in the queue and not merged; after the unfreeze it merges`: REQ-BLOCK-PIPE-12-Z0T6BY.T1.P4
- `two consecutive blocks queued during a freeze → after the unfreeze the later one gets one full agreement time and both execute in order`: REQ-BLOCK-PIPE-12-Z0T6BY.T1.P5
- `a block delivered while the own dispute is in work → not signed, not stored and paused in the queue, also once the dispute is sent`: REQ-DISPUTE-PIPE-8-BVR8XV.T1.P2
- `a block still to be processed after the proof → its copy continues normal validation: the author's double signature is detected`: REQ-GOSSIP-4-J5Z4DF.T1.P28
- `a missed block on a fork frozen by the own dispute → admitted, not stored, and it waits in the paused queue`: REQ-GOSSIP-4-J5Z4DF.T1.P60
- `a queued copy that merged a gossip copy → the gossip source is cut and a forced check is requested`: REQ-BLOCK-PIPE-3-WW2SB7.T1.P17, UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P38, UNIT-TEST-BLOCK-INGEST-1-JV64AS.P5, UNIT-TEST-STATE-MANAGER-7-YRC0N3.P1
- `posted calldata queued above the next height → restored, then judged as calldata once its height is next`: REQ-BLOCK-PIPE-3-WW2SB7.T1.P18, UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P39
- `gossip: a genuine block at a free height below the next height → dropped: not queued, stored or executed, no sync probe, no source cut, no fraud proof`: REQ-BLOCK-PIPE-1-SS24D1.T1.P7, UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P48
- `gossip: a stored block below the next height carrying signatures the observer lacks → still merges them`: REQ-BLOCK-PIPE-1-SS24D1.T1.P8, UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P49
- `pipeline: a live entry at a free height below the next height → settled as past before validation: no deviation hook, restore, disconnect or dispute`: REQ-BLOCK-PIPE-1-SS24D1.T1.P9, UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P50
- `queue expiry: a queued block whose height became free below the next height → dropped: no sync probe, no queue entry or stored block, no source cut, no fraud proof`: REQ-BLOCK-PIPE-1-SS24D1.T1.P11, UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P52
- `restore: a dequeued entry whose height became free below the next height → settled as past: processed, not queued again, no new queue timeout`: REQ-BLOCK-PIPE-1-SS24D1.T1.P12, UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P53
- `dispute replay at a free height below the next height → ignored: no hook, no linkage error, not stored`: UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P51, REQ-BLOCK-PIPE-1-SS24D1.T1.P10
