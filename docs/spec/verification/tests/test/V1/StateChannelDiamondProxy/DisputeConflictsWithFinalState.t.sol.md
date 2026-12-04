# DisputeConflictsWithFinalState.t.sol

Test file: [test/V1/StateChannelDiamondProxy/DisputeConflictsWithFinalState.t.sol](../../../../../../../test/V1/StateChannelDiamondProxy/DisputeConflictsWithFinalState.t.sol)

## Overview

Applies final-state conflict counters to disputes and controls. Checks exact final-height conflict, same-fork proof validity, protected historical blocks and resulting slashes. The proof names the conflicting block by its milestone and block index and names an agreed block of the dispute's last milestone with its snapshot for the inbound check; an omitted-data run whose first block is a hop below the final point is compared with that hop and its snapshot as the agreed block.

## Tests

- `test_conflictWithFinalState_blockAtTheFinalHeightCommittingAnotherSnapshotKillsTheDispute`: REQ-FP-7-4DD0D7.T2.P2, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P38
- `test_conflictWithFinalState_sameSnapshotAtTheFinalHeightDoesNotKill`: REQ-FP-7-4DD0D7.T2.P3, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P39
- `test_conflictWithFinalState_blockAboveTheFinalHeightDoesNotKill`: REQ-FP-7-4DD0D7.T2.P4, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P40
- `test_conflictWithFinalState_finalProofOnAnotherForkDoesNotKill`: REQ-FP-7-4DD0D7.T4.P1, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P168
- `test_conflictWithFinalState_invalidFinalProofDoesNotKill`: REQ-FP-7-4DD0D7.T2.P5, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P41
- `test_conflictWithFinalState_forkGenesisAsTheFinalPointDoesNotKill`: REQ-FP-7-4DD0D7.T2.P6, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P42
- `test_conflictWithFinalState_blockOfHistoryBelowTheAnchorDoesNotKill`: REQ-FP-7-4DD0D7.T2.P7, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P43
- `test_conflictWithFinalState_realFinalStateOnAnotherForkDoesNotKill`: REQ-FP-7-4DD0D7.T2.P8, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P44
- `test_conflictWithFinalState_conflictingBlockNamingAnotherForkDoesNotKill`: REQ-FP-7-4DD0D7.T4.P2, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P169
- `test_conflictWithFinalState_blockBeforeTheAnchorBlockInTheRunIsNoConflict`: REQ-FP-7-4DD0D7.T2.P9, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P45
- `test_conflictWithFinalState_anchorRunAsTheFinalProofProvesTheAnchor`: REQ-FP-7-4DD0D7.T2.P10, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P46, REQ-FP-7-4DD0D7.T11.P37
- `test_conflictWithFinalState_anchorAsTheFinalPointDoesNotSlashAPendingJoinerThatSignedTheRun`: REQ-FP-7-4DD0D7.T11.P31
- `test_conflictWithFinalState_conflictingFirstBlockOfASecondHopMilestoneKills`: REQ-FP-7-4DD0D7.T2.P11, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P47, REQ-FP-7-4DD0D7.T11.P1
- `test_conflictWithFinalState_signersOfOnlyTheBlockAfterTheConflictingHopAreSlashed`: REQ-FP-7-4DD0D7.T11.P32
- `test_conflictWithFinalState_omittedDataRunFromAHopBelowTheFinalPointWithAForgedBlockAtItsHeightKills`: REQ-FP-7-4DD0D7.T9.P27, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P117
- `test_conflictWithFinalState_tailBlockAfterABrokenLinkDoesNotCount`: REQ-FP-7-4DD0D7.T11.P34
- `test_CN3_finalProofWhoseHopSnapshotNamesAnotherHeightDoesNotKill`: REQ-SP-7-70EMAT.T2.P15, UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P106
- `test_conflictWithFinalState_staleFinalProofBelowAnAdvancedAnchorProvesTheAnchor`: REQ-FP-7-4DD0D7.T2.P12, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P48, REQ-FP-7-4DD0D7.T11.P17
- `test_case1_honestJoinersDisputeKilledByASideFinalPointSlashesOnlyTheDoubleSigners`: REQ-FP-7-4DD0D7.T11.P2
- `test_case2_victimsSideChainDisputeKilledAtATailBlockSlashesItsSignersButNotTheVictim`: REQ-FP-7-4DD0D7.T11.P3
- `test_CN5_replacementUploadedInTheKillsMulticallIsCommittedInTheEmptiedWindow`: REQ-FP-7-4DD0D7.T11.P19
- `test_CN5_replacementUploadedInASecondTransactionIsCommittedInTheEmptiedWindow`: REQ-FP-7-4DD0D7.T11.P20
- `test_slashSet_disputeHopBelowItsThresholdSlashesItsSignersInFinalsSet`: REQ-FP-7-4DD0D7.T11.P30
- `test_slashSet_hopSignedOnlyByNewMembersGivesAnEmptySetAndDoesNotKill`: REQ-FP-7-4DD0D7.T11.P5
- `test_slashSet_killThatSlashesAfterARefusedEmptySetKillLands`: REQ-FP-7-4DD0D7.T11.P39
- `test_slashSet_conflictingHopOfAnEarlierMilestoneSlashesItsSignersInFinalsSet`: REQ-FP-7-4DD0D7.T11.P38
- `test_slashSet_firstAcceptedCounterSlashesItsSetAndALargerSecondIsANoOp`: REQ-FP-7-4DD0D7.T11.P6
