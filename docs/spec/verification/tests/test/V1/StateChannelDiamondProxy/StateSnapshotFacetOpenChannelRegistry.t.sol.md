# StateSnapshotFacetOpenChannelRegistry.t.sol

Test file: [test/V1/StateChannelDiamondProxy/StateSnapshotFacetOpenChannelRegistry.t.sol](../../../../../../../test/V1/StateChannelDiamondProxy/StateSnapshotFacetOpenChannelRegistry.t.sol)
Exercises: [StateChannelCommon.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/StateChannelCommon.sol.md), [StateSnapshotFacet.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/StateSnapshotFacet.sol.md)

## Overview

The Foundry harness opens real manager channels and submits threshold-signed zero-participant final snapshots through the real snapshot entry point. The cases cover first, middle, and last swap-and-pop removal, moved-index repair, repeated close, and clean ID reuse. One case lands a deposit above the open's inbound block, closes the channel and records the logs: the close deletes both inbound blocks and emits exactly one `ChannelStorageCleared`, naming the snapshot head. Four cases cover the close-out: a close of a channel holding a deposit expects one consumer `withdraw` of the residual to the zero address, reads `totalWithdrawals` back and decodes the two `WithdrawalsUpdated` logs; a close with no deposit expects no `withdraw` call and one update; an advance that keeps both participants after a deposit expects no `withdraw` call; an adoption of a reduced fork with no participants after a deposit expects one `withdraw` of the residual to the zero address, a closed channel and `totalWithdrawals` of the residual. That case stages the expired, reduced dispute window of the current fork by etching a `StateChannelCommon` seeder over the diamond for one call, then restores the proxy code.

## Tests

- `test_updateStateSnapshotSameFork_finalCloseRemovesFirstAndRepairsMovedIndex`: UNIT-TEST-OPEN-CHANNEL-REGISTRY-1-KFDPM7.P3, REQ-LIF-8-2HDG3A.T1.P4
- `test_updateStateSnapshotSameFork_finalCloseRemovesMiddle`: UNIT-TEST-OPEN-CHANNEL-REGISTRY-1-KFDPM7.P4, REQ-LIF-8-2HDG3A.T1.P5
- `test_updateStateSnapshotSameFork_finalCloseRemovesLast`: UNIT-TEST-OPEN-CHANNEL-REGISTRY-1-KFDPM7.P5, REQ-LIF-8-2HDG3A.T1.P6
- `test_updateStateSnapshotSameFork_repeatedFinalCloseDoesNotChangeRegistry`: UNIT-TEST-OPEN-CHANNEL-REGISTRY-1-KFDPM7.P6, REQ-LIF-8-2HDG3A.T1.P7, UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P17, REQ-ENFSNAP-4-ESP98F.T1.P3
- `test_open_afterFinalCloseAppendsChannelExactlyOnce`: UNIT-TEST-OPEN-CHANNEL-REGISTRY-1-KFDPM7.P7, REQ-LIF-8-2HDG3A.T1.P8
- `test_updateStateSnapshotSameFork_finalClosePrunesTheInboundHeadWithOneStorageClear`: UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P53
- `test_updateStateSnapshotSameFork_finalClosePaysTheResidualToAddressZero`: UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P55, REQ-ENFSNAP-5-WY8M4P.T1.P1
- `test_updateStateSnapshotSameFork_finalCloseWithNoResidualPaysNothing`: UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P56, REQ-ENFSNAP-5-WY8M4P.T1.P2
- `test_updateStateSnapshotFork_adoptingAZeroParticipantForkPaysTheResidualToAddressZero`: UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P58, REQ-ENFSNAP-5-WY8M4P.T1.P4
- `test_updateStateSnapshotSameFork_openChannelKeepsItsCustody`: UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P57, REQ-ENFSNAP-5-WY8M4P.T1.P3
- `test_lifecycleEvents_reconstructPagedOpenChannelRegistry`: UNIT-TEST-OPEN-CHANNEL-REGISTRY-1-KFDPM7.P8, REQ-LIF-8-2HDG3A.T1.P9, REQ-LOBBY-1-PZTPKD.T1.P4
