# FraudProofService.test.ts

Test file: [test/unit/FraudProofService.test.ts](../../../../../../test/unit/FraudProofService.test.ts)
Exercises: [FraudProofService.ts](../../../../implementation/source/src/stateManager/utils/FraudProofService.ts.md)

## Overview

Builds two real blocks at one height, co-signed by random wallets, and calls `createDoubleSignProofs` on a fresh storage. Decodes each stored proof and checks that there is one per named signer, against that signer, with that signer's own signature on each block; with no signer named, nothing is stored.

## Tests

- `double-sign proofs for two signers of both blocks → one stored proof per signer, each with that signer's own signature on each block`: UNIT-TEST-FRAUD-PROOF-SERVICE-1-RF6J18.P6
- `double-sign proofs for no signer → none is stored`: UNIT-TEST-FRAUD-PROOF-SERVICE-1-RF6J18.P7
