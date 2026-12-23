# ValidationServicePrunedHistory.test.ts

Test file: [test/unit/ValidationServicePrunedHistory.test.ts](../../../../../../test/unit/ValidationServicePrunedHistory.test.ts)

## Overview

Validates incoming blocks around missing compacted history. A second block at the final point's height, authored by a participant that signed the stored one, is disputed as conflicting signing, and an unlinked block at the next height still takes the linkage path. An empty older height never reaches validation; its cases live in the BlockQueueManager suite.

## Tests

- `live strategy, a participant that signed the stored final block authors another block at its height → provable conflicting signing: the fork is disputed at once`: UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P32
- `live strategy, an unlinked block at the next height → still blockIsNotLinkedAndIsNotFirstBlock → DISCONNECT`: REQ-BLOCK-PIPE-2-PCXNT6.T2.P3, UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P33
