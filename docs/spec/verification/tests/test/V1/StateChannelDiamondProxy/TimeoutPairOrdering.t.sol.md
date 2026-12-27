# TimeoutPairOrdering.t.sol

Test file: [test/V1/StateChannelDiamondProxy/TimeoutPairOrdering.t.sol](../../../../../../../test/V1/StateChannelDiamondProxy/TimeoutPairOrdering.t.sol)
Exercises: [DisputeVerificationFacet.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/DisputeVerificationFacet.sol.md), [DisputeFraudProofFacet.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol.md)

## Overview

Calls `reduce` on timeout disputes built from linked block histories, in every input order, and reads the selected timeout. Cases vary the timeout pair, the final block of each view and the block where the histories diverge. The refutation cases apply `TimeoutSupersededByFinalState` against a chain anchor or a supplied final proof at a lower, equal or higher pair.

## Tests

- `test_theLowestTimeoutPairIsSelectedInboundHeightFirst`: INV-DIS-8-1GY6Q5.T1.P36, UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P3
- `test_atAnEqualTimeoutInboundHeightTheLowerHeightIsSelected`: UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P63
- `test_timeoutsAtOnePairSelectTheSameTimeoutInEitherOrder`: UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P64
- `test_atOnePairTheTimeoutWithTheLowerHashIsSelected`: INV-DIS-8-1GY6Q5.T1.P37
- `test_disputesWithoutATimeoutAreSkippedInTheFold`: INV-DIS-8-1GY6Q5.T1.P19, UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P4
- `test_aFoldWithoutTimeoutsSelectsNone`: UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P65
- `test_aTimeoutOnAPrunedBranchOfTheFinalHistoryIsIgnored`: INV-DIS-8-1GY6Q5.T1.P38, UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P66
- `test_anEligibleTimeoutIsSelectedOverALowerIneligibleOne`: UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P67
- `test_aTimeoutOfACompatibleTailWithALowerFinalPointIsEligible`: UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P68
- `test_aTimeoutOfATailBelowTheWinningFinalBlockIsIgnored`: UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P69
- `test_atAnEqualFinalPairOnlyTheWinningHashContributesATimeout`: INV-DIS-8-1GY6Q5.T1.P35, UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P70
- `test_aTimeoutBelowAFinalPointThatConsumedAJoinIsIgnored`: UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P71
- `test_historiesDivergingAboveTheSharedFinalBlockBothContributeTimeouts`: UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P72
- `test_atEqualFinalAndTipPairsTheTimeoutFollowsTheLowerTipHash`: UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P73
- `test_amongThreeHistoriesOnlyTheCompatibleTailContributesItsTimeout`: UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P74
- `test_aTimeoutOfARunBelowTheAnchorIsIgnored`: UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P75
- `test_aTimeoutOfARunThatHoldsTheAnchorIsEligible`: UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P76
- `test_theIgnoredTimeoutOfAPrunedBranchIsNotRefuted`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P311
- `test_finalityAtALowerInboundHeightDoesNotRefuteATimeoutWhateverItsHeight`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P312
- `test_finalityAtTheTimeoutsPairRefutesIt`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P313
- `test_finalityAtAHigherInboundHeightRefutesTheTimeoutAtALowerHeight`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P314
- `test_aFinalProofBelowTheTimeoutsInboundHeightDoesNotRefuteIt`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P315
- `test_aFinalProofAboveTheTimeoutsPairRefutesIt`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P316
- `test_anHonestTimeoutDisputeThatLosesToAFinalSideHistoryIsNotKilledNorItsSubmitterSlashed`: INV-DIS-8-1GY6Q5.T1.P41, UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P77
