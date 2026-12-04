# DisputeFinalPointRegression.t.sol

Test file: [test/V1/StateChannelDiamondProxy/DisputeFinalPointRegression.t.sol](../../../../../../../test/V1/StateChannelDiamondProxy/DisputeFinalPointRegression.t.sol)

## Overview

Stages a channel whose anchor precedes a later joiner's JOIN, with the joiner's honest history that consumes the JOIN and reaches a threshold-final point, and a side chain from the anchor whose inbound head stays below the JOIN. The kill case posts both disputes in one window, applies `DisputeFinalPointRegression` from the joiner, and checks that only the double signers are slashed and that the reduction keeps the joiner's final history. Every regression names an agreed block B of the dispute's last milestone, which the chain proves threshold-final with the walk cut at B. The controls apply the counter with B at the final point's inbound, at the final height, with a snapshot B does not commit, and with the anchor block as B; each keeps the dispute and slashes the challenger. The agreed-block cases prove a B after the first block final by the next linked block's signatures without the first block's snapshot, reject a B that one member signed with nothing linked after it, a B past the last milestone, an undecodable B and a B on another fork, prove B's hop from the previous milestone's snapshot and reject a previous snapshot that milestone's first block does not commit. A second staging adds a top-up before the late JOIN, so a side-chain final point below the JOIN is final: the regression cannot kill the honest dispute that consumed the JOIN through an early hop, but a side final point at the height of that early hop kills it through the conflict and slashes only the signers of both blocks. The regression kills whatever F's extra inbound holds, a top-up included; the conflict reads no inbound, so a conflicting block that consumed more inbound than F, or a final genesis block zero that did, still kills. The lookup cases read the anchor's inbound height for its unstored inbound head; a B head that is neither stored nor the anchor's head, or one pruned below the anchor, reads as below the anchor's head and kills, and the anchor as the final point kills when B is final from its previous hop. A hop from the anchor whose inbound run the prune removed proves no B. Inside a run holding the anchor, a tail block signed by one member is not final, while the conflict at a block of that run kills. A missing inbound block in F's walk reverts both kills with nobody slashed. The cost cases use 32 participants: the largest final proof that fits the 64 KiB calldata limit next to a one-hop dispute (one more hop would not fit), a dispute padded to the upload cap, and the conflict at a threshold hop and at a tail block; each fits one transaction's gas and the kills log their gas. The `test_history_` cases apply the conflicting-final-histories fraud proof with no dispute on chain in the regression form, and both forms at 32 participants with their gas and calldata logged.

Two cases cover a JOIN consumed only in an unfinal tail. B's dispute reaches the final point 100 before L's JOIN and
consumes the JOIN at 101, signed by A alone; a side chain from the anchor is final at 1000' with the same inbound
height. When the side chain never consumes the JOIN, `reduce` picks 1000' and the successor admits L through the
pending inbound run with its bare 50 and total deposits 550; B's regression counter from the final point 100 then
keeps both disputes and slashes B. When the side chain's own tail 1001', signed by A alone, consumed the JOIN,
`reduce` picks 1001', the successor with an empty run holds L once with 50 and total deposits 550, and offering the
JOIN again reverts with the exact `ErrorDisputeInboundMessageBlocksInvalid` hash-link payload.

## Tests

