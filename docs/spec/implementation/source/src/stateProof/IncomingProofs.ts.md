# IncomingProofs.ts

> **Source:** [src/stateProof/IncomingProofs.ts](../../../../../../src/stateProof/IncomingProofs.ts)

## Requirements

- [`REQ-SYNC-7-C4NHG9` (Incoming-proof limits)](../../../../specification/peer-communication/synchronization.md#req-sync-7-c4nhg9)
- [`REQ-SYNC-13-REKZQ3` (Conflict inside one proof)](../../../../specification/peer-communication/synchronization.md#req-sync-13-rekzq3)
- [`REQ-SYNC-6-0SX5EG` (Canonical merge)](../../../../specification/peer-communication/synchronization.md#req-sync-6-0sx5eg)
- [`REQ-SP-12-ZS12X3` (A valid new signature of a required signer merges into its retained block, also…)](../../../../specification/disputes/state-proofs.md#req-sp-12-zs12x3)
- [`REQ-SP-13-HDX4ZE` (A milestone holds at most 32 blocks, its first block included)](../../../../specification/disputes/state-proofs.md#req-sp-13-hdx4ze)
- [`REQ-SP-10-JMVHTB` (A peer keeps the blocks of its maintained proof, the snapshots of the proof's…)](../../../../specification/disputes/state-proofs.md#req-sp-10-jmvhtb)

## UNIT-TEST-INCOMING-PROOFS-1-06EMZ2

Eligible and first signatures of received blocks

- Setup: Merge and install blocks whose confirmations hold signatures of participants, of a departing signer, of an outsider, in an encoding the contracts reject, and several valid signatures of one signer
- Oracle: A retained block holds at most one signature of each signer that its participant union or a hop whose run holds it requires; the signature admitted first stays; no other signature is stored

- [x] `UNIT-TEST-INCOMING-PROOFS-1-06EMZ2.P1` — an outsider's signature and one the contracts reject are not stored and the proof is unchanged; the participant's accepted signature is stored
- [x] `UNIT-TEST-INCOMING-PROOFS-1-06EMZ2.P2` — an install and a later merge with several valid signatures of one participant and an outsider's signature keep the participant's first signature alone
- [x] `UNIT-TEST-INCOMING-PROOFS-1-06EMZ2.P3` — a departing signer outside the block's participants is accepted for the hop that requires it, with the same result in either order
- [x] `UNIT-TEST-INCOMING-PROOFS-1-06EMZ2.P4` — a block that overlapping runs repeat keeps the signatures of every occurrence, and the final point is provable
- [x] `UNIT-TEST-INCOMING-PROOFS-1-06EMZ2.P5` — an install that proves a held milestone through a longer run keeps the shorter held run and does not retain the longer run's extra block
- [x] `UNIT-TEST-INCOMING-PROOFS-1-06EMZ2.P6` — an install whose copy of a held block has other valid signatures of held signers keeps the held ones, the author signature included

## UNIT-TEST-INCOMING-PROOFS-2-YEHPFZ

Admission limits

- Setup: Call `findAdmissionViolation` and `findMilestoneAboveBound` with proofs at and above each limit
- Oracle: A proof within every limit has no violation; a milestone above the block bound is reported before the byte limit; the message names the milestone or the sizes

- [ ] `UNIT-TEST-INCOMING-PROOFS-2-YEHPFZ.P1` — a proof at the byte limit and a milestone at the block bound have no violation
- [ ] `UNIT-TEST-INCOMING-PROOFS-2-YEHPFZ.P2` — a proof above the byte limit is refused
- [ ] `UNIT-TEST-INCOMING-PROOFS-2-YEHPFZ.P3` — a milestone above the block bound is refused, also when the proof is above the byte limit
- [x] `UNIT-TEST-INCOMING-PROOFS-2-YEHPFZ.P4` — a block above the block size limit is refused in a proof within the other limits
