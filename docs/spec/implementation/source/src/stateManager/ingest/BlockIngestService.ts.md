# BlockIngestService.ts

> **Source:** [src/stateManager/ingest/BlockIngestService.ts](../../../../../../../src/stateManager/ingest/BlockIngestService.ts)

## Requirements

- [`INV-BLOCK-PIPE-1-1AB2ME` (Atomic ordered commit)](../../../../../specification/block-progression/block-processing.md#inv-block-pipe-1-1ab2me)
- [`REQ-BLOCK-PIPE-1-SS24D1` (Unified work item)](../../../../../specification/block-progression/block-processing.md#req-block-pipe-1-ss24d1)
- [`REQ-BLOCK-PIPE-4-CF52J6` (Recovery without bypass)](../../../../../specification/block-progression/block-processing.md#req-block-pipe-4-cf52j6)
- [`REQ-BLOCK-PIPE-3-WW2SB7` (Strategy-complete deviations)](../../../../../specification/block-progression/block-processing.md#req-block-pipe-3-ww2sb7)
- [`REQ-GOSSIP-4-J5Z4DF` (Eligible transport contribution)](../../../../../specification/peer-communication/block-gossip.md#req-gossip-4-j5z4df)
- [`REQ-ENFSM-1-DKJCY2` (Injected context, bounded gas)](../../../../../specification/enforcement/execution-and-consumer.md#req-enfsm-1-dkjcy2)
- [`INV-MIRROR-1-VAF778` (Single implementation)](../../../../../specification/enforcement/local-mirror.md#inv-mirror-1-vaf778)
- [`REQ-MSGSTORE-1-6ME9D7` (Content-addressed store with tip tracking)](../../../../../specification/storage/message-blocks.md#req-msgstore-1-6me9d7)
- [`REQ-BLOCK-PIPE-16-2P2K8T` (Unverifiable inbound history)](../../../../../specification/block-progression/block-processing.md#req-block-pipe-16-2p2k8t)
- [`REQ-BLOCK-PIPE-18-TKZPGQ` (Intake at the milestone limit)](../../../../../specification/block-progression/block-processing.md#req-block-pipe-18-tkzpgq)

## UNIT-TEST-BLOCK-INGEST-1-JV64AS

Origin-aware execution

- Setup: Hand confirmations to the boundary from the network path and as a synchronization replay
- Oracle: The replayed entry carries its origin and the subjective window is skipped for it; the live entry is dropped

- [x] `UNIT-TEST-BLOCK-INGEST-1-JV64AS.P1` — a confirmation replayed from a verified proof outside the agreement window applies while the same live arrival is dropped
- [x] `UNIT-TEST-BLOCK-INGEST-1-JV64AS.P2` — a confirmation carrying an on-chain timestamp is recorded on the stored block, observed once the store holds the timestamp
- [x] `UNIT-TEST-BLOCK-INGEST-1-JV64AS.P3` — fresh signer validation reads the resulting participant union before persisting the snapshot
- [x] `UNIT-TEST-BLOCK-INGEST-1-JV64AS.P4` — the same confirmation ingested twice → accepted, signatures unchanged
- [x] `UNIT-TEST-BLOCK-INGEST-1-JV64AS.P5` — the validation context is resolved from the work item after the state mutex is held, so a chain-committed entry is judged in the chain-committed context
- [ ] `UNIT-TEST-BLOCK-INGEST-1-JV64AS.P6` — `onBlockConfirmationStruct` with bytes `Codec` cannot decode returns the strategy's `authenticateBlockFailed` verdict without throwing, executes nothing, and cuts no peer
- [x] `UNIT-TEST-BLOCK-INGEST-1-JV64AS.P8` — under the dispute strategy, a replayed block whose bytes do not decode and whose state-proof structure is valid returns `true` with no proof, without throwing
- [x] `UNIT-TEST-BLOCK-INGEST-1-JV64AS.P9` — a block one peer's local EVM refuses to run (call gas below the transition's requirement) throws out of that peer's ingest with no invalid-transition hook, no fraud proof, no dispute, no cut sender, and the turn and height unchanged, while a peer whose local EVM funds the transition commits it
- [x] `UNIT-TEST-BLOCK-INGEST-1-JV64AS.P10` — A tail with forged resulting snapshot fails replay; the audit stores the wrapped transition counter at its last-milestone index, stores neither failed block nor snapshot, and a second audit rejects again with one counter
- [x] `UNIT-TEST-BLOCK-INGEST-1-JV64AS.P12` — an injected internal failure on the second dispute-replay tail block throws without a counter; no replayed block is stored and no state is kept
- [x] `UNIT-TEST-BLOCK-INGEST-1-JV64AS.P15` — a valid block parked on the state mutex when the runtime is disposed: nothing leaves the runtime once the mutex frees
- [x] `UNIT-TEST-BLOCK-INGEST-1-JV64AS.P18` — a fork other than the current one whose genesis and proof the node holds is stale

## UNIT-TEST-BLOCK-INGEST-2-8ZE5Z8

Carried inbound run storage

- Setup: Commit blocks whose carried inbound run starts at the store's head, or above a block this node never received; give a rejected block a real run, and hide a real run's logs from the node
- Oracle: The store holds only a run that the chain confirms; a missing part is recovered from the chain; the store head moves with the committed snapshot

- [x] `UNIT-TEST-BLOCK-INGEST-2-8ZE5Z8.P1` — a committed block's carried inbound run, anchored at the previous snapshot's inbound hash, moves the store tip with the snapshot when that hash is the store's tip
- [x] `UNIT-TEST-BLOCK-INGEST-2-8ZE5Z8.P2` — a carried inbound run above an inbound block the node never got is recovered from the chain, and the next block starts at the snapshot's inbound head
- [x] `UNIT-TEST-BLOCK-INGEST-2-8ZE5Z8.P3` — a rejected block carrying a real inbound run: the run recovered from the chain stays stored
- [x] `UNIT-TEST-BLOCK-INGEST-2-8ZE5Z8.P4` — a real inbound run that the chain logs cannot establish: the block is not accepted and gets no verdict, the run is not stored and the head stays
