# BlockInboundHeightValidity.t.sol

Test file: [test/V1/StateChannelDiamondProxy/BlockInboundHeightValidity.t.sol](../../../../../../../test/V1/StateChannelDiamondProxy/BlockInboundHeightValidity.t.sol)
Exercises: [StateChannelCommon.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/StateChannelCommon.sol.md), [DisputeFraudProofFacet.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol.md), [FraudProofFacet.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/FraudProofFacet.sol.md)

## Overview

Two Foundry contracts check the inbound height that a block claims. The hop cases start from a chain anchor at height 5 with no inbound message consumed. They walk a hop whose blocks or snapshot claim an inbound height the chain does not hold, then kill a dispute that such a hop would rank above an honest view. The replay cases build real math-state blocks: a block at the inbound height of its snapshot is no fraud, a block with another inbound height slashes its author, and a dispute that carries it is killed.

## Tests

- `test_aHopBlockClaimingAHigherInboundHeightFailsTheWalk`: REQ-SP-7-70EMAT.T2.P20, UNIT-TEST-STATE-CHANNEL-COMMON-1-WJ73FK.P82
- `test_aHopSnapshotClaimingAnInboundHeightTheChainDoesNotHoldFailsTheWalk`: UNIT-TEST-STATE-CHANNEL-COMMON-1-WJ73FK.P83
- `test_aDisputeWithAnInflatedHopInboundHeightIsKilledBeforeItCanOutrankAnHonestView`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P218
- `test_aBlockAtItsSnapshotsInboundHeightIsNoInvalidTransition`: INV-HIST-5-B4A6E3.T1.P1, UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P41
- `test_aBlockClaimingAnotherInboundHeightThanItsSnapshotSlashesItsAuthor`: INV-HIST-5-B4A6E3.T1.P2, UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P42
- `test_aDisputeCarryingABlockWithAnotherInboundHeightIsKilled`: INV-HIST-5-B4A6E3.T1.P3, UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P219
