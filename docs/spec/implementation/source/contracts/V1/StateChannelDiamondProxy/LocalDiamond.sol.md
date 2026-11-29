# LocalDiamond.sol

> **Source:** [contracts/V1/StateChannelDiamondProxy/LocalDiamond.sol](../../../../../../../contracts/V1/StateChannelDiamondProxy/LocalDiamond.sol)

## Requirements

- [`INV-MIRROR-1-VAF778` (Single implementation)](../../../../../specification/enforcement/local-mirror.md#inv-mirror-1-vaf778)
- [`REQ-MIRROR-1-XCY9CB` (Constrained equivalence)](../../../../../specification/enforcement/local-mirror.md#req-mirror-1-xcy9cb)
- [`REQ-MIRROR-2-E9F3TM` (Unconditional replication)](../../../../../specification/enforcement/local-mirror.md#req-mirror-2-e9f3tm)
- [`REQ-MIRROR-4-H9C4YS` (Local-first evaluation, adverse answer confirmed)](../../../../../specification/enforcement/local-mirror.md#req-mirror-4-h9c4ys)

## UNIT-TEST-LOCAL-DIAMOND-1-PJE47M

Mirror replication

- Setup: Replay event sequences incl. duplicates and the open event; apply inbound blocks again and out of height order; a real join replayed after the open; a mirrored on-chain slash, or a dispute window created by `onDisputeCommitted` or `persistDisputeWindow`, followed by `onChannelStorageCleared`
- Oracle: Idempotent convergence with on-chain state; an inbound block is stored once and the inbound head with its deposit total never moves back; the mirror's pending set equals the chain's; storage clearing deletes the mirrored slashes, every mirrored dispute window and the inbound blocks from the named block down

- [x] `UNIT-TEST-LOCAL-DIAMOND-1-PJE47M.P1` — event replay convergence
- [x] `UNIT-TEST-LOCAL-DIAMOND-1-PJE47M.P2` — duplicate idempotence
- [x] `UNIT-TEST-LOCAL-DIAMOND-1-PJE47M.P3` — replaying the open transaction's `InboundMessagesProcessed` and `ChannelOpened`, in either order, stores the genesis inbound block once and leaves the inbound head, its height and the deposit total at the genesis snapshot's values; `ChannelOpened` alone stores no inbound block
- [x] `UNIT-TEST-LOCAL-DIAMOND-1-PJE47M.P4` — `onInboundMessagesProcessed` with a block it already stores, the head block or an older one, is a no-op: no revert, the inbound head and its deposit total stay
- [x] `UNIT-TEST-LOCAL-DIAMOND-1-PJE47M.P7` — `onChannelStorageCleared` naming a block an earlier clearing already deleted (a later advance with the same head) deletes nothing; the head block, the inbound head and its deposit total stay
- [x] `UNIT-TEST-LOCAL-DIAMOND-1-PJE47M.P5` — `onInboundMessagesProcessed` with an older block after a newer one stores the older block; the inbound head and its deposit total stay at the newer block
- [x] `UNIT-TEST-LOCAL-DIAMOND-1-PJE47M.P6` — `onChannelStorageCleared` deletes inbound blocks from the first pruned block the event names and keeps the blocks above it; the inbound head and its deposit total stay
- [x] `UNIT-TEST-LOCAL-DIAMOND-1-PJE47M.P8` — replaying the open and then a real join's `InboundMessagesProcessed` leaves the mirror's pending set equal to the chain's: exactly the joiner
- [x] `UNIT-TEST-LOCAL-DIAMOND-1-PJE47M.P9` — `onChannelStorageCleared` deletes the mirrored on-chain slashes
- [x] `UNIT-TEST-LOCAL-DIAMOND-1-PJE47M.P10` — `onChannelStorageCleared` after `onDisputeCommitted` created a window deletes that window: the fork is no longer disputed and keeps no commitment
- [x] `UNIT-TEST-LOCAL-DIAMOND-1-PJE47M.P11` — `onChannelStorageCleared` after `persistDisputeWindow` created a window deletes that window
- [x] `UNIT-TEST-LOCAL-DIAMOND-1-PJE47M.P12` — a fork disputed again after an earlier `onChannelStorageCleared` gets a new window, and the next clearing deletes it

## UNIT-TEST-LOCAL-DIAMOND-2-G8M3VQ

Genesis deposit mirror

- Setup: Audit honest and altered disputes after a channel opens with nonzero deposits
- Oracle: Honest replay passes the balance invariant; changing the deposit total produces the matching fraud proof

- [x] `UNIT-TEST-LOCAL-DIAMOND-2-G8M3VQ.P1` — honest nonzero genesis deposits pass
- [ ] `UNIT-TEST-LOCAL-DIAMOND-2-G8M3VQ.P2` — altered nonzero genesis deposits fail

## UNIT-TEST-LOCAL-DIAMOND-3-H2MQE5

Gas-capped dispute computation

- Setup: Deploy a local diamond with a chosen dispute execution gas limit over a seeded state and call the dispute output computations
- Oracle: An exhausted budget reverts `ErrorDisputeExecutionOutOfGas`, never an empty revert or a result; within the budget the result is the facet's own and the output snapshot lists the output state's participants

- [x] `UNIT-TEST-LOCAL-DIAMOND-3-H2MQE5.P1` — a budget too small for the computation reverts `ErrorDisputeExecutionOutOfGas`
- [x] `UNIT-TEST-LOCAL-DIAMOND-3-H2MQE5.P2` — within the default budget `computeDisputeOutputSnapshotData` hashes the state `computeDisputeOutputState` returns and lists the participants of that output state (a removed participant is gone, order kept)
- [x] `UNIT-TEST-LOCAL-DIAMOND-3-H2MQE5.P3` — a facet failure with revert data inside the budget is re-thrown with that data unchanged
- [x] `UNIT-TEST-LOCAL-DIAMOND-3-H2MQE5.P4` — an out-of-gas inside a nested state-machine call, where the facet keeps the 1/64 of the forwarded gas it did not pass on, reverts `ErrorDisputeExecutionOutOfGas`
- [x] `UNIT-TEST-LOCAL-DIAMOND-3-H2MQE5.P5` — an empty revert inside the budget stays an empty revert and is not relabeled `ErrorDisputeExecutionOutOfGas`
