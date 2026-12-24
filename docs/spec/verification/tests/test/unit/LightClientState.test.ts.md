# LightClientState.test.ts

Test file: [test/unit/LightClientState.test.ts](../../../../../../test/unit/LightClientState.test.ts)
Exercises: [LightClientState.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/lightClient/LightClientState.ts.md)

## Overview

The suite drives `LightClientState` only through its public methods and the inherited `StateManager` calls the EVM makes: a state filled with chosen proven accounts, code and slots, from a node or a pushed partition. No reader, no node and no EVM run. What the EVM reads and is not proven yet is filled by the test, which records what was asked. The oracles are the returned accounts, words and code, what was asked, `takeMisses`, `takeUsedNodeProof`, `takeUnprovenCredit` and the errors thrown. It needs no node, so it runs in the normal CI tier. The behaviors are checked as implementation cases of the file's subject; no requirement states the refusal of copying the state or serving a proof, and none was added. Related cases are folded into one declaration of labelled assertions that run in turn, each case with its own state, where the case needs a fresh one, so that a failure names its case.

## Tests

- `has an account's nonce, balance and code proven together when the EVM first reads it and answers what was proven, asks for it once, and asks nothing for a local-only address`: UNIT-TEST-LC-STATE-1-S5QDGP.P1, UNIT-TEST-LC-STATE-1-S5QDGP.P5, UNIT-TEST-LC-STATE-1-S5QDGP.P11
- `answers the proven nonce, balance and code hash of an account once it is filled`: UNIT-TEST-LC-STATE-1-S5QDGP.P2
- `answers a proven account that holds nothing as absent, without a miss, and the empty code hash for a proven account without code`: UNIT-TEST-LC-STATE-1-S5QDGP.P3, UNIT-TEST-LC-STATE-1-S5QDGP.P4
- `fails an EVM read of a slot, an account or code whose proof fails with that proof's error, and one made outside a call`: UNIT-TEST-LC-STATE-1-S5QDGP.P29, UNIT-TEST-LC-STATE-1-S5QDGP.P30
- `has a slot proven when the EVM first reads it, once, and answers the proven word`: UNIT-TEST-LC-STATE-1-S5QDGP.P28
- `answers a plain read of a slot not proven yet as zero, records it once as missing and answers the proven word once it is filled`: UNIT-TEST-LC-STATE-1-S5QDGP.P6
- `refuses a storage key that is not 32 bytes`: UNIT-TEST-LC-STATE-1-S5QDGP.P7
- `answers a slot the call wrote before the proven one`: UNIT-TEST-LC-STATE-1-S5QDGP.P8
- `has code proven when the EVM first reads it, once, and answers it, and answers a plain read of code not proven yet as empty and records it as missing`: UNIT-TEST-LC-STATE-1-S5QDGP.P9
- `answers the proven nonce and balance with zero for an account not proven yet, recorded as missing`: UNIT-TEST-LC-STATE-1-S5QDGP.P10
- `refuses code that is the chain's precompile stub at an address the application registered no precompile at, and serves it at an address the application registered a precompile at`: UNIT-TEST-LC-STATE-1-S5QDGP.P12, UNIT-TEST-LC-STATE-1-S5QDGP.P13
- `reports a use of node-proven state once, for an account, code or slot a node proved, and not for a pushed one`: UNIT-TEST-LC-STATE-1-S5QDGP.P14
- `treats state a pushed partition proved again as no longer node-proven`: UNIT-TEST-LC-STATE-1-S5QDGP.P15
- `reports a use of node-proven state the caller marked`: UNIT-TEST-LC-STATE-1-S5QDGP.P16
- `notes a credit to an account that holds nothing, once, and not a credit to one that holds something or a write that holds no balance`: UNIT-TEST-LC-STATE-1-S5QDGP.P17, UNIT-TEST-LC-STATE-1-S5QDGP.P18
- `answers an account the call wrote before the proven one`: UNIT-TEST-LC-STATE-1-S5QDGP.P19
- `answers code the call created before the proven code`: UNIT-TEST-LC-STATE-1-S5QDGP.P20
- `goes back on a revert to the code the call had created at its checkpoint, not to none, and keeps the code the call created at a commit`: UNIT-TEST-LC-STATE-1-S5QDGP.P21, UNIT-TEST-LC-STATE-1-S5QDGP.P22
- `drops what the call wrote at a reset, and keeps the proven state`: UNIT-TEST-LC-STATE-1-S5QDGP.P23
- `forgets the proven state and the misses when told the block moved, and keeps what the call wrote`: UNIT-TEST-LC-STATE-1-S5QDGP.P24
- `forgets the proven state when its caches are cleared, and keeps it when the block tag is set`: UNIT-TEST-LC-STATE-1-S5QDGP.P25, UNIT-TEST-LC-STATE-1-S5QDGP.P26
- `refuses to be copied and to serve a proof`: UNIT-TEST-LC-STATE-1-S5QDGP.P27
