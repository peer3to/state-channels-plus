# SpectateService.ts

> **Source:** [src/rpc/network/services/spectate/SpectateService.ts](../../../../../../../../../src/rpc/network/services/spectate/SpectateService.ts)

## Requirements

- [`REQ-SPC-4-Y33NQX` (Independent requests)](../../../../../../../specification/peer-communication/synchronization.md#req-spc-4-y33nqx)
- [`REQ-SYNC-6-0SX5EG` (Canonical merge)](../../../../../../../specification/peer-communication/synchronization.md#req-sync-6-0sx5eg)
- [`REQ-SYNC-8-6GN10G` (Verdict consequences)](../../../../../../../specification/peer-communication/synchronization.md#req-sync-8-6gn10g)
- [`INV-SYNC-3-A7A2ED` (Fail-closed with caller-owned consequence)](../../../../../../../specification/peer-communication/synchronization.md#inv-sync-3-a7a2ed)
- [`REQ-SYNC-1-T2589H` (Request target)](../../../../../../../specification/peer-communication/synchronization.md#req-sync-1-t2589h)
- [`REQ-SPC-3-AZBKR1` ("Still syncing" answer)](../../../../../../../specification/peer-communication/synchronization.md#req-spc-3-azbkr1)
- [`REQ-GOSSIP-4-J5Z4DF` (Eligible transport contribution)](../../../../../../../specification/peer-communication/block-gossip.md#req-gossip-4-j5z4df)
- [`REQ-SP-15-MZCRY7` (A newer same-fork chain anchor becomes the start of the maintained proof, also…)](../../../../../../../specification/disputes/state-proofs.md#req-sp-15-mzcry7)
- [`REQ-LIF-16-ZKTNG8` (Automatic cleanup of a reduced fork)](../../../../../../../specification/settlement/lifecycle.md#req-lif-16-zktng8)
- [`REQ-SDK-ARCH-3-WHTDWX` (Event fidelity)](../../../../../../../specification/runtime/sdk.md#req-sdk-arch-3-whtdwx)
- [`REQ-MSG-9-BFN9P5` (Spectating MUST be fail-closed)](../../../../../../../specification/settlement/cross-layer-messages.md#req-msg-9-bfn9p5)
- [`REQ-MSGSTORE-1-6ME9D7` (Content-addressed store with tip tracking)](../../../../../../../specification/storage/message-blocks.md#req-msgstore-1-6me9d7)

## UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH

Independent requests and the canonical merge

- Setup: Run requests at once; refuse, cut or answer them; hold a verified sync before its merge while live blocks, disputes, snapshots, reductions, an abort or the channel's close arrive
- Oracle: Each request has its own answer and verdict; one connection is counted once; a rejected responder is blacklisted; the merge takes only what still fits the canonical view, and a proof it does not take gives no verdict on the responder; effects of merged blocks run once

- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P1` — two identical requests at once: two answers, both succeed
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P2` — two requests at once for different heights: two answers, both succeed
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P3` — the responder refuses two requests at once: both are suspected and their one connection is counted once
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P4` — the connection is lost under two requests at once: both are suspected and the lost connection is counted once
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P5` — a source-fork block that arrives before the successor install: dropped without a verdict, its sender is not struck
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P6` — a successor block's queue timeout on an observer on the source fork: each sender proves that fork, the observer moves to it and stores the block
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P7` — a verified answer for a fork that is deleted before the merge: abstained, nothing of the fork is held
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P8` — the sender of an unknown-fork block proves another latest fork: blacklisted, the spectator aborts
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P9` — a still-syncing answer to a pinned request right after a fork start: rejected and blacklisted at once
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P10` — a still-syncing responder asked open-ended and pinned at once: only the pinned request is rejected
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P11` — a proof below the anchor asked for at its own height and at a higher one at once: only the second is rejected
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P12` — an answer with no payload and no still-syncing note: rejected as `answer without a payload`
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P13` — a valid higher proof for a frozen fork: abstained, the frozen proof is unchanged
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P14` — a sync of a frozen fork takes the newer chain anchor and stays frozen
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P15` — an own dispute starts while the dry run is in flight: it uses the canonical view, and the sync takes nothing
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P16` — a live block, an external read and a transaction run between two dry-run blocks on the canonical view
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P17` — a live block during the wait for the merge executes at once, then the merge reaches the tip
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P18` — an abort before the merge: nothing is merged, signed, sent or published, the responder gets no verdict
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P19` — an abort while the effects of the accepted blocks run: the install is kept and the result is aborted
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P20` — signer calls before the merge use the canonical view and its next height
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P21` — a dispute audit before the merge starts from the canonical final point
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P22` — the final reduction event arrives before the merge: the node installs the successor and the sync merges into it
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P23` — the own reduction finds the fork already left through a sync: it stops without an abort or a fatal error
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P24` — a held install commits and the sync reaches the tip
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P25` — the channel closes after the verification and before the merge: nothing is merged, a spectator ends with the closed channel
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P26` — the same author's live block at a synced height is accepted before the merge: the block stays; a spectator aborts, the responder gets no verdict
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P27` — the same case for a participant: the conflicting-histories proof is stored and the dispute is requested
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P28` — the proof starts above a held unfinalized block: the block is dropped without a conflict
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P29` — the event of a snapshot posted during the sync arrives after the merge: the proof already starts at that anchor
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P30` — the event arrives before the merge and is ahead of the tip: a spectator aborts
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P31` — the event arrives before the merge and the block is held: the merge takes the tail and keeps the newer start
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P32` — an own join and exit in one sync: the join ends, the exit commits and the leave ends once
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P33` — two synced blocks publish their events once, in block order, at the merge
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P34` — two posted blocks and the own turn after the second: only the first is signed, both are relayed
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P35` — the same blocks without a post: both are signed and relayed
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P36` — a synced participant that got forged confirmations of a final window serves that window by its chain result only
- [x] `UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P37` — a participant's probe of an honest source while the kill period is open: one request, no verdict, the source is kept
