# LightClientCallGasLimit.test.ts

Test file: [test/unit/LightClientCallGasLimit.test.ts](../../../../../../test/unit/LightClientCallGasLimit.test.ts)
Exercises: [LightClient.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/lightClient/LightClient.ts.md)

## Overview

The suite runs the real light client over a reader with no node that proves one recorded contract, which returns the word 0x2a, at a block whose gas limit is 30,000,000. Each test calls the contract with no calldata and a gas limit at one bound: the call's intrinsic gas (21,000) and the block's gas limit, each exactly and one past the side that is refused. The oracles are the rejection with the error that leaves a call to the node, the out of gas failure a limit with no gas to execute gives, and the returned word. It needs no node, so it runs in the normal CI tier.

## Tests

- `leaves to the node a call whose gas limit is below its intrinsic gas`: REQ-LC-21-6C48MG.T1.P10
- `runs locally a call whose gas limit is its intrinsic gas, and answers out of gas for a call that executes anything`: REQ-LC-21-6C48MG.T1.P11
- `leaves to the node a call whose gas limit is above the block's`: REQ-LC-21-6C48MG.T1.P12
- `runs locally a call whose gas limit is the block's`: REQ-LC-21-6C48MG.T1.P13
