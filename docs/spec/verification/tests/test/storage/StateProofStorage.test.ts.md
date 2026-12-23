# StateProofStorage.test.ts

Test file: [test/storage/StateProofStorage.test.ts](../../../../../../test/storage/StateProofStorage.test.ts)
Exercises: [StateProofStorage.ts](../../../../implementation/source/src/storage/StateProofStorage.ts.md), [Block.ts](../../../../implementation/source/src/models/Block.ts.md)

## Overview

The suite calls `StateProofStorage` directly with factory-built blocks and random 65-byte values as
signatures. It checks that the hash lookup and the coordinate lookup return one object after each
store, signature insert, timestamp write and deletion; that an equal block merges its signatures; that
a later timestamp replaces the earlier one; and that another block at held coordinates is refused with
an error. The proof cases store one record with a milestone of one or two blocks and read the tip and
the next height. Two cases wrap the store in the deep-copy proxy and change an input and a result.

## Tests

- `sets a zero timestamp by hash`: UNIT-TEST-BLOCK-STORAGE-32-DHXM4N.P1
- `sets a timestamp by hash, read through the coordinates`: UNIT-TEST-BLOCK-STORAGE-32-DHXM4N.P2
- `an absent timestamp target stores nothing`: UNIT-TEST-BLOCK-STORAGE-32-DHXM4N.P3
- `mergeFrom preserves a defined timestamp when the incoming copy has none`: UNIT-TEST-BLOCK-COPY-MERGE-32-8JDDQR.P1
- `mergeFrom accepts a zero timestamp from the incoming copy`: UNIT-TEST-BLOCK-COPY-MERGE-32-8JDDQR.P2
- `duplicate storage insertion keeps time when the incoming copy has none`: UNIT-TEST-BLOCK-STORAGE-32-DHXM4N.P5, REQ-BLKSTORE-2-VWXP2C.T1.P2
- `should merge signatures with deduplication on duplicate insert`: REQ-BLKSTORE-1-KYHTWT.T1.P2, UNIT-TEST-BLOCK-STORAGE-1-FY94TH.P4
- `should overwrite on-chain timestamp on duplicate insert`: UNIT-TEST-BLOCK-STORAGE-2-K77ECA.P1
- `should store the block under its hash and its coordinates`: INV-BLKSTORE-1-MK4W8D.T1.P1, UNIT-TEST-BLOCK-STORAGE-1-FY94TH.P1
- `should get block by hash`: none
- `should get block by coordinates`: none
- `should return undefined for non-existent blocks`: none
- `should maintain consistency between lookups`: none
- `getBlocks returns the retained blocks of the given hashes only`: UNIT-TEST-STATE-PROOF-STORAGE-1-C7Z1N2.P4
- `should add a signature by hash, seen through the coordinates`: INV-BLKSTORE-1-MK4W8D.T1.P3, UNIT-TEST-BLOCK-STORAGE-32-DHXM4N.P4
- `should add nothing to a non-existent block`: none
- `should prevent duplicate signatures`: REQ-BLKSTORE-2-VWXP2C.T1.P1, REQ-BLKSTORE-2-VWXP2C.T1.P4
- `should allow multiple unique signatures`: none
- `should delete from both lookups`: INV-BLKSTORE-1-MK4W8D.T1.P2, UNIT-TEST-BLOCK-STORAGE-1-FY94TH.P2
- `should skip non-existent blocks`: none
- `a fork not held has no proof, no tip and next height 0`: REQ-BLKSTORE-3-S9V2KC.T1.P5, UNIT-TEST-BLOCK-STORAGE-3-ZPT4BN.P5
- `the tip is the last block of the last milestone`: UNIT-TEST-BLOCK-STORAGE-3-ZPT4BN.P1, UNIT-TEST-BLOCK-STORAGE-3-ZPT4BN.P6
- `deleteProof drops the record and keeps the blocks`: UNIT-TEST-STATE-PROOF-STORAGE-1-C7Z1N2.P2
- `altering object inside storage (adding signatures) doesn't affect original object`: none
- `altering object outside storage doesn't affect object inside storage`: UNIT-TEST-STORAGE-FACADE-2-KRDP9Q.P3, REQ-STOR-6-SKP0KM.T1.P2
- `should throw when storing a different block at the same coordinates`: REQ-BLKSTORE-1-KYHTWT.T1.P1, REQ-BLKSTORE-1-KYHTWT.T1.P3, UNIT-TEST-BLOCK-STORAGE-1-FY94TH.P3
- `should maintain reference equality between hash and coordinates maps`: none
