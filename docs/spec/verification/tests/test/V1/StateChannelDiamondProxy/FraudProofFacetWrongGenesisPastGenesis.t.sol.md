# FraudProofFacetWrongGenesisPastGenesis.t.sol

Test file: [test/V1/StateChannelDiamondProxy/FraudProofFacetWrongGenesisPastGenesis.t.sol](../../../../../../../test/V1/StateChannelDiamondProxy/FraudProofFacetWrongGenesisPastGenesis.t.sol)
Exercises: [FraudProofFacet.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/FraudProofFacet.sol.md), [StateSnapshotFacet.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/StateSnapshotFacet.sol.md)

## Overview

A Foundry suite on the deployed, routed diamond (`DiamondHarness.deployDiamond()`). `setUp` opens a
two-participant channel and keeps its genesis snapshot. Each case submits a WrongGenesis proof for
a block one that the author signed on the genesis fork, and checks the slash set through
`isParticipantSlashedOnChain` for the author, the eligible participant and an outsider.

While the on-chain snapshot is the genesis, a block one that does not link to block zero slashes its author. A
linked one goes on to the origin window, which an opened channel's genesis has none of, and reverts
`RaceConditionDisputeWindowNotOpen`. After a same-fork adoption through
`updateStateSnapshotSameFork` moves the snapshot past the genesis, the chain does not hold the genesis:
an unlinked block one from an eligible submitter and a linked one from an outsider both revert
`RaceConditionBlockHeightTooOld` with the exact payload, and nobody is slashed. One fuzz case
spans any previous-block hash with either submitter past genesis: always refused, nobody slashed.
A snapshot at height 0 is refused by `updateStateSnapshotSameFork`, so the chain keeps the genesis
and the honest linked block one slashes nobody. A block one of a second
channel, applied in this channel's context, is an invalid proof here: its author is not slashed in
this channel and the eligible prover is.

## Tests

- `test_applyFraudProofs_unlinkedBlockOneAtGenesis_slashesAuthor`: UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P33
- `test_applyFraudProofs_linkedBlockOneAtGenesis_revertsAndSlashesNobody`: UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P34
- `test_applyFraudProofs_unlinkedBlockOnePastGenesis_revertsAndSlashesNobody`: INV-ENFFP-1-BGVZN4.T1.P21, UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P35
- `test_applyFraudProofs_linkedBlockOnePastGenesisFromOutsider_revertsAndSlashesNobody`: INV-ENFFP-1-BGVZN4.T1.P23, UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P36
- `testFuzz_applyFraudProofs_blockOnePastGenesisNeverSlashes`: UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P37
- `test_updateStateSnapshotSameFork_snapshotAtHeightZero_refusedAndHonestBlockOneKept`: UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P40, UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P48
- `test_applyFraudProofs_blockOneOfAnotherChannel_neverSlashesItsAuthorInThisChannel`: UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P39
