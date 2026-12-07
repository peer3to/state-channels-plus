# StateSnapshotFacetOpenChannelRegistry.t.sol

Test file: [test/V1/StateChannelDiamondProxy/StateSnapshotFacetOpenChannelRegistry.t.sol](../../../../../../../test/V1/StateChannelDiamondProxy/StateSnapshotFacetOpenChannelRegistry.t.sol)
Exercises: [StateChannelCommon.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/StateChannelCommon.sol.md), [StateSnapshotFacet.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/StateSnapshotFacet.sol.md)

## Overview

The Foundry harness opens real manager channels and submits threshold-signed zero-participant final snapshots through the real snapshot entry point. The cases cover first, middle, and last swap-and-pop removal, moved-index repair, repeated close, and clean ID reuse. One case lands a deposit above the open's inbound block, closes the channel and records the logs: the close deletes both inbound blocks and emits exactly one `ChannelStorageCleared`, naming the snapshot head. Nine cases cover the close-out. A close of a channel holding a deposit expects one consumer `withdraw` of the residual to the zero address, reads `totalWithdrawals` back and decodes the two `WithdrawalsUpdated` logs. A close whose committed outbound range exits 3 of a 5 deposit expects `withdraw` of 3 to Alice and of 2 to the zero address, `totalWithdrawals` of 5, and updates of 3 then 5; a close after an earlier advance paid that exit expects one `withdraw` of 2 to the zero address; a close whose range exits all 5 expects exactly one `withdraw` call, to Alice, and one update of 5. An advance that keeps both participants after a deposit expects no `withdraw` call. Two cases etch a consumer that refuses the zero-address exit (returns false, or reverts) and expect the close to revert with `ErrorResidualWithdrawalFailed(channel, 2)` or the consumer's reason, then read back an unchanged snapshot, an open channel, the stored inbound head and `totalWithdrawals` of 0. A replay of a funded close's proofs expects a revert, no `withdraw` call and `totalWithdrawals` still 5. An adoption of a reduced fork with no participants after a deposit expects one `withdraw` of the residual to the zero address, a closed channel and `totalWithdrawals` of the residual; it stages the expired, reduced dispute window of the current fork by etching the shared `ReducedForkSeeder` over the diamond for one call, then restores the proxy code.

## Tests

- `test_updateStateSnapshotSameFork_finalCloseRemovesFirstAndRepairsMovedIndex`: UNIT-TEST-OPEN-CHANNEL-REGISTRY-1-KFDPM7.P3, REQ-LIF-8-2HDG3A.T1.P4
- `test_updateStateSnapshotSameFork_finalCloseRemovesMiddle`: UNIT-TEST-OPEN-CHANNEL-REGISTRY-1-KFDPM7.P4, REQ-LIF-8-2HDG3A.T1.P5
- `test_updateStateSnapshotSameFork_finalCloseRemovesLast`: UNIT-TEST-OPEN-CHANNEL-REGISTRY-1-KFDPM7.P5, REQ-LIF-8-2HDG3A.T1.P6
- `test_updateStateSnapshotSameFork_repeatedFinalCloseDoesNotChangeRegistry`: UNIT-TEST-OPEN-CHANNEL-REGISTRY-1-KFDPM7.P6, REQ-LIF-8-2HDG3A.T1.P7, UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P17, REQ-ENFSNAP-4-ESP98F.T1.P3
- `test_open_afterFinalCloseAppendsChannelExactlyOnce`: UNIT-TEST-OPEN-CHANNEL-REGISTRY-1-KFDPM7.P7, REQ-LIF-8-2HDG3A.T1.P8
- `test_updateStateSnapshotSameFork_finalClosePrunesTheInboundHeadWithOneStorageClear`: UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P53
- `test_updateStateSnapshotSameFork_finalClosePaysTheResidualToAddressZero`: UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P55, REQ-ENFSNAP-5-WY8M4P.T1.P1
- `test_updateStateSnapshotSameFork_finalCloseThatExitsEveryDepositPaysNoResidual`: UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P56, REQ-ENFSNAP-5-WY8M4P.T1.P2
- `test_updateStateSnapshotSameFork_finalCloseWithAnExitPaysTheExitThenTheResidual`: UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P59, REQ-ENFSNAP-5-WY8M4P.T1.P5
- `test_updateStateSnapshotSameFork_finalCloseAfterAnEarlierExitPaysWhatIsLeft`: UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P60, REQ-ENFSNAP-5-WY8M4P.T1.P6
- `test_updateStateSnapshotSameFork_refusedResidualRevertsTheWholeClose`: UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P61, REQ-ENFSNAP-5-WY8M4P.T1.P7
- `test_updateStateSnapshotSameFork_revertingResidualRevertsTheWholeClose`: UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P62, REQ-ENFSNAP-5-WY8M4P.T1.P8
- `test_updateStateSnapshotSameFork_replayedFundedCloseDoesNotPayTheResidualAgain`: UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P63, REQ-ENFSNAP-5-WY8M4P.T1.P9
- `test_updateStateSnapshotFork_adoptingAZeroParticipantForkPaysTheResidualToAddressZero`: UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P58, REQ-ENFSNAP-5-WY8M4P.T1.P4
- `test_updateStateSnapshotSameFork_openChannelKeepsItsCustody`: UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P57, REQ-ENFSNAP-5-WY8M4P.T1.P3
- `test_lifecycleEvents_reconstructPagedOpenChannelRegistry`: UNIT-TEST-OPEN-CHANNEL-REGISTRY-1-KFDPM7.P8, REQ-LIF-8-2HDG3A.T1.P9, REQ-LOBBY-1-PZTPKD.T1.P4
