# MembershipService.test.ts

Test file: [test/unit/MembershipService.test.ts](../../../../../../test/unit/MembershipService.test.ts)
Exercises: [MembershipService.ts](../../../../implementation/source/src/stateManager/membership/MembershipService.ts.md)

## Overview

The suite verifies the shared first-join and top-up owner used by direct signer calls and targeted connect.
It verifies that transaction submission establishes local pending protection before the receipt. A failed
receipt restores `SYNCED`; failures observed while the transaction is pending do not abort the runtime.
Later block inclusion remains separate from transaction submission and receipt handling.

Pending or participating callers with no balance send no transaction. Top-ups send once and wait for the
receipt. Force-join cases check the admission flag at the triggering block, then wait for detached dispute
construction to reach its recorded submission. Deferred cases retain their retry marker and submit nothing.

The two repeat-join cases reject a second `joinChannel` on a pending or participating runtime and prove the
runtime keeps its status and stays undisposed; the later-sync-failure angle of the same requirement is owned by
the targeted-join E2E suite. The unopened-refresh case maps to its own refresh permutation.

These cases contribute to `REQ-TJOIN-2-MFWADG` and `REQ-TJOIN-5-Q795M7`.

Cached source checks are optimistic. Misses refresh once, including concurrent misses. Tests also cover failed reads, reset, committed off-chain additions and observed slashes during a refresh.

One refresh case runs with a real JOIN pending on chain that peer 0's storage already applied. A snapshot
participant whose spectate responses fail relays a real block after a cache reset; the receiver admits it
from the refresh alone, sends it no sync request, and keeps it connected and off the blacklist.

Two refresh cases fail a log the refresh recovers from the chain. Peer 0 loses the live delivery of a
real slash's logs (or of a top-up's inbound log), and its handler of the recovered log (the slash and
kill handlers, or the inbound handler) throws. The refresh rejects with that failure instead of
returning `false`.

One refresh case holds the refresh after its chain read while peer 0 posts a newer snapshot and handles
the live log; membership still publishes the chain's snapshot, not the older read.

Three cases record a pending joiner's chain calls. Its refresh makes one multicall, then the head
read that confirms the snapshot its event announced and one read of the chain's pending set. Applying
the chain snapshot through the spectate service reads the snapshot, the confirming head read of the
snapshot, and the pending set once, whether the joiner handled its JOIN's inbound event or never
received that log. Both cases first confirm that the joiner's local state does not list it, so the
snapshot's departure check reaches its pending lookup.

Six cases read the membership lookups on real signers next to the chain's seated and pending sets. A
joiner whose handler never saw its JOIN's inbound log (the log is dropped), while the chain lists it
pending, runs a join check after a snapshot application: the pinned lookup answers false, the
chain-confirmed pending lookup answers true, and the join keeps no force-join counting start. The pin
case moves the observed block by hand: the lookup lists nothing before the JOIN's block, lists the JOIN
at it, and an older block observed later does not move it back. In the consumption case a handled
snapshot consumes a handled JOIN, and the lookup stops listing it. A seated participant that no
pending set lists is not pending on chain but is on chain. The joiner that never handled its JOIN's
inbound event is on chain from the chain's pending set alone. A joiner whose pinned pending-set read rejects
is not observed: the lookup answers undefined with a warning and its join check does not reject. When that check runs past the join's authorization deadline with the signer still pending on chain, it arms a recheck and the next check observes the join.

Five cases check where the pending-set pin moves, through a stub-service recorder of the pin when each inbound or snapshot bus event runs, which is where the join check reads it. A joiner whose JOIN log was dropped recovers it through the chain membership sync: the pin ends at the read block and the first replayed inbound event ran at that pin with the joiner pending. A joiner that already handled its JOIN replays the inbound run through the sync after a later block was mined, and the replayed event runs at the read block. A sync whose inbound run cannot be recovered returns false and leaves the pin where it was. A live inbound event and a live snapshot update each run at the pin of their own log's block.

One pushed-snapshot case loses one inbound log on a peer, so a new participant's JOIN lands above
the hole. After a cache reset, `publishOnChainSnapshot` with the chain snapshot makes that
participant eligible from the one linked block, while the range down to the snapshot stays
truncated.

Two own-exit cases follow a participant's exit block to `SYNCED`. The exit keeps the force-exit flag set
after the membership ends. When the same runtime joins again and participates, the flag reads off, and the
dispute it constructs declares no self-removal.

