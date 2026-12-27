# BlockCommitService.ts

> **Source:** [src/stateManager/block/BlockCommitService.ts](../../../../../../../src/stateManager/block/BlockCommitService.ts)

## Requirements

- [`REQ-TJOIN-3-DCZKS6` (Verified synchronization and membership)](../../../../../specification/peer-communication/targeted-channel-join.md#req-tjoin-3-dczks6)
- [`REQ-TJOIN-5-Q795M7` (Phase-specific failure)](../../../../../specification/peer-communication/targeted-channel-join.md#req-tjoin-5-q795m7)
- [`REQ-GOSSIP-4-J5Z4DF` (Eligible transport contribution)](../../../../../specification/peer-communication/block-gossip.md#req-gossip-4-j5z4df)
- [`REQ-DISPUTE-PIPE-8-BVR8XV` (Dispute admission orders block signatures)](../../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-8-bvr8xv)
- [`REQ-BLOCK-PIPE-10-PHAKE2` (Counter-signing policy)](../../../../../specification/block-progression/block-processing.md#req-block-pipe-10-phake2)
- [`REQ-LIF-18-RXK98D` (Membership follows accepted blocks)](../../../../../specification/settlement/lifecycle.md#req-lif-18-rxk98d)

## UNIT-TEST-BLOCK-COMMIT-SERVICE-1-V6TP9S

Later cooperative inclusion

- Setup: Commit the first block that includes a receipt-confirmed pending joiner; commit a block that already carries the node's own signature; merge synchronized blocks inside and outside the node's participant union
- Oracle: Status advances to participating and force-join bookkeeping clears without changing the earlier connect result; the node signs a block at most once and relays only blocks whose union contains it

- [x] `UNIT-TEST-BLOCK-COMMIT-SERVICE-1-V6TP9S.P1` — pending joiner included by first committed block
- [x] `UNIT-TEST-BLOCK-COMMIT-SERVICE-1-V6TP9S.P2` — a block delivered while the node's own dispute has closed the fork is neither stored nor signed
- [x] `UNIT-TEST-BLOCK-COMMIT-SERVICE-1-V6TP9S.P3` — a spectator commit persists state and calls success without signing or gossip
- [x] `UNIT-TEST-BLOCK-COMMIT-SERVICE-1-V6TP9S.P4` — a commit inserting the spectator promotes it and signs and gossips once
- [x] `UNIT-TEST-BLOCK-COMMIT-SERVICE-1-V6TP9S.P5` — dispute replay with a historical union preserves current off-chain eligibility
- [x] `UNIT-TEST-BLOCK-COMMIT-SERVICE-1-V6TP9S.P6` — a leaver with a parked exit post stays participating, ingests the blocks committed after its leave block, and broadcasts none of them
- [x] `UNIT-TEST-BLOCK-COMMIT-SERVICE-1-V6TP9S.P7` — a successful dispute replay above the frozen view stores and signs no replayed block, and keeps the dispute's latest state for the reduction; active next height, status and force-join state stay unchanged
- [x] `UNIT-TEST-BLOCK-COMMIT-SERVICE-1-V6TP9S.P8` — a pending auditor replays a tail whose resulting participant set seats it: no replayed block is stored or signed, the dispute's latest state is kept, and local status, active height and force-join fields stay unchanged
- [x] `UNIT-TEST-BLOCK-COMMIT-SERVICE-1-V6TP9S.P9` — A pending auditor replays a tail that leaves its join unconsumed; latest full state becomes available while pending status, active height and force-join fields stay unchanged
- [x] `UNIT-TEST-BLOCK-COMMIT-SERVICE-1-V6TP9S.P13` — a block the node already signed is not signed again
- [ ] `UNIT-TEST-BLOCK-COMMIT-SERVICE-1-V6TP9S.P14` — a block merged from a synchronization is signed and relayed only when the node is in its participant union
