# DisputeFinalPointRegression.t.sol

Test file: [test/V1/StateChannelDiamondProxy/DisputeFinalPointRegression.t.sol](../../../../../../../test/V1/StateChannelDiamondProxy/DisputeFinalPointRegression.t.sol)

## Overview

Stages a channel whose anchor precedes a later joiner's JOIN, then commits two disputes in one window: the joiner's honest history, which consumes the JOIN and reaches a threshold-final block at height 100, and a longer side history from the anchor whose inbound height stays below the JOIN. Both proofs verify. The reduction selects the joiner's final block in both input orders, and the successor state keeps the joiner and its final balances.

## Tests

- `test_K1_sideChainBypassingALaterJoinerLosesTheReductionToTheJoinersFinalHistory`: UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P36
