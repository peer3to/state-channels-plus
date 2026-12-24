# LightClientWithdrawnOpcodes.test.ts

Test file: [test/unit/LightClientWithdrawnOpcodes.test.ts](../../../../../../test/unit/LightClientWithdrawnOpcodes.test.ts)
Exercises: [LightClient.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/lightClient/LightClient.ts.md)

## Overview

The suite runs the real light client over a reader with no node that proves the accounts a test records, at one block. The recorded contract runs AUTH (`0xf6`) with three zero arguments, or AUTHCALL (`0xf7`) with seven, then stops: code that the local EVM's package would run under Prague and the chain stops on. The oracles are the call's outcome (a failure on an invalid opcode, naming the opcode), the rejection that leaves the call to the node, and the gas estimate's outcome at the chain's prices (a failure on an invalid opcode). It needs no node, so it runs in the normal CI tier.

## Tests

- `runs AUTH and AUTHCALL in a call as invalid opcodes, as the chain does, and leaves the call to the node`: REQ-LC-21-6C48MG.T1.P30
- `runs AUTH and AUTHCALL in a gas estimate at the chain's prices as invalid opcodes`: REQ-LC-21-6C48MG.T1.P31
