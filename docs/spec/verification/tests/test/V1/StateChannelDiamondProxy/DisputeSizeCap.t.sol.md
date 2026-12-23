# DisputeSizeCap.t.sol

Test file: [test/V1/StateChannelDiamondProxy/DisputeSizeCap.t.sol](../../../../../../../test/V1/StateChannelDiamondProxy/DisputeSizeCap.t.sol)
Exercises: [DisputeManagerFacet.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/DisputeManagerFacet.sol.md), [UtilityFacet.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/UtilityFacet.sol.md)

## Overview

Uploads canonical disputes padded to exact encoded sizes through the deployed diamond. A dispute of 50,016 bytes is admitted and the next canonical size is refused by both upload functions. Posted auditing data above the limit is admitted with a dispute below it. One byte above the limit is refused for its size, and trailing bytes below the limit are refused as a noncanonical encoding.

## Tests

- `test_theCapIsFiftyThousandSixteenBytes`: UNIT-TEST-UTILITY-FACET-2-89EC3Q.P12
- `test_aCanonicalDisputeOfExactlyTheCapUploads`: REQ-DIS-17-YXP422.T1.P1, UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P28
- `test_postedAuditingDataAboveTheCapIsNotCounted`: REQ-DIS-17-YXP422.T1.P3
- `test_trailingBytesUpToTheCapAreRefusedAsNonCanonical`: UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P29
- `test_anEncodedDisputeOneByteAboveTheCapIsRefused`: UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P30
- `test_theNextCanonicalSizeAboveTheCapIsRefusedByBothUploads`: REQ-DIS-17-YXP422.T1.P2, UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P31
