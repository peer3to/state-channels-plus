# EventSyncService.ts

> **Source:** [src/stateManager/eventSync/EventSyncService.ts](../../../../../../../src/stateManager/eventSync/EventSyncService.ts)

## Requirements

- [`REQ-STOR-3-4RJGER` (Restart recovery without trust)](../../../../../specification/storage/durability.md#req-stor-3-4rjger)
- [`REQ-DISPUTE-PIPE-9-TDWQPV` (Existing-window state contributions)](../../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-9-tdwqpv)
- [`REQ-DISPUTE-PIPE-14-5C2SXH` (Act only on a window the chain still holds)](../../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-14-5c2sxh)
- [`REQ-GOSSIP-4-J5Z4DF` (Eligible transport contribution)](../../../../../specification/peer-communication/block-gossip.md#req-gossip-4-j5z4df)
- [`REQ-CHAINOBS-3-N137ZP` (Per-endpoint observation with reconnect and catch-up)](../../../../../specification/runtime/chain-observation.md#req-chainobs-3-n137zp)
  Partial: a trusted endpoint can hold the completed-block watermark without end by failing every catch-up `eth_getLogs` or head request while its reopened socket stays open; accepted limit ([`FIND-RPC-1-E5ZHAR`](../../../../../audit/open-findings.md#find-rpc-1-e5zhar)).
- [`REQ-CHAINOBS-6-ZFK0BR` (A log window's answer counts only when its first block's state is readable)](../../../../../specification/runtime/chain-observation.md#req-chainobs-6-zfk0br)
- [`INV-CHAINOBS-1-ASVKC1` (Exactly-once event processing across endpoints)](../../../../../specification/runtime/chain-observation.md#inv-chainobs-1-asvkc1)
  Partial: every listed endpoint is trusted; logs are not cross-checked, so a forged log is processed and moves the watermark past real events; accepted limit ([`FIND-RPC-1-E5ZHAR`](../../../../../audit/open-findings.md#find-rpc-1-e5zhar)).
- [`INV-SYNC-2-AT3RXE` (Requester-anchored validation)](../../../../../specification/peer-communication/synchronization.md#inv-sync-2-at3rxe)
- [`INV-SYNC-3-A7A2ED` (Fail-closed with caller-owned consequence)](../../../../../specification/peer-communication/synchronization.md#inv-sync-3-a7a2ed)
- [`REQ-IX-7-A004VZ` (Chain observation)](../../../../../specification/interactions.md#req-ix-7-a004vz)
- [`REQ-MIRROR-6-0WSB4V` (Replicated channel state is read from the chain, proven when the light client…)](../../../../../specification/enforcement/local-mirror.md#req-mirror-6-0wsb4v)
- [`INV-MEMBERSHIP-PENDING-1-2H1T75` (Submitted joins are locally pending before acknowledgement)](../../../../../specification/peer-communication/join-authorization.md#inv-membership-pending-1-2h1t75)
- [`REQ-RMSTORE-1-BWKVBG` (Monotone observation progress)](../../../../../specification/storage/progress-markers.md#req-rmstore-1-bwkvbg)
- [`REQ-MSGSTORE-1-6ME9D7` (Content-addressed store with tip tracking)](../../../../../specification/storage/message-blocks.md#req-msgstore-1-6me9d7)
- [`REQ-MIRROR-7-W4ADP7` (A chain read that gets no answer is no verdict)](../../../../../specification/enforcement/local-mirror.md#req-mirror-7-w4adp7)
- [`REQ-FP-10-P8EG4H` (A recorded slash MUST stay recorded while its participant stays in the channel)](../../../../../specification/disputes/fraud-proofs.md#req-fp-10-p8eg4h)

## UNIT-TEST-EVENT-STREAM-DEDUP-1-HHP9F4

Exactly-once scheduling of streamed logs

- Setup: A live session after a real top-up; the channel's real logs delivered again, with a changed block hash, as removed, or below the watermark; the handler records instead of applying.
- Oracle: Handler calls: none for a duplicate, removed or below-watermark log; one for a re-mined log.

- [x] `UNIT-TEST-EVENT-STREAM-DEDUP-1-HHP9F4.P1` — duplicate from a second stream
- [x] `UNIT-TEST-EVENT-STREAM-DEDUP-1-HHP9F4.P2` — re-mined in another block
- [x] `UNIT-TEST-EVENT-STREAM-DEDUP-1-HHP9F4.P3` — removed by a reorg
- [x] `UNIT-TEST-EVENT-STREAM-DEDUP-1-HHP9F4.P4` — lagging node's log below the watermark; <a id=\"unit-test-event-stream-dedup-1-hhp9f4.p5\"></a>
- [x] `UNIT-TEST-EVENT-STREAM-DEDUP-1-HHP9F4.P5` — never-seen log in the watermark block

## UNIT-TEST-EVENT-CATCH-UP-1-JV263P

Reconnect catch-up

- Setup: catchUpLogs on the peer's first real node after a lost subscription delivery, after full processing, and right after the channel opened; through a proxy whose head read fails once; holdWatermark taken twice around a real later top-up, and once on a channel before any block completed.
- Oracle: The lost log is dispatched once and restores the inbound head; processed and opening logs are not dispatched again; a failed head read answers the watermark with no eth_getLogs; the watermark passes a held block only after every hold on it is released.

- [x] `UNIT-TEST-EVENT-CATCH-UP-1-JV263P.P1` — lost log delivered
- [x] `UNIT-TEST-EVENT-CATCH-UP-1-JV263P.P2` — processed log not dispatched again
- [x] `UNIT-TEST-EVENT-CATCH-UP-1-JV263P.P3` — opening logs not dispatched again
- [x] `UNIT-TEST-EVENT-CATCH-UP-1-JV263P.P4` — node head behind the watermark: nothing read
- [x] `UNIT-TEST-EVENT-CATCH-UP-1-JV263P.P5` — node head at the watermark: exactly that block read
- [x] `UNIT-TEST-EVENT-CATCH-UP-1-JV263P.P6` — failed head read: the watermark is answered for the retry and nothing is read, the retry from it reads from the watermark
- [x] `UNIT-TEST-EVENT-CATCH-UP-1-JV263P.P7` — a held watermark stays while a later block completes and moves to that block on release
- [x] `UNIT-TEST-EVENT-CATCH-UP-1-JV263P.P8` — a repeated release leaves another hold in place
- [x] `UNIT-TEST-EVENT-CATCH-UP-1-JV263P.P9` — a hold taken before any watermark exists holds at the given start block, keeps the channel's first completed block unpublished, and publishes it on release
- [x] `UNIT-TEST-EVENT-CATCH-UP-1-JV263P.P10` — reader head below the target head: nothing read, the watermark answered for the retry
- [x] `UNIT-TEST-EVENT-CATCH-UP-1-JV263P.P11` — reader head at the target head: read up to it and caught up

## UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4

Ordering and recovery

- Setup: Deliver logs out of order; drop events; restart mid-stream; exhaust recovery attempts; hold a node's inbound-messages handler and release it in either order; read membership before a live snapshot update; fail the inbound-messages or dispute-committed handler while a recovered log is applied; recover a slash twice; hold a streamed dispute log's handling in flight while the dispute-window recovery runs, and let it succeed, store its dispute then fail, or fail before storing
- Oracle: Per-channel order preserved; recovery fills gaps within caps; restart resumes without skips; a membership synchronization is idempotent with live logs and log recovery, and makes no chain call its pinned read answers, except the head read that confirms its snapshot; slash recovery diffs the chain's slash set against the slashes this service handled, which replayed slash logs fill, a storage clearing keeps and the participant's later JOIN drops; a slash from before that JOIN has no effect when it arrives late; an inbound-messages or snapshot event records its block for the pending-set pin before its handler runs; a failed recovery read or a local handler failure on a log the recovery itself dispatched rejects the recovery for every caller; the dispute-window recovery awaits a dispute log already in flight or already failed and rejects with its failure only while its dispute is still missing, so a log that stored its dispute and then failed leaves the window readable

- [ ] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P1` — ordering
- [ ] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P2` — gap recovery within attempts
- [ ] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P3` — restart resume
- [ ] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P4` — recovery exhaustion behavior
- [x] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P5` — direct recovery returns no change for an empty set
- [x] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P6` — direct recovery exposes read failure
- [x] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P7` — recovery preserves kill timestamp and deduplicates repeated query
- [x] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P8` — authoritative slash recovery rejects a missing chain head
- [x] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P9` — authoritative slash recovery rejects exhausted chain log queries
- [x] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P10` — a missed JOIN is recovered through EventHandler and appears in both fast eligibility and the local mirror before network-copy validation
- [x] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P16` — membership synchronization applies its snapshot at the end of its pinned chain block, so a newer StateSnapshotUpdated log the local diamond applied meanwhile stays
- [x] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P17` — the pinned membership read is one multicall, and applying it for a pending joiner makes no other chain call than the head read that confirms the snapshot and one pending-set read: the pending check reads the chain's pending set
- [x] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P18` — membership synchronization rejects with the failure of a local handler applying a slash log its recovery read
- [x] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P19` — membership synchronization rejects with the failure of a local handler applying an inbound log its recovery read
- [x] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P20` — the reduce, audit and dispute inbound recovery rejects with the failure of a local handler applying a recovered log
- [x] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P21` — the dispute-window recovery awaits an in-flight dispute log that succeeds and resolves with the window, its dispute stored
- [x] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P22` — the dispute-window recovery joins an in-flight dispute log that stores its dispute and then fails, and resolves with the window
- [x] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P23` — the dispute-window recovery joins an in-flight dispute log that fails before storing its dispute and rejects with that failure; a second recovery rejects the same way and the dispute stays missing
- [x] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P24` — the dispute-window recovery rejects with the failure of a local handler applying a dispute log it dispatched itself
- [x] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P25` — the dispute-window recovery for a fork the node already left: the handler runs no audit and stores nothing, the recovery stores the chain's copy of each dispute and resolves with the window
- [x] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P26` — a handled InboundMessagesProcessed or StateSnapshotUpdated event records its block for the pending-set pin before its handler runs
- [x] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P27` — slash recovery diffs the chain's slash set against the slashes this service handled: a recovered slash is dispatched once and a repeated recovery reports no change
- [x] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P28` — a replayed ChainSlashed or DisputeKilled log fills the handled slashes, and ChannelStorageCleared keeps them: a later recovery reports no change
- [x] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P29` — membership synchronization sets the pending-set pin to the pinned read's block before it replays the inbound blocks: the replayed events run at that pin, and the join check they trigger finds a recovered pending JOIN pending
- [x] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P30` — membership synchronization that cannot recover the inbound run returns false and leaves the pending-set pin where it was
- [x] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P31` — the pinned membership read whose head block read gets no answer rejects with a chain read failure that carries the cause
- [x] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P32` — the pinned membership read whose multicall gets no answer rejects with a chain read failure that carries the cause
- [x] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P33` — the pinned membership read passes a revert with revert data through unchanged
- [x] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P34` — a JOIN log drops the joiner's earlier handled slash and its slashed eligibility
- [x] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P35` — a JOIN log handled after a newer slash of the same participant keeps the slash
- [x] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P36` — a `ChainSlashed` log from before the participant's latest handled JOIN, handled after it, has no effect: not handled, eligible, no dispute
- [x] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P37` — a `DisputeKilled` log from before the disputer's latest handled JOIN, handled after it, marks nobody slashed
- [x] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P38` — a recovery whose search reads a rejoined participant's old slash log dispatches only the slash the chain lists and the node has not handled
- [x] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P39` — a pinned membership read from before a handled JOIN leaves the joiner's slash dropped, and the membership refresh still succeeds
- [x] `UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P40` — of two slashes of one participant the newer position is kept: handled newest first with the JOIN between them last, the participant stays slashed

## UNIT-TEST-EVENT-CHAIN-HEAD-1-8TJAS6

Waiting for the chain head

- Setup: A head already at the block, a provider that catches up during the wait before and after a mined block, a block that never arrives within the timeout, an abort during the wait and before the call, a failing head read, and a head read that never settles
- Oracle: Resolves true once the provider's head reaches the block, read at the start and at each announced block; false on timeout or abort, also while a head read hangs; rejects with a failed head read's error; leaves no block listener behind

- [x] `UNIT-TEST-EVENT-CHAIN-HEAD-1-8TJAS6.P1` — the head is already at the block: true without a new block
- [x] `UNIT-TEST-EVENT-CHAIN-HEAD-1-8TJAS6.P2` — the provider catches up during the wait: still waiting until the next mined block, then true
- [x] `UNIT-TEST-EVENT-CHAIN-HEAD-1-8TJAS6.P3` — aborted during the wait: false
- [x] `UNIT-TEST-EVENT-CHAIN-HEAD-1-8TJAS6.P5` — the block does not arrive within the timeout: false after it
- [x] `UNIT-TEST-EVENT-CHAIN-HEAD-1-8TJAS6.P6` — aborted before the call: false with no head read
- [x] `UNIT-TEST-EVENT-CHAIN-HEAD-1-8TJAS6.P7` — a head read never settles: false at the timeout and at the abort
- [x] `UNIT-TEST-EVENT-CHAIN-HEAD-1-8TJAS6.P8` — the head read fails: rejects with a `ChainReadFailedError` that carries its error

## UNIT-TEST-EVENT-READ-AT-HEAD-1-C6TDYC

Reading at the chain head

- Setup: A started two-peer channel whose node sockets' `eth_blockNumber` requests are counted; a block mined by a normal transaction; the serving node's socket closed; reads with and without a least block; a read that must reach the next block
- Oracle: The read's head is the serving node's pushed head and no `eth_blockNumber` is sent; with no push since the socket reconnected one is sent per read; a least block above the pushed head costs one request and one at or below it none; a read reaching the next block returns after it is mined with at most the wait's own head reads and one more

- [x] `UNIT-TEST-EVENT-READ-AT-HEAD-1-C6TDYC.P1` — the serving node pushed a head: the read uses it and sends no head request
- [x] `UNIT-TEST-EVENT-READ-AT-HEAD-1-C6TDYC.P2` — the serving node's socket ended and none pushed since: each read asks the node
- [x] `UNIT-TEST-EVENT-READ-AT-HEAD-1-C6TDYC.P3` — a least block above the pushed head asks the node once; one at or below it asks nothing
- [x] `UNIT-TEST-EVENT-READ-AT-HEAD-1-C6TDYC.P4` — a read that must reach the next block returns once it is mined, without a request loop
- [x] `UNIT-TEST-EVENT-READ-AT-HEAD-1-C6TDYC.P5` — a peer whose chain view lags reads at its pinned block although its serving node pushed later heads, and at the pushed head with no request once released

## UNIT-TEST-LOG-PAGES-1-39HC9S

Paged log reads

- Setup: readLogPages over a private node with more blocks than three windows, behind a proxy rejecting wider reads, or rejecting the state read of a window's first block with the node's pruned-state answer
- Oracle: Windows ascend, cover the range and never exceed the span; each window is handed over before the next read; a failed window is answered and a retry starts there; a window whose first block's state the node cannot read is answered as failed with a cannot-answer-now error that names archive state, hands over no page and sends no log query, for the first window and for a later one, whose earlier windows stay handed over

- [x] `UNIT-TEST-LOG-PAGES-1-39HC9S.P1` — ascending windows, each handed over before the next read
- [x] `UNIT-TEST-LOG-PAGES-1-39HC9S.P2` — failed window answered; an immediate retry reaches the node again and reads only from there
- [x] `UNIT-TEST-LOG-PAGES-1-39HC9S.P3` — a window whose first block's state the node cannot read is answered as failed, not as empty: no page, no log query, and the error names archive state
- [x] `UNIT-TEST-LOG-PAGES-1-39HC9S.P4` — the state of every window's first block is read, not only the first window's: the second window fails after the first was handed over, and each check names the window's first block at the zero address
- [x] `UNIT-TEST-LOG-PAGES-1-39HC9S.P5` — a window the node holds logs for, over a block whose state it cannot read, is answered as failed: no page is handed over and no log query is sent
