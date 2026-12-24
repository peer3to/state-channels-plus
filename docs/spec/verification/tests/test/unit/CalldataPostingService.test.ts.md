# CalldataPostingService.test.ts

Test file: [test/unit/CalldataPostingService.test.ts](../../../../../../test/unit/CalldataPostingService.test.ts)
Exercises: [CalldataPostingService](../../../../implementation/source/src/stateManager/chainFallback/CalldataPostingService.ts.md)

## Overview

Real sessions exercise no-op decisions, successful publication, and a real reverted receipt after a test control changes the submitted deadline. Three cases run delayed posting tasks after their blocks became final, were pruned, or had their fork left, and expect no post and no failure. The receipt case drains the complete operations and asserts no detached failure and no stored calldata timestamp.

## Tests

- `every participant signed the block → nothing posted on-chain`: UNIT-TEST-CALLDATA-POSTING-SERVICE-1-P42419.P1
- `hash of a block this peer does not store → no-op`: UNIT-TEST-CALLDATA-POSTING-SERVICE-1-P42419.P2
- `an expired calldata receipt is handled before detached collection`: UNIT-TEST-CALLDATA-POSTING-SERVICE-1-P42419.P4
- `the delayed tasks of blocks that became final and were pruned, also below an adopted anchor → every task ends with no error and posts nothing`: UNIT-TEST-CALLDATA-POSTING-SERVICE-1-P42419.P7
- `the delayed task of a block made final by the next block's signatures alone → no error, nothing posted`: UNIT-TEST-CALLDATA-POSTING-SERVICE-1-P42419.P8
- `the delayed task of an unfinalized block whose fork was left, and again once the fork was deleted → no missing-predecessor error, nothing posted`: UNIT-TEST-CALLDATA-POSTING-SERVICE-1-P42419.P9
- `a block nobody else signed → author posts its calldata on-chain`: UNIT-TEST-CALLDATA-POSTING-SERVICE-1-P42419.P3