Ten cases check the pinned read that no earlier step answers, with the joiner's node discarding the state at the pin through the stub service's block-bounded read failure. The synchronization at a later head block moves the pin and observes the join, answers false once a snapshot consumed it, recovers a missing inbound block through the handlers, leaves the pin when the run's log is hidden (the join check past the deadline then arms its recheck, with no second read at the unmoved pin), leaves it when the head block read or the multicall gets no answer (one warning per pin over three checks), rejects when a handler fails, answers after a failed read at the block below the watermark, makes no read when the pin is readable, and is shared by two checks at once. The four recheck cases above also fail the synchronization's head block read, so that only the pinned read decides.

Five cases run one join check of a pending joiner whose JOIN the chain lists but whose inbound event never reached its
handler, so the pinned lookup answers false, with the authorization deadline set from the chain's time to a passed time
(ten seconds before it, which is before the time bound) or to a very old one (at the time bound). The joiner's node answers
no logs for the chain's events in the cases where the lost event cannot be recovered, and in two cases the pinned read
itself gets no answer because the node holds no state at the pin. The oracle is the state the check left: whether the join is
kept, counting (observed), whether the pin was set, and whether the bound timer and the read recheck are armed, and for the
unobserved case the same after the join ends.

## Tests

- `an authoritative slash survives failed slash log recovery and repeated lookups`: none
- `unavailable inbound recovery leaves cached membership unchanged and does not blacklist the source`: none
- `the storage-clear event clears chain and off-chain eligibility and keeps a known slash`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P33
- `an unopened channel refresh has no eligible source`: REQ-GOSSIP-4-J5Z4DF.T1.P25, UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P34
- `a slash observed during a held refresh cannot be undone by its older result`: REQ-GOSSIP-4-J5Z4DF.T1.P20, UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P15
- `a committed off-chain addition during refresh is eligible when the chain result misses it`: REQ-GOSSIP-4-J5Z4DF.T1.P19, UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P16
- `an unseen slash does not force a read on an existing positive cache hit`: REQ-GOSSIP-4-J5Z4DF.T1.P17, UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P17
- `current membership is an O(1) cached hit with no chain or VM reads`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P20
- `equivalent address casing uses the same cached identity`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P21
- `an unknown source refreshes once and remains absent`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P22
- `concurrent cache misses share one refresh and decide from chain membership`: none
- `reset removes both cached sets until a verified chain refresh`: REQ-GOSSIP-4-J5Z4DF.T1.P24, UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P25
- `a refresh read before a live snapshot update does not overwrite that newer snapshot in membership`: UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P16, REQ-GOSSIP-4-J5Z4DF.T1.P43, UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P21
- `a pending joiner's refresh makes its pinned multicall chain call and one pending-set chain read`: UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P17, UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P19, REQ-GOSSIP-4-J5Z4DF.T1.P57
- `a joiner whose JOIN log was dropped recovers it through the chain membership sync, which pins the pending set at the read block before the handlers run`: UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P29, INV-MEMBERSHIP-PENDING-1-2H1T75.T1.P10
- `a chain membership sync that replays inbound blocks the joiner holds pins the pending set at the read block before their events run`: UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P29, INV-MEMBERSHIP-PENDING-1-2H1T75.T1.P10
- `a chain membership sync whose inbound run is unavailable leaves the pending-set pin where it was`: UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P30
- `a joiner that handles its JOIN's inbound event has the pin at that event's block when the event runs`: UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P26, INV-MEMBERSHIP-PENDING-1-2H1T75.T1.P10
- `a joiner that handles a snapshot update has the pin at that update's block when the event runs`: UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P26, INV-MEMBERSHIP-PENDING-1-2H1T75.T1.P10
- `a pending joiner that handled its JOIN's inbound event reads the pending set from the chain when it applies a snapshot`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P72, UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P80, REQ-SDK-ARCH-1-RB8R22.T1.P9, REQ-MIRROR-6-0WSB4V.T1.P18
- `a pending joiner that has not handled its JOIN's inbound event reads the pending set from the chain once`: UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P20, UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P73, REQ-SDK-ARCH-1-RB8R22.T1.P10
- `a pending JOIN the chain lists but the joiner has not handled is not observed and starts no force-join counters`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P70, REQ-SDK-ARCH-1-RB8R22.T1.P7, INV-TJOIN-2-H7JSQM.T2.P12, INV-MEMBERSHIP-PENDING-1-2H1T75.T1.P12
- `the pending lookup follows the last handled inbound block: before the JOIN's block it lists nothing, at it the JOIN, and an older event handled later does not move it back`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P82, INV-MEMBERSHIP-PENDING-1-2H1T75.T1.P10
- `a JOIN that a later handled snapshot consumed is no longer pending at the pin`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P83, UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P26, INV-MEMBERSHIP-PENDING-1-2H1T75.T1.P11
- `a pinned pending-set read that no step answers is not observed: the lookup resolves undefined and warns, and the join check does not reject`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P98, INV-MEMBERSHIP-PENDING-1-2H1T75.T1.P18
- `a join check past the authorization deadline whose pinned read failed and whose synchronization got no answer arms a recheck, and the next check observes the join`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P99, INV-MEMBERSHIP-PENDING-1-2H1T75.T1.P19
- `a pinned read that rejects at the pin moves the pin to the newest fully handled block and observes the join there`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P86, INV-MEMBERSHIP-PENDING-1-2H1T75.T1.P15
- `a pinned read that keeps failing with no later handled block and no synchronization answer is not observed, warns once for the pin and doubles its recheck delay up to four block times`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P100, UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P118, INV-MEMBERSHIP-PENDING-1-2H1T75.T1.P20
- `a pinned read that answers the join is not pending yet starts the recheck delay over`: UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P119, INV-MEMBERSHIP-PENDING-1-2H1T75.T1.P28
- `a fresh join submission resets the recheck delay that failed pinned reads grew`: none
- `a pinned read that no step answers synchronizes the chain membership: the pin moves to the head block and the join is observed there`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P88, REQ-MIRROR-7-W4ADP7.T1.P20
- `a pinned read that no step answers is answered false at the head block when the chain no longer lists the signer, and the pin moves there`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P89, REQ-MIRROR-7-W4ADP7.T1.P21
- `a pinned read that no step answers recovers the inbound block the node lacks through the handlers, which run at the head block's pin`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P90, REQ-MIRROR-7-W4ADP7.T1.P22
- `a pinned read that no step answers, with an inbound run that cannot be recovered, leaves the pin and the join unobserved, and the join check past the deadline arms its recheck`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P91, REQ-MIRROR-7-W4ADP7.T1.P23
- `a pinned read whose synchronization gets no head block answer is not observed, leaves the pin and warns once for it over repeated checks`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P92, REQ-MIRROR-7-W4ADP7.T1.P24
- `a pinned read whose synchronization gets no multicall answer is not observed, leaves the pin and warns once for it over repeated checks`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P93, REQ-MIRROR-7-W4ADP7.T1.P25
- `a handler failure inside the synchronization of a pinned read rejects the lookup: it is not taken as a failed read`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P94, REQ-MIRROR-7-W4ADP7.T1.P26
- `a pinned read that the chain answers with a revert rejects the lookup with the revert: it is not a failed read and no later step reads again`: REQ-MIRROR-7-W4ADP7.T1.P38
- `a pinned read whose watermark read at the block below it fails too runs the synchronization and answers at the head block`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P95, REQ-MIRROR-7-W4ADP7.T1.P27
- `a readable pin is answered by the read at the pin and makes no synchronization read`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P96, REQ-MIRROR-7-W4ADP7.T1.P28
- `two pinned lookups at once over a discarded pin share one synchronization`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P97, REQ-MIRROR-7-W4ADP7.T1.P29
- `a seated participant absent from the pinned and the head pending sets is not pending on chain`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P74
- `a participant seated on chain with no pending entry is on chain`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P75
- `a joiner pending on chain whose inbound event it has not handled is on chain`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P76
- `a snapshot participant unknown to the cache while a JOIN is pending is admitted, not blacklisted`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P52, REQ-GOSSIP-4-J5Z4DF.T1.P39
- `a delivered join event makes a pending-only sender a cache hit`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P26
- `a JOIN in the linked part above a missing inbound block is eligible after a pushed snapshot`: REQ-MSGSTORE-1-6ME9D7.T2.P5
- `a pushed snapshot preserves unconsumed pending JOINs without a membership read`: REQ-GOSSIP-4-J5Z4DF.T1.P33, UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P30
- `already-open join forwards supplied and default balances with an internal deadline`: none
- `finite matchmaking timeout does not settle a first-join receipt wait`: none
- `finite matchmaking timeout does not settle a top-up receipt wait`: none
- `pending participant without balance sends zero transactions and returns true`: UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P2, REQ-TJOIN-3-DCZKS6.T1.P4
- `pending participant with balance sends one top-up transaction and returns true after its receipt`: UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P3, REQ-TJOIN-3-DCZKS6.T1.P5
- `participating signer without balance sends zero transactions and returns true`: UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P4
- `participating signer with balance sends one top-up transaction and returns true after its receipt`: UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P5
- `marks PENDING_PARTICIPANT before invoking join submission`: UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P10, INV-MEMBERSHIP-PENDING-1-2H1T75.T1.P3, INV-TJOIN-2-H7JSQM.T1.P3
- `a duplicate first join while submission is pending shares the running submission`: none
- `direct joinChannel receipt failure restores SYNCED`: UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P1
- `uncertain join submission preserves pending protection`: UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P11, INV-MEMBERSHIP-PENDING-1-2H1T75.T1.P4, INV-TJOIN-2-H7JSQM.T1.P4
- `direct joinChannel revert after pending preserves the channel`: UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P6, REQ-TJOIN-5-Q795M7.T1.P13
- `direct joinChannel revert after participating preserves the channel`: UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P7, REQ-TJOIN-5-Q795M7.T1.P14
- `replayed after the joiner is already PARTICIPATING → rejected on status, membership untouched`: none
- `a synced non-participant tops up → rejected on status`: none
- `no recorded join submission height → nothing disputed`: none
- `force join waits for its JOIN to land and submits only once at the block bound`: UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P50, INV-MEMBERSHIP-PENDING-1-2H1T75.T1.P8, INV-TJOIN-2-H7JSQM.T1.P6, INV-TJOIN-2-H7JSQM.T2.P9, UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P71
- `U77: after the agreementTime grace, fires exactly at the first counted block + participants + 1`: INV-TJOIN-2-H7JSQM.T2.P7, UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P41
- `a clean leave everyone signed → snapshot path, force-exit flag kept`: none
- `a leaver whose membership ended joins again on the same runtime → the new membership clears the force-exit flag and its dispute carries no self-removal`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P52, REQ-RMSTORE-2-Y2T1PG.T1.P5, REQ-LIF-10-QR8NQ9.T1.P36
- `a handler failure applying a recovered slash log during a refresh throws instead of reporting the refresh unavailable`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P67, UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P18, REQ-GOSSIP-4-J5Z4DF.T1.P45
- `a handler failure applying a recovered inbound log during a refresh throws instead of reporting the refresh unavailable`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P68, UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P19, REQ-GOSSIP-4-J5Z4DF.T1.P46
- `a force-join check whose window read fails arms a recheck after 1 s, and the recheck requests the dispute once the chain answers`: REQ-MIRROR-7-W4ADP7.T1.P14
- `a force-join check that reads successfully starts the recheck delay over`: REQ-MIRROR-7-W4ADP7.T1.P15
- `a force-join check whose window read fails with the force-join deadline armed arms the recheck and keeps the deadline timer`: REQ-MIRROR-7-W4ADP7.T1.P18
- `an observed join whose dropped-check read of the chain's signer lists gets no answer arms a recheck after one second and keeps the join, and the check that is answered keeps it, as the chain lists the signer`: REQ-MIRROR-7-W4ADP7.T1.P35
- `an unobserved join past its authorization deadline whose read of the chain's time gets no answer arms a recheck after one second and keeps the join and its expiry timer, and the check that is answered keeps them, as the chain lists the signer`: REQ-MIRROR-7-W4ADP7.T1.P36
- `an unobserved join past its authorization deadline whose read of the chain's signer lists gets no answer arms a recheck after one second and keeps the join and its expiry timer, and the check that is answered keeps them, as the chain lists the signer`: REQ-MIRROR-7-W4ADP7.T1.P37
- `a join the chain does not list, past its authorization deadline, whose read of the chain's time gets no answer arms a recheck and keeps the join, and ends only when the check is answered`: REQ-MIRROR-7-W4ADP7.T1.P45
- `a join the chain does not list, past its authorization deadline, whose read of the chain's signer lists gets no answer arms a recheck and keeps the join, and ends only when the check is answered`: REQ-MIRROR-7-W4ADP7.T1.P46
- `a join check past the authorization deadline, with the chain listing the signer and the pinned read answering false, runs the chain membership sync and observes the join at once, arming no recheck`: UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P120, INV-MEMBERSHIP-PENDING-1-2H1T75.T1.P21
- `a join check before the time bound whose event no node serves leaves the join unobserved and arms the bound and the read recheck, which end with the join`: UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P121, INV-MEMBERSHIP-PENDING-1-2H1T75.T1.P22
- `a join check at the time bound whose event no node serves treats the join as observed and keeps it`: UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P122, INV-MEMBERSHIP-PENDING-1-2H1T75.T1.P23
- `a join check whose pinned read gets no answer and whose sync cannot recover the event is unobserved before the time bound, with the bound and the recheck armed`: UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P123, INV-MEMBERSHIP-PENDING-1-2H1T75.T1.P25
- `a join check whose pinned read gets no answer and whose sync cannot recover the event treats the join as observed at the time bound`: UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P124, INV-MEMBERSHIP-PENDING-1-2H1T75.T1.P26
- `a lost-event wait before the time bound rechecks at a fixed four block times across several unobserved checks, with no doubling and no 1 s reset`: UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P125, INV-MEMBERSHIP-PENDING-1-2H1T75.T1.P27
- `a join check whose post-sync pinned read gets no answer rechecks with the doubling delay, keeps the failed-read count and the bound armed`: UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P126, INV-MEMBERSHIP-PENDING-1-2H1T75.T1.P29
