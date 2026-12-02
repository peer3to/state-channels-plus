# DisputeFinalPointRegression.t.sol

Test file: [test/V1/StateChannelDiamondProxy/DisputeFinalPointRegression.t.sol](../../../../../../../test/V1/StateChannelDiamondProxy/DisputeFinalPointRegression.t.sol)

## Overview

Stages a channel whose anchor precedes a later joiner's JOIN, with the joiner's honest history that consumes the JOIN and reaches a threshold-final point, and a side chain from the anchor whose inbound head stays below the JOIN. The kill case posts both disputes in one window, applies `DisputeFinalPointRegression` from the joiner, and checks that only the side chain's disputer is slashed and that the reduction keeps the joiner's final history. The controls apply the counter with the final point's own inbound, at the final height, with a snapshot the latest finalized block does not commit, and with the anchor as the latest finalized point; each keeps the dispute and slashes the challenger. A second staging adds a top-up before the late JOIN, so a side-chain final point below the JOIN is final; neither the regression nor the conflict counter can then kill the honest dispute that consumed the JOIN, while a conflict whose final point carries the latest finalized point's inbound still kills. A conflict counter whose supplied snapshot of the latest finalized point is not the one its block commits, with fewer inbound blocks, keeps the dispute and slashes the challenger. Both counters count only the JOIN of an address outside the lower point's participants: extra inbound that holds only a top-up keeps the dispute under the regression (the challenger is slashed) and does not refuse the conflict (which kills), while extra inbound with a top-up and a new joiner's JOIN kills; a new joiner above a run of 32 top-ups kills from below the run and from its top, and the case logs the walk's gas per skipped inbound block. The lookup cases read the anchor's inbound height for its unstored inbound head when it is the lower head, and expect `ErrorInboundMessageBlockNotStored` for any other unknown hash, for an upper head that is only the anchor's unstored head, and for a run that reaches a block pruned below the anchor, through both the regression and the conflict counter, with nobody slashed. Under a genesis start, an unfinalized block zero that consumed a JOIN does not raise the conflict's inbound check, so the conflict kills; a final block zero that consumed more inbound than the final point keeps the dispute. The cost case uses 32 participants, a final point whose extra inbound holds a top-up and the 32nd participant's JOIN, and the largest final proof that fits the 64 KiB calldata limit next to a one-hop dispute (one more hop would not fit), and asserts the kill stays below 17,916,000 gas.

Two cases cover a JOIN consumed only in an unfinal tail. B's dispute reaches the final point 100 before L's JOIN and
consumes the JOIN at 101, signed by A alone; a side chain from the anchor is final at 1000' with the same inbound
height. When the side chain never consumes the JOIN, `reduce` picks 1000' and the successor admits L through the
pending inbound run with its bare 50 and total deposits 550; B's regression counter from the final point 100 then
keeps both disputes and slashes B. When the side chain's own tail 1001', signed by A alone, consumed the JOIN,
`reduce` picks 1001', the successor with an empty run holds L once with 50 and total deposits 550, and offering the
JOIN again reverts with the exact `ErrorDisputeInboundMessageBlocksInvalid` hash-link payload.

Two cases kill an omitted-data dispute with the final point read from the snapshots its upload
posted. The kill-room cases deploy 32 participants, a dispute at the 30,720-byte upload cap whose
milestone snapshots are padded to the 3,072-byte snapshot bound, and a 4-hop final proof; each
builds the regression, conflict, whole-step and block-step counter on both upload paths, asserts
its calldata is below 65,536 bytes and that the kill lands. The last one pads the posted tail
block so that the tail replay does not fit, and the regression counter still lands.

## Tests

