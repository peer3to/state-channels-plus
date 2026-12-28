# StateSnapshotFacetOpenChannelRegistry.t.sol

Test file: [test/V1/StateChannelDiamondProxy/StateSnapshotFacetOpenChannelRegistry.t.sol](../../../../../../../test/V1/StateChannelDiamondProxy/StateSnapshotFacetOpenChannelRegistry.t.sol)
Exercises: [StateChannelCommon.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/StateChannelCommon.sol.md), [StateSnapshotFacet.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/StateSnapshotFacet.sol.md)

## Overview

The Foundry harness opens real manager channels and submits threshold-signed zero-participant final snapshots through the real snapshot entry point. The cases cover first, middle, and last removal by moving the last entry into the freed position, moved-index repair, repeated close, and clean ID reuse. One case reads `isUncommittedInboundMessageBlock` for an absent block before and after the close: true while the channel is open, false once it is closed. Storage reads at the list's slots (positions under slot 18, the count at slot 19) show a close leaving the freed tail slot holding its old ID while pages stop at the count, and a state diff shows the next open overwriting that written slot with its own ID. Closing the only channel empties the list and the next open takes position 0. A channel's position shares a slot with its inbound height: deposits before and after a move keep both values, and the moved position is the one a later close reads. A consumer facet that opens the same channel again from its deposit hook makes the outer open revert with `RaceConditionChannelAlreadyOpen`: no list entry, open channel, inbound block or deposit stays, and the same terms then open the channel without the re-entry, each deposit counted once. Ten cases cover the close-out. A close of a channel holding a deposit expects one consumer `withdraw` of the residual to the zero address and decodes the two `WithdrawalsUpdated` logs. A close whose committed outbound range exits 3 of a 5 deposit expects `withdraw` of 3 to Alice and of 2 to the zero address, and updates of 3 then 5; a close after an earlier advance paid that exit expects one `withdraw` of 2 to the zero address; a close whose range exits all 5 expects exactly one `withdraw` call, to Alice, and one update of 5. An advance that keeps both participants after a deposit expects no `withdraw` call. Two cases etch a consumer that refuses the zero-address exit (returns false, or reverts) and expect the close to revert with `ErrorResidualWithdrawalFailed(channel, 2)` or the consumer's reason, then read back an unchanged snapshot, an open channel, the stored inbound head and `totalWithdrawals` of 0. A replay of a funded close's proofs expects `RaceConditionSnapshotForkMismatch` and no `withdraw` call. One case etches a consumer that accepts the zero-address exit only when the manager shows no snapshot, no deposits and no open channel; the close passes. An adoption of a reduced fork with no participants after a deposit expects one `withdraw` of the residual to the zero address, a closed channel and a last `WithdrawalsUpdated` of the full deposits; it stages the expired, reduced dispute window of the current fork by etching the shared `ReducedForkSeeder` over the diamond for one call, then restores the proxy code.

## Tests

