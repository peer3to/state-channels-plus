# StateChannelManagerProxyMulticall.t.sol

Test file: [test/V1/StateChannelDiamondProxy/StateChannelManagerProxyMulticall.t.sol](../../../../../../../test/V1/StateChannelDiamondProxy/StateChannelManagerProxyMulticall.t.sol)
Exercises: [StateChannelManagerProxy.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/StateChannelManagerProxy.sol.md)

## Overview

The suite calls `multicall` and `multicallIndependent` on a deployed diamond with `open` calls as legs. A second
open of one channel reverts with `RaceConditionChannelAlreadyOpen` and is the failing leg.

`multicall` is atomic: a failing first, last or sole call reverts the whole call with its exact revert data and
opens no channel. When every call succeeds, each result is returned in order, and an empty list returns no results.

`multicallIndependent` keeps every other call. The cases read the opened channels and check the recorded
`MulticallCallFailed` logs for the index and the exact revert data. A failed leg that opened a channel before its
revert leaves nothing behind. A sole failed call does not revert the transaction, and an empty list emits nothing. A
gas sweep below the cost of the calls reverts every call and emits no failure report. A second sweep over a channel
open followed by a call that decodes a heavy block meets `ErrorBlockDecodeOutOfGas`: the whole bundle reverts, the
channel stays closed, and no failure is reported. With enough gas the channel is open.

One case reads the channel status and `getBlockTimestamp` in one `multicall` before and after the open.

## Tests

- `test_multicall_lastCallReverts_revertsWholeWithItsRevertData`: UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P3
- `test_multicall_earlierCallReverts_revertsWhole`: UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P36
- `test_multicall_allCallsSucceed_returnsEachResult`: UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P37
- `test_multicall_emptyList_returnsNoResults`: UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P38
- `test_multicall_soleCallReverts_revertsWithItsRevertData`: UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P39
- `test_multicallIndependent_middleCallFails_keepsEarlierAndLaterCalls`: REQ-CONTRACT-ARCH-5-QT17P1.T1.P5, UNIT-TEST-MANAGER-PROXY-4-4H4FFY.P7
- `test_multicallIndependent_failedCallUndoesItsOwnEffects`: REQ-CONTRACT-ARCH-5-QT17P1.T1.P7, UNIT-TEST-MANAGER-PROXY-4-4H4FFY.P8
- `test_multicallIndependent_severalFailures_reportsEachWithItsIndexAndRevertData`: UNIT-TEST-MANAGER-PROXY-4-4H4FFY.P9
- `test_multicallIndependent_soleCallFails_transactionSucceedsWithItsReport`: REQ-CONTRACT-ARCH-5-QT17P1.T1.P8, UNIT-TEST-MANAGER-PROXY-4-4H4FFY.P10
- `test_multicallIndependent_emptyList_succeedsAndEmitsNothing`: REQ-CONTRACT-ARCH-5-QT17P1.T1.P9, UNIT-TEST-MANAGER-PROXY-4-4H4FFY.P11
- `test_multicallIndependent_lackOfGas_revertsEveryCall`: REQ-CONTRACT-ARCH-5-QT17P1.T1.P6, UNIT-TEST-MANAGER-PROXY-4-4H4FFY.P12
- `test_multicallIndependent_underfundedBlockDecode_revertsTheBundle`: UNIT-TEST-MANAGER-PROXY-4-4H4FFY.P13
- `test_multicall_blockTimestampDatesTheChannelStatus`: UNIT-TEST-UTILITY-FACET-2-89EC3Q.P13
