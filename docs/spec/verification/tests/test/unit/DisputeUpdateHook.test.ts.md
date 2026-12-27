# DisputeUpdateHook.test.ts

Test file: [test/unit/DisputeUpdateHook.test.ts](../../../../../../test/unit/DisputeUpdateHook.test.ts)
Exercises: [P2pEventHooksUtils.ts](../../../../implementation/source/src/utils/P2pEventHooksUtils.ts.md)

## Overview

The case opens a four-peer channel, lets the next writer author an invalid state transition and waits until the honest peers' disputes are committed and resolved. One honest peer's local and chain `getWindowCommitments` reads are recorded; every read still reaches the real contract. The case requires no local read, at least one chain read, no failed read, and one `onDisputeUpdate` notification for each `DisputeCommitted` event that the peer handled.

## Tests

- `a committed dispute's update notification follows a chain read of the window's commitments, and no local diamond read`: REQ-MIRROR-6-0WSB4V.T1.P31
