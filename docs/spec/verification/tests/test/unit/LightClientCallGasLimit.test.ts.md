# LightClientCallGasLimit.test.ts

Test file: [test/unit/LightClientCallGasLimit.test.ts](../../../../../../test/unit/LightClientCallGasLimit.test.ts)
Exercises: [LightClient.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/lightClient/LightClient.ts.md)

## Overview

The suite runs the real light client over a reader with no node that proves one recorded contract, which returns the word 0x2a, at a block whose gas limit is 30,000,000. Each test calls the contract with no calldata and a gas limit at one bound: the call's intrinsic gas (21,000) and the block's gas limit, each exactly and one past the side that is refused; and gas limits at the 95% boundary of the gas the call needs, both for a call whose execution is that gas and for a contract of 24,000 bytes of code whose proof size's gas is, with a ties case at exactly 95%, and calls that reach modexp and bn128 addition, and calls that read their own, their sender's and the coinbase's balance or STATICCALL the identity precompile, each at a gas limit it fits only with that address warm. The gas needed is summed by hand in the tests. The oracles are the rejection with the error that leaves a call to the node, the out of gas failure a limit with no gas to execute gives, and the returned word. It needs no node, so it runs in the normal CI tier. Related cases are folded into one declaration of labelled assertions that run in turn, each case with its own light client, so that a failure names its case.

## Tests

- `leaves to the node a call whose gas limit is below its intrinsic gas or above the block's, and runs locally a call whose gas limit is its intrinsic gas, answering out of gas for a call that executes anything, or the block's`: REQ-LC-21-6C48MG.T1.P10, REQ-LC-21-6C48MG.T1.P11, REQ-LC-21-6C48MG.T1.P12, REQ-LC-21-6C48MG.T1.P13
- `answers out of gas for a call whose gas limit is one below the gas it needs, and at the 95% boundary of that gas leaves the call to the node up to the highest limit at which it needs 95%, and runs it locally from the lowest at which it needs less, both for gas needed that is the limit's 95% and for one that is not`: REQ-LC-21-6C48MG.T1.P15, REQ-LC-21-6C48MG.T1.P16, REQ-LC-21-6C48MG.T1.P17, REQ-LC-21-6C48MG.T1.P18, REQ-LC-21-6C48MG.T1.P19, REQ-LC-21-6C48MG.T1.P20
- `answers out of gas for a call whose proof size's gas is above its limit while its execution fits, leaves to the node one whose proof size's gas is within 5% of its limit, and runs locally one below 95% of it`: REQ-LC-21-6C48MG.T1.P21, REQ-LC-21-6C48MG.T1.P22, REQ-LC-21-6C48MG.T1.P23
- `leaves to the node a call with a gas limit that reaches modexp, which the local hardfork prices below the chain's, and runs locally one that reaches bn128 addition, whose price the chain's multiple makes exact`: REQ-LC-21-6C48MG.T1.P24, REQ-LC-21-6C48MG.T1.P25
- `runs a call with a gas limit as the chain runs a transaction, its recipient warm: a call that reads its own balance returns at a gas limit it would run out of with its recipient cold`: REQ-LC-21-6C48MG.T1.P26
- `runs a call with a gas limit with its sender warm: a call that reads its sender's balance returns at a gas limit it would run out of with its sender cold`: REQ-LC-21-6C48MG.T1.P27
- `runs a call with a gas limit with the block's coinbase warm: a call that reads the coinbase's balance returns at a gas limit it would run out of with the coinbase cold`: REQ-LC-21-6C48MG.T1.P28
- `runs a call with a gas limit with the precompiles warm: a call that STATICCALLs the identity precompile returns at a gas limit it would run out of with the precompile cold`: REQ-LC-21-6C48MG.T1.P29
