# StateChannelManagerProxyConsumerHooks.t.sol

Test file: [test/V1/StateChannelDiamondProxy/StateChannelManagerProxyConsumerHooks.t.sol](../../../../../../../test/V1/StateChannelDiamondProxy/StateChannelManagerProxyConsumerHooks.t.sol)
Exercises: [StateChannelManagerProxy.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/StateChannelManagerProxy.sol.md)

## Overview

Twelve Foundry tests deploy the full manager and etch a token-custody consumer facet over the
configured one: its `deposit` pulls the joiner's ERC-20 tokens into the diamond and its `withdraw`
pays the exiting participant, so every oracle is a real token balance. Setup mints each wallet
1,000 tokens, gives the diamond a standing approval from each, and opens a two-party channel with
deposits of 100 and 50. The manager's own paths are checked first: the open pulled both deposits, a
co-signed `joinChannel` pulls the joiner's 70, a threshold-signed `updateStateSnapshotSameFork`
whose outbound block exits Alice pays her 100 and leaves Bob's 50 in custody with the channel open,
and a final close exiting both pays each and empties custody. An outsider then calls `withdraw`
(paying itself the whole pool) and `deposit` (pulling the approving joiner's full wallet) on the
diamond; each reverts with the `onlySelf` reason and no balance moves.
The same `withdraw` as a `multicall` leg reverts the batch, and as a leg of
`multicallIndependent` it is reported in `MulticallCallFailed` with the `onlySelf` revert data while
custody stays whole. A consumer-defined view (`custodyToken`) still resolves through
the fallback for an outsider, and a consumer-defined `withdrawThroughSelf`, called by the outsider,
has the diamond call its own `withdraw` hook: that self-call passes and pays Alice her 100. The exit
and close settle into a Math state that holds only the remaining balances, and each asserts as its
premise that deposits equal withdrawals plus that state.

Two opens of a second channel fail in the deposit hook: Bob moved his tokens away after signing, and the
full revert payload names him with the token's `ERC20InsufficientBalance`; a token that uses all the hook's
gas leaves the reason that names nobody. A third open, as a leg of `multicallIndependent`, runs a hook whose
module uses all its gas behind the manager's delegatecall helper: the batch reverts with the out-of-gas reason
instead of reporting a failed leg that names a participant.

## Tests

- `test_open_depositHookPullsEveryOpeningDeposit`: UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P41
- `test_open_tokenRevert_namesTheUnfundedParticipantAndCarriesTheReason`: UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P50
- `test_open_outOfGasDeposit_namesNoParticipant`: UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P51
- `test_multicallIndependent_outOfGasDepositModule_failsTheBatchAndNamesNoParticipant`: UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P52
- `test_joinChannel_depositHookPullsTheJoinDeposit`: UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P42
- `test_updateStateSnapshotSameFork_exitPaysTheExitingParticipant`: UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P43
- `test_updateStateSnapshotSameFork_finalClosePaysEveryParticipant`: UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P44
- `test_fallback_outsiderCallToEveryCustodyHookRevertsAndMovesNoFunds`: REQ-ENFSM-2-G4HBKG.T1.P1, REQ-ENFADM-3-6A3BEB.T1.P4, UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P45
- `test_multicall_withdrawLegFromAnOutsiderRevertsAndMovesNoFunds`: REQ-ENFSM-2-G4HBKG.T1.P5, UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P46
- `test_multicallIndependent_withdrawLegFromAnOutsiderFailsAndMovesNoFunds`: UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P47
- `test_fallback_selfCallReachesTheWithdrawHook`: UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P48
- `test_fallback_consumerDefinedSelectorStillRoutesToTheConsumer`: REQ-ENFSM-2-G4HBKG.T1.P6, UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P10
