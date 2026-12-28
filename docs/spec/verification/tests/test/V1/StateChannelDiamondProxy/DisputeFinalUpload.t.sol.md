# DisputeFinalUpload.t.sol

Test file: [test/V1/StateChannelDiamondProxy/DisputeFinalUpload.t.sol](../../../../../../../test/V1/StateChannelDiamondProxy/DisputeFinalUpload.t.sol)
Exercises: [DisputeManagerFacet.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/DisputeManagerFacet.sol.md), [DisputeUtils.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/utils/DisputeUtils.sol.md)

## Overview

Runs on the deployed diamond with real signed blocks. The members sign one dispute; the cases vary who uploads it, which signatures it has, what already stands in the window, and which facts moved on chain before the upload. Accepted uploads are checked through the final reduced result; refused ones through the exact error.

## Tests

- `test_aDisputeWithEveryRequiredSignatureFinalizesWithoutAWindow`: UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P5
- `test_aFinalDisputeOverridesAConflictingOrdinaryDisputeInTheWindow`: UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P48
- `test_aDisputeWithOneSignatureMissingIsOrdinary`: UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P49
- `test_aSecondFinalDisputeWithTheSameOutputIsRefused`: UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P50
- `test_aSecondCopyOfAFinalDisputeIsRefused`: UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P53
- `test_aFraudProofAndAFinalDisputeWithoutTheSlashedSignatureFinalizeInOneTransaction`: UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P51
- `test_aMovedInboundHeadRefusesAFinalDispute`: UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P52
- `test_anEarlyTimeoutRefusesAFinalDispute`: UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P54
- `test_aListedSlashThatIsNotOnChainRefusesAFinalDispute`: UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P55
- `test_aMemberOtherThanTheDisputerUploadsAFinalDispute`: REQ-DIS-2-PKVZ7E.T1.P47
- `test_aSenderThatCannotParticipateIsRefusedWithAFinalDispute`: REQ-DIS-2-PKVZ7E.T1.P49
- `test_aMemberOtherThanTheDisputerCannotUploadAnOrdinaryDispute`: REQ-DIS-2-PKVZ7E.T1.P48
- `test_aMemberThatPostedInTheWindowUploadsAFinalDisputeButNoSecondOrdinaryOne`: REQ-DIS-2-PKVZ7E.T1.P50
- `test_anOrdinaryDisputeCannotListAnotherMembersLeave`: REQ-DIS-2-PKVZ7E.T1.P51
- `test_anOrdinaryDisputeCannotListItsDisputerNextToAnotherLeave`: REQ-DIS-2-PKVZ7E.T1.P53
- `test_aFinalDisputeWithTwoLeavesRemovesAndPaysBoth`: REQ-DIS-2-PKVZ7E.T1.P52
