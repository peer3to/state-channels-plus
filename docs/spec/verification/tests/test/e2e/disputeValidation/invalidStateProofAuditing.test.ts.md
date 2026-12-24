# invalidStateProofAuditing.test.ts

Test file: [test/e2e/disputeValidation/invalidStateProofAuditing.test.ts](../../../../../../../test/e2e/disputeValidation/invalidStateProofAuditing.test.ts)

## Overview

Two cases use posted auditing data. In the first, peer 0 posts a valid dispute. A byzantine peer copies its auditing data, replaces the final application state with random bytes, so the data no longer matches the committed hash, and submits it as a `DisputeInvalidStateProof`. The proof author is slashed, the valid dispute stays committed, and the reduction settles without the slashed participant. In the second, a committed dispute posts final-state bytes that are not the state of its final block. An auditing participant kills it with `DisputeInvalidFinalizedState` and its submitter is slashed.

## Tests

- `[calldata posted] auditingData.latestFinalizedStateStateMachineState = random → proof author slashed; valid dispute resolves`: UNIT-TEST-DISPUTE-FRAUD-PROOF-FACET-1-QK8HQ7.P4, REQ-FP-1-9PD823.T1.P12
- `[calldata posted] a committed dispute posts finalized state bytes that are not its final block's state → an auditing participant kills it with DisputeInvalidFinalizedState and its submitter is slashed`: UNIT-TEST-DISPUTE-FRAUD-PROOF-SERVICE-1-ZVPVC0.P22
