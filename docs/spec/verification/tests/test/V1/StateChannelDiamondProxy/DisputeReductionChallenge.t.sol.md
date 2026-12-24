# DisputeReductionChallenge.t.sol

Test file: [test/V1/StateChannelDiamondProxy/DisputeReductionChallenge.t.sol](../../../../../../../test/V1/StateChannelDiamondProxy/DisputeReductionChallenge.t.sol)
Exercises: [DisputeVerificationFacet.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/DisputeVerificationFacet.sol.md)

## Overview

Runs one dispute window on the deployed diamond: a killed dispute and two surviving ones. A test facet commits a reduced result with a running challenge period, because no commit path of the contracts leaves one. Another participant challenges the result in the last second of that period. The oracles are the stored result with its time and reducer, the slash set, the surviving disputes and the adopted fork.

## Tests

- `test_aChallengeOfAWrongReductionSlashesTheReducerAndReplacesTheResult`: INV-ENFDIS-1-1K65DT.T1.P9
- `test_theResultOfASuccessfulChallengeIsFinalAtOnce`: INV-ENFDIS-1-1K65DT.T1.P10
- `test_aChallengeOfACorrectReductionSlashesTheChallengerAndKeepsTheResult`: INV-ENFDIS-1-1K65DT.T1.P11
