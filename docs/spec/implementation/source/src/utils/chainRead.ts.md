# chainRead.ts

> **Source:** [src/utils/chainRead.ts](../../../../../../src/utils/chainRead.ts)

## Requirements

- [`REQ-MIRROR-7-W4ADP7` (A chain read that gets no answer is no verdict)](../../../../specification/enforcement/local-mirror.md#req-mirror-7-w4adp7)

## UNIT-TEST-CHAIN-READ-1-62SBGC

A read through `readChain` rethrows a revert that carries data, an execution failure the chain lists (out of gas) and a refusal of the chain access, and turns any other failure into a `ChainReadFailedError` that keeps the failure as its cause.

- Setup: Read through a private node's provider whose node answers with a revert that carries data, with -32000, with -32603 and no data, with an out-of-gas message the provider lists, or has no node left to serve; or whose provider was destroyed before the read.
- Oracle: The revert and the listed execution failure reach the caller as the contract exception they are, and the destroyed provider's refusal unchanged; every other failure reaches it as a `ChainReadFailedError` whose cause is the failure.

- [x] `UNIT-TEST-CHAIN-READ-1-62SBGC.P1` — a revert that carries data passes through unchanged
- [x] `UNIT-TEST-CHAIN-READ-1-62SBGC.P2` — a transport failure with no node left to serve becomes a `ChainReadFailedError`
- [x] `UNIT-TEST-CHAIN-READ-1-62SBGC.P3` — a -32000 answer becomes a `ChainReadFailedError`
- [x] `UNIT-TEST-CHAIN-READ-1-62SBGC.P4` — a -32603 answer with no revert data becomes a `ChainReadFailedError`
- [x] `UNIT-TEST-CHAIN-READ-1-62SBGC.P5` — a read on a destroyed chain access passes through unchanged
- [x] `UNIT-TEST-CHAIN-READ-1-62SBGC.P6` — an out-of-gas answer the provider lists passes through as the chain's answer: a `CALL_EXCEPTION`, not a `ChainReadFailedError`, with no second pass
