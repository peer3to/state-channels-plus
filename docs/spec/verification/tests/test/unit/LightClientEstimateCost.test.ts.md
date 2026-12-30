# LightClientEstimateCost.test.ts

Test file: [test/unit/LightClientEstimateCost.test.ts](../../../../../../test/unit/LightClientEstimateCost.test.ts)
Exercises: [LightClientRpcProvider.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/LightClientRpcProvider.ts.md)

## Overview

The suite runs the real light client over a reader with no node that proves the accounts a test records, at one block, and counts the proof requests it is asked. The accounts are a chain of four contracts, each calling an application precompile and then the next contract, so that an estimate of the first finds the state of one more contract missing at each step. The precompile counts the runs that reach it. The oracles are the gas of the same estimate asked again on proven state, and the number of times the precompile was reached. One case estimates 17 contracts that each give all their gas to the next, and calls them with the estimate and 10% and with the signers' headroom. It needs no node, so it runs in the normal CI tier.

## Tests

- `gives the gas it gives once all the state is proven`: REQ-LC-20-D5P9W5.T1.P14
- `runs it once, however much of its state is proven while it runs`: REQ-LC-20-D5P9W5.T1.P15
- `gives gas that is short for 16 levels of calls, which each keep 1/64 back, and enough with the signers' headroom`: REQ-LC-20-D5P9W5.T1.P25
- `prices the storage a run touches where no Buffer global exists, as in a browser thread without a shim`: REQ-LC-20-D5P9W5.T1.P17
