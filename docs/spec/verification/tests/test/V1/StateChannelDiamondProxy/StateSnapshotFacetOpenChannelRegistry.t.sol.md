# StateSnapshotFacetOpenChannelRegistry.t.sol

Test file: [test/V1/StateChannelDiamondProxy/StateSnapshotFacetOpenChannelRegistry.t.sol](../../../../../../../test/V1/StateChannelDiamondProxy/StateSnapshotFacetOpenChannelRegistry.t.sol)
Exercises: [StateChannelCommon.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/StateChannelCommon.sol.md), [StateSnapshotFacet.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/StateSnapshotFacet.sol.md)

## Overview

The Foundry harness opens real manager channels and submits threshold-signed zero-participant final snapshots through the real snapshot entry point. The cases cover first, middle, and last removal by moving the last entry into the freed position, moved-index repair, repeated close, and clean ID reuse. One case reads `isUncommittedInboundMessageBlock` for an absent block before and after the close: true while the channel is open, false once it is closed. Storage reads at the list's slots (positions under slot 18, the count at slot 19) show a close leaving the freed tail slot holding its old ID while pages stop at the count, and a state diff shows the next open overwriting that written slot with its own ID. Closing the only channel empties the list and the next open takes position 0. A channel's position shares a slot with its inbound height: deposits before and after a move keep both values, and the moved position is the one a later close reads. A consumer facet that opens the same channel again from its deposit hook makes the outer open revert with `RaceConditionChannelAlreadyOpen`: no list entry, open channel, inbound block or deposit stays, and the same terms then open the channel without the re-entry, each deposit counted once.

## Tests

- `test_open_reenteredByItsOwnDeposit_revertsBothOpens`: UNIT-TEST-OPEN-CHANNEL-REGISTRY-1-KFDPM7.P14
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
- `test_lifecycleEvents_reconstructPagedOpenChannelRegistry`: UNIT-TEST-OPEN-CHANNEL-REGISTRY-1-KFDPM7.P8, REQ-LIF-8-2HDG3A.T1.P9, REQ-LOBBY-1-PZTPKD.T1.P4
