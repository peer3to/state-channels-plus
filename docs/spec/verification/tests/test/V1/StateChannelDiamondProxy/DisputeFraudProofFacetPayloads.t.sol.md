# DisputeFraudProofFacetPayloads.t.sol

Test file: [test/V1/StateChannelDiamondProxy/DisputeFraudProofFacetPayloads.t.sol](../../../../../../../test/V1/StateChannelDiamondProxy/DisputeFraudProofFacetPayloads.t.sol)
Exercises: [DisputeFraudProofFacet.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol.md), [DisputeManagerFacet.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/DisputeManagerFacet.sol.md)

## Overview

Two upload cases drive the deployed diamond (`DiamondHarness`). The first uploads a dispute so the evidence window
opens at a known time, then uploads a second dispute strictly past the evidence period: the revert must name the
period end computed from the first upload and the later current timestamp as two different values. The second
appends a trailing word to otherwise valid dispute bytes, expects the canonicality error, and asserts that no
dispute window was created.

Two cases judge a timeout dispute with an empty state proof. One calls the `TimeoutTooEarly` handler through
`TimeoutTooEarlyPayloadHarness`, a test-only contract that inherits the production facet; one calls the routed
`validateTimeoutCalldataPostedProof` with a posted block. Both give no verdict and do not revert.

## Tests

- `test_uploadDispute_evidencePeriodExpired_revertsCarryingPeriodEndAndCurrentTimestamp`: UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P16
- `test_uploadDispute_nonCanonicalEncodedDispute_revertsThroughDiamond`: UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P23
- `test_handleTimeoutTooEarly_emptyStateProof_isInvalid`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P241
- `test_validateTimeoutCalldataPostedProof_emptyStateProof_returnsFalse`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P242
