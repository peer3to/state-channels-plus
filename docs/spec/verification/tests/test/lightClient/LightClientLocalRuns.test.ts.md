# LightClientLocalRuns.test.ts

Test file: [test/lightClient/LightClientLocalRuns.test.ts](../../../../../../test/lightClient/LightClientLocalRuns.test.ts)
Exercises: [LightClient.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/lightClient/LightClient.ts.md)

## Overview

The suite runs calls through the SDK's chain access over a peer3 node of its own whose answer depends
on how the EVM runs them: a sub-call that writes and reverts, transient storage, a contract created
before a sub-call reverts, a contract created in a frame that reverts, code over the size limit, the
addresses where later hardforks put precompiles, a call that passes its value on, calls that need two and three storage slots no push holds, and calls that read many slots of a contract the pushes hold whole. The oracles are the node's own answer to the same call, and for the slots the requests the proxy saw, the counts and the warning. It runs only with `--lc-tests`.

## Tests

- `keeps nothing a reverted sub-call wrote, as the node runs it`: REQ-LC-1-JT5PKT.T1.P11
- `runs a call that carries value to an account that holds some, and answers the balances the node answers`: REQ-LC-21-6C48MG.T1.P35
- `clears transient storage between calls`: REQ-LC-1-JT5PKT.T1.P12
- `runs a contract the call created, also after a sub-call reverted`: REQ-LC-1-JT5PKT.T1.P13
- `leaves no code where a frame that reverted created a contract`: REQ-LC-1-JT5PKT.T1.P14
- `refuses code over the size limit and runs only the precompiles the chain serves, as the node does`: REQ-LC-1-JT5PKT.T1.P15
- `asks the node to prove two slots of a call, one in each request, has the node run a call that needs a third, and logs the three`: REQ-LC-9-KWXV43.T1.P29, REQ-LC-9-KWXV43.T1.P30
- `has the node run an estimate that needs a third slot, and logs the three`: REQ-LC-9-KWXV43.T1.P34
- `runs a call that needs many slots of a contract followed whole from the pushes alone, slots no log named and empty ones included`: REQ-LC-24-FWD539.T1.P3
