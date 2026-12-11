# chainRead.test.ts

Test file: [test/utils/chainRead.test.ts](../../../../../../test/utils/chainRead.test.ts)
Exercises: [chainRead.ts](../../../../implementation/source/src/utils/chainRead.ts.md)

## Overview

Each case reads through a private test node's provider with one node behind a proxy that stages one kind of
answer: a revert that carries data, a -32000 header not found answer, another -32000 answer, a -32005 limit exceeded answer, a listed out of gas answer, a -32002 resource unavailable answer, a 4003 unknown block answer, a -32603 answer with no revert data, a cut node with
reconnecting stopped, or a provider destroyed before the read. The read goes through `readChain`; the case checks what reaches the caller. The revert,
the listed out of gas and the other -32000 answer (after the provider's three passes) arrive as the contract exception they are, and the destroyed provider's refusal arrives unchanged. Every other
failure arrives as a `ChainReadFailedError` whose cause is the failure.

## Tests

- `a revert that carries data passes through unchanged`: UNIT-TEST-CHAIN-READ-1-62SBGC.P1, REQ-MIRROR-7-W4ADP7.T1.P1
- `a transport fault with no node left to serve becomes a ChainReadFailedError that keeps its cause`: UNIT-TEST-CHAIN-READ-1-62SBGC.P2, REQ-MIRROR-7-W4ADP7.T1.P2
- `a -32000 header not found answer becomes a ChainReadFailedError that keeps its cause`: UNIT-TEST-CHAIN-READ-1-62SBGC.P3, REQ-MIRROR-7-W4ADP7.T1.P3
- `a -32000 answer other than header not found is the node's answer and passes through unchanged`: UNIT-TEST-CHAIN-READ-1-62SBGC.P7, REQ-MIRROR-7-W4ADP7.T1.P56
- `a -32005 limit exceeded answer becomes a ChainReadFailedError that keeps its cause`: UNIT-TEST-CHAIN-READ-1-62SBGC.P8, REQ-MIRROR-7-W4ADP7.T1.P57
- `an out of gas answer the provider lists is the chain's answer and passes through unchanged`: UNIT-TEST-CHAIN-READ-1-62SBGC.P6, REQ-MIRROR-7-W4ADP7.T1.P58
- `a -32002 resource unavailable answer becomes a ChainReadFailedError that keeps its cause`: UNIT-TEST-CHAIN-READ-1-62SBGC.P9, REQ-MIRROR-7-W4ADP7.T1.P59
- `a 4003 unknown block answer becomes a ChainReadFailedError that keeps its cause`: UNIT-TEST-CHAIN-READ-1-62SBGC.P10, REQ-MIRROR-7-W4ADP7.T1.P60
- `a -32603 answer without revert data becomes a ChainReadFailedError that keeps its cause`: UNIT-TEST-CHAIN-READ-1-62SBGC.P4, REQ-MIRROR-7-W4ADP7.T1.P4
- `a read on a destroyed chain access passes through unchanged`: UNIT-TEST-CHAIN-READ-1-62SBGC.P5, REQ-MIRROR-7-W4ADP7.T1.P19
- `caps a recheck at four block times as the clock measures them: 12 s on a chain of 3 s blocks`: UNIT-TEST-CHAIN-READ-1-62SBGC.P11, REQ-CHAINOBS-2-2NCSQ3.T1.P41
- `caps a recheck at four seconds while the clock measures a block time of 0`: UNIT-TEST-CHAIN-READ-1-62SBGC.P12, REQ-CHAINOBS-2-2NCSQ3.T1.P42
