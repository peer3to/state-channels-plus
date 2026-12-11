# LeaveChannelRemovalCheck.test.ts

Test file: [test/unit/LeaveChannelRemovalCheck.test.ts](../../../../../../test/unit/LeaveChannelRemovalCheck.test.ts)
Exercises: [LeaveChannelService.ts](../../../../implementation/source/src/stateManager/membership/LeaveChannelService.ts.md)

## Overview

A live three-peer channel runs and the first peer's removal check (`dropIfRemovedWhileAway`) is called through the host on a snapshot that lists no one and that the peer never installed. The stub fails the check's signer-on-chain reads as an RPC outage does, and the host records the rechecks armed (delay and name), the timers cancelled and the recheck still armed. The cases cover the doubling delay and its cap, the replacement of an armed recheck by a newer snapshot's, the answered read that arms nothing, the three guards that end the check before any read (an exit, a status other than `PARTICIPATING`, a tracked join), and a refusal of the chain access, which is no read failure and rejects. The branch that drops the membership has its own case in `E2E-ChainReadSiteFixes.test.ts`, with a real removal.

## Tests

- `a removal check whose chain reads keep getting no answer arms a recheck each time with the delay doubling from 1 s up to four block times`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P59, REQ-MIRROR-7-W4ADP7.T1.P55
- `a removal check whose read got no answer for a newer snapshot cancels the recheck armed for the older one and leaves a single recheck armed`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P60
- `a removal check whose read answers that the chain lists the signer arms no recheck`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P61
- `a removal check of a peer with an exit reads nothing and arms no recheck`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P65
- `a removal check of a peer that is no longer participating reads nothing and arms no recheck`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P66
- `a removal check of a peer that tracks a join reads nothing and arms no recheck`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P67
- `a removal check whose read fails with a refusal of the chain access, which is no read failure, rejects with it and arms no recheck`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P63
