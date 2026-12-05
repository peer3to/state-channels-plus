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
removed, or at the mirrored anchor's height, and check the proved point by the canonical walk's
final hash; the stored proof is the only source. The minimal stored proof cases
(staging in `test/fixtures/MinimalProofStaging.ts`) store a factory-built history with listed members
and signers for each block, advance or re-root the stored proof, and compare each hop's final height
and run signers with hand-written lists; three seeded random histories check that the stored hops
walk from the anchor to the last final block. The tail and head cases use the same
staging to append blocks to the stored proof (in order, twice, out of order, unlinked, a block 0 that
keeps the genesis snapshot data and state, and while an advance waits at its walk), sign them late (also while a compaction or an advance waits at its walk, `stub.holdStoredProofWalkFrom`), re-root and install, and compare the final height, the
tail and the head with hand-written values, or the whole encoded record where a write is refused.
One of them drops a tail block's snapshot from storage before an advance and reads the failure the
state proof module logs through `stub.observeStoredProofUpdateFailures`, which records and forwards
each such warning.
The held-points cases read the held block, snapshot and state at every height after a write; the read
cases compare each read by height or hash with hand-written values; the last case compares the first
block's snapshot of each milestone of the own proof with the points of the stored proof.

## Tests

- `stored hops below and above the mirrored anchor → every hop point is listed, below the anchor too`: UNIT-TEST-STATE-PROOF-MODULE-1-Q9ZFKF.P1
- `stored hops below and above the mirrored anchor → only the points above the anchor are provable`: UNIT-TEST-STATE-PROOF-MODULE-1-Q9ZFKF.P2, REQ-PROOFSTORE-6-X7FT2K.T2.P1
- `a re-root waits in the write queue → the held final point is answered without it`: UNIT-TEST-STATE-PROOF-MODULE-1-Q9ZFKF.P3
- `a stored proof without hops → no held final point`: UNIT-TEST-STATE-PROOF-MODULE-1-Q9ZFKF.P4, REQ-PROOFSTORE-6-X7FT2K.T2.P2
- `the stored proof has a point at the height → its own hop proves it`: UNIT-TEST-STATE-PROOF-MODULE-2-PW7PY7.P1, REQ-PROOFSTORE-6-X7FT2K.T2.P3
- `the stored proof has a point at the height that does not prove from the anchor → no proof`: UNIT-TEST-STATE-PROOF-MODULE-2-PW7PY7.P2, REQ-PROOFSTORE-6-X7FT2K.T2.P4
- `the stored proof has no point at the height → no proof`: UNIT-TEST-STATE-PROOF-MODULE-2-PW7PY7.P3, REQ-PROOFSTORE-6-X7FT2K.T2.P5
- `the height is the mirrored anchor's → no proof`: UNIT-TEST-STATE-PROOF-MODULE-2-PW7PY7.P4, REQ-PROOFSTORE-6-X7FT2K.T2.P6
- `a block appended that is final, with no advance call → the stored proof advances by itself to it`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P23, REQ-PROOFSTORE-2-DBN7SY.T1.P19
- `a signature that makes the tail block final, with no advance call → the stored proof advances by itself to it`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P24, REQ-PROOFSTORE-2-DBN7SY.T1.P20
- `a block that makes the head below it final is appended → a read right after the append sees the new final point: the advance needs no replay`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P26, REQ-PROOFSTORE-2-DBN7SY.T1.P21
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
- `joins and two exits → one hop per exit, and the last one`: UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P11, REQ-PROOFSTORE-2-DBN7SY.T1.P15, REQ-PSCSTORE-1-7BDTEV.T1.P8
- `a random history, seed 5 → the proof walks to the last final block, with at most one hop per exit plus one`: UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P12, REQ-PROOFSTORE-2-DBN7SY.T1.P16
- `a random history, seed 6 → the proof walks to the last final block, with at most one hop per exit plus one`: UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P13, REQ-PROOFSTORE-2-DBN7SY.T1.P17
- `a random history, seed 9 → the proof walks to the last final block, with at most one hop per exit plus one`: UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P14, REQ-PROOFSTORE-2-DBN7SY.T1.P18
- `a re-root inside a hop → the hop stays, cut to the signers from the new anchor`: UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P15, REQ-PROOFSTORE-4-XB8Z9W.T1.P5
- `a re-root below a join hop that the next hop covers → the join hop is gone`: UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P16, REQ-PROOFSTORE-4-XB8Z9W.T1.P6
- `an executed block is appended → it is the tail, and the head is the state after it`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P1, REQ-PROOFSTORE-9-H50Z18.T1.P1
- `an advance → the tail starts above the new final point, the head stays`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P2, REQ-PROOFSTORE-9-H50Z18.T1.P2
- `block 0 keeps the genesis snapshot data → the next block is appended above it at height 1, and the head is the state after that block`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P30, REQ-PROOFSTORE-9-H50Z18.T1.P33
- `block 0 keeps the genesis snapshot data and is final → the next blocks are appended above the final point, and an advance moves the final point and the final proof past it`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P31, REQ-PROOFSTORE-9-H50Z18.T1.P34
- `a tail block whose snapshot is not held during an advance → the build fails: nothing is written, the stored proof stays and the failure is logged`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P21, REQ-PSCSTORE-1-7BDTEV.T1.P9
- `the run of the final point goes on into the tail → its blocks are stored in the tail only, and the hop proves with them`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P3, REQ-PROOFSTORE-9-H50Z18.T1.P3
- `a late signature on a tail block → the next advance moves the final point`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P4, REQ-PROOFSTORE-9-H50Z18.T1.P4
- `a signature on the final block → kept in the last hop's run: the exit hop it now covers is dropped`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P22, REQ-PROOFSTORE-9-H50Z18.T1.P30
- `a signature on the final block of a one-hop proof → the last hop's run is cut to the final block`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P25, REQ-PROOFSTORE-9-H50Z18.T1.P31
- `a signature on the hop block of an earlier hop → kept in that hop's run: the exit hop it now covers is dropped`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P27, REQ-PROOFSTORE-9-H50Z18.T1.P32
- `a late signature on the final block while the compaction an earlier signature queued runs → kept in the last hop's run: the exit hop it now covers is dropped`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P28, INV-PROOFSTORE-2-4K6815.T1.P4
- `a signature on the hop block of an earlier hop while an advance runs → kept in that hop's run: the exit hop it now covers is dropped`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P29, INV-PROOFSTORE-2-4K6815.T1.P5
- `a signature on a block below the final block → the stored proof does not change`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P5, REQ-PROOFSTORE-9-H50Z18.T1.P5
- `a block above the next height that links to the head → refused, the stored proof does not change`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P6, REQ-PROOFSTORE-9-H50Z18.T1.P6
- `a block at the next height that does not link to the head → refused, the stored proof does not change`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P7, REQ-PROOFSTORE-9-H50Z18.T1.P7
- `a first block that does not link to the genesis → refused, the stored proof does not change`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P8, REQ-PROOFSTORE-9-H50Z18.T1.P8
- `the same block appended again → refused, the stored proof does not change`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P9, REQ-PROOFSTORE-9-H50Z18.T1.P9
- `a block appended while an advance runs → it stays above the new final point`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P10, REQ-PROOFSTORE-9-H50Z18.T1.P10
- `a re-root below the final point → the tail and the head stay`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P11, REQ-PROOFSTORE-9-H50Z18.T1.P11
- `a re-root at a tail block → the proof restarts there, the tail above it and the head stay`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P12, REQ-PROOFSTORE-9-H50Z18.T1.P12
- `the state of a block of the fork is installed, below, at or above the head → the stored proof does not change`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P14, REQ-PROOFSTORE-9-H50Z18.T1.P14
- `the genesis of another fork is installed → the old tail is gone, the head is that genesis`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P15, REQ-PROOFSTORE-9-H50Z18.T1.P15
- `a block appended with a snapshot it does not commit, or with a state that snapshot does not commit → refused, the stored proof does not change`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P16, REQ-PROOFSTORE-9-H50Z18.T1.P17
- `the genesis is installed again as opened later, before any block → the proof restarts there`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P17, REQ-PROOFSTORE-9-H50Z18.T1.P18
- `the genesis is installed again as opened later, above a block → the stored proof does not change`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P18, REQ-PROOFSTORE-9-H50Z18.T1.P19
- `a proof through the head is requested while an advance runs, and a block is appended before it is built → it ends at that block`: UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P20, REQ-PROOFSTORE-9-H50Z18.T1.P21
- `blocks are appended above a final point that does not move → only the final point (the genesis) and the head keep a state; the blocks between keep their block and snapshot`: UNIT-TEST-STATE-PROOF-MODULE-6-GF1SDF.P1, REQ-PROOFSTORE-8-R38KY5.T1.P17
- `an advance from the genesis anchor → below the final point only the genesis is held, with its state: it is the anchor`: UNIT-TEST-STATE-PROOF-MODULE-6-GF1SDF.P2, REQ-PROOFSTORE-8-R38KY5.T1.P18
- `an exit hop stays below the final point → its block and snapshot are held, its state is not`: UNIT-TEST-STATE-PROOF-MODULE-6-GF1SDF.P3, REQ-PROOFSTORE-8-R38KY5.T1.P19
- `a re-root at a tail block → nothing between the genesis and the anchor is held, and the genesis state is gone`: UNIT-TEST-STATE-PROOF-MODULE-6-GF1SDF.P4, REQ-PROOFSTORE-8-R38KY5.T1.P20
- `the snapshot at a height → that of the genesis, the final point, a tail block or the head; none below the final point or above the head`: UNIT-TEST-STATE-PROOF-MODULE-7-HY7ZSR.P1, REQ-PROOFSTORE-9-H50Z18.T1.P24, REQ-SNAPSTORE-2-Q7E6TQ.T1.P1, REQ-SNAPSTORE-2-Q7E6TQ.T1.P2, REQ-SNAPSTORE-2-Q7E6TQ.T1.P3
- `the block below a height → the genesis below height 0, the held block, else nothing`: UNIT-TEST-STATE-PROOF-MODULE-7-HY7ZSR.P2, REQ-PROOFSTORE-9-H50Z18.T1.P25
- `the participants before and after a tail block → the members of both snapshots, also when the resulting one is named`: UNIT-TEST-STATE-PROOF-MODULE-7-HY7ZSR.P3, REQ-PROOFSTORE-9-H50Z18.T1.P26, REQ-SNAPSTORE-2-Q7E6TQ.T1.P4
- `the participants before and after the final block, the block below it gone → the signers of the hop that proves it stand in`: UNIT-TEST-STATE-PROOF-MODULE-7-HY7ZSR.P4, REQ-PROOFSTORE-9-H50Z18.T1.P27
- `the executed blocks → the tail and the hop runs from the head down`: UNIT-TEST-STATE-PROOF-MODULE-7-HY7ZSR.P5, REQ-PROOFSTORE-9-H50Z18.T1.P28
- `a point → known when held or below the final point; not above the head, at a held block that commits another, or on an unknown fork`: UNIT-TEST-STATE-PROOF-MODULE-7-HY7ZSR.P6, REQ-PROOFSTORE-9-H50Z18.T1.P29
- `a join and two exits below the final point → the snapshot each milestone's first block commits is in the stored proof`: UNIT-TEST-STATE-PROOF-MODULE-8-VWAG8C.P1
