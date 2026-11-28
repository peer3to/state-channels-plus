# FirstReadMemory.test.ts

Test file: [test/unit/FirstReadMemory.test.ts](../../../../../../test/unit/FirstReadMemory.test.ts)
Exercises: [LightClientSubscriptions.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/lightClient/FirstReadMemory.ts.md)

## Overview

The suite builds the real `FirstReadMemory`. It asks `repeated` for the state trie keys of real contract slots at chosen
block numbers and compares what it returns: the keys read before at an earlier block within the last 64
blocks. The cases are the first read, a later, the same and an earlier block, a read of both kinds of
key, the letter case of a key, the window's edge at 63 and 64 blocks, a thousand blocks that each read a
new key, a key forgotten, and a read after `clear`. Keys already watched need a node's answer and are covered by the
light client suite of `LightClientWatchedKeys.test.ts`.

## Tests

- `does not repeat the first read of a key`: REQ-LC-12-VPAAP0.T2.P1, UNIT-TEST-LC-12-M19WAN.P1
- `repeats a key read again at a later block`: REQ-LC-12-VPAAP0.T2.P2, UNIT-TEST-LC-12-M19WAN.P2
- `does not repeat a key read again at the same block`: REQ-LC-12-VPAAP0.T2.P3, UNIT-TEST-LC-12-M19WAN.P3
- `does not repeat a key read again at an earlier block`: REQ-LC-12-VPAAP0.T2.P9, UNIT-TEST-LC-12-M19WAN.P9
- `tells a repeated key from a first-read key in one read`: REQ-LC-12-VPAAP0.T2.P4, UNIT-TEST-LC-12-M19WAN.P4
- `compares keys without their case`: REQ-LC-12-VPAAP0.T2.P5, UNIT-TEST-LC-12-M19WAN.P5
- `repeats a key read again within the window and forgets its first read after it`: REQ-LC-12-VPAAP0.T2.P6, UNIT-TEST-LC-12-M19WAN.P6
- `repeats no key of a read at a new height over a thousand blocks, and forgets the old reads`: REQ-LC-12-VPAAP0.T2.P7, UNIT-TEST-LC-12-M19WAN.P7
- `forgets the first reads when cleared`: REQ-LC-12-VPAAP0.T2.P8, UNIT-TEST-LC-12-M19WAN.P8
- `repeats nothing of a key it forgot`: REQ-LC-12-VPAAP0.T2.P10, UNIT-TEST-LC-12-M19WAN.P10
