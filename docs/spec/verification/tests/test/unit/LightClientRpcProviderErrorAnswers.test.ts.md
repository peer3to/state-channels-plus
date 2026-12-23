# LightClientRpcProviderErrorAnswers.test.ts

Test file: [test/unit/LightClientRpcProviderErrorAnswers.test.ts](../../../../../../test/unit/LightClientRpcProviderErrorAnswers.test.ts)
Exercises: [LightClientRpcProvider.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/LightClientRpcProvider.ts.md)

## Overview

The suite needs no chain: a scripted node stands behind a `LightClientRpcProvider` on the peer3 chain,
and no read is made. Each case builds the error answer the light client gives a failed call
(`callAnswer` of a local failure) and hands it to the provider's `getRpcError`, which marks it as a
node's same answer is marked. The oracle is the classification: a local out of gas is the chain's
execution failure and not an unlisted answer; a local invalid jump is a `CALL_EXCEPTION` that is
neither. Each case covers one half of `REQ-MIRROR-7-W4ADP7.T1.P61`; the live light client test covers
it in full through real calls. This suite runs in the CI tier.

## Tests

- `marks a call the light client runs out of gas as the chain's execution failure, an answer the provider passes on`: none
- `gives a call that hits an invalid jump in the light client as a revert, an answer the provider passes on`: none
