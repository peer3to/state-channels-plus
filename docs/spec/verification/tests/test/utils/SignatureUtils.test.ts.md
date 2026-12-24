# SignatureUtils.test.ts

Test file: [test/utils/SignatureUtils.test.ts](../../../../../../test/utils/SignatureUtils.test.ts)
Exercises: [SignatureUtils.ts](../../../../implementation/source/src/utils/SignatureUtils.ts.md)

## Overview

The suite drives `SignatureUtils` with a real hardhat signer: `signMsg` over random 48-byte hex
and `getSignerAddress` recovery back to the signer's address, then a cross-component agreement
check — a factory block signed via `signBlock` recovers to the same address through both
`SignatureUtils.getSignerAddress(block.encode(), sig)` and `Block.signatureToAddress(sig)`,
demonstrating the two recovery paths hash the same canonical-encoding digest. Out of scope:
tampered messages/signatures, signature-encoding malleation, on-chain recovery agreement, and
signing every protocol object class. `UNIT-TEST-SIGNATURE-UTILS-1-9ZHM58` now defines one round-trip
permutation per object class plus tamper/malleation cases, but none is assignable in full: the
tamper/malleation cases are absent, the only signed object class is a block, and its signature
comes from `Block.sign` rather than `SignatureUtils.signBlock`, so even the block round trip
(`.P1`) never drives the component's sign side.

The join countersignature case signs a random encoded join for one snapshot hash with `countersignJoin` and
recovers the signer with `getJoinCountersigner` for that hash only; another hash and the join alone recover
to other addresses, and the signature verifies over the ABI encoding of the `JoinChannelCountersignData` struct.

## Tests

- `recovers the signer of a message`: none
- `agrees with Block.signatureToAddress for a block (same recovery key space)`: none
- `normalizes equivalent hex and bytes without changing recovery`: UNIT-TEST-SIGNATURE-UTILS-1-9ZHM58.P8
- `does not repair malformed hex or reinterpret a recovery byte`: UNIT-TEST-SIGNATURE-UTILS-1-9ZHM58.P9
- `keeps compact signature bytes compact`: UNIT-TEST-SIGNATURE-UTILS-1-9ZHM58.P10
- `a join countersignature recovers to its signer only for the snapshot it was given for, and is not a signature of the join alone`: UNIT-TEST-SIGNATURE-UTILS-1-9ZHM58.P11
