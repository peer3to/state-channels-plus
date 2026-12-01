# BlockStorage.test.ts

Test file: [test/storage/BlockStorage.test.ts](../../../../../../test/storage/BlockStorage.test.ts)
Exercises: [BlockStorage.ts](../../../../implementation/source/src/storage/BlockStorage.ts.md)

## Overview

Use factory-built copies and explicit storage keys; check timestamp values, missing-target booleans and merged signatures through the public lookup and store methods.

The suite drives `BlockStorage` directly (plus the `Storage` facade for the deep-copy-proxy
cases) with factory-built blocks and random 65-byte signatures. It asserts the dual-index
contract — store, read, timestamp update and delete observable through both the hash key and
the (fork, height) coordinates, with both indexes holding the same object — a different body at
taken coordinates found by its hash only, with the first one left at the coordinates also after the
second is deleted, monotone and idempotent signature merge by a second store, and reference
isolation of stored objects behind the facade proxy. The timestamp test pins the current overwrite behavior (the later value wins),
which diverges from the spec's earliest-wins rule, so only the implementation-level
earlier-then-later permutation is assignable. The atomized per-key-form permutations are
assigned below; the remaining unassigned permutations (merge-order
convergence, later-then-earlier and merge-carried timestamps) describe stimuli this suite never
drives, so they stay unassigned.

## Tests

- `should merge signatures with deduplication on duplicate insert`: REQ-BLKSTORE-1-KYHTWT.T1.P2, UNIT-TEST-BLOCK-STORAGE-1-FY94TH.P4, REQ-BLKSTORE-2-VWXP2C.T1.P1
- `should overwrite on-chain timestamp on duplicate insert`: UNIT-TEST-BLOCK-STORAGE-2-K77ECA.P1
- `should insert block confirmation with auto-computed keys`: none
- `should insert block confirmation with provided keys`: INV-BLKSTORE-1-MK4W8D.T1.P1, UNIT-TEST-BLOCK-STORAGE-1-FY94TH.P1
- `should get block by hash`: none
- `should get block by coordinates`: none
- `should return undefined for non-existent blocks`: none
- `should maintain consistency between lookups`: none
- `should delete by hash`: INV-BLKSTORE-1-MK4W8D.T1.P2, UNIT-TEST-BLOCK-STORAGE-1-FY94TH.P2
- `should delete by coordinates`: INV-BLKSTORE-1-MK4W8D.T1.P4, UNIT-TEST-BLOCK-STORAGE-1-FY94TH.P5
- `should return false when deleting non-existent blocks`: none
- `altering object inside storage (adding signatures) doesn't affect original object`: none
- `altering object outside storage doesn't affect object inside storage`: UNIT-TEST-STORAGE-FACADE-2-KRDP9Q.P3
- `the second one is found by its hash, the first one keeps the coordinates`: REQ-BLKSTORE-1-KYHTWT.T1.P1, UNIT-TEST-BLOCK-STORAGE-1-FY94TH.P3
- `the second one is deleted -> the first one is still found by its hash and at the coordinates`: REQ-BLKSTORE-1-KYHTWT.T1.P3
- `should return hash when storing block with same hash but different coordinates`: none
- `should maintain reference equality between hash and coordinates maps`: none
- `sets a zero timestamp through the hash overload`: UNIT-TEST-BLOCK-STORAGE-32-DHXM4N.P1
- `sets a timestamp through the coordinate overload`: UNIT-TEST-BLOCK-STORAGE-32-DHXM4N.P2
- `returns false for absent timestamp targets in both overloads`: UNIT-TEST-BLOCK-STORAGE-32-DHXM4N.P3
- `updates the timestamp through explicit storage keys`: UNIT-TEST-BLOCK-STORAGE-32-DHXM4N.P4, INV-BLKSTORE-1-MK4W8D.T1.P3
- `mergeFrom preserves a defined timestamp when the incoming copy has none`: UNIT-TEST-BLOCK-COPY-MERGE-32-8JDDQR.P1
- `mergeFrom accepts a zero timestamp from the incoming copy`: UNIT-TEST-BLOCK-COPY-MERGE-32-8JDDQR.P2
- `duplicate storage insertion keeps time when the incoming copy has none`: UNIT-TEST-BLOCK-STORAGE-32-DHXM4N.P5
