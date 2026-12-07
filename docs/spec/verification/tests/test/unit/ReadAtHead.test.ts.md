# ReadAtHead.test.ts

Test file: [test/unit/ReadAtHead.test.ts](../../../../../../test/unit/ReadAtHead.test.ts)
Exercises: [EventSyncService.ts](../../../../implementation/source/src/stateManager/eventSync/EventSyncService.ts.md), [MultiRpcProvider.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/MultiRpcProvider.ts.md)

## Overview

Each case starts a two-peer channel and counts the `eth_blockNumber` requests the first peer's node
sockets send, through the harness chain-reads control. A normal transaction mines a block and the
case waits until the serving node's socket pushed it. A read at the head then uses that head and
sends no request; after the serving node's socket is closed a read asks the node each time; a least
block above the pushed head costs one request and one at or below it none; a read that must reach
the next block returns after it is mined with a bounded number of head requests.

## Tests

- `reads at the head the serving node pushed and sends no eth_blockNumber`: UNIT-TEST-EVENT-READ-AT-HEAD-1-C6TDYC.P1, REQ-MIRROR-6-0WSB4V.T1.P34
- `asks the node each time while its socket pushed no head since it reconnected`: UNIT-TEST-EVENT-READ-AT-HEAD-1-C6TDYC.P2
- `uses the pushed head for an atLeast it reaches and asks the node once for one above it`: UNIT-TEST-EVENT-READ-AT-HEAD-1-C6TDYC.P3, REQ-MIRROR-6-0WSB4V.T1.P35
- `returns a read that must reach the next block once it is mined, without a request loop`: UNIT-TEST-EVENT-READ-AT-HEAD-1-C6TDYC.P4
- `reads a lagging peer's head at its pinned block, and at the pushed head again once released`: UNIT-TEST-EVENT-READ-AT-HEAD-1-C6TDYC.P5
