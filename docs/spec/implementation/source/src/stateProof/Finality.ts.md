# Finality.ts

> **Source:** [src/stateProof/Finality.ts](../../../../../../src/stateProof/Finality.ts)

## Requirements

- [`REQ-SP-1-9YABY1` (Every milestone starts with a final block)](../../../../specification/disputes/state-proofs.md#req-sp-1-9yaby1)
- [`REQ-SP-2-ST4JJ4` (Proofs connect the trusted start through required final membership hops to the…)](../../../../specification/disputes/state-proofs.md#req-sp-2-st4jj4)
- [`REQ-SP-3-SP1JG4` (A membership hop requires signatures from the union of the previous…)](../../../../specification/disputes/state-proofs.md#req-sp-3-sp1jg4)
- [`REQ-SP-8-FBJVPV` (Each peer maintains one minimal proof per fork while the fork progresses)](../../../../specification/disputes/state-proofs.md#req-sp-8-fbjvpv)
- [`REQ-SP-12-ZS12X3` (A valid new signature of a required signer merges into its retained block, also…)](../../../../specification/disputes/state-proofs.md#req-sp-12-zs12x3)
- [`REQ-SP-15-MZCRY7` (A newer same-fork chain anchor becomes the start of the maintained proof, also…)](../../../../specification/disputes/state-proofs.md#req-sp-15-mzcry7)

## UNIT-TEST-STATE-PROOF-FINALITY-1-8VB1HG

Milestones across changes of the signing set

- Setup: Real sessions with a join, a leave and a top-up, where one participant's signatures on the change block or on later blocks arrive late
- Oracle: Each change of the participant set is its own milestone with the shortest linked run that collects its required signers; the latest final point is the last milestone; the chain walk verifies the proof and ends at the same final point

- [x] `UNIT-TEST-STATE-PROOF-FINALITY-1-8VB1HG.P1` — a join block signed only through a later block stays its own milestone with its run through that block; no hop from the start passes over it
- [x] `UNIT-TEST-STATE-PROOF-FINALITY-1-8VB1HG.P2` — signatures that arrive on the join block itself make its run that block alone, and the later final block follows
- [x] `UNIT-TEST-STATE-PROOF-FINALITY-1-8VB1HG.P3` — a leave block stays its own milestone and the later blocks need only the remaining participants
- [x] `UNIT-TEST-STATE-PROOF-FINALITY-1-8VB1HG.P4` — a consumed top-up adds no required signer: one milestone at the tip
- [ ] `UNIT-TEST-STATE-PROOF-FINALITY-1-8VB1HG.P5` — a joiner that exits in the same hop is a required signer of that hop
- [ ] `UNIT-TEST-STATE-PROOF-FINALITY-1-8VB1HG.P6` — a hop whose consumed inbound run is not held is not proven
