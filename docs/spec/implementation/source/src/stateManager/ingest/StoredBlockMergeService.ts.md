# StoredBlockMergeService.ts

> **Source:** [StoredBlockMergeService.ts](../../../../../../../src/stateManager/ingest/StoredBlockMergeService.ts)

## Requirements

- [`REQ-BLOCK-PIPE-2-PCXNT6` (Complete pre-execution validation)](../../../../../specification/block-progression/block-processing.md#req-block-pipe-2-pcxnt6)
- [`REQ-QSTORE-2-VYWJAQ` (Independent source allowances)](../../../../../specification/storage/queue.md#req-qstore-2-vywjaq)
- [`REQ-SP-12-ZS12X3` (A valid new signature of a required signer merges into its retained block, also…)](../../../../../specification/disputes/state-proofs.md#req-sp-12-zs12x3)
- [`REQ-BLOCK-PIPE-11-DCHAJ2` (Signature admission by participant union)](../../../../../specification/block-progression/block-processing.md#req-block-pipe-11-dchaj2)
- [`REQ-BLOCK-PIPE-17-TY6VV2` (Relay admission per block)](../../../../../specification/block-progression/block-processing.md#req-block-pipe-17-ty6vv2)
- [`REQ-GOSSIP-3-HQZNQX` (Re-broadcast on growth)](../../../../../specification/peer-communication/block-gossip.md#req-gossip-3-hqznqx)

## UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6

Stored confirmation strategy outcomes

- Setup: Drive the real merge service under live, spectating, calldata and dispute strategies with actual signed blocks; inspect persisted signatures and result or tripwire error.
- Oracle: Each variation below states its observable result; preserve all unrelated stored state and lifecycle policy.

- [x] `UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P1` — a block this peer never stored → undefined, nothing persisted
- [x] `UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P2` — an identical stored confirmation → DUPLICATE, signature set untouched
- [x] `UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P3` — a genuine new participant signature → BROADCAST and the signature is persisted
- [x] `UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P4` — stray signature only → stripped, post-strip re-check lands DUPLICATE
- [x] `UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P5` — stray + a real new signature → stray stripped, the real one merges, BROADCAST
- [ ] `UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P6` — under SpectatingValidationStrategy a genuine new signature → BROADCAST and persisted
- [x] `UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P7` — under CalldataCommittedStrategy the event-shaped confirmation (no signatures) → DUPLICATE, the tripwire never fires
- [x] `UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P8` — under CalldataCommittedStrategy a genuine new signature from a merged gossip copy → BROADCAST and persisted, as the live strategy
- [x] `UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P9` — under DisputeValidationStrategy a genuine new signature → DUPLICATE, not merged into the active proof and not re-gossiped
- [x] `UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P10` — a real synced spectator persists late signatures without an outgoing confirmation
- [x] `UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P11` — a pending joiner persists late signatures without relaying before participant promotion
- [x] `UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P13` — unrecoverable confirmations are removed while the stored block remains committed
- [x] `UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P14` — a committed participant using SpectatingValidationStrategy broadcasts genuine signature growth
- [x] `UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P15` — repeated copies from one source while the first merge is held: a copy that fills the source's quota with distinct eligible signers adds exactly the missing signature; signature variants of the held source add none and blacklist it
- [x] `UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P25` — the missing signatures of a retained JOIN block below the final point merge and shorten its run: DUPLICATE, not relayed, no verdict on the relayer
- [x] `UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P26` — a signature of a signer outside the channel on a retained block below the final point is not merged and not judged; the eligible ones merge
- [x] `UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P27` — many valid author signatures with other bytes: none is stored, DUPLICATE, the double signer is blacklisted and the relayer is not
- [x] `UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P28` — another valid author signature together with a missing confirmation: the confirmation merges, and the relayed block carries the held author signature
- [x] `UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P29` — a copy of a held block from a sender outside its participants: no sync, the sender is blacklisted and its signature is not merged
- [x] `UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P30` — one entry supplied by an outsider and by a participant: only the outsider is blacklisted, and only the participant's signature merges
- [x] `UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P31` — a missing signature after the source's participant bound is ignored
