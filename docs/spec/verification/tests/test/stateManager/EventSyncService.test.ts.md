# EventSyncService.test.ts

Test file: [test/stateManager/EventSyncService.test.ts](../../../../../../test/stateManager/EventSyncService.test.ts)

## Overview

Two worker-realm probes drive the real `EventSyncService` of a live four-peer session through
harness-control stubs. `probeRejectedEventSyncLog` asserts the fatal-log policy: a log whose
handler rejects is never re-dispatched — the same promise is replayed to every waiter (handler
called once, the identical error surfaces on the first await, the second await, the detached
chain, and a later reschedule) and the per-channel cursor does not advance past the failure.
`probeConcurrentCalldataRecovery` asserts that concurrent calldata-recovery requests join one
in-flight chain query (two queries total across first/second/retry probes) and consistently
report the calldata as not found. Ordering across out-of-order log delivery, gap recovery within
attempt caps, and restart resume are not exercised here, so the service's planned permutations
stay unassigned.

Two `holdWatermark` cases hold the observer's watermark, let a real top-up complete a later block,
and check the watermark stays until every hold is released (a repeated release of one hold does not
release the other), then moves to the top-up's block. A third holds a channel that has no
watermark yet at the current chain head, opens the channel, checks the watermark is still unset
while held, and that the release publishes the opening block.

The other dispute-window cases run the real synchronized window load on an observer. Three stage a
final dispute whose streamed log reaches the observer while its handling is held until the
recovery's log query has answered, so the recovery finds that handling in flight. When the held
handling succeeds, the load resolves with the window and the dispute is stored. When the
handling stores the dispute and then fails its final-dispute preparation, the load rejects with that
failure and the dispute stays stored. When the in-flight handling fails before it stores the dispute, the load rejects with that failure and a second load rejects the same way (a one-shot stub fails only the handlings held in flight). Three cases load the surviving commitments of a window that a threshold-final dispute settled, of one that is
reduced and not adopted, and of one whose final dispute log is recovered. One loses the observer's streamed dispute logs and makes its dispute handler throw, so the
logs the recovery dispatches itself fail and the load rejects with that failure.

One inbound-run case loses a top-up's live inbound log and makes the peer's inbound handler throw.
The recovery rejects with that failure after its first query.

