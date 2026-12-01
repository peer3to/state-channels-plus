# BlockCommitService.ts

> **Source:** [src/stateManager/block/BlockCommitService.ts](../../../../../../../src/stateManager/block/BlockCommitService.ts)

## Requirements

- [`REQ-TJOIN-3-DCZKS6` (Verified synchronization and membership)](../../../../../specification/peer-communication/targeted-channel-join.md#req-tjoin-3-dczks6)
- [`REQ-TJOIN-5-Q795M7` (Phase-specific failure)](../../../../../specification/peer-communication/targeted-channel-join.md#req-tjoin-5-q795m7)
- [`REQ-GOSSIP-4-J5Z4DF` (Eligible transport contribution)](../../../../../specification/peer-communication/block-gossip.md#req-gossip-4-j5z4df)
- [`REQ-DISPUTE-PIPE-8-BVR8XV` (Dispute admission orders block signatures)](../../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-8-bvr8xv)
- [`REQ-PROOFSTORE-2-DBN7SY` (Advance with own finality)](../../../../../specification/storage/proof-store.md#req-proofstore-2-dbn7sy)
- [`REQ-SYNC-5-M7W6JX` (Install only from where the requester stands)](../../../../../specification/peer-communication/synchronization.md#req-sync-5-m7w6jx)
- [`REQ-PROOFSTORE-9-H50Z18` (The tail and the head)](../../../../../specification/storage/proof-store.md#req-proofstore-9-h50z18)

## UNIT-TEST-BLOCK-COMMIT-SERVICE-1-V6TP9S

Later cooperative inclusion

- Setup: Commit the first block that includes a receipt-confirmed pending joiner
- Oracle: Status advances to participating and force-join bookkeeping clears without changing the earlier connect result

- [x] `UNIT-TEST-BLOCK-COMMIT-SERVICE-1-V6TP9S.P1` — pending joiner included by first committed block
- [x] `UNIT-TEST-BLOCK-COMMIT-SERVICE-1-V6TP9S.P2` — the full ingest pipeline stores a block without signing when dispute admission precedes commit
- [x] `UNIT-TEST-BLOCK-COMMIT-SERVICE-1-V6TP9S.P3` — a spectator commit persists state and calls success without signing or gossip
- [x] `UNIT-TEST-BLOCK-COMMIT-SERVICE-1-V6TP9S.P4` — a commit inserting the spectator promotes it and signs and gossips once
- [x] `UNIT-TEST-BLOCK-COMMIT-SERVICE-1-V6TP9S.P5` — dispute replay with a historical union preserves current off-chain eligibility
- [x] `UNIT-TEST-BLOCK-COMMIT-SERVICE-1-V6TP9S.P6` — a leaver with a parked exit post stays participating, ingests the blocks committed after its leave block, and broadcasts none of them
- [x] `UNIT-TEST-BLOCK-COMMIT-SERVICE-1-V6TP9S.P7` — A successful dispute replay above the frozen view stores every replayed tail block without adding auditor signatures; active next height, status and force-join state stay unchanged
- [x] `UNIT-TEST-BLOCK-COMMIT-SERVICE-1-V6TP9S.P8` — A pending auditor replays a tail whose resulting participant set seats it; replayed head is stored without its confirmation, but local status, active height and force-join fields stay unchanged
- [x] `UNIT-TEST-BLOCK-COMMIT-SERVICE-1-V6TP9S.P9` — A pending auditor replays a tail that leaves its join unconsumed; latest full state becomes available while pending status, active height and force-join fields stay unchanged
- [x] `UNIT-TEST-BLOCK-COMMIT-SERVICE-1-V6TP9S.P10` — a block on a fork where a synced proof showed the participant's own history to be the side chain is not signed; a peer without that stop signs it
- [x] `UNIT-TEST-BLOCK-COMMIT-SERVICE-1-V6TP9S.P11` — the stored proof refuses an executed block: the commit throws, nothing is gossiped, the stored proof does not change and the runtime aborts
- [x] `UNIT-TEST-BLOCK-COMMIT-SERVICE-1-V6TP9S.P12` — another block a dispute audit replayed at the next height: the writer's block is committed there and the peer stays in step
