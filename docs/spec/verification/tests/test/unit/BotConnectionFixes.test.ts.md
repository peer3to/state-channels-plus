# BotConnectionFixes.test.ts

Test file: [test/unit/BotConnectionFixes.test.ts](../../../../../../test/unit/BotConnectionFixes.test.ts)

## Overview

Exercises channel discovery, terminal leave, authoritative initial-sync eligibility and force-join timing through runtime APIs and real channel state.

The own-join cases carry the IDs `U75a`…`U75h`. `U75e` holds the joiner's force-join deadline task
and parks every snapshot post; the founders omit the joiner's landed join and author nothing, so a
founder's participant-timeout dispute opens the window and the leaving joiner answers it with its own
self-removal dispute while its force-join record shows no dispute started. After the reduction the joiner
is still pending and the chain still lists it; the posts are released, the founders author until the
chain drops it, and only then the held deadline task runs. The joiner's dispute requests are observed
from the reduction on: none is made, the joiner ends `SYNCED` with one `onLeftChannel` and no tracked
join. `U75g` fails a prepared first join's receipt (the snapshot stays at its pin), then, once the chain
passed the two-second authorization, submits the same join again; a static call pins the second refusal
to `RaceConditionJoinChannelExpired`. The oracles are the `onLeftChannel` and `onAbort` counts and the
order of the second `onLeftChannel` before the abort. The disposal case holds a joiner's force-join
check at its membership read (the runtime's disposal releases it), lets a counted block queue one more
check, suppresses the founders' participant timeouts, disposes the joiner and, after an absence window
of two agreement windows, finds no new dispute, status or `onLeftChannel` event and no dispute window on
the fork. `U75f` makes a prepared first join's submission
uncertain (its authorization stays open for 120 seconds), then a founder posts a snapshot that lists no
pending join; after the joiner handled that snapshot event its status is still `PENDING_PARTICIPANT` and
its join is still pending. `U75b` lets an uncertain join pass its authorization deadline on chain and
waits for the joiner's `onLeftChannel`; the oracles are the `SYNCED` status and the ended join. `U75h`
makes a first join's submission uncertain with a 15-second authorization, holds its expiry timer and
fires it while the joiner's clock is still at or before the deadline; a record-only scheduling probe
shows the check armed the `join authorization expiry` timer again, and once the chain passed the
deadline the joiner ends `SYNCED` with one `onLeftChannel`.

The first `U71` case starts two founders, has both leave and send their exits on their leave turns, and
waits for both `onLeftChannel` events. The oracles are the closed channel with no participants, then
each founder reaching `NOT_OPENED`, awaited by status: the leave check reports `onLeftChannel` when the
membership drops, before the channel-close handler sets `NOT_OPENED`, and the specification does not
order the two.

The second `U71` case runs the same two-founder flow with both founders' exit posts parked before they
prepare. Once both exit blocks are committed, a JOIN lands that no block can consume, because no member is
left to author one. The last leaver's parked post is released and refused, and its result is parked. One
membership check then runs and queues one post, and the result is released. The oracles are the two
recorded refusals and, after a three-second absence window with no block or chain event, exactly two
started posts.

The `U72` exit cases stage an exit, with a leave call or without one (an exit block the application
authors on its own turn), and most of them block its same-fork post with a JOIN the founders omit (the
joiner's force-join dispute is suppressed; the leaver's self-removal disputes are recorded, and sent only
where the case resolves the dispute). They record each `postStateSnapshotWait` of the leaver and park its
results or its `multicall` send where the case needs a post in flight. The oracles are the recorded post
results and starts, the leaver's mined send, the recorded dispute submissions, the recorded watchdog task,
the leaver's self-removal flag, the chain participants and the leaver's `onLeftChannel`. The probe
forwards each post's own result: a returned snapshot is recorded as posted, an empty return as a no-op.
A post that lands the exit while a block finalizes during it is held at its send; its oracle is one
started post and one leaver transaction. The node-refusal case empties the leaver's native balance with one plain
transfer before its leave, so the node refuses its exit post at submission: its oracles are a `failed` post
result, the leave logger's "The node refused the exit snapshot post at submission" entry naming the funds
error, no detached error and no `onLeftChannel`; after the amount is paid back, one finalized block of the
remaining founders gives a last `posted` result, `onLeftChannel`, a chain participant set without the leaver
and no dispute submission. The watchdog-after-settlement case keeps the leaver blind to block gossip and parks its chain
membership reads, so the remaining participants' exit snapshot becomes its local anchor above its latest
block while its membership check waits; it asserts no `onLeftChannel` yet, then its held watchdog runs and the reads are released. Its oracles
are no self-removal dispute log or submission, one `onLeftChannel` and no host error. The event-lag case
clears the leaver's channel event listener before the exit snapshot is posted, so no chain event requests a
check: once the chain drops the leaver, it still has no `onLeftChannel` and its local snapshot still lists
it, and only the held watchdog's own check settles the leave, with the same oracles. The watchdog-disposal
case runs the leaver inline, parks its chain membership reads, runs the held watchdog until its own check
is parked, then aborts the runtime with its teardown held after the disposal cut-off and releases the read;
the leaver's chain nonce is unchanged two seconds later, and after the teardown completes no detached error
follows. The build-race case lets the watchdog's own check find the exit pending, so the
self-removal dispute starts and its construction is parked at the state-proof read; the remaining participants
then post the exit snapshot, which becomes the blind leaver's anchor and settles the leave, and the
construction is released. Its oracles are no submission, the marker rolled back, one `onLeftChannel` and no
host error. The refusal and failure cases record the leave's own logger
entries, make the post fail with an error that is no chain refusal, and settle detached work: a
refusal leaves no detached error, the failure surfaces as one. The pending-join case gives a leave of
an uncertain join a three-second watchdog and records its scheduled watchdogs until the join expires.
The fork-restart case keeps one founder blind to block gossip while the leaver authors an exit block with
no leave call, so that block is never final; another founder then signs an out-of-turn block at the exit's
height, a real invalid state transition that the blind founder disputes from the state before the exit.
The offender contributes no evidence and the leaver's own disputes are recorded, not sent, so the reduction
proves the state before the exit: the successor fork drops the offender and still seats the leaver; the oracles are its leave state on the new fork, its `onLeaveTurn` count, its self-removal flag
and the chain participants after its second exit. The lone-leaver case starts two founders; founder 0 exits on its
leave turn and its posted exit leaves founder 1 alone. Founder 1 then leaves without sending its exit, and its held
leave watchdog is run, so its self-removal dispute (final at upload) leaves no participant. Its oracles are one
started exit post recorded as posted, one recorded self-removal submission, the closed channel and the leaver's
`onLeftChannel`. The two two-leaver cases start two founders that both leave without sending their exits, with
timeout checks suppressed and both leave watchdogs held. Founder 0's watchdog is run, and founder 1 answers its
self-removal dispute with its own, so the window holds two disputes and none is final. Founder 1's reduction
attempts are held, so founder 0 alone reduces; its adopt-only post is parked at its send and its exit posts park
before they prepare. After the kill period founder 1's attempt is released and it installs the reduced fork with no
participant. In the first case founder 1's exit post closes the channel; the parked adoption is then sent, and its
oracles are its revert name, the recorded `adoptReducedFork-*` retries, the deleted chain snapshot, both
`onLeftChannel` and `onAbort` counts and the host errors. In the second case founder 1's exit post is parked at its
send, the adoption closes the channel and the post is then sent; its oracles are the post's revert name, the
recorded post result, the leave logger's refusal entry, the host errors and its `onLeftChannel` count. A third
two-leaver case holds founder 1's reduce at its send instead, so founder 1 installs the reduced fork at the end of
the kill period without reducing; its install-time exit post finds no reduced result and is parked after its
no-op result. Founder 0's reduce then lands while that post is parked, founder 1's commit check queues a post, and
founder 0's adoption and its one retry fail at their send. Once the parked post is released, its oracles are a
second founder-1 post recorded as posted, the deleted chain snapshot and closed channel, the two failed adoption
sends with one scheduled retry, both `onLeftChannel` and `onAbort` counts and no host error other than the failed
retry. The case where the leave awaits its leave turn also checks that the leaver starts no post of the
reduced state, which keeps the other founders. While a watchdog expiry is awaited the remaining participants keep authoring, so no idle writer
is timed out.

## Tests

- `U70: a lobby open makes both founders join the opened channel's discovery key as participants`: REQ-TJOIN-2-MFWADG.T2.P1, UNIT-TEST-LOCAL-P2P-SIGNER-1-Q80VPW.P6
- `U71: both founders leave and the last exit closes the channel → both get onLeftChannel on NOT_OPENED`: REQ-LIF-10-QR8NQ9.T2.P1, UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P23
- `U71: a last leaver whose exit leaves no participant and whose posts a JOIN that no block consumes refuses makes one follow-up post per queued trigger, never back-to-back posts`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P49
- `U72: a same-fork snapshot post waiting on an inbound message its snapshot has not consumed reverts with the pending-inbound refusal and posts nothing`: REQ-ENFSNAP-3-VD9T8A.T2.P1, UNIT-TEST-SNAPSHOT-UPDATE-SERVICE-1-A4B38N.P10
- `U72: a leaver posts the latest state snapshot once its exit block is final, and that snapshot settles the leave with no dispute`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P32
- `U72: a leaver whose exit is blocked by an inbound join that no block consumes posts again on each finalized block and starts one self-removal dispute when the one leave watchdog expires`: REQ-ENFSNAP-3-VD9T8A.T2.P2, REQ-LIF-10-QR8NQ9.T1.P13, UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P34
- `U72: a leaver whose exit is blocked by an inbound join posts the exit once the remaining participants' finalized block consumes the join, with no self-removal dispute`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P33, REQ-LIF-10-QR8NQ9.T1.P12
- `U72: blocks finalized while the exit's snapshot post runs queue one more post after it when that post did not land the exit, and the next finalized block posts again`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P35
- `U72: a leaver whose exit the remaining participants post while it sees no further block settles the leave, and the leave watchdog starts no self-removal dispute`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P29, REQ-LIF-10-QR8NQ9.T1.P17
- `U72: a leave watchdog that expires after the remaining participants' exit snapshot moved the leaver's local anchor past its latest block, while its membership check still reads the chain, starts no self-removal dispute; the check settles the leave once with no runtime error`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P53, REQ-LIF-10-QR8NQ9.T1.P37
- `U72: a leave watchdog whose membership check finds the exit pending starts the self-removal dispute; the remaining participants' exit snapshot moves the leaver's local anchor past its latest block while that dispute is built, so the dispute is a no-op: no submission, the dispute marker rolls back, one onLeftChannel and no runtime error`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P56, REQ-LIF-10-QR8NQ9.T1.P38
- `U72: a leave watchdog that expires after the chain dropped the leaver, while the leaver has not received the exit snapshot's chain events, runs its own membership check: the check settles the leave with no self-removal dispute and no runtime error`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P54
- `U72: a leaver aborted while its expired leave watchdog's own membership check reads the chain sends no self-removal dispute and raises no runtime error`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P55
- `U72: disposing a leaver whose exit is blocked stops its posts: the block that consumes the join sends nothing from it`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P30
- `U72: a dispute observed while the leave awaits its leave turn makes the leaver submit its self-removal dispute at once, with no evidence comparison and before the leave watchdog; the leave completes only on the reduced snapshot that drops it, and the leaver posts no snapshot of that reduced state, which keeps other participants`: REQ-LIF-10-QR8NQ9.T1.P18, REQ-LIF-10-QR8NQ9.T1.P30, UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P46
- `U72: a dispute observed after an exit block the application authored with no leave call makes the leaver submit its self-removal dispute at once, with no evidence comparison; the reduced snapshot drops it and its runtime is SYNCED with the self-removal still set`: REQ-LIF-10-QR8NQ9.T1.P19, UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P37
- `U72: a leave watchdog that expires after the leaver submitted its self-removal dispute for an observed dispute, while that fork is still disputed, starts no second dispute; the leave completes once on the reduced snapshot that drops it`: REQ-LIF-10-QR8NQ9.T1.P33, UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P50
- `U72: an exit snapshot that lands before the leaver's self-removal dispute is sent makes the chain refuse that upload with ErrorCantParticipateInDispute; the refusal is not fatal and the leave completes once, SYNCED with no abort`: REQ-LIF-10-QR8NQ9.T1.P34, UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P51
- `U72: an exit block the application authored with no leave call is posted the same way: a later finalized block's post lands it once the join is consumed, and the runtime ends SYNCED with onLeftChannel, the self-removal still set and no dispute`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P36, REQ-LIF-10-QR8NQ9.T1.P21
- `U72: a block finalized while the exit's snapshot post runs queues no further post when that post lands the exit: the leaver sends once and posts no more`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P44
- `U72: a chain refusal of the exit's snapshot post reaches the leave's logger with its custom error and is not fatal: the next finalized block posts again`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P42, REQ-LIF-10-QR8NQ9.T1.P24
- `U72: an exit post that fails with an error that is no chain refusal is a fatal runtime error`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P43, REQ-LIF-10-QR8NQ9.T1.P25
- `U72: a last leaver whose exit leaves no participant and whose exit post the node refuses at submission, for want of its fee, makes one follow-up post for the check queued during that post, refused too, with no host error`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P74
- `U72: a last leaver whose exit leaves no participant and whose exit post the node refuses at submission, with nothing queued, posts again one block later until it can pay its fee; then the post closes the channel with no host error`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P75, REQ-LIF-10-QR8NQ9.T1.P54
- `U72: an exit post the node refuses at submission, the leaver unable to pay its fee, is logged and not fatal: once the leaver can pay, a later finalized block's post lands the exit with no dispute`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P73
- `U72: a leave of a pending join the chain has not shown re-arms the leave watchdog at each expiry with no dispute, and the join's expiry ends the leave and cancels the watchdog`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P38, REQ-TJOIN-7-NNGTAY.T1.P12
- `U72: a reduction that replaces the fork of an exit block the application authored with no leave call by a state that still seats the leaver restarts the exit there as a requested leave: its leave turn comes, self-removal stays set and its exit settles`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P39
- `U72: a lone leaver whose self-removal dispute leaves no participant posts that reduced fork once after installing it, and that post closes the channel and settles the leave`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P45
- `U72: two leavers whose self-removal disputes form a non-final reduction that leaves no participant: a leaver's post closes the channel, the reducer's later adoption post of that fork is refused with RaceConditionGenesisTimestampNotAvailable and not retried, and each leaver leaves once with no abort`: REQ-LIF-10-QR8NQ9.T1.P31, UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P23
- `U72: a leaver's exit post of a non-final reduction that leaves no participant, held at its send while the reducer's adoption post closes the channel, is refused with RaceConditionGenesisTimestampNotAvailable, logged as a chain refusal and not fatal, and the leaver leaves once`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P47
- `U72: two leavers whose self-removal disputes form a non-final reduction that leaves no participant: a reduced result committed while the leaver's install-time post runs queues a post that the leaver's membership check sends after it, and that post closes the channel while the reducer's adoption and its retry fail; each leaver leaves once with no abort`: REQ-LIF-10-QR8NQ9.T1.P32, UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P48
- `U73: a latest-state request to a responder past its initial load that has not installed the chain's fork → refused for that fork, requester not blacklisted`: REQ-SYNC-1-T2589H.T2.P1, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P42
- `U73: a latest-state request to a responder whose own fork is behind the chain-derived fork while its successor install runs → the answer is served from the derived fork without waiting for the install, neither side blacklisted`: REQ-SYNC-1-T2589H.T2.P2, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P43
- `RO2: seating a join during its deadline membership read prevents a stale dispute request`: UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P46, UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P72
- `RO2: the block bound passing while the deadline awaits membership requests only one dispute`: UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P47
- `RO2: reduction seats the pending join on a successor fork while its old deadline read is held`: UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P48
- `AO4: a force-join deadline reads a real expired evidence window and retains the pending join without submitting`: UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P49, INV-MEMBERSHIP-PENDING-1-2H1T75.T1.P9, INV-TJOIN-2-H7JSQM.T1.P7, INV-TJOIN-2-H7JSQM.T2.P10, UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P70, REQ-MIRROR-6-0WSB4V.T1.P3
- `U74: observing its own join arms the force-join deadline at once, one full turn window per pending turn, while the counting grace still runs`: INV-TJOIN-2-H7JSQM.T2.P1, UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P35
- `U74: a submitted join not yet observed on chain starts neither force-join bound while blocks arrive`: INV-TJOIN-2-H7JSQM.T2.P2, UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P36
- `U74: the force-join deadline passing with no new block requests the force-join dispute`: INV-TJOIN-2-H7JSQM.T2.P3, UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P37
- `disposing a joiner while its force-join check is held at its membership read and another check waits behind it submits no dispute and emits no membership event`: UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P83
- `U75a: a delayed on-chain observation starts the deadline and the counting grace at observation, not at submission`: INV-TJOIN-2-H7JSQM.T2.P4, UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P38, UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P71, REQ-SDK-ARCH-1-RB8R22.T1.P8
- `U75b: an uncertain join that never reaches the chain → the join stays pending until the chain passes its authorization deadline, then the runtime leaves to SYNCED`: INV-TJOIN-2-H7JSQM.T2.P11, REQ-LIF-10-QR8NQ9.T1.P23, UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P73, UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P41, UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P77, REQ-SDK-ARCH-1-RB8R22.T1.P14
- `U75c: a pending joiner whose join never lands → its leave waits for the join and settles back to SYNCED once the authorization expired on chain`: REQ-LIF-10-QR8NQ9.T2.P2, UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P24
- `U75d: a join observed during the leave's join wait turns the leave into a member's leave`: REQ-LIF-10-QR8NQ9.T2.P3, UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P25
- `U75e: a leaving joiner whose landed join a founder's timeout dispute reduces away while the chain still lists it → once the chain drops it, its force-join check starts no dispute and lowers it to SYNCED with one onLeftChannel`: REQ-LIF-10-QR8NQ9.T2.P4, UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P81
- `U75f: a pending joiner whose uncertain join can still land handles a snapshot event that does not list it → it stays PENDING_PARTICIPANT with its join open`: UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P18
- `U75g: a finally refused first join emits onLeftChannel once and does not abort; a later join of the same runtime refused for its expired authorization emits its onLeftChannel before onAbort, each once`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P40, REQ-LIF-10-QR8NQ9.T1.P22
- `U75h: a join authorization expiry timer that fires while the joiner's clock is still at or before the deadline arms the expiry timer again → once the chain passes the deadline the unlanded join ends SYNCED with one onLeftChannel`: UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P88
- `U76: blocks committed during the agreementTime grace after the joiner observes its join are not counted; counting starts at the first block after it`: INV-TJOIN-2-H7JSQM.T2.P6, UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P40
- `U130: a leave of another topic during the handoff → the join still rematches on its own topic`: REQ-LOBBY-9-N894C0.T1.P27
- `U130: a new join after a leave during the handoff → its failed negotiation rematches again`: REQ-LOBBY-9-N894C0.T1.P29