- `test_open_reenteredByItsOwnDeposit_revertsBothOpens`: UNIT-TEST-OPEN-CHANNEL-REGISTRY-1-KFDPM7.P14
- `test_open_storesTheChannelBeforeItTakesTheFirstDeposit`: UNIT-TEST-MANAGER-PROXY-1-NTYR71.P39, REQ-ENFADM-3-6A3BEB.T1.P7
- `test_joinChannel_reenteredByItsOwnDeposit_countsTheJoinOnce`: UNIT-TEST-JOIN-CHANNEL-FACET-1-VBJY1A.P39, REQ-ENFADM-3-6A3BEB.T1.P6
- `test_updateStateSnapshotSameFork_reenteredByItsOwnExit_paysTheExitOnce`: UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P69, REQ-ENFSNAP-1-FYN3BW.T1.P7
- `test_updateStateSnapshotFork_reenteredByItsOwnExit_paysTheExitOnce`: UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P70
- `test_updateStateSnapshotSameFork_finalCloseRemovesFirstAndRepairsMovedIndex`: UNIT-TEST-OPEN-CHANNEL-REGISTRY-1-KFDPM7.P3, REQ-LIF-8-2HDG3A.T1.P4
- `test_updateStateSnapshotSameFork_finalCloseRemovesMiddle`: UNIT-TEST-OPEN-CHANNEL-REGISTRY-1-KFDPM7.P4, REQ-LIF-8-2HDG3A.T1.P5
- `test_updateStateSnapshotSameFork_finalCloseRemovesLast`: UNIT-TEST-OPEN-CHANNEL-REGISTRY-1-KFDPM7.P5, REQ-LIF-8-2HDG3A.T1.P6
- `test_isUncommittedInboundMessageBlock_finalCloseGivesNoVerdict`: UNIT-TEST-UTILITY-FACET-2-89EC3Q.P14
- `test_updateStateSnapshotSameFork_repeatedFinalCloseDoesNotChangeRegistry`: UNIT-TEST-OPEN-CHANNEL-REGISTRY-1-KFDPM7.P6, REQ-LIF-8-2HDG3A.T1.P7, UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P17, REQ-ENFSNAP-4-ESP98F.T1.P3
- `test_open_afterFinalCloseAppendsChannelExactlyOnce`: UNIT-TEST-OPEN-CHANNEL-REGISTRY-1-KFDPM7.P7, REQ-LIF-8-2HDG3A.T1.P8, UNIT-TEST-MANAGER-PROXY-1-NTYR71.P30
- `test_finalClose_keepsTheFreedTailSlotWritten_pagesStopAtTheCount`: UNIT-TEST-OPEN-CHANNEL-REGISTRY-1-KFDPM7.P10, REQ-LIF-8-2HDG3A.T1.P11
- `test_open_afterCloseOverwritesTheFreedSlot_createsNoListSlot`: UNIT-TEST-OPEN-CHANNEL-REGISTRY-1-KFDPM7.P11, REQ-LIF-8-2HDG3A.T1.P12
- `test_onlyChannelClose_emptiesTheList_reopenTakesPositionZero`: UNIT-TEST-OPEN-CHANNEL-REGISTRY-1-KFDPM7.P12, REQ-LIF-8-2HDG3A.T1.P14
- `test_packedPosition_survivesInboundHeightWrites_andLeavesTheHeightIntact`: UNIT-TEST-OPEN-CHANNEL-REGISTRY-1-KFDPM7.P13, REQ-LIF-8-2HDG3A.T1.P13
- `test_updateStateSnapshotSameFork_finalClosePaysTheResidualToAddressZero`: UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P59, REQ-ENFSNAP-5-WY8M4P.T1.P1
- `test_updateStateSnapshotSameFork_finalCloseThatExitsEveryDepositPaysNoResidual`: UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P60, REQ-ENFSNAP-5-WY8M4P.T1.P2
- `test_updateStateSnapshotSameFork_finalCloseWithAnExitPaysTheExitThenTheResidual`: UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P63, REQ-ENFSNAP-5-WY8M4P.T1.P5
- `test_updateStateSnapshotSameFork_finalCloseAfterAnEarlierExitPaysWhatIsLeft`: UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P64, REQ-ENFSNAP-5-WY8M4P.T1.P6
- `test_updateStateSnapshotSameFork_paysTheResidualOnceNothingOfTheChannelIsLeft`: UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P68, REQ-ENFSNAP-5-WY8M4P.T1.P11
- `test_updateStateSnapshotSameFork_refusedResidualRevertsTheWholeClose`: UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P65, REQ-ENFSNAP-5-WY8M4P.T1.P7
- `test_updateStateSnapshotSameFork_revertingResidualRevertsTheWholeClose`: UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P66, REQ-ENFSNAP-5-WY8M4P.T1.P8
- `test_updateStateSnapshotSameFork_replayedFundedCloseDoesNotPayTheResidualAgain`: UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P67, REQ-ENFSNAP-5-WY8M4P.T1.P9
- `test_updateStateSnapshotFork_adoptingAZeroParticipantForkPaysTheResidualToAddressZero`: UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P62, REQ-ENFSNAP-5-WY8M4P.T1.P4
- `test_updateStateSnapshotSameFork_openChannelKeepsItsCustody`: UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P61, REQ-ENFSNAP-5-WY8M4P.T1.P3
- `test_lifecycleEvents_reconstructPagedOpenChannelRegistry`: UNIT-TEST-OPEN-CHANNEL-REGISTRY-1-KFDPM7.P8, REQ-LIF-8-2HDG3A.T1.P9, REQ-LOBBY-1-PZTPKD.T1.P4
