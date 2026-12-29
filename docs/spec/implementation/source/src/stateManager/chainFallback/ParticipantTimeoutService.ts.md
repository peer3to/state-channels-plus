# ParticipantTimeoutService.ts

> **Source:** [ParticipantTimeoutService.ts](../../../../../../../src/stateManager/chainFallback/ParticipantTimeoutService.ts)

## Requirements

- [`REQ-DISPUTE-PIPE-10-BT8YAR` (Resubmit an early or outdated timeout)](../../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-10-bt8yar)
- [`REQ-DISPUTE-PIPE-12-F85KF2` (Force a timeout only over a rejected posted block)](../../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-12-f85kf2)
- [`REQ-DISPUTE-PIPE-13-R2QJZN` (Time out only the next height)](../../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-13-r2qjzn)
  Partial: after a restart, `createTimeOutDispute` rechecks without end when the log of the predecessor block's old calldata post is not found; accepted limit ([`FIND-TIMEOUT-RESTART-1-SXKS4W`](../../../../../audit/open-findings.md#find-timeout-restart-1-sxks4w)).
- [`REQ-MIRROR-6-0WSB4V` (Replicated channel state is read from the chain, proven when the light client…)](../../../../../specification/enforcement/local-mirror.md#req-mirror-6-0wsb4v)
- [`REQ-DISPUTE-AGREE-3-W2G7HF` (Commit to one outcome)](../../../../../specification/disputes/dispute-processing.md#req-dispute-agree-3-w2g7hf)

## UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5

- Setup: Real sessions and service-owned submission failures and timer holds.
- Oracle: Valid checks commit; guards create no obsolete submission.

- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P1` — send refused once: the frozen dispute goes out again and commits the timeout
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P2` — receipt refused once: the frozen dispute goes out again and commits the timeout
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P3` — two early refusals: waits each time and commits
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P4` — chain three seconds early → schedules the reported remaining interval
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P5` — zero reported difference → retains a one-second minimum delay
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P6` — verified sync replaces the fork → queued retry and later schedules do nothing
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P7` — the writer's block arrives before the retry: it stays out of the frozen proof and the same timeout goes out again
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P8` — runtime disposed before retry → no second submission
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P9` — composes the task label from the reason, fork, height and participant
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P10` — next writer stays silent past its deadline → stored timeout names it, not forced
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P11` — the target is me → returns without disputing
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P12` — I am not a participant → returns without disputing
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P13` — a block already exists at that height → returns without disputing
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P14` — deadline has not passed yet → reschedules instead of disputing
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P15` — a block arriving during timeout construction prevents the late timeout store
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P16` — timeout construction stores one timeout when no block arrives during the hold
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P17` — a plain check meets a valid posted block still in confirmation → no dispute, then the block is stored
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P18` — the pipeline rejects a bad-signature posted block at the target's turn → one forced submission after the deadline; each rejection of the block asks again without a second transaction
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P19` — a rejected posted block whose author is not the next writer → the forced check submits nothing
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P20` — a forced check for a height whose predecessor is not stored → returns without submitting or rescheduling
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P21` — a rejected posted block with a dispute window created before the deadline → no forced timeout
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P22` — a dispute window created before the deadline with nothing posted → no plain timeout
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P23` — the latest stored state is past the checked height (block 3 stored, block 2 missing, block 1 stored) → after the deadline, no stored timeout and no submission
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P33` — a timeout check for the current fork, fired while a sync install of its successor fork is held, waits on the state mutex for that install; after the install the check stores no timeout for the old fork and submits no dispute
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P25` — receipt mismatch: the committed timeout is rebuilt and commits
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P26` — consecutive mismatches: each rebuilds the timeout, then it commits
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P31` — a check waiting on the predecessor's on-chain validation re-arms after one second
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P34` — a predecessor commitment read that no provider answers: fatal, nothing is uploaded
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P35` — a true-to-false mismatch refusal rebuilds the timeout the same way
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P36` — a verified fork replacement during a delayed upload: the released upload and later timeout checks of the old fork do nothing
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P37` — send mismatch false to true: the committed timeout is rebuilt and commits
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P38` — a predecessor posted only in the local view yields a claim with the chain's posting state that commits
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P39` — the writer signed a predecessor whose post the stored block has not applied yet → no wait for the post and no raised minimum; the timeout is submitted against the block's own deadline
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P40` — the writer never signed a predecessor whose post the stored block has not applied yet → the check itself waits for the post time plus the wait, and the claim it then submits takes that as its minimum
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P42` — a read of the window's creation time that no provider answers: fatal, no recheck and nothing uploaded
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P43` — a read of the height's calldata commitment that no provider answers: fatal, no recheck and nothing uploaded
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P44` — a commitment on the chain whose calldata-posted event is not applied makes a plain check recover the calldata and re-arm; the block is stored, no timeout
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P45` — a commitment on the chain whose calldata log no search finds ends a plain check with a warning, no timeout and no re-arm
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P46` — the chain refuses the forced timeout as too early: it stays stored, the upload waits the remaining time, and the same forced timeout is committed
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P47` — a revert of the predecessor commitment read is an answer: the check fails, not fatal, with no recheck and no upload
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P48` — a forced check whose deadline the predecessor's post moved past the writer's post: the block is judged again and stored, no timeout
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P49` — the writer's slot is filled at the last read before the freeze: nothing stored, no freeze, a recheck at the next chain block
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P50` — the predecessor's slot differs from the claim at that read: nothing stored, no freeze, a recheck at the next chain block
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P51` — the dispute window is older than the deadline at that read: nothing stored, no freeze, a recheck at the next chain block
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P52` — the check comes due while the fork is frozen without a signed dispute: it runs when the freeze ends and times the writer out
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P53` — the check comes due while the fork is frozen by a signed dispute: no further check
- [x] `UNIT-TEST-PARTICIPANT-TIMEOUT-SERVICE-1-Q0PAF5.P54` — under a freeze without a signed dispute, a check of an accepted height comes due after the live one: the live one is kept and times the writer out
