# FrontierBlockHashKey.test.ts

Test file: [test/unit/FrontierBlockHashKey.test.ts](../../../../../../test/unit/FrontierBlockHashKey.test.ts)

## Overview

The XXH64 the chain's map keys are built from against its reference values, the storage prefixes of
pallet-ethereum built from their names against the constants read off a node, and the key of block 3's hash
against the one a gas test node answered that hash at.

## Tests

- `hashes with XXH64 as its reference does`: none
- `builds the storage prefixes of pallet-ethereum as the chain does`: none
- `keys the hash of block 3 as a gas test node held it`: REQ-LC-22-794TN8.T1.P10
