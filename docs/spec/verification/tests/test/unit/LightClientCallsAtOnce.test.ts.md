# LightClientCallsAtOnce.test.ts

Test file: [test/unit/LightClientCallsAtOnce.test.ts](../../../../../../test/unit/LightClientCallsAtOnce.test.ts)
Exercises: [LightClient.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/lightClient/LightClient.ts.md), [LocalEvm.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/lightClient/LocalEvm.ts.md), [ChainGasModel.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/lightClient/ChainGasModel.ts.md), [EvmCustomPrecompiles.ts](../../../../implementation/source/src/evm/EvmCustomPrecompiles.ts.md)

## Overview

The suite runs the real `LightClient` over readers with no node, with contracts of hand-written code. Estimates and a call with a gas limit wait for their slots at the same time and are released last to first; the oracle is what each gives when it runs alone. One case counts the requests an estimate through two contracts makes. One holds two calls inside one asynchronous precompile. One notes, in a precompile each run reaches, how often a timer of the thread fired before it. It needs no node, so it runs in the normal CI tier.

## Tests

- `gives estimates and a call with a gas limit that wait at the same time what each gives alone`: REQ-LC-16-SH35JZ.T1.P5
- `asks for the account and code of each contract an estimate reaches in one request`: REQ-LC-9-KWXV43.T1.P24
- `lets the event loop do other work before the run of each`: REQ-LC-16-SH35JZ.T1.P6
- `gives each of two calls inside one asynchronous precompile its own answer`: REQ-LC-17-A7Y32V.T1.P20
