# DisputeLifecycle.t.sol

Test file: [test/V1/StateChannelDiamondProxy/DisputeLifecycle.t.sol](../../../../../../../test/V1/StateChannelDiamondProxy/DisputeLifecycle.t.sol)
Exercises: [DisputeVerificationFacet.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/DisputeVerificationFacet.sol.md), [DisputeFraudProofFacet.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol.md), [DisputeManagerFacet.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/DisputeManagerFacet.sol.md), [StateSnapshotFacet.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/StateSnapshotFacet.sol.md), [StateChannelCommon.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/StateChannelCommon.sol.md)

## Overview

Runs one dispute window on the deployed diamond from the uploads through kill, reduction, adoption of the successor fork and its first same-fork post. The staged window holds a killed dispute and two surviving ones; variants add an invalid live dispute, a self-removal or a threshold-final upload. Proofs land one second before the kill-period end, at it, and after it. The oracles are the stored commitments and killed markers, the slash records with their time order, the reduced fork and the participants of the successor state. The timeout cases run the full flow in both upload orders.

## Tests

- `test_aKilledCommitmentAndItsMarkerStayUntilTheSuccessorsFirstSnapshotPost`: REQ-ENFDIS-1-8CSA6B.T1.P11, REQ-DIS-4-6J6YYG.T1.P21, REQ-ENFSNAP-6-6DZKKE.T1.P1, UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P55
- `test_aProofAgainstTheKilledCommitmentIsAlreadySatisfied`: REQ-ENFFP-2-JXMYNB.T1.P10, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P3
- `test_aKilledDisputersSlashRefusesItsSecondUploadInTheReopenedWindow`: REQ-ENFDIS-1-8CSA6B.T1.P3, REQ-ENFDIS-2-VV9FPR.T1.P5
- `test_theReductionTakesExactlyTheSurvivingDisputesWithoutTheKilledData`: REQ-DIS-4-6J6YYG.T1.P17, REQ-DIS-4-6J6YYG.T1.P18, INV-ENFDIS-1-1K65DT.T1.P8, REQ-DIS-18-46V55N.T1.P9, UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P37
- `test_aThresholdFinalUploadKeepsEarlierCommitmentsUntilTheCleanup`: REQ-ENFDIS-1-8CSA6B.T1.P10, REQ-DIS-4-6J6YYG.T1.P20, UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P24
- `test_aThresholdFinalWindowsReducedResultIsTheFinalOutputDespiteSurvivingEarlierDisputes`: UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P38
- `test_everyDisputeProofIsInertAfterAThresholdFinalUpload`: REQ-DIS-3-C4KYSF.T1.P28, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P269
- `test_aStandaloneProofJustBeforeTheKillPeriodEndChangesTheReduction`: UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P39
- `test_aFinalizationJustBeforeTheKillPeriodEndIsRefused`: UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P40
- `test_aStandaloneProofAtTheKillPeriodEndLeavesTheReductionUnchanged`: UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P41
- `test_aStandaloneProofAfterTheFinalizationLeavesTheReducedResultUnchanged`: UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P42
- `test_aDisputeProofJustBeforeTheKillPeriodEndKillsAndItsSlashApplies`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P270
- `test_everyDisputeProofIsInertAtTheKillPeriodEnd`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P271
- `test_everyDisputeProofIsInertAfterTheSnapshotMoved`: REQ-FP-7-4DD0D7.T10.P4, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P272
- `test_aBlockFraudProofStillSlashesTheDisputerOfAnExpiredWindow`: UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P51
- `test_theSuccessorsPostDeletesTheDepartedRecordAndKeepsTheSeatedInTimeOrder`: REQ-FP-3-2AJAZ7.T1.P22, REQ-ENFSNAP-6-6DZKKE.T1.P2, REQ-ENFSNAP-6-6DZKKE.T1.P3, REQ-ENFSNAP-6-6DZKKE.T1.P4, UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P56
- `test_retainedLateSlashesRemoveTheirParticipantsInTheNextReduction`: REQ-FP-5-ZXW0J5.T1.P16, UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P43
- `test_aJoinersRecordIsKeptByThePostThatSeatsItAndALeaversIsDeleted`: REQ-FP-3-2AJAZ7.T1.P23, UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P57
- `test_closingTheChannelDeletesEverySlashRecord`: REQ-FP-3-2AJAZ7.T1.P24, UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P58
- `test_aRetainedRecordRemovesItsAddressAgainAfterItRejoins`: REQ-FP-5-ZXW0J5.T1.P17, UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P44
- `test_aTimeoutOnAPrunedBranchUploadedFirstRemovesNobody`: UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P45
- `test_aTimeoutOnAPrunedBranchUploadedLastRemovesNobody`: UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P46
- `test_aTimeoutAboveTheSharedFinalBlockUploadedFirstRemovesItsTarget`: UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P47
- `test_aTimeoutAboveTheSharedFinalBlockUploadedLastRemovesItsTarget`: UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P48
- `test_aDoubleSignSlashesItsSignerInsteadOfTheTimeoutUploadedFirst`: UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P49
- `test_aDoubleSignSlashesItsSignerInsteadOfTheTimeoutUploadedLast`: UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P50
