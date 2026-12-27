# UnchangedStateBlock.t.sol

Test file: [test/V1/StateChannelDiamondProxy/UnchangedStateBlock.t.sol](../../../../../../../test/V1/StateChannelDiamondProxy/UnchangedStateBlock.t.sol)
Exercises: [FraudProofFacet.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/FraudProofFacet.sol.md)

## Overview

A Foundry suite for the rule that a block must change the serialized state, on a deployed diamond with an open Math
channel of four. C applies the invalid-transition proof of A's block one, and every block commits exactly the snapshot
its replay rebuilds. A block that calls the view `getSum()` slashes A. A block with `add(0)`, which only moves the turn,
and a block that calls `getSum()` and consumes a top-up are valid: the proof is refused and slashes C.

## Tests

- `test_theAuthorOfABlockThatChangesNothingIsSlashed`: REQ-SM-13-GMM7D1.T1.P2
- `test_aBlockThatOnlyMovesTheTurnIsValid`: REQ-SM-13-GMM7D1.T1.P3
- `test_aBlockWhoseOnlyChangeIsAConsumedInboundMessageIsValid`: REQ-SM-13-GMM7D1.T1.P4
