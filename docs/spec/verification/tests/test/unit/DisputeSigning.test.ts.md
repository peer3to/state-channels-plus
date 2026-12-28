# DisputeSigning.test.ts

Test file: [test/unit/DisputeSigning.test.ts](../../../../../../../test/unit/DisputeSigning.test.ts)
Exercises: [DisputeManager](../../../../implementation/source/src/disputeManager/DisputeManager.ts.md)

## Overview

Three members at one block, one of them leaving. The cases offer a merged dispute to the signing check or a set of signatures to the final upload, and read the stored freeze and outcome and the transactions sent.

## Tests

- `a member whose own reason is in it → it commits: its proof is frozen for good and the outcome is stored`: REQ-DISPUTE-AGREE-3-W2G7HF.T1.P1, UNIT-TEST-DISPUTE-COMMIT-1-8J1SX9.P1
- `a member without a reason of its own while the fork has no window → it does not sign and its proof stays open`: REQ-DISPUTE-AGREE-3-W2G7HF.T1.P2
- `a second merged dispute with the same outcome is signed, one with another outcome is not, also after a refused upload`: REQ-DISPUTE-AGREE-3-W2G7HF.T1.P3
- `a merged dispute that lacks a block the member signed → not signed, and the refusal carries its newer view`: UNIT-TEST-DISPUTE-COMMIT-1-8J1SX9.P2
- `a block commits while the merged dispute is checked → not signed now, and the check is due again`: REQ-DISPUTE-AGREE-3-W2G7HF.T1.P9
- `the member leaves the fork while the merged dispute is checked → not signed`: REQ-DISPUTE-AGREE-3-W2G7HF.T1.P13
- `a latest state the member does not hold → not signed`: REQ-DISPUTE-AGREE-3-W2G7HF.T1.P12
- `the chain holds a newer snapshot of the fork than the merged dispute → not signed`: REQ-DISPUTE-AGREE-3-W2G7HF.T1.P11
- `a merged dispute above the chain's size cap → not signed`: REQ-DISPUTE-AGREE-3-W2G7HF.T1.P10
- `a timeout whose deadline the latest block has not reached → not signed`: REQ-DISPUTE-AGREE-3-W2G7HF.T1.P5
- `a late post fills the writer's slot → the merged timeout is signed, and the member's own dispute takes it as a plain one`: REQ-DISPUTE-AGREE-3-W2G7HF.T1.P15
- `a post of the writer in time that the view's audit did not see → not signed`: REQ-DISPUTE-AGREE-3-W2G7HF.T1.P16
- `the member's own upload rebuilt the timeout as a forced one while the merged dispute is checked → signed, and the forced timeout stays`: REQ-DISPUTE-AGREE-3-W2G7HF.T1.P17
- `an inbound head that is not the chain's → not signed`: REQ-DISPUTE-AGREE-3-W2G7HF.T1.P6
- `a final dispute settles the fork while the member holds a fraud proof it lacks → the proof goes out alone`: REQ-DISPUTE-AGREE-4-VCDWEK.T1.P17
- `the dispute cannot be built again after a negotiation without signatures → fatal, and nothing is sent`: REQ-DISPUTE-AGREE-5-B0A2G6.T1.P15
- `that passed before the freeze → its dispute goes out without the wait for signatures`: REQ-DISPUTE-AGREE-5-B0A2G6.T1.P10
- `that comes before the negotiation opens its round → its dispute goes out without the wait for signatures`: REQ-DISPUTE-AGREE-5-B0A2G6.T1.P22
- `whose fork gets a window before the negotiation opens its round → its dispute goes out without the wait for signatures`: REQ-DISPUTE-AGREE-5-B0A2G6.T1.P23
- `while the fork has a window → nothing is sent`: REQ-DISPUTE-AGREE-5-B0A2G6.T1.P11
- `a final dispute that lacks a required member's signature is not sent: our own dispute stays due`: REQ-DISPUTE-AGREE-4-VCDWEK.T1.P7
- `while the chain holds a newer snapshot of the fork → nothing is sent and our own dispute stays due`: REQ-DISPUTE-AGREE-4-VCDWEK.T1.P16
- `that names another member, whose upload is on chain within two blocks → nothing is sent and the fork counts as settled`: REQ-DISPUTE-AGREE-4-VCDWEK.T1.P4
- `that names another member, whose upload does not come → it is sent once two blocks have passed`: REQ-DISPUTE-AGREE-4-VCDWEK.T1.P5
- `that the chain refuses after this member saw a final dispute on chain → the fork counts as settled`: REQ-DISPUTE-AGREE-4-VCDWEK.T1.P6
