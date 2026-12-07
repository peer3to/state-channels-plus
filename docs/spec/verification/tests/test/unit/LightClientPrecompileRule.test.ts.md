# LightClientPrecompileRule.test.ts

Test file: [test/unit/LightClientPrecompileRule.test.ts](../../../../../../test/unit/LightClientPrecompileRule.test.ts)
Exercises: [LightClientState.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/lightClient/LightClientState.ts.md)

## Overview

The suite runs the real light client over a reader with no node that proves the accounts a test records, at one block: an account it does not hold is empty. The recorded accounts hold the chain's stub (`0x60006000fd`) at addresses with and without an application precompile registered, ordinary code, and contracts that call an address or report the code size, balance and code hash of one. The oracles are the rejection with the error that leaves a call to the node, the precompile's answer, the three words a contract reads of a registered address, the code's own answer at the address the chain once served, and the empty answer of an address with no account. It needs no node, so it runs in the normal CI tier. Related cases are folded into one declaration of labelled assertions that run in turn, each case with its own light client, so that a failure names its case.

## Tests

- `leaves to the node a call to an address that is no registered precompile and holds the chain's stub, and the whole call when a contract in it reaches such an address`: REQ-LC-17-A7Y32V.T1.P5, REQ-LC-17-A7Y32V.T1.P6
- `runs a registered precompile at an address that holds the chain's stub, also when a contract in the call reaches it`: REQ-LC-17-A7Y32V.T1.P7, REQ-LC-17-A7Y32V.T1.P8
- `answers the size, balance and code hash of a registered precompile's address as the chain holds them`: REQ-LC-17-A7Y32V.T1.P9
- `runs the code of an address as an account when it is not the stub, also at the address the chain once served, and treats an empty address that is no registered precompile as a normal account`: REQ-LC-17-A7Y32V.T1.P10, REQ-LC-17-A7Y32V.T1.P11
