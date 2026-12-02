# ReExecuteTransaction.test.ts

Test file: [test/utils/ReExecuteTransaction.test.ts](../../../../../../test/utils/ReExecuteTransaction.test.ts)
Exercises: [evmErrorHandler.ts](../../../../implementation/source/src/utils/evmErrorHandler.ts.md)

## Overview

Each case sends a founder's real transaction on the test chain and re-executes it with
`reExecuteTransaction`. A block posted by another author than the sender, with gas for little more
than its calldata, is mined and runs out of gas, so its `wait()` error decodes no reason;
re-executed without a limit, the call's error decodes as `ErrorBlockCalldataMsgSenderNotBlockAuthor`,
and re-executed with the capped limit it was sent with, the call runs out of gas again and decodes
nothing. A value transfer to the sender itself is mined; its re-execution passes, returns undefined,
and leaves the sender's pending nonce unchanged.

## Tests

- `a mined transaction that failed with no revert data -> its re-execution without a limit names the chain's refusal as a custom error`: UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P45
- `a mined transaction re-executed with the capped limit it was sent with -> the call runs out of gas the same way: no reason decodes`: UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P46
- `a mined transaction whose call still passes -> undefined, and nothing is sent again: the sender's nonce stays`: UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P47
