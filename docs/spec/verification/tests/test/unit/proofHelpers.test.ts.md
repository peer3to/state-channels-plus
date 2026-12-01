# proofHelpers.test.ts

Test file: [test/unit/proofHelpers.test.ts](../../../../../../test/unit/proofHelpers.test.ts)
Exercises: [proofHelpers.ts](../../../../implementation/source/src/stateProof/proofHelpers.ts.md)

## Overview

Calls `selectReceivedHops` with factory-built hops, one milestone each, and compares the returned
hops with the factory's own above the start; calls `isAboveStart` on both sides of an anchor and
over a genesis.

## Tests

- `a start above the genesis → the hops at or below its height are left out, the rest keep their own snapshots`: UNIT-TEST-PROOF-HELPERS-1-A4N29Z.P1
- `the genesis as start → a hop at height 0 is kept`: UNIT-TEST-PROOF-HELPERS-1-A4N29Z.P2
- `no start → every hop is kept`: UNIT-TEST-PROOF-HELPERS-1-A4N29Z.P3
- `the last milestone replays from its first block → it proves no hop and is left out`: UNIT-TEST-PROOF-HELPERS-1-A4N29Z.P4
- `a milestone whose first block does not decode → it is left out, the hops around it keep their own snapshots`: UNIT-TEST-PROOF-HELPERS-1-A4N29Z.P5
- `the anchor's own height is not above it`: UNIT-TEST-PROOF-HELPERS-2-P715V4.P1
- `the height after the anchor is above it`: UNIT-TEST-PROOF-HELPERS-2-P715V4.P2
- `block 0 is above the fork genesis`: UNIT-TEST-PROOF-HELPERS-2-P715V4.P3
