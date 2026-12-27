# StoredBlockMergeService.test.ts

Test file: [test/unit/StoredBlockMergeService.test.ts](../../../../../../test/unit/StoredBlockMergeService.test.ts)
Exercises: [StoredBlockMergeService.ts](../../../../implementation/source/src/stateManager/ingest/StoredBlockMergeService.ts.md)

## Overview

Drive the real merge service under live, spectating, calldata and dispute strategies with actual signed blocks; inspect persisted signatures and result or tripwire error. The late-signature cases deliver missing signatures of a retained block below the final point and check the merge, the shortened run and the verdict. The quota case sends repeated copies from one source while the first merge is held: only the missing eligible signature is added, and variants of the source's own signature blacklist it. The sender cases supply a held block from outside its participants, alone and together with a participant.

## Tests

- `a retained JOIN milestone below the final point whose run needs supporting blocks gets the change block's missing direct signatures by gossip → merged, the run shrinks to the change block, its supporting blocks pruned; DUPLICATE: not relayed, no verdict on the relayer`: REQ-SP-12-ZS12X3.T1.P2, REQ-GOSSIP-3-HQZNQX.T1.P11, UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P25
- `a gossiped copy of a retained block below the final point with an added signature of a signer outside the channel → that signature not merged and not judged: DUPLICATE, the relayer not blacklisted and still connected, its eligible signatures merged`: REQ-BLOCK-PIPE-11-DCHAJ2.T1.P9, UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P26
- `a gossiped copy of a block above the final point carrying many valid signatures of its author with other bytes → none stored: one signature per signer, the proof bytes unchanged, no snapshot post or force exit; DUPLICATE: not relayed; the double signer blacklisted, the relayer not`: REQ-BLOCK-PIPE-11-DCHAJ2.T1.P8, UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P27
- `a gossiped copy of a block above the final point with another valid author signature and a missing confirmation → the confirmation merges; BROADCAST relays the held author signature, the other one neither stored nor relayed; the double signer blacklisted, the relayer not`: REQ-GOSSIP-3-HQZNQX.T1.P1, UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P28
- `a live copy of a held block above the final point from a sender outside its participants → no sync, that sender is blacklisted and its real missing signature is not merged`: REQ-BLOCK-PIPE-17-TY6VV2.T1.P1, UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P29
- `one entry of a held block supplied by an outsider and by a participant, each with another missing signature → only the outsider is blacklisted; the participant's signature merges, the outsider's does not`: UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P30
- `a real synced spectator persists late signatures without an outgoing confirmation`: UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P10
- `a pending joiner persists late signatures without relaying before participant promotion`: REQ-GOSSIP-3-HQZNQX.T1.P5, UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P11
- `repeated stored copies from one source while the first merge is held: a copy filling the source's quota with distinct eligible signers adds exactly the missing signature, the held bytes stay; valid signature variants of the held source add none, its held bytes stay and it is blacklisted`: UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P15
- `a stored copy whose missing signature comes after its participant bound → the signature is ignored, nothing is merged`: UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P31
- `unrecoverable confirmations are removed while the stored block remains committed`: UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P13
- `a block this peer never stored → undefined, nothing persisted`: UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P1
- `an identical stored confirmation → DUPLICATE, signature set untouched`: UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P2
- `a genuine new participant signature → BROADCAST and the signature is persisted`: UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P3
- `stray signature only → stripped, post-strip re-check lands DUPLICATE`: UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P4
- `stray + a real new signature → stray stripped, the real one merges, BROADCAST`: UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P5
- `a committed participant using SpectatingValidationStrategy broadcasts genuine signature growth`: UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P14
- `under CalldataCommittedStrategy the event-shaped confirmation (no signatures) → DUPLICATE, the tripwire never fires`: UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P7
- `under CalldataCommittedStrategy a genuine new signature from a merged gossip copy → BROADCAST and persisted, as the live strategy`: UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P8, UNIT-TEST-CALLDATACOMMITTED-STRATEGY-1-24K7DZ.P23
- `under CalldataCommittedStrategy a stray signature → stripped as the live strategy does, lands DUPLICATE`: UNIT-TEST-CALLDATACOMMITTED-STRATEGY-1-24K7DZ.P16
- `under DisputeValidationStrategy a genuine new signature → DUPLICATE: not merged into the active proof, not re-gossiped`: UNIT-TEST-STORED-BLOCK-MERGE-SERVICE-32-NJ5TZ6.P9
