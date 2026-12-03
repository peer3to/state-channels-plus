# AgreementManagerStoredProof.test.ts

Test file: [test/unit/AgreementManagerStoredProof.test.ts](../../../../../../test/unit/AgreementManagerStoredProof.test.ts)
Exercises: [AgreementManager.ts](../../../../implementation/source/src/agreementManager/AgreementManager.ts.md), [StateProofModule.ts](../../../../implementation/source/src/stateProof/StateProofModule.ts.md)

## Overview

Harness-session cases on the stored proof's writers and readers. A spectator that holds its own
earlier final point syncs to a later served final point and to the one it already stores; its held
install is interrupted by a conflicting block or by a change of its stored proof, and the case reads
the install state, the stored proof and the sync result's rejections and blacklist flag. A pending
auditor audits a dispute above its own final point with its auditing data posted and the case reads
its stored proof against the disputer's, an advance of the old fork runs after a fork
change, a re-root of the old fork is held while the successor fork's genesis install writes the successor's stored proof, and a peer loses its stored block at its stored final point; each case reads the stored
proof back through `getLocalFinalizedSnapshot` and its encoded record. A spectator whose own last hop changes no membership syncs from it and the case reads the hops of its stored proof; three participants finalize four blocks and the case reads a participant's hops.
A received-history case serves participant 2 a crafted threshold-final block at its final height
and reads `getReceivedFinalHistory` after the tier walk: the one hop point above the anchor, its
hash checked against the crafted snapshot, a proof that ends at that snapshot, none at the height
below, and the stored proof read back unchanged.
Two audit cases leave a participant's exit hop without one signature on the leave block, then let
the leaver, which alone takes that signature, dispute the leave block with its auditing data posted.
The participant's audit accepts the dispute, whose proof ends below its final point: its stored exit
hop shrinks to the leave block with that signature, while its anchor, final point, state and latest
height stay. In the second case the compaction write is held before it is queued while the
participants finalize one more block; on release the exit hop keeps both blocks and the later final
point stays.

## Tests

- `S4: a sync to a later final point than the stored one → the install stores the served final point with its state`: UNIT-TEST-AGREEMENT-MANAGER-4-GFM6GB.P1, REQ-PROOFSTORE-3-FDNJYN.T1.P1
- `a sync from the own final point whose last hop changes no membership → the served final point replaces that hop, the stored proof holds one hop`: UNIT-TEST-AGREEMENT-MANAGER-4-GFM6GB.P10, REQ-PROOFSTORE-3-FDNJYN.T1.P3
- `final points with no membership change → each replaces the last hop, the stored proof holds one hop at the latest final point`: UNIT-TEST-AGREEMENT-MANAGER-4-GFM6GB.P11, REQ-PROOFSTORE-2-DBN7SY.T1.P3
- `S5: a sync to the final point already stored → the stored proof is unchanged`: UNIT-TEST-AGREEMENT-MANAGER-4-GFM6GB.P2, REQ-PROOFSTORE-3-FDNJYN.T1.P2
- `S6: the stored proof changes after the sync staged its own → the install aborts, the state is not published and the staged proof is not written`: UNIT-TEST-AGREEMENT-MANAGER-4-GFM6GB.P4, INV-PROOFSTORE-1-0N80S6.T1.P2
- `S6: an install aborted because the stored proof changed meanwhile → no rejection, the responder is not blacklisted`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P133, INV-PROOFSTORE-1-0N80S6.T1.P3
- `A4: an audit accepts a dispute whose proof ends at a later final point than the auditor's own, its state posted → the proof merges: the auditor's stored proof ends at that final point with its state`: UNIT-TEST-AGREEMENT-MANAGER-4-GFM6GB.P5, REQ-PROOFSTORE-3-FDNJYN.T1.P6, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P168
- `an audit accepts a dispute whose proof ends below the auditor's final point and proves the auditor's two-block exit hop with its first block alone → the stored exit hop shrinks to that block, the final point, its state and the latest height stay`: UNIT-TEST-AGREEMENT-MANAGER-4-GFM6GB.P16, REQ-PROOFSTORE-3-FDNJYN.T1.P9, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P173
- `the same audit, but the auditor's stored proof moves to a later final point while the compaction of the accepted proof waits to be written → the compaction is not written: the exit hop keeps both blocks and the later final point stays`: UNIT-TEST-AGREEMENT-MANAGER-4-GFM6GB.P17, INV-PROOFSTORE-2-4K6815.T1.P6, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P174
- `an advance of the old fork's stored proof after a fork change → nothing is written, the new fork's stored proof stays`: UNIT-TEST-AGREEMENT-MANAGER-4-GFM6GB.P6, INV-PROOFSTORE-2-4K6815.T1.P1
- `a re-root of the old fork's stored proof held across the successor fork's genesis install → nothing is written, the successor's stored proof stays`: UNIT-TEST-AGREEMENT-MANAGER-4-GFM6GB.P15, INV-PROOFSTORE-2-4K6815.T1.P3
- `a re-root at the snapshot below the stored final point while the anchor's state and the blocks below the final point are pruned → the re-root from the stored own hop passes: the anchor moves there, the hop and the final point with its state are kept`: UNIT-TEST-AGREEMENT-MANAGER-4-GFM6GB.P14, REQ-PROOFSTORE-4-XB8Z9W.T1.P3
- `a reset at the genesis of a reduced fork → its stored proof is that genesis alone with its state, and the old fork's is gone`: UNIT-TEST-AGREEMENT-MANAGER-4-GFM6GB.P9, REQ-PROOFSTORE-5-ZH56D4.T1.P1
- `the final history of a served proof that verified only from the anchor → its hop point above the anchor for both kills, proved exactly by its hop prefix; no other height is proved, and nothing is stored`: UNIT-TEST-AGREEMENT-MANAGER-6-DWQN9W.P1
