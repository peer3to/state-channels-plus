# LightClientCallGasLimit.test.ts

Test file: [test/unit/LightClientCallGasLimit.test.ts](../../../../../../test/unit/LightClientCallGasLimit.test.ts)
Exercises: [LightClient.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/lightClient/LightClient.ts.md)

## Overview

The suite runs the real light client over a reader with no node that proves one recorded contract, which returns the word 0x2a, at a block whose gas limit is 30,000,000. Each test calls the contract with no calldata and a gas limit at one bound: the call's intrinsic gas (21,000) and the block's gas limit, each exactly and one past the side that is refused; and gas limits at the 95% boundary of the gas the call needs, both for a call whose execution is that gas and for a contract of 24,000 bytes of code whose proof size's gas is, with a ties case at exactly 95%, and calls that reach modexp and bn128 addition. The gas needed is summed by hand in the tests. The oracles are the rejection with the error that leaves a call to the node, the out of gas failure a limit with no gas to execute gives, and the returned word. It needs no node, so it runs in the normal CI tier.

## Tests

- `leaves to the node a call whose gas limit is below its intrinsic gas`: REQ-LC-21-6C48MG.T1.P10
- `runs locally a call whose gas limit is its intrinsic gas, and answers out of gas for a call that executes anything`: REQ-LC-21-6C48MG.T1.P11
- `leaves to the node a call whose gas limit is above the block's`: REQ-LC-21-6C48MG.T1.P12
- `runs locally a call whose gas limit is the block's`: REQ-LC-21-6C48MG.T1.P13
- `answers out of gas for a call whose gas limit is one below the gas it needs`: REQ-LC-21-6C48MG.T1.P15
- `leaves to the node a call that needs gas equal to its limit, within 5% of it`: REQ-LC-21-6C48MG.T1.P16
- `leaves to the node a call whose gas limit is the highest at which it needs 95% of it`: REQ-LC-21-6C48MG.T1.P17
- `runs locally a call whose gas limit is the lowest at which it needs less than 95% of it`: REQ-LC-21-6C48MG.T1.P18
- `leaves to the node a call that needs exactly 95% of its gas limit`: REQ-LC-21-6C48MG.T1.P19
- `runs locally a call whose gas limit is one above the one at which it needs exactly 95% of it`: REQ-LC-21-6C48MG.T1.P20
- `answers out of gas for a call whose proof size's gas is above its limit while its execution fits`: REQ-LC-21-6C48MG.T1.P21
- `leaves to the node a call whose proof size's gas is within 5% of its limit`: REQ-LC-21-6C48MG.T1.P22
- `runs locally a call whose proof size's gas is below 95% of its limit`: REQ-LC-21-6C48MG.T1.P23
- `leaves to the node a call with a gas limit that reaches modexp, which the local hardfork prices below the chain's`: REQ-LC-21-6C48MG.T1.P24
- `runs locally a call with a gas limit that reaches bn128 addition, whose price the chain's multiple makes exact`: REQ-LC-21-6C48MG.T1.P25
