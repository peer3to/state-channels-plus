# DisputeMilestoneSnapshots.t.sol

Test file: [test/V1/StateChannelDiamondProxy/DisputeMilestoneSnapshots.t.sol](../../../../../../../test/V1/StateChannelDiamondProxy/DisputeMilestoneSnapshots.t.sol)
Exercises: [DisputeManagerFacet.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/DisputeManagerFacet.sol.md)

## Overview

Stages the channel {A, B} anchored at height 5 and uploads A's disputes through the diamond
harness. The event cases read the `DisputeCommitted` log and compare its array with the posted one.
The length, mismatch and anchor cases post arrays of the wrong length, with one wrong entry at each
position, swapped, with the snapshot of a later block of the milestone, or with a wrong entry for a
first block of another channel above the anchor's height, and with entries at, above
and below the anchor, at block zero with only the genesis on chain, and with a chain snapshot of
another fork; each bad case expects `ErrorMilestoneSnapshotsMismatch` with the exact counts and
index and no commitment. The anchor-move cases seed a higher anchor or a successor fork between
build and upload. The unbound cases post an honest array for a dispute whose latest block, first block
before a final hop or milestone the check cannot bind, or whose first block names another fork,
and kill the dispute with the counter that uses the posted array. The order cases expect the window race error before a mismatch,
and the size error before the race error. The size cases pad snapshots to the bound and one word
over it, at each position, below the anchor, and inside posted auditing data, and expect
`ErrorMilestoneSnapshotTooLarge` with the exact index, size and bound.

## Tests

- `test_event_carriesThePostedSnapshotsInMilestoneOrder`: REQ-DIS-14-QJ47Y7.T1.P1
- `test_event_carriesNoSnapshotForADisputeWithoutMilestones`: REQ-DIS-14-QJ47Y7.T1.P2
- `test_length_missingSnapshotReverts`: REQ-DIS-14-QJ47Y7.T1.P3
- `test_length_noSnapshotsReverts`: REQ-DIS-14-QJ47Y7.T1.P4
- `test_length_extraSnapshotReverts`: REQ-DIS-14-QJ47Y7.T1.P5
- `test_length_snapshotOfADisputeWithoutMilestonesReverts`: REQ-DIS-14-QJ47Y7.T1.P6
- `test_mismatch_firstSnapshotReverts`: REQ-DIS-14-QJ47Y7.T1.P7
- `test_mismatch_middleSnapshotReverts`: REQ-DIS-14-QJ47Y7.T1.P8
- `test_mismatch_lastSnapshotReverts`: REQ-DIS-14-QJ47Y7.T1.P9
- `test_mismatch_swappedSnapshotsRevert`: REQ-DIS-14-QJ47Y7.T1.P10
- `test_mismatch_snapshotOfALaterBlockOfTheMilestoneReverts`: REQ-DIS-14-QJ47Y7.T1.P11
- `test_mismatch_snapshotOfAFirstBlockOfAnotherChannelReverts`: REQ-DIS-14-QJ47Y7.T1.P47
- `test_anchor_firstBlockOneAboveTheAnchorIsChecked`: REQ-DIS-14-QJ47Y7.T1.P12
- `test_anchor_entryOfTheMilestoneStartingAtTheAnchorIsIgnored`: REQ-DIS-14-QJ47Y7.T1.P13
- `test_anchor_entryOfTheRunHoldingTheAnchorIsIgnored`: REQ-DIS-14-QJ47Y7.T1.P14
- `test_anchor_entryBelowTheAnchorIsIgnoredAndTheNextIsChecked`: REQ-DIS-14-QJ47Y7.T1.P15
- `test_anchor_mismatchAfterAnEntryBelowTheAnchorReverts`: REQ-DIS-14-QJ47Y7.T1.P16
- `test_anchor_genesisSnapshotIsNoAnchorForBlockZero`: REQ-DIS-14-QJ47Y7.T1.P17
- `test_anchor_blockZeroSnapshotIsAccepted`: REQ-DIS-14-QJ47Y7.T1.P18
- `test_anchor_chainSnapshotOfAnotherForkIsNoAnchor`: REQ-DIS-14-QJ47Y7.T1.P19
- `test_anchorMoves_honestArrayLandsAfterTheAnchorRoseOverItsFirstMilestones`: REQ-DIS-14-QJ47Y7.T1.P20
- `test_anchorMoves_honestArrayLandsAfterTheAnchorRoseInsideItsLastRun`: REQ-DIS-14-QJ47Y7.T1.P21
- `test_anchorMoves_entryIgnoredAtBuildIsCheckedAfterTheChainLeftTheFork`: REQ-DIS-14-QJ47Y7.T1.P22
- `test_anchorMoves_realEntryOfTheAnchorRunLandsAfterTheChainLeftTheFork`: REQ-DIS-14-QJ47Y7.T1.P23
- `test_unbound_undecodableLatestBlockIsKilledWithThePostedArray`: REQ-DIS-14-QJ47Y7.T1.P24
- `test_unbound_undecodableFirstBlockBeforeAFinalHopIsKilledAtThatBlockWithThePostedArray`: REQ-DIS-14-QJ47Y7.T1.P25
- `test_unbound_undecodableFirstBlockBeforeAFinalHopIsKilledByItsWholeStepWithThePostedArray`: REQ-DIS-14-QJ47Y7.T1.P26
- `test_unbound_emptyMilestoneIsKilledWithThePostedArray`: REQ-DIS-14-QJ47Y7.T1.P27
- `test_unbound_firstBlockOfAnotherForkIsKilledWithThePostedArray`: REQ-DIS-14-QJ47Y7.T1.P48
- `test_order_aRaceErrorComesBeforeAMismatch`: REQ-DIS-14-QJ47Y7.T1.P30
- `test_order_aSnapshotOverTheBoundComesBeforeARaceError`: REQ-DIS-14-QJ47Y7.T1.P31
- `test_size_everySnapshotAtTheBoundLands`: REQ-DIS-14-QJ47Y7.T1.P32
- `test_size_oneByteOverTheBoundReverts`: REQ-DIS-14-QJ47Y7.T1.P33
- `test_size_firstSnapshotOverTheBoundReverts`: REQ-DIS-14-QJ47Y7.T1.P34
- `test_size_middleSnapshotOverTheBoundReverts`: REQ-DIS-14-QJ47Y7.T1.P35
- `test_size_lastSnapshotOverTheBoundReverts`: REQ-DIS-14-QJ47Y7.T1.P36
- `test_size_ignoredSnapshotBelowTheAnchorOverTheBoundReverts`: REQ-DIS-14-QJ47Y7.T1.P37
- `test_size_postedSnapshotsAtTheBoundLand`: REQ-DIS-14-QJ47Y7.T1.P38
- `test_size_postedSnapshotOneByteOverTheBoundReverts`: REQ-DIS-14-QJ47Y7.T1.P39
- `test_size_postedFirstSnapshotOverTheBoundReverts`: REQ-DIS-14-QJ47Y7.T1.P40
- `test_size_postedLastSnapshotOverTheBoundReverts`: REQ-DIS-14-QJ47Y7.T1.P41
- `test_size_postedSnapshotBelowTheAnchorOverTheBoundReverts`: REQ-DIS-14-QJ47Y7.T1.P42
