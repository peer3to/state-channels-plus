# UtilityFacet.t.sol

Test file: [test/V1/StateChannelDiamondProxy/UtilityFacet.t.sol](../../../../../../../test/V1/StateChannelDiamondProxy/UtilityFacet.t.sol)
Exercises: [UtilityFacet.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/UtilityFacet.sol.md)

## Overview

A Foundry suite over `UtilityFacet`, deployed standalone. The fuzz cases cover its pure array helpers. Each test states an algebraic property and
checks it against a local reference (`_contains` loop): `subtractAddressArrays` yields a subset of
the minuend with nothing from the subtrahend, is the identity for an empty subtrahend, and empties
on self-subtraction; `concatBytesArrays` preserves total length and element order;
`insertIntoAddressArrayNoDuplicates` guarantees presence, appends exactly one element only when
absent, and is idempotent; `areAddressArraysEqual` is reflexive and symmetric. Two direct cases cover the signer-set report
`retrieveSignerAddresses`: three signatures where the middle one is 64 bytes (the wrong length, so
recovery fails) must yield the two real signers in submission order with `address(0)` in the
middle slot rather than a revert, and an empty signature list must yield an empty set. The
facet's signature-threshold verification and genesis/ordering predicates are not
touched here (the Hardhat `SignatureVerification.test.ts` suite covers the threshold path). Block
decode is covered directly: a canonical block with a nonempty dynamic body and a nested message
round-trips byte-identically through `decodeBlock`, decodable noncanonical encodings (trailing
byte/word, dirty padding) revert with `ErrorNonCanonicalEncoding`, malformed bytes revert ordinarily,
and `tryDecodeBlock` reports canonical bytes true with exact fields and every other input false
with the default block. Five cases seed a snapshot and dispute windows in the facet's storage and read `getStateSnapshotAndForkDispute`: the
flag is true only when the channel's own snapshot fork has a window. The threshold and ordering predicates stay
unassigned.
The decode budget is covered too: a heavy canonical block sent with too
little gas to fund its budget reverts `ErrorBlockDecodeOutOfGas` and decodes in full with enough
gas; a block whose `messageBlocks` length runs past its bytes and a 37 KB block whose 1,000 head
offsets alias one message block both answer false within bounded gas; and six canonical shapes,
each at every power of two and the 1.5x midpoints up to its largest size, decode with 25% to spare
inside `_decodeGasBudget` (the highest measured use is 78% of the budget).

## Tests

- `test_getStateSnapshotAndForkDispute_undisputedFork`: UNIT-TEST-UTILITY-FACET-2-89EC3Q.P15
- `test_getStateSnapshotAndForkDispute_disputedSnapshotFork`: UNIT-TEST-UTILITY-FACET-2-89EC3Q.P16
- `test_getStateSnapshotAndForkDispute_onlyAnotherForkDisputed`: UNIT-TEST-UTILITY-FACET-2-89EC3Q.P17
- `test_getStateSnapshotAndForkDispute_sameForkOfAnotherChannelDisputed`: UNIT-TEST-UTILITY-FACET-2-89EC3Q.P18
- `test_getStateSnapshotAndForkDispute_unopenedChannel`: UNIT-TEST-UTILITY-FACET-2-89EC3Q.P19
- `testFuzz_subtractAddressArrays_excludesSubtracted`: none
- `testFuzz_subtractAddressArrays_emptyIsIdentity`: none
- `testFuzz_subtractAddressArrays_selfIsEmpty`: none
- `testFuzz_concatBytesArrays_lengthAndOrder`: none
- `testFuzz_insertIntoAddressArrayNoDuplicates_containsAndDedup`: none
- `testFuzz_insertIntoAddressArrayNoDuplicates_idempotent`: none
- `testFuzz_areAddressArraysEqual_reflexive`: none
- `testFuzz_areAddressArraysEqual_symmetric`: none
- `test_retrieveSignerAddresses_unrecoverableSignatureYieldsZeroInItsSlot`: UNIT-TEST-UTILITY-FACET-1-ER4P0V.P9
- `test_retrieveSignerAddresses_noSignaturesYieldsEmptySet`: UNIT-TEST-UTILITY-FACET-1-ER4P0V.P10
- `test_decodeBlock_canonicalRoundTrip`: UNIT-TEST-UTILITY-FACET-1-ER4P0V.P14
- `test_decodeBlock_rejectsNonCanonical`: UNIT-TEST-UTILITY-FACET-1-ER4P0V.P15
- `test_tryDecodeBlock_rejectsNonCanonical`: UNIT-TEST-UTILITY-FACET-1-ER4P0V.P4, UNIT-TEST-UTILITY-FACET-1-ER4P0V.P7, UNIT-TEST-UTILITY-FACET-1-ER4P0V.P16
- `test_tryDecodeBlock_outOfGasRevertsInsteadOfUndecodable`: UNIT-TEST-UTILITY-FACET-1-ER4P0V.P17
- `test_tryDecodeBlock_hugeLengthMalformedBlockIsUndecodable`: REQ-SP-7-70EMAT.T5.P13, UNIT-TEST-UTILITY-FACET-1-ER4P0V.P18
- `test_tryDecodeBlock_aliasOffsetBlockIsUndecodableWithinItsBudget`: REQ-SP-7-70EMAT.T5.P24, UNIT-TEST-UTILITY-FACET-1-ER4P0V.P19
- `test_decodeGasBudget_coversEveryCanonicalWorstCaseShape`: REQ-SP-7-70EMAT.T5.P15, UNIT-TEST-UTILITY-FACET-1-ER4P0V.P20
