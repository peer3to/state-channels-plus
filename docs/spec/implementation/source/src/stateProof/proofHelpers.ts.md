# proofHelpers.ts

> **Source:** [src/stateProof/proofHelpers.ts](../../../../../../src/stateProof/proofHelpers.ts)

## Requirements

- [`REQ-SP-8-9ZCCEJ` (Construct proofs from the mirrored chain anchor, which may lag the chain but…)](../../../../specification/disputes/state-proofs.md#req-sp-8-9zccej)
- [`REQ-SP-9-RNXP56` (Both synchronization and dispute audit try the peer's latest finalized state,…)](../../../../specification/disputes/state-proofs.md#req-sp-9-rnxp56)
- [`REQ-SP-10-JMVHTB` (After successful synchronization, persist the verified start and retained…)](../../../../specification/disputes/state-proofs.md#req-sp-10-jmvhtb)

## UNIT-TEST-PROOF-HELPERS-1-A4N29Z

The hops of a received proof are its threshold milestones above the start, each with its own snapshot.

- Setup: Factory-built hops at consecutive heights as one milestone each, with a start above the genesis, the genesis, or none; a last milestone that replays from its first block; a milestone whose first block does not decode
- Oracle: The returned hops are exactly the factory's hops above the start, paired with their own snapshots

- [x] `UNIT-TEST-PROOF-HELPERS-1-A4N29Z.P1` — hops at or below a start above the genesis are left out
- [x] `UNIT-TEST-PROOF-HELPERS-1-A4N29Z.P2` — the genesis as start keeps a hop at height 0
- [x] `UNIT-TEST-PROOF-HELPERS-1-A4N29Z.P3` — without a start every hop is kept
- [x] `UNIT-TEST-PROOF-HELPERS-1-A4N29Z.P4` — a last milestone that replays from its first block proves no hop
- [x] `UNIT-TEST-PROOF-HELPERS-1-A4N29Z.P5` — a milestone whose first block does not decode is left out, the others keep their snapshots

## UNIT-TEST-PROOF-HELPERS-2-P715V4

A height is above a proof start only past its anchor; every height is above the fork genesis.

- Setup: An anchor at height 2 and a fork genesis
- Oracle: The answer at the anchor's height, at the next height, and for block 0 over the genesis

- [x] `UNIT-TEST-PROOF-HELPERS-2-P715V4.P1` — the anchor's own height is not above it
- [x] `UNIT-TEST-PROOF-HELPERS-2-P715V4.P2` — the next height is above it
- [x] `UNIT-TEST-PROOF-HELPERS-2-P715V4.P3` — block 0 is above the genesis