- `test_K1_sideChainBypassingALaterJoinerLosesTheReductionToTheJoinersFinalHistory`: REQ-FP-7-4DD0D7.T10.P1, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P218
- `test_K2_sideChainWhoseUnfinalTailConsumedTheJoinWithoutTheJoinersSignatureIsStillKilled`: REQ-FP-7-4DD0D7.T10.P32
- `test_K3_disputeExtendingTheFinalPointIsNotKilledAndWinsTheReductionByLength`: REQ-FP-7-4DD0D7.T10.P33
- `test_K4_signaturesWithheldFromOurTailLetTheAttackerProveOnlyAPointOurHeadExtends`: REQ-FP-7-4DD0D7.T10.P34
- `test_K5_latestFinalizedPointBelowTheFinalPointWithATailPastItIsKilledByTheConflict`: REQ-FP-7-4DD0D7.T9.P16
- `test_K8_latestFinalizedSnapshotWithAFalseLargerInboundHeightIsReadAtItsStoredHeight`: REQ-FP-7-4DD0D7.T10.P35, UNIT-TEST-STATE-CHANNEL-COMMON-1-WJ73FK.P82
- `test_K9_tailBlockOfTheRunHoldingTheAnchorIsNotProvenFinal`: REQ-FP-7-4DD0D7.T10.P36, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P114
- `test_K9_blockOfTheRunHoldingTheAnchorConflictsWithTheFinalPoint`: REQ-FP-7-4DD0D7.T9.P17, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P116
- `test_K11_chainAnchorAsTheFinalPointKillsASideChainWhoseHeadThePrunePassed`: REQ-FP-7-4DD0D7.T10.P56
- `test_K11_sideChainHopFromTheAnchorToAHeadThePrunePassedIsNotProvenFinal`: REQ-FP-7-4DD0D7.T10.P61, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P115
- `test_K12_unchallengedSideChainWinsTheReductionAndTheJoinerKeepsOnlyItsDeposit`: REQ-FP-7-4DD0D7.T10.P38
- `test_K13_joinOnlyInOurUnfinalTailIsNotKillableAndTheWinnerAdmitsTheJoinerWithItsBareDeposit`: REQ-FIN-9-B09SWY.T1.P1
- `test_K13_winnerThatConsumedTheJoinInItsOwnTailCarriesTheDepositOnce`: REQ-FIN-9-B09SWY.T1.P2
- `test_K14_sideChainOmittingItsAuditingDataWithoutThePendingJoinersSignatureIsKilled`: REQ-FP-7-4DD0D7.T10.P39
- `test_K16_victimsDisputeWithTheSideChainItSyncedIsKilledAndOnlyTheDoubleSignersAreSlashed`: REQ-FP-7-4DD0D7.T11.P7
- `test_T3_sideChainAboveTheFinalHeightCarryingATimeoutIsKilledByTheRegression`: REQ-FP-7-4DD0D7.T11.P9
- `test_T4_sideChainWhoseTailPassesTheFinalHeightCarryingATimeoutIsKilledByTheConflict`: REQ-FP-7-4DD0D7.T11.P16
- `test_XO1_signersOfOnlyTheBlockAfterTheSideChainsFinalPointAreSlashed`: REQ-FP-7-4DD0D7.T11.P33
- `test_regression_agreedBlockWithTheFinalPointsInboundDoesNotKill`: REQ-FP-7-4DD0D7.T10.P2, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P219
- `test_regression_agreedBlockAtTheFinalHeightDoesNotKill`: REQ-FP-7-4DD0D7.T10.P3
- `test_CN3_finalProofWhoseLastHopSnapshotNamesALowerHeightDoesNotKill`: REQ-SP-7-70EMAT.T2.P16, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P107
- `test_regression_snapshotTheAgreedBlockDoesNotCommitDoesNotKill`: REQ-FP-7-4DD0D7.T10.P4, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P86
- `test_regression_anchorBlockAsTheAgreedBlockDoesNotKill`: REQ-FP-7-4DD0D7.T10.P5, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P118
- `test_regression_finalPointWhoseExtraInboundIsOnlyATopUpKills`: REQ-FP-7-4DD0D7.T10.P26, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P92
- `test_FR1_sideChainFinalPointBelowTheJoinCannotKillTheHonestDisputeThroughAnEarlyMilestone`: REQ-FP-7-4DD0D7.T10.P6
- `test_FR2_sideChainFinalPointBelowTheJoinKillsTheHonestDisputeAtItsEarlyHopAndSlashesOnlyTheDoubleSigners`: REQ-FP-7-4DD0D7.T9.P6
- `test_FR2_conflictWithTheLatestFinalizedPointsInboundKills`: REQ-FP-7-4DD0D7.T9.P7
- `test_conflict_blockAtTheFinalHeightThatConsumedMoreInboundThanTheFinalPointKills`: REQ-FP-7-4DD0D7.T9.P15, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P93
- `test_conflict_unfinalizedGenesisBlockZeroKills`: REQ-FP-7-4DD0D7.T9.P10, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P88
- `test_conflict_finalGenesisBlockZeroThatConsumedMoreInboundThanTheFinalPointKills`: REQ-FP-7-4DD0D7.T9.P11, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P89
- `test_agreed_blockAfterTheFirstSignedByOneMemberIsNotFinalAndDoesNotKill`: REQ-FP-7-4DD0D7.T10.P62, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P110
- `test_agreed_blockAfterTheFirstProvenFinalByTheNextBlocksSignersKillsWithoutTheFirstBlocksSnapshot`: REQ-FP-7-4DD0D7.T10.P57, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P111
- `test_agreed_regressionWithASnapshotTheAgreedBlockDoesNotCommitDoesNotKill`: REQ-FP-7-4DD0D7.T10.P58
- `test_agreed_regressionWithAnAgreedBlockPastTheLastMilestoneDoesNotKill`: REQ-FP-7-4DD0D7.T10.P59
- `test_agreed_lastMilestoneAfterAHopIsProvenFromThePreviousSnapshotAndKills`: REQ-FP-7-4DD0D7.T10.P63, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P112
- `test_agreed_previousSnapshotTheMilestoneBeforeDoesNotCommitDoesNotKill`: REQ-FP-7-4DD0D7.T10.P64, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P113
- `test_agreed_undecodableAgreedBlockDoesNotKill`: REQ-FP-7-4DD0D7.T10.P40, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P96
- `test_agreed_agreedBlockOnAnotherForkDoesNotKill`: REQ-FP-7-4DD0D7.T10.P41, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P97
- `test_lookup_anchorInboundHeadOutsideStorageReadsTheAnchorsHeight`: REQ-FP-7-4DD0D7.T10.P7, UNIT-TEST-STATE-CHANNEL-COMMON-1-WJ73FK.P83
- `test_lookup_agreedHeadPrunedBelowTheAnchorCountsAsBelowItAndKills`: REQ-FP-7-4DD0D7.T10.P29, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P109
- `test_lookup_inboundHashNeitherStoredNorTheAnchorHeadCountsAsBelowTheAnchorAndKills`: REQ-FP-7-4DD0D7.T10.P8
- `test_lookup_conflictWithAnInboundHashNeitherStoredNorTheAnchorHeadKills`: REQ-FP-7-4DD0D7.T9.P13, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P91
- `test_finalWalk_missingInboundBlockInTheRegressionKillRevertsAndSlashesNobody`: REQ-FP-7-4DD0D7.T10.P49, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P104, UNIT-TEST-STATE-CHANNEL-COMMON-1-WJ73FK.P86, UNIT-TEST-STATE-CHANNEL-COMMON-1-WJ73FK.P84, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P220
- `test_finalWalk_missingInboundBlockInTheConflictKillRevertsAndSlashesNobody`: REQ-FP-7-4DD0D7.T9.P21, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P105, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P221
- `test_regression_largestKillOfOneParticipantSetWithinTheCalldataLimitFitsTheGasLimit`: REQ-FP-7-4DD0D7.T10.P9, REQ-FP-7-4DD0D7.T11.P12
- `test_regression_disputeAtTheUploadCapLeavesRoomForTheKill`: REQ-FP-7-4DD0D7.T10.P50
- `test_conflict_killAtAThresholdHopOfTheLargestParticipantSetFitsOneTransaction`: REQ-FP-7-4DD0D7.T11.P35
- `test_conflict_killAtATailBlockOfTheLargestParticipantSetFitsOneTransaction`: REQ-FP-7-4DD0D7.T11.P36
- `test_history_regressionFormOfTwoFinalHistoriesSlashesTheSignersOfBoth`: REQ-FP-10-2FZ8GT.T1.P15
- `test_history_regressionFormWithAFinalPointAtOrAboveTheHistorysInboundIsRefused`: REQ-FP-10-2FZ8GT.T1.P16
- `test_history_conflictFormProofOfTheLargestParticipantSetFitsOneTransaction`: REQ-FP-10-2FZ8GT.T1.P17
- `test_history_regressionFormProofOfTheLargestParticipantSetFitsOneTransaction`: REQ-FP-10-2FZ8GT.T1.P18
