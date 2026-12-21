# SlashRetention.t.sol

Test file: [test/V1/StateChannelDiamondProxy/SlashRetention.t.sol](../../../../../../../test/V1/StateChannelDiamondProxy/SlashRetention.t.sol)
Exercises: [StateChannelCommon.sol](../../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/StateChannelCommon.sol.md)

## Overview

A harness built from the snapshot and dispute-fraud-proof facets records slashes through
`addOnChainSlashedParticipant` and lands a new participant set through the real `_updateStateSnapshot`, which
stores the snapshot before it clears the channel's storage. The cases read the recorded slashes back: those of listed participants stay with
their timestamps and order, those of participants that left go, and a close leaves none. Two cases run the
`DisputeOnChainSlashesNotSubset` check after the clearing: against a dispute that lists a kept slash it
reverts, and against one that lists a never-slashed participant it still names the disputer.

## Tests

- `test_clearStorage_keepsTheSlashesOfTheNewSnapshotInTimeOrder`: REQ-FP-10-P8EG4H.T1.P1, UNIT-TEST-STATE-CHANNEL-COMMON-1-WJ73FK.P89
- `test_clearStorage_everySlashedPlayerStays_keepsAll`: REQ-FP-10-P8EG4H.T1.P2
- `test_clearStorage_slashedPlayerLeft_dropsItsSlash`: REQ-FP-10-P8EG4H.T1.P3
- `test_clearStorage_closedChannel_dropsEverySlash`: REQ-FP-10-P8EG4H.T1.P4
- `test_clearStorage_withoutSlashes_keepsNone`: UNIT-TEST-STATE-CHANNEL-COMMON-1-WJ73FK.P90
- `test_clearStorage_playerFirstListedByTheNewSnapshot_keepsItsSlash`: REQ-FP-10-P8EG4H.T1.P5
- `test_slashesNotSubset_slashKeptByTheClear_provesNothingAgainstTheDisputer`: UNIT-TEST-STATE-CHANNEL-COMMON-1-WJ73FK.P91
- `test_slashesNotSubset_neverSlashedPlayer_stillProvesTheDisputerInvalid`: UNIT-TEST-STATE-CHANNEL-COMMON-1-WJ73FK.P92
