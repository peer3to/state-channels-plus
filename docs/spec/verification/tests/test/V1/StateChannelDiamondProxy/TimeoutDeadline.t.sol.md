# TimeoutDeadline.t.sol

Test file: [test/V1/StateChannelDiamondProxy/TimeoutDeadline.t.sol](../../../../../../../test/V1/StateChannelDiamondProxy/TimeoutDeadline.t.sol)
Exercises: [DisputeFraudProofFacet.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol.md), [DisputeManagerFacet.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/DisputeManagerFacet.sol.md), [StateProofFacet.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/StateProofFacet.sol.md)

## Overview

Runs on the deployed diamond with real signed blocks. One participant signs block one, a second one is timed out at block two, and a third one uploads the timeout. Cases vary when block one is posted, whether the timed-out writer signed it, who the timeout names as its producer, and whether the upload is forced. Verdict cases submit both `TimeoutTooEarly` and `TimeoutCalldataPosted` where both apply and require the same answer about the extra time. Refusal cases check the exact upload error.

## Tests

- `test_aPostBeforeTheUploadExtendsTheTimeOfAnUnsignedWriter`: REQ-DIS-10-SAHJBN.T1.P30, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P289
- `test_aPostBeforeAForcedUploadExtendsTheTimeOfAnUnsignedWriter`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P290
- `test_aPostBeforeTheUploadGivesNoTimeToAWriterThatSignedThePredecessor`: REQ-DIS-10-SAHJBN.T1.P31, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P291
- `test_aPostBeforeAForcedUploadGivesNoTimeToAWriterThatSignedThePredecessor`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P292
- `test_aPostAfterTheUploadChangesNothing`: REQ-DIS-10-SAHJBN.T1.P29, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P293
- `test_aPostAfterAForcedUploadChangesNothing`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P294
- `test_aPostAfterTheUploadChangesNothingForAWriterThatSignedThePredecessor`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P295
- `test_aPostAfterAForcedUploadChangesNothingForAWriterThatSignedThePredecessor`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P296
- `test_withoutAPostTheTimeRunsFromTheSignedTimestamp`: REQ-FP-7-4DD0D7.T12.P1, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P297
- `test_anOmittedProducerGetsNoBenefitFromItsUnverifiedStatus`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P298
- `test_aMisnamedProducerGetsNoBenefitFromItsUnverifiedStatus`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P299
- `test_aMisnamedProducerInAForcedTimeoutGetsNoBenefitFromItsUnverifiedStatus`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P300
- `test_aPostAfterTheUploadStillCountsAgainstAMisnamedProducer`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P301
- `test_aForcedUploadThatDeniesThePredecessorsPostIsRefused`: REQ-DIS-10-SAHJBN.T1.P35, UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P42
- `test_aForcedUploadThatClaimsAMissingPostIsRefused`: UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P43
- `test_aForcedUploadOverTheWritersPostIsAcceptedFromItsMinimumTimestamp`: UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P44
- `test_aPlainUploadWithTheHonestMinimumIsRefusedInTheDeadlinesSecondAndValidInTheNext`: REQ-DIS-10-SAHJBN.T1.P33, UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P45
- `test_aForcedUploadIntoAWindowOpenedAtTheDeadlineIsRefused`: UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P46
- `test_aPostOfThePredecessorWithOtherSignatureBytesExtendsTheTime`: REQ-FP-7-4DD0D7.T12.P3, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P302
- `test_aPostOfAnotherBlockAtThePredecessorsSlotExtendsNothing`: REQ-FP-7-4DD0D7.T12.P4, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P303
- `test_aProofThatLeavesTheCountedPostOutIsJudgedFromTheSignedTimestamp`: REQ-FP-7-4DD0D7.T12.P2, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P304
- `test_aPostBeforeTheSignedTimestampLeavesTheSignedDeadline`: REQ-FP-7-4DD0D7.T12.P5, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P305
- `test_aPostInTheUploadsSecondBeforeItCounts`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P306
- `test_anotherParticipantsSignatureOnThePredecessorDoesNotForfeitTheTime`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P307
- `test_theWritersSignatureOnAnotherBlockDoesNotForfeitTheTime`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P308
- `test_anUploadAtTheExtendedDeadlineIsTooEarlyAndTheSecondAfterIsNot`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P309
- `test_aTimeoutAfterBlockZeroIsTooEarlyAtTheDeadlineWithTheFirstBlockGraceAndValidInTheNext`: REQ-FP-7-4DD0D7.T12.P8
- `test_aPostAtTheExtendedDeadlineIsInTimeAndTheSecondAfterIsLate`: REQ-DIS-10-SAHJBN.T1.P32, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P310
