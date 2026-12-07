# LightClientRpcProviderErrorAnswers.test.ts

Test file: [test/unit/LightClientRpcProviderErrorAnswers.test.ts](../../../../../../test/unit/LightClientRpcProviderErrorAnswers.test.ts)
Exercises: [LightClientRpcProvider.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/LightClientRpcProvider.ts.md)

## Overview

The suite needs no chain: a scripted node stands behind a `LightClientRpcProvider` on the peer3 chain,
and no read is made. Each case builds the error answer the light client gives a failed call
(`callAnswer` of a local failure) and hands it to the provider's `getRpcError`, which marks it as a
node's same answer is marked. The oracles are the classification and `readChain`: a local out of gas
is the chain's execution failure, not an unlisted answer, and a chain read passes it on unchanged; a
local invalid jump is a `CALL_EXCEPTION` that is no execution failure, and a chain read passes it on
unchanged as a revert. The live light client test proves the same through a real call; this suite
runs in the CI tier.

## Tests

- `marks a call the light client runs out of gas as the chain's execution failure, which a chain read passes on unchanged`: REQ-MIRROR-7-W4ADP7.T1.P61
- `gives a call that hits an invalid jump in the light client as a revert, which a chain read passes on unchanged`: REQ-MIRROR-7-W4ADP7.T1.P61
