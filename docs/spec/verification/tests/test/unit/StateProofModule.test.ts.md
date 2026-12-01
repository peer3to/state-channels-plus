# StateProofModule.test.ts

Test file: [test/unit/StateProofModule.test.ts](../../../../../../test/unit/StateProofModule.test.ts)
Exercises: [StateProofModule.ts](../../../../implementation/source/src/stateProof/StateProofModule.ts.md)

## Overview

Harness-session cases (staging in `test/fixtures/StateProofModuleStaging.ts`) on the own final points
and the proof of one of them. Two install a
factory-built stored proof of four hops at a peer whose mirrored anchor is block 2 and read the
listed and the provable heights. One queues a re-root of a real stored proof whose walk is held
(`stub.holdStoredProofWalkFrom`) and reads the held final point meanwhile; one reads it over a
stored proof without hops. Four call `tryProveFinalPoint` with the stored hops kept, unsigned or
removed and with other records of the real or the unsigned hops, counting the reads of those
records and checking the proved point by the canonical walk's final hash. One releases a fork
with history pruning off and reads the block heights before and after. The minimal stored proof cases
(staging in `test/fixtures/MinimalProofStaging.ts`) store a factory-built history with listed members
and signers for each block, advance or re-root the stored proof, and compare each hop's final height
and run signers with hand-written lists; three seeded random histories check that the stored hops
walk from the anchor to the last final block. The tail and head cases use the same
staging to append blocks to the stored proof (in order, twice, out of order, unlinked, and while an
advance waits at its walk), sign them late, re-root and install, and compare the final height, the
tail and the head with hand-written values, or the whole encoded record where a write is refused.

## Tests

