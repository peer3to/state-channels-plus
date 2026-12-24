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
the live log; membership keeps the newer snapshot, not the older read.

A pending joiner's refresh makes one multicall, then its snapshot event reads the chain's latest snapshot and the
pending set once. Applying the chain snapshot through the spectate service is recorded the same way, with the
JOIN's inbound event handled or lost. Both cases first confirm that the joiner's local state does not list it, so
the snapshot's departure check reaches its pending lookup.

The lookup cases read `isSignerPendingInHandledInbound` and `isSignerPendingOnChain` on real signers next to the
chain's seated and pending sets. A joiner whose JOIN log is dropped is pending on chain and not in the handled
inbound, and its join has no force-join counting start. A handled JOIN that a later snapshot consumed is no longer
pending. A seated participant is pending in neither lookup.

Two cases run the chain membership sync. A joiner whose JOIN log was dropped recovers it and then observes its own
join, which starts its counting. A sync whose inbound run is unavailable returns false.

One pushed-snapshot case loses one inbound log on a peer, so a new participant's JOIN lands above
the hole. After a cache reset, `publishOnChainSnapshot` with the chain snapshot makes that
participant eligible from the one linked block, while the range down to the snapshot stays
truncated.

Two own-exit cases follow a participant's exit block to `SYNCED`. The exit keeps the force-exit flag set
after the membership ends. When the same runtime joins again and participates, the flag reads off, and the
dispute it constructs declares no self-removal.

The lost-event cases run join checks of a pending joiner whose JOIN the chain lists but whose inbound event never
reached its handler, with the authorization deadline set to a passed time before or at the time bound. The joiner's
node serves the lost event's log or hides it. The oracle is the state that the check left: whether the join is kept,
observed and handled, whether the bound timer and the recheck are armed, and for the unobserved case the same after
the join ends.

## Tests

