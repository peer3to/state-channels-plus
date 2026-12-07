# StateChannelManagerProxyConsumerHooks.t.sol

Test file: [test/V1/StateChannelDiamondProxy/StateChannelManagerProxyConsumerHooks.t.sol](../../../../../../../test/V1/StateChannelDiamondProxy/StateChannelManagerProxyConsumerHooks.t.sol)
Exercises: [StateChannelManagerProxy.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/StateChannelManagerProxy.sol.md)

## Overview

Nine Foundry tests deploy the full manager and etch a token-custody consumer facet over the
configured one: its `deposit` pulls the joiner's ERC-20 tokens into the diamond and its `withdraw`
pays the exiting participant, so every oracle is a real token balance. Setup mints each wallet
1,000 tokens, gives the diamond a standing approval from each, and opens a two-party channel with
deposits of 100 and 50. The manager's own paths are checked first: the open pulled both deposits, a
co-signed `joinChannel` pulls the joiner's 70, a threshold-signed `updateStateSnapshotSameFork`
whose outbound block exits Alice pays her 100 and leaves Bob's 50 in custody with the channel open,
and a final close exiting both pays each and empties custody. An outsider then calls `withdraw`
(paying itself the whole pool), `deposit` (pulling the approving joiner's full wallet) and
`openChannelGenesis` on the diamond; each reverts with the `onlySelf` reason and no balance moves.
The same `withdraw` as a `multicall` leg reverts the batch, and as the final leg of
`multicallBestEffortLast` it is reported in `MulticallLastCallFailed` with the `onlySelf` revert
data while custody stays whole. A consumer-defined view (`custodyToken`) still resolves through
the fallback for an outsider, and a consumer-defined `withdrawThroughSelf`, called by the outsider,
has the diamond call its own `withdraw` hook: that self-call passes and pays Alice her 100. The exit
and close settle into a Math state that holds only the remaining balances, and each asserts as its
premise that deposits equal withdrawals plus that state.

## Tests

- `test_open_depositHookPullsEveryOpeningDeposit`: UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P36
- `test_joinChannel_depositHookPullsTheJoinDeposit`: UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P37
- `test_updateStateSnapshotSameFork_exitPaysTheExitingParticipant`: UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P38
- `test_updateStateSnapshotSameFork_finalClosePaysEveryParticipant`: UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P39
- `test_fallback_outsiderCallToEveryConsumerHookRevertsAndMovesNoFunds`: REQ-ENFSM-2-G4HBKG.T1.P1, REQ-ENFADM-3-6A3BEB.T1.P4, UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P40
- `test_multicall_withdrawLegFromAnOutsiderRevertsAndMovesNoFunds`: REQ-ENFSM-2-G4HBKG.T1.P5, UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P41
- `test_multicallBestEffortLast_withdrawLegFromAnOutsiderFailsAndMovesNoFunds`: UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P42
- `test_fallback_selfCallReachesTheWithdrawHook`: UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P43
- `test_fallback_consumerDefinedSelectorStillRoutesToTheConsumer`: REQ-ENFSM-2-G4HBKG.T1.P6, UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P10
