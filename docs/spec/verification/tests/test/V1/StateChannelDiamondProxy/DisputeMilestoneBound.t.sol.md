# DisputeMilestoneBound.t.sol

Test file: [test/V1/StateChannelDiamondProxy/DisputeMilestoneBound.t.sol](../../../../../../../test/V1/StateChannelDiamondProxy/DisputeMilestoneBound.t.sol)
Exercises: [DisputeManagerFacet.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/DisputeManagerFacet.sol.md), [UtilityFacet.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/UtilityFacet.sol.md)

## Overview

Uploads disputes with a milestone of 32 or 33 blocks through the deployed diamond, for the last and an earlier milestone. A milestone of 32 blocks is admitted; 33 blocks revert `ErrorMilestoneTooLong` with the milestone index, the block count and the limit.

## Tests

- `test_theMilestoneBoundIsThirtyTwoBlocks`: UNIT-TEST-UTILITY-FACET-2-89EC3Q.P11
- `test_aLastMilestoneOfExactlyTheBoundUploads`: REQ-DIS-17-YXP422.T1.P4, UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P25
- `test_aLastMilestoneOneBlockAboveTheBoundIsRefusedByBothUploads`: UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P26
- `test_anEarlierMilestoneOneBlockAboveTheBoundIsRefused`: REQ-SP-13-HDX4ZE.T1.P8, UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P27
