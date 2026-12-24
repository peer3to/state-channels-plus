# LeaveChannelRemovalCheck.test.ts

Test file: [test/unit/LeaveChannelRemovalCheck.test.ts](../../../../../../test/unit/LeaveChannelRemovalCheck.test.ts)
Exercises: [LeaveChannelService.ts](../../../../implementation/source/src/stateManager/membership/LeaveChannelService.ts.md)

## Overview

A live three-peer channel runs and the first peer's removal check (`dropIfRemovedWhileAway`) is called through the host on a snapshot that lists no one and that the peer never installed. The stub fails the check's signer-on-chain read, or refuses it, and the host records the answers of that read and the membership drops. The cases cover an unanswered read and a refused one (both fatal through the runtime's error funnel, no drop), an answered read that ends nothing, and the three guards that end the check before any read (an exit, a status other than `PARTICIPATING`, a tracked join). The branch that drops the membership has its own case in `E2E-ChainReadSiteFixes.test.ts`, with a real removal.

## Tests

- `a removal check whose chain read no RPC provider answers → fatal through the runtime's error funnel: it ends nothing`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P59, REQ-MIRROR-7-W4ADP7.T1.P52
- `a removal check whose read answers that the chain lists the signer ends nothing`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P61
- `a removal check of a peer with an exit reads nothing`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P65
- `a removal check of a peer that is no longer participating reads nothing`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P66
- `a removal check of a peer that tracks a join reads nothing`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P67
- `a removal check whose read fails with a refusal of the chain access, which is no read failure, is fatal with it through the runtime's error funnel and ends nothing`: UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P63
