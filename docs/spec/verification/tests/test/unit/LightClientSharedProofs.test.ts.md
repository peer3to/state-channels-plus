# LightClientSharedProofs.test.ts

Test file: [test/unit/LightClientSharedProofs.test.ts](../../../../../../test/unit/LightClientSharedProofs.test.ts)
Exercises: [LightClient.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/lightClient/LightClient.ts.md)

## Overview

The suite builds the real `LightClient` over a reader with no node whose proof requests the test holds and
settles one at a time. A call to a contract whose code returns slot 0 asks for the slot and the account the
earlier reads already asked for. The oracle is the error each read ends with when the account request is
refused before the slot request answers. The suite needs no node, so it runs in the normal CI tier.

## Tests

- `fails a read that shares a rejected proof with that proof's own error`: UNIT-TEST-LC-13-CMGH9D.P1
