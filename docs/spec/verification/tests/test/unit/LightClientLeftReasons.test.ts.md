# LightClientLeftReasons.test.ts

Test file: [test/unit/LightClientLeftReasons.test.ts](../../../../../../test/unit/LightClientLeftReasons.test.ts)
Exercises: [LightClient.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/lightClient/LightClient.ts.md)

## Overview

The suite runs the light client over a reader with no node that proves the accounts a test records, and calls it once for a transfer to an empty account and once for a contract that reads the blob base fee. The oracle is the reason named on the rejection that leaves the call to the node.

## Tests

- `names the credit when a call transfers value to an account that holds nothing in the proven state`: REQ-LC-21-6C48MG.T1.P32
- `names the blob base fee when a call reads it`: REQ-LC-23-SBA62Q.T1.P10
