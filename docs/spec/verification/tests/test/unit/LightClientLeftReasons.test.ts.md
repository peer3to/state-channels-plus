# LightClientLeftReasons.test.ts

Test file: [test/unit/LightClientLeftReasons.test.ts](../../../../../../test/unit/LightClientLeftReasons.test.ts)
Exercises: [LightClient.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/lightClient/LightClient.ts.md)

## Overview

The suite runs the light client over a reader with no node that proves the accounts a test records, and calls it once for a transfer to an empty account once for a contract that reads the blob base fee, and for a contract that reads as many slots as it is told. The oracles are the reason named on the rejection that leaves the call to the node and the requests the reader saw.

## Tests

- `names the credit when a call transfers value to an account that holds nothing in the proven state`: REQ-LC-21-6C48MG.T1.P32
- `names the blob base fee when a call reads it`: REQ-LC-23-SBA62Q.T1.P10
- `answers a call that waits for as many proofs as one call may, and names the proofs when it needs one more, without asking for it`: REQ-LC-9-KWXV43.T1.P20