- `test_K1_sideChainBypassingALaterJoinerLosesTheReductionToTheJoinersFinalHistory`: REQ-FP-7-4DD0D7.T10.P1, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P218
- `test_K2_sideChainWhoseUnfinalTailConsumedTheJoinWithoutTheJoinersSignatureIsStillKilled`: REQ-FP-7-4DD0D7.T10.P32
- `test_K3_disputeExtendingTheFinalPointIsNotKilledAndWinsTheReductionByLength`: REQ-FP-7-4DD0D7.T10.P33
- `test_K4_signaturesWithheldFromOurTailLetTheAttackerProveOnlyAPointOurHeadExtends`: REQ-FP-7-4DD0D7.T10.P34
- `test_K5_latestFinalizedPointBelowTheFinalPointWithATailPastItIsKilledByTheConflict`: REQ-FP-7-4DD0D7.T9.P16
- `test_K8_latestFinalizedSnapshotWithAFalseLargerInboundHeightIsReadAtItsStoredHeight`: REQ-FP-7-4DD0D7.T10.P35
- `test_K9_anchorInsideTheLastMilestoneIsTheLatestFinalizedPointNotATailBlock`: REQ-FP-7-4DD0D7.T10.P36
- `test_K9_anchorInsideTheLastMilestoneIsTheLatestFinalizedPointOfTheConflictCheck`: REQ-FP-7-4DD0D7.T9.P17
- `test_K11_chainAnchorAsTheFinalPointKillsASideChainBelowItsInbound`: REQ-FP-7-4DD0D7.T10.P37, REQ-FP-7-4DD0D7.T11.P8
- `test_K12_unchallengedSideChainWinsTheReductionAndTheJoinerKeepsOnlyItsDeposit`: REQ-FP-7-4DD0D7.T10.P38
- `test_K13_joinOnlyInOurUnfinalTailIsNotKillableAndTheWinnerAdmitsTheJoinerWithItsBareDeposit`: REQ-FIN-9-B09SWY.T1.P1
- `test_K13_winnerThatConsumedTheJoinInItsOwnTailCarriesTheDepositOnce`: REQ-FIN-9-B09SWY.T1.P2
- `test_K14_sideChainOmittingItsAuditingDataWithoutThePendingJoinersSignatureIsKilled`: REQ-FP-7-4DD0D7.T10.P39
- `test_regression_latestFinalizedPointWithTheFinalPointsInboundDoesNotKill`: REQ-FP-7-4DD0D7.T10.P2, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P219
- `test_regression_latestFinalizedPointAtTheFinalHeightDoesNotKill`: REQ-FP-7-4DD0D7.T10.P3
- `test_CN3_finalProofWhoseLastHopSnapshotNamesALowerHeightDoesNotKill`: REQ-SP-7-70EMAT.T2.P16, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P107
- `test_regression_snapshotTheLatestFinalizedBlockDoesNotCommitDoesNotKill`: REQ-FP-7-4DD0D7.T10.P4, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P86
- `test_regression_anchorAsTheLatestFinalizedPointDoesNotKill`: REQ-FP-7-4DD0D7.T10.P5
- `test_FR1_sideChainFinalPointBelowTheJoinCannotKillTheHonestDisputeThroughAnEarlyMilestone`: REQ-FP-7-4DD0D7.T10.P6
- `test_FR2_sideChainFinalPointBelowTheJoinCannotKillTheHonestDisputeThroughAConflict`: REQ-FP-7-4DD0D7.T9.P6
- `test_FR2_conflictWithTheLatestFinalizedPointsInboundKills`: REQ-FP-7-4DD0D7.T9.P7, UNIT-TEST-STATE-CHANNEL-COMMON-1-WJ73FK.P82
- `test_conflict_anchorAsTheLatestFinalizedPointReadsTheAnchorsInbound`: REQ-FP-7-4DD0D7.T9.P8, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P87
- `test_conflict_unfinalizedGenesisBlockZeroDoesNotRaiseTheInboundCheck`: REQ-FP-7-4DD0D7.T9.P10, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P88
- `test_conflict_finalGenesisBlockZeroAboveTheFinalPointsInboundDoesNotKill`: REQ-FP-7-4DD0D7.T9.P11, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P89
- `test_conflict_snapshotTheLatestFinalizedBlockDoesNotCommitDoesNotKill`: REQ-FP-7-4DD0D7.T9.P12, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P90
- `test_lookup_anchorInboundHeadOutsideStorageReadsTheAnchorsHeight`: REQ-FP-7-4DD0D7.T10.P7, UNIT-TEST-STATE-CHANNEL-COMMON-1-WJ73FK.P83
- `test_lookup_inboundHashNeitherStoredNorTheAnchorHeadReverts`: REQ-FP-7-4DD0D7.T10.P8, UNIT-TEST-STATE-CHANNEL-COMMON-1-WJ73FK.P84, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P220
- `test_lookup_conflictWithAnInboundHashNeitherStoredNorTheAnchorHeadReverts`: REQ-FP-7-4DD0D7.T9.P13, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P91, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P221
- `test_latestFinalized_undecodableFirstBlockOfTheLastMilestoneGivesFalseOnBothChecks`: REQ-FP-7-4DD0D7.T10.P40, REQ-FP-7-4DD0D7.T9.P18, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P96
- `test_latestFinalized_firstBlockOfTheLastMilestoneOnAnotherForkGivesFalseOnBothChecks`: REQ-FP-7-4DD0D7.T10.P41, REQ-FP-7-4DD0D7.T9.P19, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P97
- `test_latestFinalized_genesisBlockZeroThatDoesNotWalkFromTheGenesisGivesFalse`: REQ-FP-7-4DD0D7.T9.P20, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P98
- `test_regression_largestKillOfOneParticipantSetWithinTheCalldataLimitFitsTheGasLimit`: REQ-FP-7-4DD0D7.T10.P9, REQ-FP-7-4DD0D7.T11.P12
- `test_regression_finalPointWhoseExtraInboundIsOnlyATopUpDoesNotKill`: REQ-FP-7-4DD0D7.T10.P26, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P92
- `test_regression_finalPointWhoseExtraInboundHoldsATopUpAndANewJoinerKills`: REQ-FP-7-4DD0D7.T10.P27
- `test_conflict_latestFinalizedPointWhoseExtraInboundIsOnlyATopUpKills`: REQ-FP-7-4DD0D7.T9.P15, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P93
- `test_lookup_extraInboundFromTheAnchorsUnstoredInboundHeadReverts`: REQ-FP-7-4DD0D7.T10.P28, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P94
- `test_lookup_latestFinalizedHeadPrunedBelowTheAnchorReverts`: REQ-FP-7-4DD0D7.T10.P29, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P109
- `test_regression_hintAddsNoSecondPassOverARunOfTopUps`: REQ-FP-7-4DD0D7.T10.P30, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P95
- `test_hint_topUpInsideTheSkippedRunDoesNotKill`: REQ-FP-7-4DD0D7.T10.P44, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P99
- `test_hint_joinAtTheLatestFinalizedInboundHeightDoesNotKill`: REQ-FP-7-4DD0D7.T10.P45, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P100
- `test_hint_joinAboveTheFinalPointsInboundHeadDoesNotKill`: REQ-FP-7-4DD0D7.T10.P46, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P101
- `test_hint_blockTheChainDoesNotStoreDoesNotKill`: REQ-FP-7-4DD0D7.T10.P47, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P102
- `test_hint_lateJoinInsideTheSkippedRunKills`: REQ-FP-7-4DD0D7.T10.P48, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P103
- `test_finalWalk_missingInboundBlockInTheRegressionKillRevertsAndSlashesNobody`: REQ-FP-7-4DD0D7.T10.P49, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P104, UNIT-TEST-STATE-CHANNEL-COMMON-1-WJ73FK.P86
- `test_finalWalk_missingInboundBlockInTheConflictKillRevertsAndSlashesNobody`: REQ-FP-7-4DD0D7.T9.P21, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P105
- `test_conflict_killWalksEveryTopUpAboveTheFinalPointsInbound`: REQ-FP-7-4DD0D7.T9.P22
- `test_regression_disputeAtTheUploadCapLeavesRoomForTheKill`: REQ-FP-7-4DD0D7.T10.P50
- `test_K16_victimsDisputeWithTheSideChainItSyncedIsKilledAndOnlyTheDoubleSignersAreSlashed`: REQ-FP-7-4DD0D7.T11.P7
- `test_T3_sideChainAboveTheFinalHeightCarryingATimeoutIsKilledByTheRegression`: REQ-FP-7-4DD0D7.T11.P9
- `test_T4_sideChainWhoseTailPassesTheFinalHeightCarryingATimeoutIsKilledByTheConflict`: REQ-FP-7-4DD0D7.T11.P16
- `test_omittedData_sideFinalPointBelowTheFinalPointIsKilledWithThePostedSnapshot`: REQ-DIS-14-QJ47Y7.T1.P45
- `test_omittedData_signersThatSignedNoTwoBlocksAtOneHeightAreSlashedWithThePostedSnapshot`: REQ-DIS-14-QJ47Y7.T1.P46
- `test_killRoom_regressionOfADisputeWithoutDataAtBothBounds`: REQ-DIS-14-QJ47Y7.T2.P1
- `test_killRoom_regressionOfAPostedDisputeAtBothBounds`: REQ-DIS-14-QJ47Y7.T2.P2
- `test_killRoom_conflictOfADisputeWithoutDataAtBothBounds`: REQ-DIS-14-QJ47Y7.T2.P3
- `test_killRoom_conflictOfAPostedDisputeAtBothBounds`: REQ-DIS-14-QJ47Y7.T2.P4
- `test_killRoom_wholeStepOfADisputeWithoutDataAtBothBounds`: REQ-DIS-14-QJ47Y7.T2.P5
- `test_killRoom_wholeStepOfAPostedDisputeAtBothBounds`: REQ-DIS-14-QJ47Y7.T2.P6
- `test_killRoom_blockStepOfADisputeWithoutDataAtBothBounds`: REQ-DIS-14-QJ47Y7.T2.P7
- `test_killRoom_blockStepOfAPostedDisputeAtBothBounds`: REQ-DIS-14-QJ47Y7.T2.P8
- `test_killRoom_regressionOfAPostedDisputeWhoseTailReplayDoesNotFit`: REQ-DIS-14-QJ47Y7.T2.P9
