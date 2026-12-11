# chainRead.ts

> **Source:** [src/utils/chainRead.ts](../../../../../../src/utils/chainRead.ts)

## Requirements

- [`REQ-MIRROR-7-W4ADP7` (A chain read that gets no answer is no verdict)](../../../../specification/enforcement/local-mirror.md#req-mirror-7-w4adp7)
- [`REQ-CHAINOBS-2-2NCSQ3` (One endpoint per request, with failover)](../../../../specification/runtime/chain-observation.md#req-chainobs-2-2ncsq3)
  `chainReadRecheckMaxDelayMs` caps a recheck at four block times as the clock measures them.

## UNIT-TEST-CHAIN-READ-1-62SBGC

A read through `readChain` rethrows a revert that carries data, a node's error answer that the provider does not mark as "cannot answer now" (an execution failure the chain lists, such as out of gas, or an error no rule names that the provider still got after its passes) and a refusal of the chain access, and turns any other failure into a `ChainReadFailedError` that keeps the failure as its cause.

- Setup: Read through a private node's provider whose node answers with a revert that carries data, with -32000 header not found, with another -32000 error, with -32005 limit exceeded, with -32002 resource unavailable, with 4003 unknown block, with -32603 and no data, with an out-of-gas message the provider lists, or has no node left to serve; or whose provider was destroyed before the read.
- Oracle: The revert, the listed execution failure and the other -32000 error reach the caller as the contract exception they are, and the destroyed provider's refusal unchanged; every other failure reaches it as a `ChainReadFailedError` whose cause is the failure.

- [x] `UNIT-TEST-CHAIN-READ-1-62SBGC.P1` — a revert that carries data passes through unchanged
- [x] `UNIT-TEST-CHAIN-READ-1-62SBGC.P2` — a transport failure with no node left to serve becomes a `ChainReadFailedError`
- [x] `UNIT-TEST-CHAIN-READ-1-62SBGC.P3` — a -32000 header not found answer becomes a `ChainReadFailedError`
- [x] `UNIT-TEST-CHAIN-READ-1-62SBGC.P4` — a -32603 answer with no revert data becomes a `ChainReadFailedError`
- [x] `UNIT-TEST-CHAIN-READ-1-62SBGC.P5` — a read on a destroyed chain access passes through unchanged
- [x] `UNIT-TEST-CHAIN-READ-1-62SBGC.P6` — an out-of-gas answer the provider lists passes through as the chain's answer: a `CALL_EXCEPTION`, not a `ChainReadFailedError`, with no second pass
- [x] `UNIT-TEST-CHAIN-READ-1-62SBGC.P7` — a -32000 answer other than header not found passes through unchanged as the node's answer, not as a `ChainReadFailedError`
- [x] `UNIT-TEST-CHAIN-READ-1-62SBGC.P8` — a -32005 limit exceeded answer becomes a `ChainReadFailedError`
- [x] `UNIT-TEST-CHAIN-READ-1-62SBGC.P9` — a -32002 resource unavailable answer becomes a `ChainReadFailedError`
- [x] `UNIT-TEST-CHAIN-READ-1-62SBGC.P10` — a 4003 unknown block answer becomes a `ChainReadFailedError`
- [x] `UNIT-TEST-CHAIN-READ-1-62SBGC.P11` — the recheck cap is four block times as the clock measures them: 12 s on a chain of 3 s blocks
- [x] `UNIT-TEST-CHAIN-READ-1-62SBGC.P12` — the recheck cap is four seconds while the clock measures a block time of 0
