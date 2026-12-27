# DisputeInvalidFinalizedState.t.sol

Test file: [test/V1/StateChannelDiamondProxy/DisputeInvalidFinalizedState.t.sol](../../../../../../../test/V1/StateChannelDiamondProxy/DisputeInvalidFinalizedState.t.sol)
Exercises: [DisputeFraudProofFacet.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol.md), [StateProofFacet.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/StateProofFacet.sol.md)

## Overview

Applies the invalid-finalized-state counter to committed disputes with posted auditing data. Cases vary the state bytes, the snapshots, the position of the chain anchor, and an adopted or unadopted fork. The oracle is a killed dispute with a slashed disputer, a kept dispute with a slashed sender, or no effect once the kill period ended.

## Tests

- `test_finalizedState_wrongBytesKill`: REQ-ENFFP-2-JXMYNB.T1.P12, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P243
- `test_finalizedState_emptyBytesKill`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P244
- `test_finalizedState_theLatestStateInsteadOfTheFinalOneKills`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P245
- `test_finalizedState_wrongBytesOnAGenesisRunKill`: REQ-FP-11-DS17KY.T1.P3, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P246
- `test_finalizedState_wrongBytesWithTheAnchorInsideTheRunKill`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P247
- `test_finalizedState_forgedEntryOfTheAnchorsRunKills`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P248
- `test_finalizedState_forgedBlockBelowTheAnchorKills`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P249
- `test_finalizedState_forgedEntryOfAGenesisRunOnAnUnadoptedForkKills`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P250
- `test_finalizedState_wrongBytesOnAnUnadoptedForkKill`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P251
- `test_finalizedState_wrongBytesWithTheAnchorAtTheLastBlockKill`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P252
- `test_finalizedState_theStateOfAnEarlierMilestoneKills`: REQ-FP-11-DS17KY.T1.P2, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P253
- `test_finalizedState_theFinalBlocksBytesAreValid`: REQ-FP-11-DS17KY.T1.P7, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P254
- `test_finalizedState_theGenesisBytesOnAGenesisRunAreValid`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P255
- `test_finalizedState_theAnchorLandsInsideTheRunAfterTheDisputeWasBuilt`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P256
- `test_finalizedState_theAnchorLandsInsideAGenesisRunAfterTheDisputeWasBuilt`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P257
- `test_finalizedState_theAnchorsBytesAreValid`: REQ-FP-11-DS17KY.T1.P10, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P258
- `test_finalizedState_theLastMilestonesBytesAreValid`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P259
- `test_finalizedState_theGenesisBytesOnAnUnadoptedForkAreValid`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P260
- `test_finalizedState_dataOtherThanTheCommittedDataIsNoEvidence`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P261
- `test_finalizedState_omittedDataIsNoEvidence`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P262
- `test_finalizedState_aSnapshotTheFinalBlockDoesNotCommitToIsNoEvidence`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P263
- `test_finalizedState_aSnapshotCountOtherThanTheMilestonesIsNoEvidence`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P264
- `test_finalizedState_dataOfAnotherGenesisOnAnUnadoptedForkIsNoEvidence`: REQ-FP-11-DS17KY.T1.P13, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P265
- `test_finalizedState_anAnchorAboveTheRunIsNoEvidence`: REQ-FP-11-DS17KY.T1.P14, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P266
- `test_finalizedState_wrongBytesAreIgnoredOnceTheKillPeriodEnds`: REQ-ENFFP-2-JXMYNB.T1.P3, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P267
- `test_finalizedState_wrongBytesKillInTheLastSecondOfTheKillPeriod`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P268
