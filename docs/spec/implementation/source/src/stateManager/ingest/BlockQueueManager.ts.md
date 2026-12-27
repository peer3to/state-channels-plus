# BlockQueueManager.ts

> **Source:** [src/stateManager/ingest/BlockQueueManager.ts](../../../../../../../src/stateManager/ingest/BlockQueueManager.ts)

## Requirements

- [`REQ-GOSSIP-6-79B0PE` (Block size limit)](../../../../../specification/peer-communication/block-gossip.md#req-gossip-6-79b0pe)
- [`REQ-BLOCK-PIPE-1-SS24D1` (Unified work item)](../../../../../specification/block-progression/block-processing.md#req-block-pipe-1-ss24d1)
- [`REQ-BLOCK-PIPE-4-CF52J6` (Recovery without bypass)](../../../../../specification/block-progression/block-processing.md#req-block-pipe-4-cf52j6)
- [`REQ-BLOCK-PIPE-5-WJ31RG` (Pre-execution merge layer)](../../../../../specification/block-progression/block-processing.md#req-block-pipe-5-wj31rg)
- [`REQ-BLOCK-PIPE-6-XQ0RTT` (Total-order application)](../../../../../specification/block-progression/block-processing.md#req-block-pipe-6-xq0rtt)
- [`REQ-BLOCK-PIPE-9-QA66GT` (Bounded fork recovery)](../../../../../specification/block-progression/block-processing.md#req-block-pipe-9-qa66gt)
- [`REQ-LIF-7-0XZBDM` (A committed dispute suspends the processing of received blocks on the disputed…)](../../../../../specification/settlement/lifecycle.md#req-lif-7-0xzbdm)
- [`REQ-GOSSIP-4-J5Z4DF` (Eligible transport contribution)](../../../../../specification/peer-communication/block-gossip.md#req-gossip-4-j5z4df)
- [`REQ-GOSSIP-2-9PMMNH` (Verdict-mapped consequences)](../../../../../specification/peer-communication/block-gossip.md#req-gossip-2-9pmmnh)
- [`INV-MIRROR-1-VAF778` (Single implementation)](../../../../../specification/enforcement/local-mirror.md#inv-mirror-1-vaf778)
- [`REQ-QSTORE-2-VYWJAQ` (Independent source allowances)](../../../../../specification/storage/queue.md#req-qstore-2-vywjaq)
- [`REQ-QSTORE-3-DEKYG6` (Queue scheduling)](../../../../../specification/storage/queue.md#req-qstore-3-dekyg6)
- [`REQ-BLOCK-PIPE-2-PCXNT6` (Complete pre-execution validation)](../../../../../specification/block-progression/block-processing.md#req-block-pipe-2-pcxnt6)
- [`REQ-RUNTIME-3-VQXW59` (Lifecycle convergence)](../../../../../specification/runtime/execution.md#req-runtime-3-vqxw59)
- [`REQ-SYNC-4-AWHFPA` (No rejection for a dispute window the chain has not resolved)](../../../../../specification/peer-communication/synchronization.md#req-sync-4-awhfpa)
- [`REQ-MIRROR-7-W4ADP7` (Only an answer decides a chain read)](../../../../../specification/enforcement/local-mirror.md#req-mirror-7-w4adp7)
- [`REQ-BLOCK-PIPE-12-Z0T6BY` (Paused queue of a disputed fork)](../../../../../specification/block-progression/block-processing.md#req-block-pipe-12-z0t6by)
- [`REQ-BLOCK-PIPE-13-F31AE4` (Blocks of a left fork)](../../../../../specification/block-progression/block-processing.md#req-block-pipe-13-f31ae4)
- [`REQ-BLOCK-PIPE-14-64VHKK` (Blocks before the observed opening)](../../../../../specification/block-progression/block-processing.md#req-block-pipe-14-64vhkk)
- [`REQ-BLOCK-PIPE-17-TY6VV2` (Relay admission per block)](../../../../../specification/block-progression/block-processing.md#req-block-pipe-17-ty6vv2)
- [`REQ-BLOCK-PIPE-18-TKZPGQ` (Intake at the milestone limit)](../../../../../specification/block-progression/block-processing.md#req-block-pipe-18-tkzpgq)
- [`REQ-CHAINOBS-8-RD871G` (Exhausted chain read is fatal)](../../../../../specification/runtime/chain-observation.md#req-chainobs-8-rd871g)

## UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2

Intake gates, lifetime and drain scheduling

- Setup: Ingest across channel/fork/dup/dead-fork cases and past blocks at empty or stored heights below the next height; expire entries in each state; hold a sync while queued copies wait on the unsynced fork, queue timeouts suppressed
- Oracle: Gates apply in order; after a dequeued entry runs, the next eligible height applies without its queue timeout; lifetime fixed under duplicates/restores; a probed source is kept when its same-fork proof carries the block or a verified successor makes the old-fork absence inconclusive; an expiry probe asks each source once, and a proof without the block excludes the source; one round of probes runs at a time and a block that expires meanwhile is checked again at its end; no verdict excludes nobody and drops the block; a chain read that no provider answers is fatal, never a verdict; the queue of a disputed fork waits for the unfreeze or the reduction; a block at an empty height below the next height is dropped with no effect while a stored one still merges

- [ ] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P1` — gate order
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P2` — lifetime never extends
- [ ] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P3` — expiry drop branch
- [ ] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P4` — stale-fork silent drop at expiry
- [ ] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P5` — own-fork recovery coalescing
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P6` — expiry merge branch
- [ ] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P7` — expiry schedule branch
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P8` — active-fork future block whose source proves a lineage carrying it: applied, source kept
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P9` — unknown-fork one-shot sync probe at expiry
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P10` — active-fork future block whose source proves a lineage holding a different block at that height: dropped, source blacklisted
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P11` — active-fork future block at a height its source never reached: the source refuses the request; one counted close, no blacklist, the block is dropped
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P12` — junk supplier with another sync in flight toward it at expiry: the probe waits, then excludes
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P13` — a queue timeout accepts a proved successor fork without excluding the supplier or author
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P14` — an oversized verified eligibility cache does not expand the N-source allowance
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P21` — deployment cache separates a small maximum from default and reuses the small deployment
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P23` — eligible source bypasses refresh and sync before queue retention
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P24` — wrong channel is rejected before sender refresh or retention, and its sender is blacklisted
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P25` — forged author is rejected before sender refresh or retention, and its sender is blacklisted
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P28` — an unknown copy whose source eligibility read no provider answers: fatal, the existing honest contribution is kept, the sender is not blacklisted and no sync is asked
- [ ] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P32` — clear a disputed gossip queue while an audit replay is held; replay persists the snapshot and reduction completes
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P34` — sync with no sender transport ends intake with the sync's counted close, no blacklist, without queueing the block
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P36` — sync succeeds but the sender is still absent: blacklisted with no queue entry
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P38` — a queued entry that merged a gossip copy with the chain-committed copy is executed in the chain-committed context: the gossip source is cut and the chain-only consequence still runs
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P39` — a chain-committed entry parked above the next height keeps that context across its restore and is judged once its height is next
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P40` — a network copy whose author signature is each contract-rejected encoding of the author's real signature (compact 64-byte, `v` of 0/1, EIP-155 `v`, high `s`, zero `r`, zero `s`, `r` at the group order, 66 bytes, 63 bytes, empty) is refused at intake, its sender is blacklisted and the block is not stored; the same bytes with the canonical signature are then committed and countersigned by the observer
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P41` — After an older valid sync and future gossip, a queue-timeout probe installs a newer compact proof that omits the probed block, keeps every honest source unblacklisted, and allows later progress
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P43` — a queue timeout that fires after the runtime's abort cut it (the teardown held before the producers stop) probes its source in the aborted runtime, and the source receives no request
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P47` — a drain that dequeues a queued copy of a block a sync already stored still drains the queued next block, with no queue timeout armed
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P48` — a network copy of a genuine block at an empty height below the next height is dropped at intake: not queued, stored or executed, no sync request, no cut source, no fraud proof
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P49` — a network copy of a stored block below the next height carrying signatures the stored block lacks is still merged
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P50` — a live entry at an empty height below the next height that reaches `onBlockConfirmation` is settled as past before validation: no deviation hook, restore, disconnect or dispute
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P51` — a dispute-replay entry at an empty height below the next height is ignored: no hook, no linkage error, not stored
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P52` — a queued entry whose height a compact sync left empty below the next height is dropped at queue expiry: no queued execution, no sync request, no queue entry or stored block, no cut source, no fraud proof
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P53` — a dequeued entry handed to `restoreQueuedEntry` after a compact sync left its height empty below the next height is settled as past: processed, not queued again, no new queue timeout
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P54` — a disputed-fork check inside intake that no provider answers: fatal, nothing queued or stored, the sender not blacklisted
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P55` — a kill-period read inside intake that no provider answers: fatal, nothing queued or stored, the sender not blacklisted
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P56` — an eligibility-refresh read inside intake that no provider answers: fatal, the copy not queued, the sender not blacklisted
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P57` — an internal failure of the intake-gate sync: fatal, the copy is not queued and the sender gets no verdict
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P58` — an intake-gate sync whose request fails: the sync's counted close only, the sender is not blacklisted and the copy is not queued
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P59` — an intake-gate sync whose payload fails validation: the sync blacklists the sender and the copy is not queued
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P60` — an absent sender still in its own initial sync answers the intake-gate sync that it is still syncing: blacklisted with no strike, the copy is not queued
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P61` — a queued block's source still in its own initial sync answers the expiry probe that it is still syncing: blacklisted with no strike
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P62` — the queue drain's disputed-fork read that no provider answers: fatal, the dequeued block is not put back and its source gets no verdict
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P63` — a queue timeout's disputed-fork read that no provider answers: fatal, the entry is not put back and its source gets no verdict
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P64` — the queue drain's disputed-fork check passes and the block validation's check gets no answer: fatal, the dequeued block is not put back and no further drain follows
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P66` — a block confirmation that fails with an error that is no failed chain read: fatal, the dequeued block is not put back and no further drain follows
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P71` — an intake-gate sync that meets a chain read no provider answers: fatal, the copy is not queued and the sender gets no verdict
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P72` — a block on the frozen current fork from an absent sender: one sync request; without a proof it is not queued, with no blacklist
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P73` — a participant's block whose fork freezes between its sender admission and the queue write is queued
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P74` — an internal failure of a queue timeout's disputed-fork check: fatal, the entry is not put back and its source gets no verdict
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P75` — the queue drain's disputed-fork read that reverts: fatal, the dequeued block is not put back and its source gets no verdict
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P76` — a source probe whose proof goes through a window still in its kill period gets no verdict: the source is asked once, not blacklisted, and the block is dropped
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P77` — an absent sender whose proof goes through a window still in its kill period gets no verdict: it is asked once, not blacklisted, and nothing is queued
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P78` — an internal failure of the eligibility refresh: fatal, the copy is not queued, no blacklist, no sync request
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P79` — an expired block that both its sources prove: each source is asked once and kept, and the entry runs once
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P80` — an expired block that one source proves and the other answers with an undecodable payload: only the failing source is blacklisted, and a spectator aborts without running the entry
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P81` — an expiry probe whose sync application throws on the requester's side: fatal, the source gets no verdict and the entry does not run
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P82` — blocks queued before and during a freeze: no timeout runs while frozen, and each gets a full agreement time after the unfreeze
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P83` — a reduction clears the queued and paused blocks of the disputed fork without asking their sources
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P84` — a queue timeout before the opening event asks and blacklists nobody and keeps the block; the opening then applies it
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P85` — malformed confirmations of any shape: each sender is blacklisted and nothing is fatal
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P86` — an authentic block with junk confirmation signatures, or with coordinates above the safe integers, is queued and nothing is fatal
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P87` — the merge of a stored block's copy that throws an internal error: fatal, its source gets no verdict
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P88` — an authentic block of exactly the default size limit is queued; one word more is dropped and its sender blacklisted
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P89` — the same at a configured `MAX_BLOCK_BYTES`
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P90` — a block that expires while the source of another is asked waits queued with no second sync; the one answer that proves both catches the node up
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P91` — a block that expires during a round whose answer does not reach it: its own source is asked only after the round
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P92` — two expired blocks of one source that fails the one request: asked once, one strike, both blocks dropped
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P93` — a queue paused and resumed while a block waits for a round: the block gets a full agreement time and its source is not asked at the round's end
- [x] `UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P94` — a queued block above the next height whose timeout runs while the last milestone is full: kept with a new timeout, no sync request, its source not blacklisted
