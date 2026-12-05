# ConflictingFinalHistories.t.sol

Test file: [test/V1/StateChannelDiamondProxy/ConflictingFinalHistories.t.sol](../../../../../../../test/V1/StateChannelDiamondProxy/ConflictingFinalHistories.t.sol)

## Overview

Applies the conflicting-final-histories fraud proof through `applyFraudProofs` with no dispute on chain. The chain anchor is 5 {A, B}; F = 7 is a hop signed by A and B, and the history H hops to another state at 7. The proof carries H and a `DisputeConflictsWithFinalState` kill against H judged as a dispute's state proof, and slashes the kill's set S: the members of F's signer set that signed H's conflicting block or a block linked after it. The cases check that S counts a virtual vote on the block after the conflicting hop and never a signer of only the history below the conflict, that an empty set, an H that is not final, an H of another channel or fork, a final proof of another fork or not final, and the anchor as F are refused, that a repeat is skipped also inside the dispute multicall and after the chain snapshot moved, that the proof and a dispute upload land in one multicall, and that a proof built on another chain snapshot reverts. The regression form and the 32-participant cost cases are in DisputeFinalPointRegression.t.sol.

## Tests

- `test_conflictingFinalHistories_twoFinalHopsAtOneHeightSlashTheSignersOfBoth`: REQ-FP-10-2FZ8GT.T1.P1
- `test_conflictingFinalHistories_virtualVotesOnTheBlockAfterTheConflictingHopAreSlashed`: REQ-FP-10-2FZ8GT.T1.P2
- `test_conflictingFinalHistories_signerOfOnlyTheHistoryBelowTheConflictIsNotSlashed`: REQ-FP-10-2FZ8GT.T1.P3
- `test_conflictingFinalHistories_emptySlashSetIsRefusedAndCostsTheSender`: REQ-FP-10-2FZ8GT.T1.P4
- `test_conflictingFinalHistories_historyThatIsNotFinalIsRefused`: REQ-FP-10-2FZ8GT.T1.P5
- `test_conflictingFinalHistories_historyOfAnotherChannelIsRefused`: REQ-FP-10-2FZ8GT.T1.P6
- `test_conflictingFinalHistories_historyOfAnotherForkIsRefused`: REQ-FP-10-2FZ8GT.T1.P7
- `test_conflictingFinalHistories_finalProofOfAnotherForkIsRefused`: REQ-FP-10-2FZ8GT.T1.P8
- `test_conflictingFinalHistories_anchorAsTheFinalPointCannotConflictWithAHistoryWalkedFromIt`: REQ-FP-10-2FZ8GT.T1.P9
- `test_conflictingFinalHistories_finalProofThatIsNotFinalIsRefused`: REQ-FP-10-2FZ8GT.T1.P10
- `test_conflictingFinalHistories_repeatIsSkippedAndSlashesNobodyMore`: REQ-FP-10-2FZ8GT.T1.P11
- `test_conflictingFinalHistories_repeatAfterTheChainSnapshotMovedIsSkippedNotRevertedAsARace`: REQ-FP-10-2FZ8GT.T1.P19
- `test_conflictingFinalHistories_proofAndOurDisputeLandInOneMulticall`: REQ-FP-10-2FZ8GT.T1.P12
- `test_conflictingFinalHistories_repeatInTheDisputeMulticallLetsOurUploadLand`: REQ-FP-10-2FZ8GT.T1.P13
- `test_conflictingFinalHistories_proofBuiltOnAnotherChainSnapshotRevertsAsARace`: REQ-FP-10-2FZ8GT.T1.P14