One slash recovery case loses a kill's slash logs on the target while another peer kills
a spam dispute: the recovery dispatches the slash once (the node's handled slashes then hold it), the
chain keeps the kill timestamp, and a repeated recovery finds the slash handled and reports no change. A second case recovers the slash the same way, then has an honest peer dispute the window so the fork is reduced and adopted, posts a same-fork snapshot on the undisputed successor, and requires the chain's `ChannelStorageCleared` log and the target's handled slashes emptied, because the successor removed the slashed spammer. A third case records a participant's slash on an undisputed fork and posts a snapshot that was final before, which still seats it. That post clears the channel's storage and the chain keeps the record; the peer that handled the slash still counts its participant as slashed, and its next recovery reports no change with no log query.

Two inbound-run cases lose live inbound logs and run the real synchronized load. One loses a
single top-up's log after the peer already holds the run below it; the load queries the chain and
the run becomes walkable. The other loses every inbound log from before the channel opens, so the
peer holds no inbound tip; the load recovers the logs and the store tip becomes the recovered head.

The `waitForChainHead` cases run on a live peer: a head already at the block resolves true at once;
a provider pinned behind the block that catches up stays waiting until the next mined block, then
resolves true; a block that does not arrive within the timeout resolves false after it; an abort
during the wait resolves false; an abort before the call resolves false with no head read; and a
head read that fails rejects with its error; and a head read that never settles still resolves
false at the timeout and at the abort. Two next-block-only cases
end the wait at the next block, with true or false. Each case that subscribes checks that no block
listener is left behind.

The empty-store recovery case drops the lagging peer's `InboundMessagesProcessed` logs from before
the open: the genesis rebuild in `ChannelOpened` recovers the lost genesis join log into the empty store,
so the tip equals the chain snapshot's inbound head before the probe recovers the next block. The
start-block hold case also checks that the non-participant observer installed the genesis it rebuilt:
its live state hash equals the opened snapshot's.

## Tests

- `authoritative slash recovery returns no change for an empty chain set`: REQ-DISPUTE-PIPE-9-TDWQPV.T1.P34, UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P5
- `authoritative slash recovery exposes a failed source read`: REQ-DISPUTE-PIPE-9-TDWQPV.T1.P35, UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P6, REQ-CHAINOBS-3-N137ZP.T1.P33
- `authoritative slash recovery preserves the kill timestamp and deduplicates a repeated query`: REQ-DISPUTE-PIPE-9-TDWQPV.T1.P36, UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P7, REQ-DISPUTE-PIPE-9-TDWQPV.T1.P42, UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P27
- `a recovered slash counts as handled, and the chain clearing the channel's storage drops it with the chain's record of a removed participant`: REQ-DISPUTE-PIPE-9-TDWQPV.T1.P43, UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P28
- `a slash whose record the chain keeps through a storage clearing stays handled and its participant slashed: the next recovery reports no change and queries no log`: REQ-DISPUTE-PIPE-9-TDWQPV.T1.P44, UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P37
- `the membership read rejects a failed head block read with a ChainReadFailedError that carries the cause`: UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P31
- `the membership read rejects a failed multicall with a ChainReadFailedError that carries the cause`: UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P32
- `the membership read passes a revert with data through unchanged`: UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P33
- `authoritative slash recovery rejects exhausted chain log queries`: UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P9
- `joins concurrent calldata recovery onto one chain query`: none
- `run already held → returned with no chain query`: none
- `missed inbound log → recovered by query, the run becomes walkable`: REQ-MSGSTORE-1-6ME9D7.T2.P2
- `the genesis rebuild recovers a lost genesis join log into an empty store, and a later recovery moves the tip`: REQ-MSGSTORE-1-6ME9D7.T2.P1
- `only the inbound log we do not hold is dispatched`: none
- `the widening span stays inside the watermark and the chain`: none
- `gap survives recovery → undefined, no throw`: none
- `handler failure applying a recovered log → recovery rejects with it`: UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P20
- `missed calldata log → recovered by query, validation scheduled`: none
- `a window a threshold-final dispute settled after ordinary ones → every surviving commitment, the final one last`: UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P34
- `an ordinary multi-dispute window reduced on chain and not adopted yet → every surviving commitment`: UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P35
- `a threshold-final DisputeCommitted log recovered, not delivered live → its handler runs, the final dispute is stored and the window lists every surviving commitment`: UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P36
- `dispute recovery defeated → the window is reported unreadable, not thrown`: none
- `in-flight dispute log succeeds → recovery awaits it and resolves with its dispute stored`: UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P21
- `in-flight dispute log stores its dispute, then fails → recovery rejects with that failure, the dispute stays stored`: REQ-CHAINOBS-3-N137ZP.T1.P50, UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P22
- `in-flight dispute log fails before storing its dispute → recovery rejects with that failure, also on a second call`: REQ-CHAINOBS-3-N137ZP.T1.P51, UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P23
- `dispute log recovery dispatches itself fails → recovery rejects with that failure`: REQ-CHAINOBS-3-N137ZP.T1.P23, UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P24
- `dispatches a log a second stream delivers again only once`: UNIT-TEST-EVENT-STREAM-DEDUP-1-HHP9F4.P1, INV-CHAINOBS-1-ASVKC1.T1.P1
- `dispatches a log re-mined in another block after a reorg as a new event`: UNIT-TEST-EVENT-STREAM-DEDUP-1-HHP9F4.P2, INV-CHAINOBS-1-ASVKC1.T1.P2
- `ignores a log a reorg removed`: UNIT-TEST-EVENT-STREAM-DEDUP-1-HHP9F4.P3, INV-CHAINOBS-1-ASVKC1.T1.P3
- `head already at the block → true without waiting for a new block, no block listener left`: UNIT-TEST-EVENT-CHAIN-HEAD-1-8TJAS6.P1
- `the provider catches up during the wait → still waiting until the next mined block, then true`: UNIT-TEST-EVENT-CHAIN-HEAD-1-8TJAS6.P2
- `the block does not arrive within the timeout → false after the timeout, no block listener left`: UNIT-TEST-EVENT-CHAIN-HEAD-1-8TJAS6.P5
- `aborted during the wait → false, no block listener left`: UNIT-TEST-EVENT-CHAIN-HEAD-1-8TJAS6.P3
- `next block only: repeated notices of the same head do not end the wait; the next block below the target ends it with false at once`: UNIT-TEST-EVENT-CHAIN-HEAD-1-8TJAS6.P9
- `next block only: the next block reaches the target → true`: UNIT-TEST-EVENT-CHAIN-HEAD-1-8TJAS6.P10
- `aborted before the call → false at once, with no head read`: UNIT-TEST-EVENT-CHAIN-HEAD-1-8TJAS6.P6
- `a failed head read rejects with a ChainReadFailedError that carries its error, no block listener left`: UNIT-TEST-EVENT-CHAIN-HEAD-1-8TJAS6.P8
- `a head read that never settles → false at the timeout and at the abort, no block listener left`: UNIT-TEST-EVENT-CHAIN-HEAD-1-8TJAS6.P7
- `drops a lagging node's log below the watermark`: UNIT-TEST-EVENT-STREAM-DEDUP-1-HHP9F4.P4, INV-CHAINOBS-1-ASVKC1.T1.P6
- `dispatches a never-seen log in the watermark block`: UNIT-TEST-EVENT-STREAM-DEDUP-1-HHP9F4.P5, INV-CHAINOBS-1-ASVKC1.T1.P8
- `keeps the watermark at its block while a later block completes, and publishes that block on release`: UNIT-TEST-EVENT-CATCH-UP-1-JV263P.P7
- `a repeated release does not release another hold`: UNIT-TEST-EVENT-CATCH-UP-1-JV263P.P8
- `holds at the given start block before any block completed, and publishes the channel's first block on release`: UNIT-TEST-EVENT-CATCH-UP-1-JV263P.P9
- `schedules the log this peer's subscription lost`: UNIT-TEST-EVENT-CATCH-UP-1-JV263P.P1, REQ-CHAINOBS-3-N137ZP.T1.P4
- `the catch-up queries no log before the provider is synced to the last block of the pages`: REQ-LC-25-4X9H5A.T1.P4
- `the recovery of a lost log queries no log before the provider is synced to the last block of the pages`: REQ-LC-25-4X9H5A.T1.P4
- `does not dispatch the channel's opening logs again`: UNIT-TEST-EVENT-CATCH-UP-1-JV263P.P3, INV-CHAINOBS-1-ASVKC1.T1.P5
- `does not dispatch a log this peer already processed again`: UNIT-TEST-EVENT-CATCH-UP-1-JV263P.P2, INV-CHAINOBS-1-ASVKC1.T1.P4
- `the subscription filter is unchanged by the shared topic builder`: none
