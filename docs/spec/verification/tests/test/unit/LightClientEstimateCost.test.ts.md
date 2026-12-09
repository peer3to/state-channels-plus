# LightClientEstimateCost.test.ts

Test file: [test/unit/LightClientEstimateCost.test.ts](../../../../../../test/unit/LightClientEstimateCost.test.ts)
Exercises: [LightClientRpcProvider.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/LightClientRpcProvider.ts.md)

## Overview

The suite runs the real light client over a reader with no node that proves the accounts a test records, at one block, and counts the proof requests it is asked. The accounts are a chain of four contracts, each calling an application precompile and then the next contract, so that an estimate of the first needs one discovery pass for each contract. The precompile counts the runs that reach it. The oracles are the gas of the same estimate asked again on proven state, the number of times the precompile was reached, and a timer scheduled before the estimate. It needs no node, so it runs in the normal CI tier.

## Tests

- `gives the gas it gives once all the state is proven`: REQ-LC-20-D5P9W5.T1.P14
- `simulates it at the chain's prices once, not in every pass`: REQ-LC-20-D5P9W5.T1.P15
- `lets the event loop run other work before it ends`: REQ-LC-20-D5P9W5.T1.P16
- `prices the storage a run touches where no Buffer global exists, as in a browser thread without a shim`: REQ-LC-20-D5P9W5.T1.P17
