# LocalDiamondInboundMirror.t.sol

Test file: [test/V1/StateChannelDiamondProxy/LocalDiamondInboundMirror.t.sol](../../../../../../../test/V1/StateChannelDiamondProxy/LocalDiamondInboundMirror.t.sol)
Exercises: [LocalDiamond.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/LocalDiamond.sol.md), [StateChannelManagerProxy.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/StateChannelManagerProxy.sol.md)

## Overview

Deploys a local diamond and applies two linked inbound blocks through `onInboundMessagesProcessed`.
Applying the older block and the head block again does not revert and leaves the inbound head, its
height and the deposit total at the head block. Applying the older block after the newer one stores
it, and the head and deposit total stay at the newer block. A third test opens a channel on the
harness diamond, records the genesis inbound block and snapshot from its logs and replays them into
the local diamond in both orders: either order stores the genesis block and leaves the inbound head,
its height and the deposit total at the snapshot's values, and `ChannelOpened` alone stores no
inbound block. A fourth test applies `onChannelStorageCleared` naming the older of two stored
blocks: the older block is deleted, the newer one stays and the inbound head with its deposit
total stays at it. A fifth test replays that event for the already-deleted block, as a later advance
with the same head emits it: nothing changes and the head block stays. A sixth test replays the
open, runs a real join on the harness diamond and replays its inbound event: the mirror's pending
set and the chain's are both exactly the joiner. A seventh test mirrors an on-chain slash, applies
`onChannelStorageCleared` and finds the slash set empty. Three tests create a dispute window
in the mirror, through `onDisputeCommitted` or `persistDisputeWindow`, apply
`onChannelStorageCleared` and find the fork no longer disputed; one of them disputes the fork again
after a first clearing and finds the new window deleted by the second.

## Tests

- `test_onInboundMessagesProcessed_storedBlockAgain_isNoOp`: UNIT-TEST-LOCAL-DIAMOND-1-PJE47M.P4, REQ-MIRROR-2-E9F3TM.T1.P4
- `test_onInboundMessagesProcessed_olderBlockAfterNewer_storesItWithoutMovingTheHeadBack`: UNIT-TEST-LOCAL-DIAMOND-1-PJE47M.P5, REQ-MIRROR-2-E9F3TM.T1.P5
- `test_onChannelStorageCleared_prunesFromTheFirstPrunedBlockAndKeepsTheBlocksAbove`: UNIT-TEST-LOCAL-DIAMOND-1-PJE47M.P6
- `test_onChannelStorageCleared_alreadyPrunedBlock_keepsTheHead`: UNIT-TEST-LOCAL-DIAMOND-1-PJE47M.P7
- `test_openReplay_eitherOrder_storesTheGenesisInboundBlockOnlyThroughTheInboundEvent`: UNIT-TEST-LOCAL-DIAMOND-1-PJE47M.P3, REQ-MIRROR-2-E9F3TM.T2.P1
- `test_onInboundMessagesProcessed_joinAfterGenesis_mirrorPendingMatchesChain`: UNIT-TEST-LOCAL-DIAMOND-1-PJE47M.P8
- `test_onChannelStorageCleared_clearsTheMirroredOnChainSlashes`: UNIT-TEST-LOCAL-DIAMOND-1-PJE47M.P9
- `test_onChannelStorageCleared_afterAMirroredDispute_deletesItsWindow`: UNIT-TEST-LOCAL-DIAMOND-1-PJE47M.P10
- `test_onChannelStorageCleared_afterAPersistedDisputeWindow_deletesIt`: UNIT-TEST-LOCAL-DIAMOND-1-PJE47M.P11
- `test_onChannelStorageCleared_disputeAfterAnEarlierClearing_deletesTheNewWindow`: UNIT-TEST-LOCAL-DIAMOND-1-PJE47M.P12
