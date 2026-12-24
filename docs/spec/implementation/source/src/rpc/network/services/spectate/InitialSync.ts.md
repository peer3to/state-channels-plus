# InitialSync.ts

> **Source:** [src/rpc/network/services/spectate/InitialSync.ts](../../../../../../../../../src/rpc/network/services/spectate/InitialSync.ts)

## Requirements

- [`REQ-SYNC-10-J8A5X2` (Initial sync)](../../../../../../../specification/peer-communication/synchronization.md#req-sync-10-j8a5x2)
- [`REQ-SYNC-12-VYJAZG` (Initial participant)](../../../../../../../specification/peer-communication/synchronization.md#req-sync-12-vyjazg)
- [`REQ-SPC-3-AZBKR1` ("Still syncing" answer)](../../../../../../../specification/peer-communication/synchronization.md#req-spc-3-azbkr1)
- [`REQ-AUTH-5-BQG9AG` (Post-authentication engagement follows the local lifecycle)](../../../../../../../specification/peer-communication/synchronization.md#req-auth-5-bqg9ag)
- [`REQ-TJOIN-3-DCZKS6` (Verified synchronization and membership)](../../../../../../../specification/peer-communication/targeted-channel-join.md#req-tjoin-3-dczks6)

## UNIT-TEST-INITIAL-SYNC-1-MCFDHB

Ask order and end of the initial sync

- Setup: Connect an `OPENED` runtime to participants that serve, answer still syncing, serve the replaced fork, disconnect or never answer; do it with and without a reduction crossed
- Oracle: One participant is checked and asked at a time; without a connected peer at the opening, the first one has two agreement windows to connect, or the runtime aborts; the sync deadline of two agreement windows starts once, at that connection or at the opening with a peer already connected, and is never extended; a check or sync that runs at the deadline ends first, and nothing new starts after it; each case ends in one success or one abort; an honest participant is not blacklisted

- [x] `UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P1` — the only participant keeps answering still syncing: it is asked again one agreement time after each answer; the runtime aborts at the one deadline and keeps the participant
- [x] `UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P2` — a participant reconnects after the initial sync succeeded: no second initial sync starts
- [x] `UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P3` — a participant check runs at the deadline: the check ends first, its answer starts no sync and the runtime aborts
- [x] `UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P4` — two participants: the check of the second starts after the first one ended
- [x] `UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P5` — a connection closes during its check: the peer is not asked and the runtime aborts at the deadline
- [x] `UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P6` — the first participant is still syncing after a reduction: the next one is asked at once and the first is not asked again after a success
- [x] `UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P7` — every participant is still syncing after a reduction: each is asked once and the first responder once more, at least one agreement time after its answer; it serves and the sync succeeds
- [x] `UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P8` — the first responder is still syncing at its final ask: abort without a blacklist
- [x] `UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P9` — the first responder is disconnected at its final ask: abort at once and no other participant is asked
- [x] `UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P10` — a participant connects after the pass started: it is asked before the final ask
- [x] `UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P11` — a participant disconnects while its answer is awaited: abort at once and the next participant is not asked
- [x] `UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P12` — the replaced fork is served within the grace period: ignored, the next participant is asked at once
- [x] `UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P13` — every participant serves the replaced fork within the grace period: one is asked again when the period ends and the sync succeeds
- [x] `UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P14` — one participant serves the replaced fork and the others are still syncing: it is asked again in the pass and at the end of its grace period, before the final ask
- [x] `UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P15` — the participant that served the replaced fork is disconnected at the end of its grace period: skipped without an abort
- [x] `UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P16` — the grace period ends after the deadline: abort once at the deadline
- [x] `UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P17` — the replaced fork is served again after the grace period: that participant is blacklisted and the runtime aborts at once
- [x] `UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P18` — the first answer after the grace period serves the replaced fork: its sender is blacklisted and the runtime aborts
- [x] `UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P19` — a newer snapshot is posted during the grace period: the end of the period does not move
- [x] `UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P20` — the reduced fork has its own active dispute: abort on the first answer, which gets no verdict
- [x] `UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P21` — a pending participant's sync meets an unreduced window: it abstains once and stays pending
- [x] `UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P22` — a joiner meets a window in its kill period: abort after one request and no blacklist
- [x] `UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P23` — the responder disconnects during the initial request: abort once, no internal error, no other participant asked
- [x] `UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P24` — an initial participant is served a block posted after its author's deadline: it abstains, takes nothing and aborts at the deadline
- [x] `UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P25` — an initial participant restarts without saved state while the chain is at the opening: it syncs, authors and signs
- [x] `UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P26` — a participant check runs at the deadline and then fails: the failure is reported to the top-level error handling, then the runtime aborts
- [x] `UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P27` — every participant is still syncing after a reduction and the sync deadline passes before the final ask: abort once, no participant asked again, no blacklist
- [x] `UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P28` — the final ask runs at the sync deadline and is then answered: its result counts and the sync succeeds
- [x] `UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P29` — chain genesis supplies the state before any peer connects: the connection deadline is cancelled, no abort
