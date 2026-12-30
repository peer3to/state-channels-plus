# LightClientLeftReasons.test.ts

Test file: [test/unit/LightClientLeftReasons.test.ts](../../../../../../test/unit/LightClientLeftReasons.test.ts)
Exercises: [LightClient.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/lightClient/LightClient.ts.md)

## Overview

The suite runs the light client over a reader with no node that proves the accounts a test records, and calls it for a transfer to an empty account, for modexp directly and through a contract that drops its failure, for a contract that reads the blob base fee, and for a contract that reads as many slots as it is told. The oracles are the answer, or the reason named on the rejection that leaves the call to the node, and the requests the reader saw.

## Tests

- `answers a call and an estimate that transfer value to an account that holds nothing in the proven state`: REQ-LC-21-6C48MG.T1.P34
- `names modexp when a call or an estimate runs it, also in a sub-call whose failure the caller drops`: REQ-LC-19-40H4CC.T1.P63
- `names the blob base fee when a call reads it`: REQ-LC-23-SBA62Q.T1.P11
- `answers a call that asks the chain for slots twice, and names all three slots when it needs a third, without asking for it`: REQ-LC-9-KWXV43.T1.P32
- `counts no slot another call's request proves: of two calls at once, the one that reads three slots answers when it asked for one of them`: REQ-LC-9-KWXV43.T1.P33
