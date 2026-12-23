# BlockProductionService.ts

> **Source:** [src/stateManager/block/BlockProductionService.ts](../../../../../../../src/stateManager/block/BlockProductionService.ts)

## Requirements

- [`REQ-GOSSIP-6-79B0PE` (Block size limit)](../../../../../specification/peer-communication/block-gossip.md#req-gossip-6-79b0pe)
- [`INV-BLOCK-PIPE-1-1AB2ME` (Atomic ordered commit)](../../../../../specification/block-progression/block-processing.md#inv-block-pipe-1-1ab2me)
- [`REQ-BLOCK-PIPE-6-XQ0RTT` (Total-order application)](../../../../../specification/block-progression/block-processing.md#req-block-pipe-6-xq0rtt)
- [`REQ-DISPUTE-PIPE-8-BVR8XV` (Dispute admission orders block signatures)](../../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-8-bvr8xv)
- [`REQ-MSGSTORE-1-6ME9D7` (Content-addressed store with tip tracking)](../../../../../specification/storage/message-blocks.md#req-msgstore-1-6me9d7)
- [`REQ-SM-12-J6QD9B` (Every chain-accepted inbound message MUST be processed successfully)](../../../../../specification/protocol-model/state-machines.md#req-sm-12-j6qd9b)
  Missing: `playTransaction` carries the whole pending inbound run and never retries with fewer blocks after an out-of-gas failure; tracked by [`FIND-INBOUND-GAS-1-2BZ8DE`](../../../../../audit/open-findings.md#find-inbound-gas-1-2bz8de).
- [`REQ-SP-13-HDX4ZE` (A milestone holds at most 32 blocks, its first block included)](../../../../../specification/disputes/state-proofs.md#req-sp-13-hdx4ze)
- [`REQ-SP-14-AECZR6` (The proof freezes when this peer stops signing on the fork to submit its own…)](../../../../../specification/disputes/state-proofs.md#req-sp-14-aeczr6)

## UNIT-TEST-BLOCK-PRODUCTION-1-5ED0EB

Local block authoring

- Setup: Submit through the real local signer across writer, channel, inbound, timestamp, linkage, milestone-bound, frozen-fork, and concurrency conditions.
- Oracle: Valid candidates commit one linked block; losing local races have no second effect; invalid candidates throw without committing.

- [x] `UNIT-TEST-BLOCK-PRODUCTION-1-5ED0EB.P1` — scheduled writer predicate
- [x] `UNIT-TEST-BLOCK-PRODUCTION-1-5ED0EB.P2` — no pending inbound messages
- [x] `UNIT-TEST-BLOCK-PRODUCTION-1-5ED0EB.P3` — pending inbound messages consumed once
- [x] `UNIT-TEST-BLOCK-PRODUCTION-1-5ED0EB.P4` — incomplete inbound run omitted
- [x] `UNIT-TEST-BLOCK-PRODUCTION-1-5ED0EB.P5` — two same-author candidates for one coordinate commit one block
- [x] `UNIT-TEST-BLOCK-PRODUCTION-1-5ED0EB.P6` — current-height out-of-turn submission throws
- [x] `UNIT-TEST-BLOCK-PRODUCTION-1-5ED0EB.P7` — unopened channel throws
- [ ] `UNIT-TEST-BLOCK-PRODUCTION-1-5ED0EB.P8` — broken pending inbound chain throws
- [x] `UNIT-TEST-BLOCK-PRODUCTION-1-5ED0EB.P9` — prompt timestamp adjustment
- [ ] `UNIT-TEST-BLOCK-PRODUCTION-1-5ED0EB.P10` — preceding timestamp ahead of local clock
- [x] `UNIT-TEST-BLOCK-PRODUCTION-1-5ED0EB.P11` — late candidate timestamp clamp
- [x] `UNIT-TEST-BLOCK-PRODUCTION-1-5ED0EB.P12` — block one links to the fork's genesis block zero, block two links to block one
- [x] `UNIT-TEST-BLOCK-PRODUCTION-1-5ED0EB.P13` — another writer's block takes the candidate height first: dropped, no block by the submitter
- [x] `UNIT-TEST-BLOCK-PRODUCTION-1-5ED0EB.P14` — a reduction replaces the fork while the candidate waits for the mutex: dropped, no block on either fork
- [x] `UNIT-TEST-BLOCK-PRODUCTION-1-5ED0EB.P15` — the state machine refuses a pending inbound message: the candidate throws, the VM state and next writer are restored, nothing is stored, and the same writer authors once the inbound is processable
- [x] `UNIT-TEST-BLOCK-PRODUCTION-1-5ED0EB.P16` — the runtime aborts while the candidate's assembly fails: the candidate throws its own error and no peer receives a block
- [x] `UNIT-TEST-BLOCK-PRODUCTION-1-5ED0EB.P17` — the restore after the candidate's failed assembly fails: the runtime aborts, the candidate throws its own error, nothing is stored, and the mutex is released
- [x] `UNIT-TEST-BLOCK-PRODUCTION-1-5ED0EB.P18` — an aborted runtime: the app's next transaction rejects with RootDisposedError and no peer receives a block
- [x] `UNIT-TEST-BLOCK-PRODUCTION-1-5ED0EB.P19` — a post-commit step throws once after the block is stored: the candidate throws, the block stays stored, and the live VM state equals the stored state, not the pre-assembly state
- [x] `UNIT-TEST-BLOCK-PRODUCTION-1-5ED0EB.P20` — a candidate parked on the state mutex when the runtime is disposed: no block leaves the runtime once the mutex frees and the nonce is unchanged
- [ ] `UNIT-TEST-BLOCK-PRODUCTION-1-5ED0EB.P22` — the last milestone is at the chain's block bound: the candidate is not authored
- [ ] `UNIT-TEST-BLOCK-PRODUCTION-1-5ED0EB.P23` — the current fork is disputed or frozen: the candidate is not authored
- [x] `UNIT-TEST-BLOCK-PRODUCTION-1-5ED0EB.P24` — a block above `MAX_BLOCK_BYTES`: the write throws, nothing is authored and the machine state is unchanged
