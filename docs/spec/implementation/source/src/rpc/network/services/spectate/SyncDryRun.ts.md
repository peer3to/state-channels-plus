# SyncDryRun.ts

> **Source:** [src/rpc/network/services/spectate/SyncDryRun.ts](../../../../../../../../../src/rpc/network/services/spectate/SyncDryRun.ts)

## Requirements

- [`REQ-SYNC-3-1P5ZHT` (Tail through the standard pipeline)](../../../../../../../specification/peer-communication/synchronization.md#req-sync-3-1p5zht)
- [`REQ-SYNC-5-YRPESM` (Detached verification with one verdict)](../../../../../../../specification/peer-communication/synchronization.md#req-sync-5-yrpesm)
- [`REQ-SYNC-11-79QHQY` (Conflict with retained history)](../../../../../../../specification/peer-communication/synchronization.md#req-sync-11-79qhqy)
- [`REQ-SYNC-2-TNT4F4` (Economic soundness before adoption)](../../../../../../../specification/peer-communication/synchronization.md#req-sync-2-tnt4f4)
- [`REQ-SYNC-9-NGJ447` (Spectator that cannot follow the chain)](../../../../../../../specification/peer-communication/synchronization.md#req-sync-9-ngj447)
- [`REQ-SDK-ARCH-4-GTN7QN` (Execution isolation)](../../../../../../../specification/runtime/sdk.md#req-sdk-arch-4-gtn7qn)
- [`REQ-MIRROR-1-XCY9CB` (Constrained equivalence)](../../../../../../../specification/enforcement/local-mirror.md#req-mirror-1-xcy9cb)
- [`REQ-SP-10-JMVHTB` (A peer keeps the blocks of its maintained proof, the snapshots of the proof's…)](../../../../../../../specification/disputes/state-proofs.md#req-sp-10-jmvhtb)

## UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ

Detached replay of the tail

- Setup: Give verified payloads whose tail has an invalid, late, conflicting or posted block, or lands next to a dispute or a paid exit; use a spectator, a pending participant and a participant
- Oracle: The canonical proof, state machine and queue do not change during the replay; an invalid block rejects the whole proof; a proof that cannot be used without evidence of a fault is abstained; a spectator aborts on an active dispute or proven double signing

- [x] `UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P1` — the inbound run that the proof consumes is not available: abstained, no install
- [x] `UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P2` — the proof passes the own final point but the chain tier does not reach the same final point: abstained, no install
- [x] `UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P3` — the first tail block passes and a later one fails: the whole proof is rejected, the first block is not kept and no event is published
- [x] `UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P4` — a rejected tail with the chain anchor past genesis: the payload is not kept, no event is published, the runtime stays usable
- [x] `UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P5` — provable fraud in a pending participant's tail: the fraud proof is stored, the view is unchanged and the dispute uses that view
- [x] `UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P6` — a rejected tail above a newer served final point: neither that finality nor an accepted block is kept
- [x] `UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P7` — a rejected tail on a reduced successor: fork, view and status are unchanged, nothing of the successor is held, signed or sent
- [x] `UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P8` — a genesis that an audit keeps for a successor stays with its full state when the sync of that successor is rejected
- [x] `UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P9` — an invalid tail block past the milestone bound: the whole proof is rejected
- [x] `UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P10` — a dispute that lands during the dry run and is found by the next block: a spectator aborts, the responder gets no verdict
- [x] `UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P11` — a dispute event during the dry run: a spectator aborts between two blocks and no later block starts
- [x] `UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P12` — a replay from below the anchor whose state at the anchor is above the deposits: rejected at the anchor
- [x] `UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P13` — a replay from below the anchor with a sound state at the anchor: accepted
- [x] `UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P14` — a second exit is paid during the balance read at the anchor: abstained
- [x] `UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P15` — a tail block posted after its author's deadline: abstained, no tail block is kept, signed or sent; a participant forces the author's timeout at once
- [x] `UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P16` — the same block above a valid tail block for a pending participant: nothing is kept and it stays pending
- [x] `UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P17` — a retained block conflicts and no signer is common: abstained, the retained block stays
- [x] `UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P18` — the dry run recovers a posted block and the sync is then rejected: the canonical pipeline applies the posted block once
