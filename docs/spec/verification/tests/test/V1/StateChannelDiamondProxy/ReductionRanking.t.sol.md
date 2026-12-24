# ReductionRanking.t.sol

Test file: [test/V1/StateChannelDiamondProxy/ReductionRanking.t.sol](../../../../../../../test/V1/StateChannelDiamondProxy/ReductionRanking.t.sol)
Exercises: [DisputeVerificationFacet.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/DisputeVerificationFacet.sol.md)

## Overview

Calls `reduce` on views built from linked block histories with controlled final blocks, tips, inbound heights and forks. Every case reduces its views in every input order and compares the hash of the selected block with the expected block.

## Tests

- `test_aFinalBlockAtAHigherInboundHeightOutranksAHigherFinalBlock`: REQ-DIS-18-46V55N.T1.P1, UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P51
- `test_atAnEqualFinalInboundHeightTheHigherFinalBlockWinsOverAHigherTip`: UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P52
- `test_atAnEqualFinalBlockTheTipAtAHigherInboundHeightOutranksAHigherTip`: UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P53
- `test_atAnEqualFinalBlockAndTipInboundHeightTheHigherTipWins`: UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P54
- `test_atAnEqualTipPairTheLowerTipHashWins`: REQ-DIS-18-46V55N.T1.P5, UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P1
- `test_conflictingFinalBlocksTiedOnTheirPairSelectTheHigherTipBeforeAnyHash`: REQ-DIS-18-46V55N.T1.P11, UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P55
- `test_threeViewsSelectTheSameBlockInEveryInputOrder`: UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P56
- `test_aHigherFinalBlockInsideAnotherViewsTailSelectsThatViewsTip`: REQ-DIS-18-46V55N.T1.P2, UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P57
- `test_aTailWithoutTheExactHigherFinalBlockIsNotSelected`: REQ-DIS-18-46V55N.T1.P3, UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P58
- `test_identicalViewsReduceToTheirCommonTip`: UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P59
- `test_genesisFinalPointsRankBelowAHigherFinalBlockTheirTailHolds`: REQ-DIS-18-46V55N.T1.P6, UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P60
- `test_theAnchorBlockIsTheFinalPointOfTheRunHoldingIt`: REQ-DIS-18-46V55N.T1.P7, UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P61
- `test_retainedBlockCountHasNoWeight`: REQ-DIS-18-46V55N.T1.P8, UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P62
