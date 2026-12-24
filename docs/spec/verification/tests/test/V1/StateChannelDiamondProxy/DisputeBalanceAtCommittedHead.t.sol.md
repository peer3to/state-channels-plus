# DisputeBalanceAtCommittedHead.t.sol

Test file: [test/V1/StateChannelDiamondProxy/DisputeBalanceAtCommittedHead.t.sol](../../../../../../../test/V1/StateChannelDiamondProxy/DisputeBalanceAtCommittedHead.t.sol)
Exercises: [DisputeFraudProofFacet.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol.md)

## Overview

Applies the balance counter to a dispute whose latest snapshot commits to outbound height 5 with 20 of 100 withdrawn. The chain is seeded at that head, below it, at another head of the same height, or on a successor fork at height 7 with two later outbound blocks. Cases vary the claimed withdrawals, the held balance and the later blocks in the proof. The oracle is the slash set and the surviving commitment: later withdrawals alone are no fraud, withdrawals need a complete run to the chain head to be judged, and the deposits and the sum of the state are judged without it. The cases on the successor fork check the slash of the disputer, not the killed marker.

## Tests

- `test_atTheCommittedHeadAnHonestDisputeIsNotCountered`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P220
- `test_atTheCommittedHeadWithdrawalsBelowTheChainTotalAreCountered`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P221
- `test_atTheCommittedHeadAStateThatDoesNotConserveIsCountered`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P222
- `test_withdrawalsNotYetOnChainAreNotCountered`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P223
- `test_laterWithdrawalsAloneAreNoFraud`: REQ-FP-7-4DD0D7.T3.P98, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P224
- `test_withdrawalsBelowTheTotalAtTheCommittedHeadAreFraudAfterLaterWithdrawals`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P225
- `test_aStateThatDoesNotConserveIsFraudAfterLaterWithdrawals`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P226
- `test_everyMessageOfALaterBlockIsTakenOffTheTotal`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P227
- `test_withdrawalsBelowTheTotalBeforeABlockOfSeveralMessagesAreFraud`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P228
- `test_missingBlocksProveNothing`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P229
- `test_noBlocksProveNothingAboutWithdrawalsBelowTheTotal`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P230
- `test_aRunWithoutItsLastBlockProvesNothing`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P231
- `test_aRunWithoutItsFirstBlockProvesNothing`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P232
- `test_aRunPastTheChainHeadProvesNothing`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P233
- `test_anUnrelatedRunProvesNothing`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P234
- `test_anotherHeadAtTheCommittedHeightProvesNothing`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P235
- `test_withoutBlocksAStateThatDoesNotConserveIsFraud`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P236
- `test_withAPartialRunAStateThatDoesNotConserveIsFraud`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P237
- `test_atAnotherHeadOfTheCommittedHeightAStateThatDoesNotConserveIsKilled`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P238
- `test_withoutBlocksDepositsTheChainNeverTookInAreFraud`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P239
- `test_aProofAfterTheChannelClosedSlashesNobody`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P240
