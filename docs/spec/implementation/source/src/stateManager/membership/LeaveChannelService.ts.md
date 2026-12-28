# LeaveChannelService.ts

> **Source:** [LeaveChannelService.ts](../../../../../../../src/stateManager/membership/LeaveChannelService.ts)

## Requirements

- [`REQ-TJOIN-7-NNGTAY` (Terminal channel leave)](../../../../../specification/peer-communication/targeted-channel-join.md#req-tjoin-7-nngtay)
- [`REQ-LIF-10-QR8NQ9` (Terminal runtime departure)](../../../../../specification/settlement/lifecycle.md#req-lif-10-qr8nq9)
- [`REQ-DISPUTE-PIPE-7-76N72X` (Combined membership intent)](../../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-7-76n72x)
- [`REQ-DISPUTE-PIPE-8-BVR8XV` (Dispute admission orders block signatures)](../../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-8-bvr8xv)
- [`REQ-MIRROR-6-0WSB4V` (Replicated channel state is read from the chain, proven when the light client…)](../../../../../specification/enforcement/local-mirror.md#req-mirror-6-0wsb4v)
- [`REQ-MIRROR-7-W4ADP7` (Only an answer decides a chain read)](../../../../../specification/enforcement/local-mirror.md#req-mirror-7-w4adp7)
- [`REQ-RMSTORE-2-Y2T1PG` (Explicit intent lifecycle)](../../../../../specification/storage/progress-markers.md#req-rmstore-2-y2t1pg)
- [`REQ-SP-13-HDX4ZE` (A milestone holds at most 32 blocks, its first block included)](../../../../../specification/disputes/state-proofs.md#req-sp-13-hdx4ze)
- [`REQ-SP-15-MZCRY7` (A newer same-fork chain anchor becomes the start of the maintained proof, also…)](../../../../../specification/disputes/state-proofs.md#req-sp-15-mzcry7)

## UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9

Terminal leave state machine

- Setup: Enter through `P2pInstance.leaveChannel` or the internal signer route from every commitment state, or through the signer's own exit block with no leave call; block, fail or hold the exit's snapshot posts; take the exit block from a sync or live, before and after it is final; run the removal check with an answered, unanswered or refused read.
- Oracle: Hook substitution, the one watchdog bound, self-removal dispute input, one exit post per finalized block with at most one in flight and one follow-up post per queued trigger (an exit block posts again), one post in flight of an installed reduction that leaves no participant (threshold-final, or once its reduced result is committed; a post queued while one runs is replayed through the membership check), an expected refusal of that post when another post closed the channel first, a node refusal of an exit post at submission handled as an expected refusal (the post of a state that leaves no participant (the last member's exit block, or an installed reduction that left none), with nothing queued, runs its check again one block later), one `onLeftChannel` per drop to `SYNCED`, one terminal disposal and fatal errors for a stopped leave are exact; no cross-channel work starts.

- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P1` — immediate non-committed leave
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P2` — authored exit
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P3` — pending promotion
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P4` — more than N + 1 blocks before the leaver's exit start no fallback
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P5` — zero-block watchdog
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P6` — existing dispute wait and next-fork retry
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P8` — pending leave with the signer still local makes no chain membership read
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P9` — pending terminal leave rejects joinLobby
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P10` — pending terminal leave rejects joinChannel
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P11` — pending terminal leave rejects topUpBalance
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P12` — pending terminal leave rejects collectJoinChannelConfirmation
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P14` — a leave watchdog dispute that loses the evidence race keeps the leave waiting with no error
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P15` — disposal during a held watchdog upload stops the runtime at once, without waiting for the upload, and reports no leave
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P16` — an authored exit whose snapshot posts all fail falls back at the leave watchdog; a dispute submission that fails with no recognized chain refusal is a fatal runtime error and leaves no dispute marker
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P17` — an authored exit whose snapshot posts all fail falls back at the leave watchdog; an evidence-expired refusal waits for the window's reduction, and the reduced fork that drops the leaver emits `onLeftChannel`
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P23` — Both founders get `onLeftChannel` after the last exit closes the channel and status becomes NOT_OPENED
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P24` — Leaving an unobserved join waits for authorization expiry, then settles SYNCED with `onLeftChannel` and no dispute
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P25` — JOIN observation while leave waits changes it to member exit handling; explicit disposal stops the unfinished member leave
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P26` — Both founders leave through the public runtime API, both get `onLeftChannel`, the channel disappears from the open-channel registry and on-chain participants become empty
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P27` — With an unconsumed on-chain JOIN blocking exit snapshot updates, both founders submit self-removal disputes on the original fork without changing the chain snapshot first; each gets `onLeftChannel` and reduction seats the sole joiner
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P28` — After an uncertain join submission preserves local pending status but never lands, leave waits for authorization expiry and resolves SYNCED with the address absent from both on-chain participant sets
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P29` — a leave that settles while its exit's posts are blocked ends the exit: the leave watchdog starts no self-removal dispute and no further post runs
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P30` — disposal stops the exit's snapshot posts together with the leave
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P31` — the one leave watchdog stays armed from the leave call through the authored exit and is cancelled when the exit settles
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P32` — the finalized exit block makes the leaver post the latest state snapshot, and that post settles the leave with no dispute
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P33` — a post blocked by an unconsumed inbound join lands nothing; the post of a later finalized block that consumes the join lands the exit, with no dispute
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P34` — when no block consumes the blocking join, each finalized block posts again and lands nothing, and the leave watchdog starts one self-removal dispute
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P35` — at most one exit post is in flight: blocks finalized while a refused post runs queue exactly one more post after it, and the next finalized block posts again
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P36` — an exit block the application authors with no leave call sets self-removal and is posted the same way; the runtime ends `SYNCED` with self-removal still set and no dispute
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P37` — after an exit block with no leave call, a dispute observed on the fork carries the leaver's self-removal at once; the reduced snapshot drops it and self-removal stays set
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P38` — a join in progress at the leave watchdog's expiry re-arms the watchdog and starts no dispute
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P39` — a new fork that still holds the signer restarts the exit there as a requested leave; the force-exit flag stays set
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P40` — a finally refused first join emits `onLeftChannel` once; a race or authorization refusal emits it before `onAbort`
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P41` — a submitted join that expires before it lands emits `onLeftChannel` once with no leave call

- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P42` — an expected exit-post chain refusal reaches the internal logger and normal later posting remains enabled
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P43` — an unexpected exit-post error reaches fatal runtime handling instead of being swallowed
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P44` — a block finalized while a post runs queues no further post when that post returns a snapshot that drops the signer: one send, no second post
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P45` — a lone leaver whose installed self-removal reduction has no participant while the chain still lists it starts exactly one post of that reduced fork; the post closes the channel and the leave settles
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P46` — a leaver whose installed self-removal reduction keeps other participants starts no post while the chain still lists it; the remaining participants' adoption settles the leave
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P47` — a leaver's exit post of a non-final reduction that leaves no participant, prepared and held at its send while the reducer's adoption post closes the channel, is refused with `RaceConditionGenesisTimestampNotAvailable`: the refusal is logged once, no runtime error is raised and the leaver gets `onLeftChannel` once
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P48` — a post queued during an in-flight zero-participant post is replayed through the membership check and closes the channel: a leaver whose install-time post of a non-final reduction finds no reduced result posts that fork again once the post ends when the reduced result is committed during it, and that post closes the channel while the reducer's adoption and its retry fail
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P49` — a queued exit post is replayed once: an exit-block leaver whose exit leaves no participant makes one follow-up post per queued trigger while its posts are refused, never back-to-back posts
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P50` — a leave watchdog that expires after the leaver submitted its self-removal dispute for an observed dispute, while that fork is still disputed, starts no second dispute; the reduced snapshot that drops the leaver emits `onLeftChannel` once
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P51` — an exit snapshot that lands on chain before the leaver's self-removal dispute is sent: the chain refuses the upload with `ErrorCantParticipateInDispute`, the refusal raises no runtime error, and the leaver drops to `SYNCED` with one `onLeftChannel` and no `onAbort`
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P52` — a runtime that becomes a pending joiner or participant again after its membership ended clears the ended exit's force-exit flag; the flag stays set from the exit until then
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P53` — a leave watchdog that expires after the exit snapshot moved the leaver's local anchor past its latest block, while its membership check still reads the chain, runs that check first: the check settles the leave and no self-removal dispute starts
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P54` — a leave watchdog that expires after the chain dropped the leaver, while the leaver received no chain event of that exit snapshot (event-intake lag, so no event requested a membership check), runs its own membership check: the check settles the leave and no self-removal dispute starts
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P55` — the runtime aborts while the expired leave watchdog's own membership check is parked on its chain read: the check resumes after the disposal cut-off, no self-removal dispute reaches the chain and no runtime error is raised
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P56` — a leave watchdog whose membership check finds the exit pending starts the self-removal dispute; the remaining participants' exit snapshot moves the leaver's local anchor past its latest block while that dispute is built: the dispute is a no-op with no submission and no runtime error, and the check settles the leave with one `onLeftChannel`
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P57` — a participant removed by a same-fork snapshot update it never installed, while its local fork is the stale disputed one that still lists it, drops to `SYNCED` and gets `onLeftChannel`
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P58` — the same never-installed removing snapshot while the chain lists the signer as a pending joiner: the participant stays `PARTICIPATING`, gets no `onLeftChannel` and its membership is never dropped
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P59` — a removal check whose read no provider answers: fatal, it ends nothing
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P61` — a removal check whose read answers that the chain lists the signer ends nothing
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P63` — a removal check whose read fails with a refusal of the chain access (no read failure): fatal, it ends nothing
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P65` — a removal check of a peer with an exit reads nothing
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P66` — a removal check of a peer no longer `PARTICIPATING` reads nothing
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P67` — a removal check of a peer that tracks a join reads nothing
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P68` — a sync tail that drops the leaver and is not final posts nothing; the sync that makes it final posts the exit once
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P69` — a live tail that drops the leaver and is not final posts nothing; the signatures that make it final post the exit once
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P70` — a sync tail that drops the leaver never becomes final: the leave watchdog's self-removal dispute removes it
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P71` — a live tail that drops the leaver never becomes final: the leave watchdog's self-removal dispute removes it
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P72` — a queued check held at its state read while the runtime is disposed, whose read then fails because the executor ended: no runtime error is reported
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P73` — an exit post the node refuses at submission (the leaver cannot pay its fee) is logged, raises no runtime error and starts no dispute; once the leaver can pay, a later finalized block's post lands the exit and the leaver gets `onLeftChannel`
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P74` — the post of the last member's exit block, which leaves no participant, is refused by the node at submission while a check queues one more post: one follow-up post runs, refused too, and no runtime error is reported
- [x] `UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P75` — the post of the last member's exit block, which leaves no participant, refused by the node at submission with nothing queued, runs its check again one block span later and posts again until the leaver can pay; then it closes the channel
