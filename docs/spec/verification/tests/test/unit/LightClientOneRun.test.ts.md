# LightClientOneRun.test.ts

Test file: [test/unit/LightClientOneRun.test.ts](../../../../../../test/unit/LightClientOneRun.test.ts)
Exercises: [LightClient.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/lightClient/LightClient.ts.md)

## Overview

The suite runs the real `LightClient` over a reader with no node whose proofs of one contract the test holds and settles. The contract's code reads the slot its input names, or calls a counted application precompile and then adds two slots. Four cases push recorded blocks to a followed channel, two of them while a call waits. One case calls through a contract that tolerates a failed sub-call, and one gives the light client a block time of 20 ms and withholds a proof past the limit. The oracles are the calls' answers and the block each was made at, the number of times the precompile was reached, and the requests the reader saw with their blocks. It needs no node, so it runs in the normal CI tier.

## Tests

- `run the EVM once, also when the account called and two slots are proven while they run`: REQ-LC-9-KWXV43.T1.P17
- `read all their state at the block they started at while pushes move on, and a call made meanwhile reads the newer block`: REQ-LC-16-SH35JZ.T1.P4
- `take what the pushed partition proves from it and ask the node for the rest, again at a newer block`: REQ-LC-9-KWXV43.T1.P19
- `do not hold up another call while they wait for a proof, and each of many calls at once answers with its own state`: REQ-LC-16-SH35JZ.T1.P3
- `fail with the proof's own error when a proof they wait for is refused, and the next call asks again and answers`: REQ-LC-9-KWXV43.T1.P18
- `read what a partition pushed at their block from it after it moved on, and ask the node for none of it`: REQ-LC-9-KWXV43.T1.P22
- `fail as a whole when a proof is refused inside a sub-call whose failure the caller tolerates, and the next call answers`: REQ-LC-9-KWXV43.T1.P23
- `fail once they have waited four block times for proofs, and a later call answers`: REQ-LC-3-W7RRHM.T1.P5
- `forget what they had proven at a block once a call runs at another one`: UNIT-TEST-LC-16-1FGQ6W.P1
