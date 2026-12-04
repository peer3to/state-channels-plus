# ProofVerdict.test.ts

Test file: [test/unit/ProofVerdict.test.ts](../../../../../../test/unit/ProofVerdict.test.ts)
Exercises: [StateProofModule.ts](../../../../implementation/source/src/stateProof/StateProofModule.ts.md)

## Overview

Harness-session cases on the verdict the state proof module gives a received proof. Its one entry
point (`apply`) judges the proof and returns the verdict; these cases decline the install, so the
verdict is read on the host without a write. The member cases stage a factory-built history at peer 0
(`test/fixtures/MinimalProofStaging.ts`) or a live channel, take the peer's own proof, add a block to
its last run or a milestone of another block at an executed tail height, or restore an earlier
record, and compare the verdict kind, basis, loser, trusted start, replay heights and the hop count
of a compaction with hand-written values; one applies that compaction and compares the stored hops
and the final height. The spectator and pending-joiner cases serve the later and the earlier of two
final points, a continuation the node cannot check from its final point, and a relinked history.
The I3 and I4 cases apply served payloads over the real sync path and compare the own final point
and the own tail block before and after. The property cases append a seeded random history,
store the record after each final block, and read the verdict of the final own proof from every earlier record.
The merge cases apply a received proof while peer 0 executes its own block at the received final
height between the verdict and the install, or while its record moves past the received final point
(held at the stage's walk), and compare the merge result and the record or the executed block.

## Tests

- `its own proof → known at its final point, nothing to replay, the record stays`: REQ-PROOFSTORE-10-0TA996.T1.P1
- `its final block served without its own signature, from before that signature arrived → known at its final point, not compacted`: REQ-PROOFSTORE-10-0TA996.T1.P17
- `a proof without its milestone snapshots → invalid, milestones invalid`: REQ-PROOFSTORE-10-0TA996.T1.P2
- `the same final point proven with fewer hops (a late signature lets the exit hop go) → compacted, the record stays until the merge`: REQ-PROOFSTORE-10-0TA996.T1.P3
- `the same final point proven with more hops than the record → known, not compacted`: REQ-PROOFSTORE-10-0TA996.T1.P4
- `a block above its final point that it signed and does not hold → lostOwnBlock at that height`: REQ-PROOFSTORE-10-0TA996.T1.P5
- `a block above its final point that it did not sign and does not hold → known at its final point, that block to replay`: REQ-PROOFSTORE-10-0TA996.T1.P6
- `a received final block at the height of an executed tail block, with another hash → conflict from the final point: same height, its own block loses`: REQ-PROOFSTORE-10-0TA996.T1.P7
- `a proof that ends below its final point → known below the final point`: REQ-PROOFSTORE-10-0TA996.T1.P8
- `a proof that ends below its final point and proves an earlier exit hop with a signature its record lacks → known below the final point, with a compaction one hop smaller; the record stays`: REQ-PROOFSTORE-10-0TA996.T1.P18
- `a proof that ends below its final point with the same hops as its record there → known below the final point, no compaction`: REQ-PROOFSTORE-10-0TA996.T1.P19
- `a member applies the compaction of a proof below its final point → its record keeps its final point, with the received hop and its own hop above it`: REQ-PROOFSTORE-3-FDNJYN.T1.P4
- `a threshold-final block at its own final height that conflicts with its final block, killed in both directions → conflict below the final point, both lose`: REQ-PROOFSTORE-10-0TA996.T1.P9
- `a final point at its own final height that consumed a JOIN more → conflict below the final point, both histories lose: the conflict kill compares no inbound heights, so each final point kills the other history`: REQ-PROOFSTORE-10-0TA996.T1.P10
- `Unit: StateProofModule received proof verdicts > a spectator > below both served final points → the later one is extended, walked from its own final point`: REQ-PROOFSTORE-10-0TA996.T1.P11
- `Unit: StateProofModule received proof verdicts > a spectator > after installing the later final point, the earlier one → known`: REQ-PROOFSTORE-10-0TA996.T1.P12
- `a continuation it cannot check from its final point, which passes only from the chain's start below it with no kill → undecided`: REQ-PROOFSTORE-10-0TA996.T1.P13
- `its history relinked with every block signed a second time, with no kill in either direction → conflict at the same heights with no loser`: REQ-PROOFSTORE-10-0TA996.T1.P14
- `Unit: StateProofModule received proof verdicts > a pending joiner > below both served final points → the later one is extended, walked from its own final point`: REQ-PROOFSTORE-10-0TA996.T1.P15
- `Unit: StateProofModule received proof verdicts > a pending joiner > after installing the later final point, the earlier one → known`: REQ-PROOFSTORE-10-0TA996.T1.P16
- `a member applies a proof that ends below its final point → its final point stays`: INV-PROOFSTORE-3-VTD51G.T1.P1
- `a member applies a final point at its own final height that differs from its final block → not installed, its final point stays`: INV-PROOFSTORE-3-VTD51G.T1.P2
- `a final point at the height of a tail block it signed, committing another snapshot → not installed, its own tail block and final point stay`: INV-PROOFSTORE-4-H3SWXY.T1.P1
- `an own block executed after the verdict at the height of the received final block → the merge aborts, the own block stays`: INV-PROOFSTORE-1-0N80S6.T1.P4
- `the stored proof moves past the received final point while the merge stages its own → merged, the later record stays`: INV-PROOFSTORE-1-0N80S6.T1.P5
- `a random history, seed 5 → the whole proof passes from each earlier final point: never undecided, never a conflict`: REQ-PROOFSTORE-10-0TA996.T2.P1
- `a random history, seed 6 → the whole proof passes from each earlier final point: never undecided, never a conflict`: REQ-PROOFSTORE-10-0TA996.T2.P2
- `a random history, seed 9 → the whole proof passes from each earlier final point: never undecided, never a conflict`: REQ-PROOFSTORE-10-0TA996.T2.P3