- `stored hops below and above the mirrored anchor → every hop point is listed, below the anchor too`: UNIT-TEST-STATE-PROOF-MODULE-1-Q9ZFKF.P1
- `stored hops below and above the mirrored anchor → only the points above the anchor are provable`: UNIT-TEST-STATE-PROOF-MODULE-1-Q9ZFKF.P2, REQ-PROOFSTORE-6-X7FT2K.T2.P1
- `a re-root waits in the write queue → the held final point is answered without it`: UNIT-TEST-STATE-PROOF-MODULE-1-Q9ZFKF.P3
- `a stored proof without hops → no held final point`: UNIT-TEST-STATE-PROOF-MODULE-1-Q9ZFKF.P4, REQ-PROOFSTORE-6-X7FT2K.T2.P2
- `the stored proof has a point at the height → its own hop proves it, no other record is read`: UNIT-TEST-STATE-PROOF-MODULE-2-PW7PY7.P1, REQ-PROOFSTORE-6-X7FT2K.T2.P3
- `the stored proof has a point at the height that does not prove from the anchor → no proof, no other record is read`: UNIT-TEST-STATE-PROOF-MODULE-2-PW7PY7.P2, REQ-PROOFSTORE-6-X7FT2K.T2.P4
- `the stored proof has no point at the height and the first other record there does not prove it → the next record's hops prove it`: UNIT-TEST-STATE-PROOF-MODULE-2-PW7PY7.P3, REQ-PROOFSTORE-6-X7FT2K.T2.P5
- `the height is the mirrored anchor's → no proof, no other record is read`: UNIT-TEST-STATE-PROOF-MODULE-2-PW7PY7.P4, REQ-PROOFSTORE-6-X7FT2K.T2.P6
- `a join hop, then a final point above it → the join hop is gone`: UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P1, REQ-PROOFSTORE-2-DBN7SY.T1.P5
- `an exit hop, then final points above it → the exit hop stays, the last hop is replaced`: UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P2, REQ-PROOFSTORE-2-DBN7SY.T1.P6
- `a member that joins and exits inside one hop → that hop stays`: UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P3, REQ-PROOFSTORE-2-DBN7SY.T1.P7
- `two join hops in a row, proven in one advance → both are gone`: UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P4, REQ-PROOFSTORE-2-DBN7SY.T1.P8
- `the leaver signed a block above its exit → the exit hop is gone and that signature is kept`: UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P5, REQ-PROOFSTORE-2-DBN7SY.T1.P9
- `a run of a dropped hop holds a signature of no signer of the direct hop → the kept run drops it`: UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P6, REQ-PROOFSTORE-2-DBN7SY.T1.P10
- `a drop makes an earlier hop droppable → the pass runs again`: UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P7, REQ-PROOFSTORE-2-DBN7SY.T1.P11
- `the JOINs a hop consumes are not held → the hop stays, until they are held`: UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P8, REQ-PROOFSTORE-2-DBN7SY.T1.P12
- `the minimal form does not verify from the anchor → the proof advances without it`: UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P9, REQ-PROOFSTORE-2-DBN7SY.T1.P13
- `an advance with no later final point → nothing is written`: UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P10, REQ-PROOFSTORE-2-DBN7SY.T1.P14
- `joins and two exits → one hop per exit, and the last one`: UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P11, REQ-PROOFSTORE-2-DBN7SY.T1.P15
- `a random history, seed 5 → the proof walks to the last final block, with at most one hop per exit plus one`: UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P12, REQ-PROOFSTORE-2-DBN7SY.T1.P16
- `a random history, seed 6 → the proof walks to the last final block, with at most one hop per exit plus one`: UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P13, REQ-PROOFSTORE-2-DBN7SY.T1.P17
- `a random history, seed 9 → the proof walks to the last final block, with at most one hop per exit plus one`: UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P14, REQ-PROOFSTORE-2-DBN7SY.T1.P18
- `a re-root inside a hop → the hop stays, cut to the signers from the new anchor`: UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P15, REQ-PROOFSTORE-4-XB8Z9W.T1.P5
- `a re-root below a join hop that the next hop covers → the join hop is gone`: UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P16, REQ-PROOFSTORE-4-XB8Z9W.T1.P6
- `an executed block is appended → it is the tail, and the head is the state after it`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P1, REQ-PROOFSTORE-9-H50Z18.T1.P1
- `an advance → the tail starts above the new final point, the head stays`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P2, REQ-PROOFSTORE-9-H50Z18.T1.P2
- `the run of the final point goes on into the tail → its blocks are stored in the tail only, and the hop proves with them`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P3, REQ-PROOFSTORE-9-H50Z18.T1.P3
- `a late signature on a tail block → the next advance moves the final point`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P4, REQ-PROOFSTORE-9-H50Z18.T1.P4
- `a signature on a block at or below the final point → the stored proof does not change`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P5, REQ-PROOFSTORE-9-H50Z18.T1.P5
- `a block above the next height that links to the head → refused, the stored proof does not change`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P6, REQ-PROOFSTORE-9-H50Z18.T1.P6
- `a block at the next height that does not link to the head → refused, the stored proof does not change`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P7, REQ-PROOFSTORE-9-H50Z18.T1.P7
- `a first block that does not link to the genesis → refused, the stored proof does not change`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P8, REQ-PROOFSTORE-9-H50Z18.T1.P8
- `the same block appended again → refused, the stored proof does not change`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P9, REQ-PROOFSTORE-9-H50Z18.T1.P9
- `a block appended while an advance runs → it stays above the new final point`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P10, REQ-PROOFSTORE-9-H50Z18.T1.P10
- `a re-root below the final point → the tail and the head stay`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P11, REQ-PROOFSTORE-9-H50Z18.T1.P11
- `a re-root at a tail block → the proof restarts there, the tail above it and the head stay`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P12, REQ-PROOFSTORE-9-H50Z18.T1.P12
- `a state above the head is installed → the head is there without a tail, and the next block goes on it`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P13, REQ-PROOFSTORE-9-H50Z18.T1.P13
- `a state at the head or below it is installed → the stored proof does not change`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P14, REQ-PROOFSTORE-9-H50Z18.T1.P14
- `the genesis of another fork is installed → the old tail is gone, the head is that genesis`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P15, REQ-PROOFSTORE-9-H50Z18.T1.P15
- `pruning off, a left fork is released → released, its history is kept`: UNIT-TEST-STATE-PROOF-MODULE-3-YZWQQG.P1
