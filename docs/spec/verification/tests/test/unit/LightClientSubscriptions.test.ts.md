# LightClientSubscriptions.test.ts

Test file: [test/unit/LightClientSubscriptions.test.ts](../../../../../../test/unit/LightClientSubscriptions.test.ts)
Exercises: [LightClientSubscriptions.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/lightClient/LightClientSubscriptions.ts.md)

## Overview

The suite builds the real `LightClientSubscriptions` over no node, so that no socket exists, with a
real recording logger and a listener that nothing calls. It asks `repeatedKeys` for keys at chosen
block numbers and compares what it returns: the keys read before at an earlier block within the last 64
blocks. The cases are the first read, a later, the same and an earlier block, a read of both kinds of
key, the letter case of a key, the window's edge at 63 and 64 blocks, a thousand blocks that each read a
new key, and a read after `close`. Keys already watched need a node's answer and are covered by the
light client suite of `LightClientWatchedKeys.test.ts`.

## Tests

- `does not watch the first read of a key`: REQ-LC-12-VPAAP0.T2.P1, UNIT-TEST-LC-12-M19WAN.P1
- `watches a key read again at a later block`: REQ-LC-12-VPAAP0.T2.P2, UNIT-TEST-LC-12-M19WAN.P2
- `does not watch a key read again at the same block`: REQ-LC-12-VPAAP0.T2.P3, UNIT-TEST-LC-12-M19WAN.P3
- `does not watch a key read again at an earlier block`: REQ-LC-12-VPAAP0.T2.P9, UNIT-TEST-LC-12-M19WAN.P9
- `tells a repeated key from a first-read key in one read`: REQ-LC-12-VPAAP0.T2.P4, UNIT-TEST-LC-12-M19WAN.P4
- `compares keys without their case`: REQ-LC-12-VPAAP0.T2.P5, UNIT-TEST-LC-12-M19WAN.P5
- `watches a key read again within the window and forgets its first read after it`: REQ-LC-12-VPAAP0.T2.P6, UNIT-TEST-LC-12-M19WAN.P6
- `watches no key of a read at a new height over a thousand blocks, and forgets the old reads`: REQ-LC-12-VPAAP0.T2.P7, UNIT-TEST-LC-12-M19WAN.P7
- `forgets the first reads when closed`: REQ-LC-12-VPAAP0.T2.P8, UNIT-TEST-LC-12-M19WAN.P8
