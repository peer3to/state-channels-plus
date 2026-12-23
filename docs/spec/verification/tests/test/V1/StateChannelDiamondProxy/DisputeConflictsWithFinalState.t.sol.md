# DisputeConflictsWithFinalState.t.sol

Test file: [test/V1/StateChannelDiamondProxy/DisputeConflictsWithFinalState.t.sol](../../../../../../../test/V1/StateChannelDiamondProxy/DisputeConflictsWithFinalState.t.sol)

## Overview

Commits a view that conflicts with a threshold-final block, and the view that holds that final block. Neither is killed. `reduce` selects the final block in both input orders.

## Tests

- `test_conflictWithFinalState_conflictingViewSurvivesAndLosesTheReductionToTheFinalState`: UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P35