- `an authoritative slash survives failed slash log recovery and repeated lookups`: none
- `unavailable inbound recovery leaves cached membership unchanged and does not blacklist the source`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P32
- `the storage-clear event clears chain and off-chain eligibility and the slashes the chain no longer records`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P33
- `a slash observed while the storage-clear event reads the chain's slashes stays known`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P103
- `an unopened channel refresh has no eligible source`: REQ-GOSSIP-4-J5Z4DF.T1.P25, UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P34
- `a slash observed during a held refresh cannot be undone by its older result`: REQ-GOSSIP-4-J5Z4DF.T1.P20, UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P15
- `a committed off-chain addition during refresh is eligible when the chain result misses it`: REQ-GOSSIP-4-J5Z4DF.T1.P19, UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P16
- `an unseen slash does not force a read on an existing positive cache hit`: REQ-GOSSIP-4-J5Z4DF.T1.P17, UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P17
- `current membership is an O(1) cached hit with no chain or VM reads`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P20
- `equivalent address casing uses the same cached identity`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P21
- `an unknown source refreshes once and remains absent`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P22
- `concurrent cache misses share one refresh and decide from chain membership`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P31
- `reset removes both cached sets until a verified chain refresh`: REQ-GOSSIP-4-J5Z4DF.T1.P24, UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P25
- `a refresh read before a live snapshot update does not overwrite that newer snapshot in membership`: UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P16, REQ-GOSSIP-4-J5Z4DF.T1.P43, UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P21
- `a pending joiner's refresh reads its membership in one multicall and the pending set once`: UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P17, UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P19
- `a joiner whose JOIN log was dropped recovers it through the chain membership sync, and only then observes its own join`: UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P29, INV-MEMBERSHIP-PENDING-1-2H1T75.T1.P10
- `a chain membership sync whose inbound run is unavailable reports that the chain cannot back it`: UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P30
- `a pending joiner that handled its JOIN's inbound event reads the pending set from the chain when it applies a snapshot`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P72, UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P80, REQ-SDK-ARCH-1-RB8R22.T1.P9, REQ-MIRROR-6-0WSB4V.T1.P18
- `a pending joiner that has not handled its JOIN's inbound event reads the pending set from the chain once`: UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P20, UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P73, REQ-SDK-ARCH-1-RB8R22.T1.P10
- `a force-join check whose window read no RPC provider answers is fatal through the runtime's error funnel: it arms no recheck, keeps the force-join deadline timer and requests no dispute`: REQ-MIRROR-7-W4ADP7.T1.P14, REQ-MIRROR-7-W4ADP7.T1.P18
- `an observed join whose dropped-check read of the chain's signer lists no RPC provider answers → fatal through the runtime's error funnel: the join, its status and its timer are kept, no recheck is armed and no dispute is requested`: REQ-MIRROR-7-W4ADP7.T1.P35
- `an unobserved join whose read of the chain's pending set no RPC provider answers → fatal through the runtime's error funnel: the join, its status and its expiry timer are kept, no recheck is armed and no dispute is requested`: REQ-MIRROR-7-W4ADP7.T1.P63
- `an unobserved join past its authorization deadline whose read of the chain's time no RPC provider answers → fatal through the runtime's error funnel: the join, its status and its expiry timer are kept, no recheck is armed and no dispute is requested`: REQ-MIRROR-7-W4ADP7.T1.P36
- `an unobserved join past its authorization deadline whose read of the chain's signer lists no RPC provider answers → fatal through the runtime's error funnel: the join, its status and its expiry timer are kept, no recheck is armed and no dispute is requested`: REQ-MIRROR-7-W4ADP7.T1.P37
- `a join the chain does not list, past its authorization deadline, whose read of the chain's time no RPC provider answers → fatal through the runtime's error funnel: the join is kept and does not end, and no recheck is armed`: REQ-MIRROR-7-W4ADP7.T1.P45
- `a join the chain does not list, past its authorization deadline, whose read of the chain's signer lists no RPC provider answers → fatal through the runtime's error funnel: the join is kept and does not end, and no recheck is armed`: REQ-MIRROR-7-W4ADP7.T1.P46
- `a join check past the authorization deadline, with the chain listing the signer and its inbound event missed, runs the chain membership sync and observes the join at once, arming no recheck`: UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P120, INV-MEMBERSHIP-PENDING-1-2H1T75.T1.P21
- `a join check before the time bound whose event no node serves leaves the join unobserved and arms the bound and the read recheck, which end with the join`: UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P121, INV-MEMBERSHIP-PENDING-1-2H1T75.T1.P22
- `a join check at the time bound whose event no node serves treats the join as observed and keeps it`: UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P122, INV-MEMBERSHIP-PENDING-1-2H1T75.T1.P23
- `a lost-event wait before the time bound rechecks at a fixed four block times across several unobserved checks, with no doubling and no 1 s reset`: UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P125, INV-MEMBERSHIP-PENDING-1-2H1T75.T1.P27
- `a JOIN that a later handled snapshot consumed is no longer pending`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P83, INV-MEMBERSHIP-PENDING-1-2H1T75.T1.P11
- `a pending JOIN the chain lists but the joiner has not handled is not observed and starts no force-join counters`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P70, REQ-SDK-ARCH-1-RB8R22.T1.P7, INV-TJOIN-2-H7JSQM.T2.P12
- `a seated participant absent from the pending set is not pending on chain`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P74
- `a participant seated on chain with no pending entry is on chain`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P75
- `a joiner pending on chain whose inbound event it has not handled is on chain`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P76
- `a snapshot participant unknown to the cache while a JOIN is pending is admitted, not blacklisted`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P52, REQ-GOSSIP-4-J5Z4DF.T1.P39
- `a handler failure applying a recovered slash log during a refresh throws instead of reporting the refresh unavailable`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P67, UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P18, REQ-GOSSIP-4-J5Z4DF.T1.P45
- `a handler failure applying a recovered inbound log during a refresh throws instead of reporting the refresh unavailable`: UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P68, UNIT-TEST-EVENT-SYNC-SERVICE-1-0FB8Y4.P19, REQ-GOSSIP-4-J5Z4DF.T1.P46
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
