# Clock.test.ts

Test file: [test/Clock.test.ts](../../../../../test/Clock.test.ts)
Exercises: [Clock.ts](../../../implementation/source/src/Clock.ts.md)

## Overview

The suite drives the `Clock` singleton against the real in-process Hardhat network — no mocks —
through its public surface: `Clock.init`, `Clock.getBlockchainTime`,
`Clock.getAverageOnChainBlockTime`, and `Clock.ownsProvider`, using `ethers.provider` plus extra
`BrowserProvider` instances over the same node. It asserts four lifecycle properties: overlapping
`init` calls with the same provider are idempotent (same block number, non-negative average block
time), a different provider replaces the previous owner and serves live reads, a failed
replacement with a destroyed provider throws without taking ownership and a later live provider
recovers, and racing inits with two distinct providers settle on exactly one owner that still
serves reads. Oracles are `ownsProvider` booleans and live `blockNumber` reads after each
transition. Out of scope: skew bounds and deadline semantics. The four tests map to the initialization and
handover component permutations. The make-before-break case in which reads continue while a
replacement synchronization is still pending remains unassigned. Three cases init on a private
in-process chain whose genesis has timestamp 0, as on the parachain, with 1 or 4 blocks mined 2 s
apart, or 15 blocks whose first four intervals are 10 s and last ten 2 s; the oracle is
`getAverageOnChainBlockTime`: 2 s for 4 and 15 blocks (the genesis interval is never measured, and
15 blocks average only their last ten), 0 for one block past genesis. Two more cases read
`getBlockSpanMs(3)` on the 4-block chain (6000 ms) and on the chain one block past genesis
(3000 ms, one second per unmeasured block).

One more case on the 4-block chain checks that the block the synchronization read is kept: its
timestamp and number equal the chain's latest block.

Fourteen cases drive the clock model on a private chain whose new blocks the provider polls every
100 ms, mining blocks at chosen timestamps (the chain is the test's own); the exact-boundary cases mine at the start of a wall second and announce the block at once, so the Clock checks it within that second. A start on a
head that is 6 s old with a block mined one second in ends in under 2.5 s with an adjustment within
one second of zero; when the node cannot serve that block's read, the start lasts past the next
block (2.4 s or more) and takes it. On 6 s blocks with a head 8 s old, the start ends between 10 and 11.5 s with an adjustment of −7 or less. With no block, the start lasts at least the two 2 s intervals and
keeps the head's adjustment (−5 or less), and a block mined at the wall clock then brings it within
one second of zero and the clock at least 5 s forward. A fresh start keeps adjustment 0 without
waiting, a block one second ahead leaves it, and a block five ahead moves it to 4 or 5 (one second of announcement slack). On 1 s blocks, +1
leaves the adjustment and +2 moves it to 2; −2 leaves it and −3 moves it to −3. On a chain one block
past genesis (no block time), +1 leaves it and +2 moves it by 2. A block 3 s or more behind the clock, mined 2 s after the last read, moves the adjustment back while `getTimeInSeconds` holds the time of the correction (2 s past that read, not the read itself), then follows
`wallClock + adjustment` once that passes it. After `releaseProvider`, a block that moved the
adjustment before no longer does; a replaced provider has no block listener left and its blocks leave the adjustment, while the replacement's move it. A start whose provider is destroyed during its wait fails, and the previous
owner stays.

## Tests

- `initializes idempotently when real-provider calls overlap`: UNIT-TEST-CLOCK-1-6K546K.P1
- `re-initializes when a different provider arrives`: UNIT-TEST-CLOCK-1-6K546K.P2
- `recovers with a live provider after a failed replacement`: UNIT-TEST-CLOCK-1-6K546K.P3
- `measures a young chain's block time without its zero-timestamp genesis`: UNIT-TEST-CLOCK-AVERAGE-1-6PDVR0.P1
- `measures no block time on a chain one block past genesis`: UNIT-TEST-CLOCK-AVERAGE-1-6PDVR0.P2
- `measures an older chain's block time over its last ten blocks`: UNIT-TEST-CLOCK-AVERAGE-1-6PDVR0.P3
- `spans blocks at the measured block time`: UNIT-TEST-CLOCK-AVERAGE-1-6PDVR0.P4
- `keeps the latest block its synchronization read`: UNIT-TEST-CLOCK-AVERAGE-1-6PDVR0.P6
- `spans blocks at one second each before a block time is measured`: UNIT-TEST-CLOCK-AVERAGE-1-6PDVR0.P5
- `settles overlapping different-provider initializations on one live owner`: UNIT-TEST-CLOCK-1-6K546K.P5
- `destroys a released provider once a replacement takes over`: UNIT-TEST-CLOCK-RELEASE-1-B836QF.P1
- `keeps a replaced provider its runtime still owns`: UNIT-TEST-CLOCK-RELEASE-1-B836QF.P2
- `takes its adjustment from the next block when it starts on a stale head`: REQ-TIME-7-P2RMVT.T1.P2, REQ-TIME-7-P2RMVT.T1.P14
- `neither corrects nor ends a stale start on a failed block read, and takes the next block`: REQ-TIME-7-P2RMVT.T1.P13
- `keeps a stale head's adjustment when no block comes within two block intervals and moves forward on the next block`: REQ-TIME-7-P2RMVT.T1.P3, REQ-TIME-7-P2RMVT.T1.P4
- `waits at most ten seconds for a new block when two block intervals are longer`: REQ-TIME-7-P2RMVT.T1.P15
- `keeps the wall clock on a fresh head and leaves it for a new block within one block interval`: REQ-TIME-7-P2RMVT.T1.P1, REQ-TIME-7-P2RMVT.T1.P5
- `moves forward for a block more than one block interval ahead of it, not for one exactly one ahead`: REQ-TIME-7-P2RMVT.T1.P9
- `moves back for a block more than two block intervals behind it, not for one exactly two behind`: REQ-TIME-7-P2RMVT.T1.P10
- `takes one second as the block interval on a chain one block past genesis`: REQ-TIME-7-P2RMVT.T1.P11
- `holds its time instead of going back when a new block is more than two block intervals behind it, until the wall clock passes it`: REQ-TIME-7-P2RMVT.T1.P6, REQ-TIME-7-P2RMVT.T1.P12
- `stops checking new blocks once its provider is released`: REQ-TIME-7-P2RMVT.T1.P7
- `stops checking a replaced provider's blocks`: UNIT-TEST-CLOCK-RELEASE-1-B836QF.P3
- `fails a start whose provider is destroyed while it waits for a new block, and keeps the previous owner`: UNIT-TEST-CLOCK-1-6K546K.P6
