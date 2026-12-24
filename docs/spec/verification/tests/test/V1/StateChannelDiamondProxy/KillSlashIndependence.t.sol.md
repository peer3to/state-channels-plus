# KillSlashIndependence.t.sol

Test file: [test/V1/StateChannelDiamondProxy/KillSlashIndependence.t.sol](../../../../../../../test/V1/StateChannelDiamondProxy/KillSlashIndependence.t.sol)
Exercises: [DisputeFraudProofFacet.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol.md)

## Overview

Kills a committed dispute with a broken link in different slash states. A direct kill slashes nobody. A proof still runs on a live dispute whose named disputer is already slashed, and on a killed dispute whose named slash is missing. From the end of the kill period a proof on a killed dispute slashes neither side. The oracle is the surviving count, the kept commitment and the slash set.

## Tests

- `test_killingADisputeDoesNotSlashItsDisputer`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P282
- `test_aValidProofKillsALiveDisputeWhoseHintedDisputerIsAlreadySlashed`: REQ-FP-7-4DD0D7.T10.P1, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P283
- `test_aLaterProofOnAKilledDisputeInsideTheKillPeriodRecordsItsMissingSlash`: REQ-DIS-3-C4KYSF.T1.P25, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P284
- `test_aLaterProofOnAKilledDisputeThatDoesNotHoldSlashesOnlyItsSender`: REQ-FP-7-4DD0D7.T10.P2, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P285
- `test_fromTheKillPeriodEndAValidProofOnAKilledDisputeSlashesNobody`: REQ-DIS-3-C4KYSF.T1.P30
- `test_fromTheKillPeriodEndAFailingProofOnAKilledDisputeSlashesNobody`: REQ-DIS-3-C4KYSF.T1.P31
