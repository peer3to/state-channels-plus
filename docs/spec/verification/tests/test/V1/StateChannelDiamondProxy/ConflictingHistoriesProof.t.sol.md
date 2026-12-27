# ConflictingHistoriesProof.t.sol

Test file: [test/V1/StateChannelDiamondProxy/ConflictingHistoriesProof.t.sol](../../../../../../../test/V1/StateChannelDiamondProxy/ConflictingHistoriesProof.t.sol)
Exercises: [FraudProofFacet.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/FraudProofFacet.sol.md)

## Overview

Applies the conflicting-histories proof through `applyFraudProofs` on a channel without any dispute. The staged histories give two signers of both sides, one participant that signed one side, and one that signed only the block before the divergence. The oracle is the on-chain slash set: exactly the two signers of both sides after a valid proof, and only the sender after a wrong slash set, an empty slash set, runs that start at the common block, or another channel. The first case reads the supporters directly and counts a signature on a later linked block.

## Tests

- `test_theProofsSignersAreTheSupportersOfBothHistoriesIncludingLinkedLaterSigners`: UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P43
- `test_aValidProofWithoutAnyDisputeSlashesExactlyTheSignersOfBothHistories`: REQ-FP-10-Z3V0SY.T1.P2, REQ-FP-10-Z3V0SY.T1.P3, REQ-ENFFP-2-JXMYNB.T1.P11, UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P44
- `test_historiesExtendedToTheCommonBlockAreInvalidAndSlashOnlyTheSender`: REQ-FP-10-Z3V0SY.T1.P4, UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P45
- `test_aSlashesListMissingASignerSlashesTheSender`: REQ-FP-10-Z3V0SY.T1.P5, UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P46
- `test_aSlashesListNamingAnExtraAddressSlashesTheSender`: REQ-FP-10-Z3V0SY.T1.P6, UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P47
- `test_anEmptySlashesListSlashesTheSender`: REQ-FP-10-Z3V0SY.T1.P7, UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P48
- `test_aProofOfAnotherChannelSlashesTheSender`: REQ-FP-10-Z3V0SY.T1.P8, UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P49
- `test_aProofWhoseNamedAddressesAreAllSlashedIsSkipped`: REQ-FP-10-Z3V0SY.T1.P9, UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P50
