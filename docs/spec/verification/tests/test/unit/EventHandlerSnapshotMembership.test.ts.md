# EventHandlerSnapshotMembership.test.ts

Test file: [test/unit/EventHandlerSnapshotMembership.test.ts](../../../../../../test/unit/EventHandlerSnapshotMembership.test.ts)
Exercises: [EventHandler.ts](../../../../implementation/source/src/eventHandlers/EventHandler.ts.md)

## Overview

Each snapshot case opens a three-peer channel, advances state and posts a same-fork snapshot, so the chain held a
first snapshot (the opening one) and holds a later one. It then calls peer 1's `onStateSnapshotUpdated` on the host
and records what the peer publishes to membership.

The later snapshot is published as it is. The first one, handled after the later one landed, publishes the later
one. A closing snapshot (no participants) is published although the chain holds a different one. With the read
node one block behind the later update, the event's own snapshot is published.

Two cases make the handler's read of the snapshot fail or revert: the handler throws after one read and publishes
nothing. Three cases handle a real dispute event with a failing chain read. An unanswered window read fails the event
with no acknowledgment request. An unanswered or otherwise failing read of the surviving commitments fails
the event with that error.

## Tests

- `a snapshot event whose snapshot the chain still holds is published to membership`: UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P33, REQ-GOSSIP-4-J5Z4DF.T1.P52
- `a snapshot event handled after a newer snapshot landed publishes the chain's latest snapshot, never the event's older one`: UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P34, REQ-GOSSIP-4-J5Z4DF.T1.P53
- `a closing snapshot, which has no participants, is published to membership although the chain holds a different snapshot`: UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P36, REQ-GOSSIP-4-J5Z4DF.T1.P55
- `a snapshot event ahead of the read node publishes the event's snapshot, not the older one the node still holds`: UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P37
- `a snapshot event whose read no RPC provider answers fails the event, which is fatal: it throws the chain read failure, reads once and publishes nothing`: REQ-MIRROR-7-W4ADP7.T1.P10, UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P47
- `a snapshot event whose read reverts is an answer: the handler throws and publishes nothing`: REQ-MIRROR-7-W4ADP7.T1.P12
- `a dispute event whose window read no RPC provider answers fails the event, which is fatal: it throws the chain read failure, reads once and does not act on the window`: REQ-MIRROR-7-W4ADP7.T1.P16, UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P48
- `a dispute event whose surviving-commitments read no RPC provider answers fails the event, which is fatal: it throws the chain read failure`: REQ-MIRROR-7-W4ADP7.T1.P64, UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P49
- `a dispute event whose surviving-commitments read fails with any other error fails the event with that error`: UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P50
