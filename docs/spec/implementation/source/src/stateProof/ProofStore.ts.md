# ProofStore.ts

> **Source:** [src/stateProof/ProofStore.ts](../../../../../../src/stateProof/ProofStore.ts)

## Requirements

- [`REQ-SP-10-JMVHTB` (A peer keeps the blocks of its maintained proof, the snapshots of the proof's…)](../../../../specification/disputes/state-proofs.md#req-sp-10-jmvhtb)
- [`REQ-SP-8-FBJVPV` (Each peer maintains one minimal proof per fork while the fork progresses)](../../../../specification/disputes/state-proofs.md#req-sp-8-fbjvpv)
- [`REQ-SNAPSTORE-2-Q7E6TQ` (Derived reads fail explicitly)](../../../../specification/storage/snapshots-and-states.md#req-snapstore-2-q7e6tq)
- [`REQ-SNAPSTORE-3-VR0VBM` (Genesis identity outlives genesis state)](../../../../specification/storage/snapshots-and-states.md#req-snapstore-3-vr0vbm)
- [`REQ-DSTORE-4-S6F2M4` (Audit results survive a proof replacement)](../../../../specification/storage/dispute-evidence.md#req-dstore-4-s6f2m4)
- [`REQ-STOR-4-MF6FT6` (Obligation-bounded retention)](../../../../specification/storage/durability.md#req-stor-4-mf6ft6)
- [`REQ-SP-14-AECZR6` (The proof freezes when this peer stops signing on the fork to submit its own…)](../../../../specification/disputes/state-proofs.md#req-sp-14-aeczr6)

## UNIT-TEST-PROOF-STORE-1-0NPAWR

Retention and release of what a proof holds

- Setup: Prune, replace, delete and keep forks whose blocks share states or snapshots with audit results or with a successor's genesis; read each block, snapshot and state before and after
- Oracle: What the proof or an audit result refers to stays; each other block, snapshot and state of the fork is deleted; a shared state is deleted with its last owner

- [x] `UNIT-TEST-PROOF-STORE-1-0NPAWR.P1` — a replacement of an unfrozen proof keeps the fork's audit results readable and drops every other old point
- [x] `UNIT-TEST-PROOF-STORE-1-0NPAWR.P2` — the install of a new fork keeps the old fork's frozen proof and its audit results
- [x] `UNIT-TEST-PROOF-STORE-1-0NPAWR.P3` — a deletion of the fork removes its proof, blocks, snapshots, states and audit results
- [x] `UNIT-TEST-PROOF-STORE-1-0NPAWR.P4` — a deletion of an old fork keeps the state its successor's genesis shares
- [x] `UNIT-TEST-PROOF-STORE-1-0NPAWR.P5` — a prune keeps the snapshot and state of an audit result and deletes the state no owner holds

## UNIT-TEST-PROOF-STORE-2-B96075

Lost proof data is an internal failure

- Setup: Remove the stored snapshot of one peer's final point, then start its own dispute, its sync answer and its snapshot post
- Oracle: Each operation that must read the lost item throws; no shorter proof is built and no dispute is uploaded; the proof in memory is complete and still posts

- [x] `UNIT-TEST-PROOF-STORE-2-B96075.P1` — the own dispute fails fatally and uploads nothing
- [x] `UNIT-TEST-PROOF-STORE-2-B96075.P2` — the sync answer throws and serves no shorter proof
- [x] `UNIT-TEST-PROOF-STORE-2-B96075.P3` — the snapshot post lands with the complete final point, and the later adoption of that anchor fails on the lost snapshot
