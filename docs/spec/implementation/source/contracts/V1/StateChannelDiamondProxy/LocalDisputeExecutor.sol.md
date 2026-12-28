# LocalDisputeExecutor.sol

> **Source:** [contracts/V1/StateChannelDiamondProxy/LocalDisputeExecutor.sol](../../../../../../../contracts/V1/StateChannelDiamondProxy/LocalDisputeExecutor.sol)
>
> **Replaces:** `contracts/V1/StateChannelDiamondProxy/LocalDiamond.sol`

## Requirements

- [`INV-MIRROR-1-VAF778` (Single implementation)](../../../../../specification/enforcement/local-mirror.md#inv-mirror-1-vaf778)
- [`REQ-MIRROR-1-XCY9CB` (Constrained equivalence)](../../../../../specification/enforcement/local-mirror.md#req-mirror-1-xcy9cb)
- [`REQ-MIRROR-4-YFM94G` (Local evaluation is funded and fails loudly)](../../../../../specification/enforcement/local-mirror.md#req-mirror-4-yfm94g)
- [`REQ-ENFSM-1-DKJCY2` (Injected context, bounded gas)](../../../../../specification/enforcement/execution-and-consumer.md#req-enfsm-1-dkjcy2)

## UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-1-DQQPHH

Genesis deposits

- Setup: Audit honest and altered disputes after a channel opens with nonzero deposits
- Oracle: Honest replay passes the balance invariant; changing the deposit total produces the matching fraud proof

- [x] `UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-1-DQQPHH.P1` — honest nonzero genesis deposits pass
- [ ] `UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-1-DQQPHH.P2` — altered nonzero genesis deposits fail

## UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-2-C88SAJ

Gas-capped dispute computation and plain facet delegation

- Setup: Deploy a local dispute executor with a chosen dispute execution gas limit over a seeded state and call the dispute output computations; call the delegating verifications (`reduceOutputToSnapshotData`, `isInvalidBlockStructureInStateProof`) over inputs the facets accept and reject
- Oracle: An exhausted budget reverts `ErrorDisputeExecutionOutOfGas`, never an empty revert or a result; within the budget the result is the facet's own and the output snapshot lists the output state's participants; a delegating verification answers as the facet does and re-throws the facet's revert bytes unchanged

- [x] `UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-2-C88SAJ.P1` — a budget too small for the computation reverts `ErrorDisputeExecutionOutOfGas`
- [x] `UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-2-C88SAJ.P2` — within the default budget `computeDisputeOutputSnapshotData` hashes the state `computeDisputeOutputState` returns and lists the participants of that output state (a removed participant is gone, order kept)
- [x] `UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-2-C88SAJ.P3` — a facet failure with revert data inside the budget is re-thrown with that data unchanged
- [x] `UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-2-C88SAJ.P4` — an out-of-gas inside a nested state-machine call, where the facet keeps the 1/64 of the forwarded gas it did not pass on, reverts `ErrorDisputeExecutionOutOfGas`
- [x] `UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-2-C88SAJ.P5` — an empty revert inside the budget stays an empty revert and is not relabeled `ErrorDisputeExecutionOutOfGas`
- [x] `UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-2-C88SAJ.P6` — `reduceOutputToSnapshotData` re-throws the facet's revert bytes unchanged
- [x] `UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-2-C88SAJ.P7` — `isInvalidBlockStructureInStateProof` reports a linked, authentic block chain valid
- [x] `UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-2-C88SAJ.P8` — `isInvalidBlockStructureInStateProof` reports a block whose link to its predecessor is broken invalid

## UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-3-RMWJ6M

Local surface and outbound verification

- Setup: Read the executor's generated ABI; deploy the executor through the production factory into a local VM and call `verifyOutboundMessageBlocks` over empty and one-block runs between factory-built snapshots
- Oracle: The ABI holds exactly the nine functions that run the state machine and no chain getter; an empty run between equal snapshots is valid, a run whose message balances sum to the upper snapshot's withdrawals is valid through the state machine, and a run that does not reach the upper snapshot's outbound head is invalid

- [x] `UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-3-RMWJ6M.P1` — the ABI declares exactly the nine functions that run the state machine
- [x] `UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-3-RMWJ6M.P2` — the ABI declares no chain getter such as `getStateSnapshot` or `getParticipants`
- [x] `UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-3-RMWJ6M.P3` — an empty outbound run between equal snapshots is valid
- [x] `UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-3-RMWJ6M.P4` — an outbound run whose message balances sum to the upper snapshot's total withdrawals is valid
- [x] `UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-3-RMWJ6M.P5` — an outbound run that does not reach the upper snapshot's outbound head is invalid

## UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-4-P97736

Local transition, plain and as the chain replays it

- Setup: Through `EvmDiamondStateMachine.stateTransition`, run transitions over a local machine whose budget is the smallest one the transition passes with, so the plain run fails and `replayStateTransition` decides, and one below it
- Oracle: `runStateTransition` fails where only the first access to the state's slots makes the transition too expensive; `replayStateTransition` gives the verdict and post-state of the manager's replay, emits `StateTransitionStarted` between setting the state and the transition, and returns the transition's messages
- Specification: [`REQ-ENFSM-1-DKJCY2` (Injected context, bounded gas)](../../../../../specification/enforcement/execution-and-consumer.md#req-enfsm-1-dkjcy2)
- Specification tests: [`REQ-ENFSM-1-DKJCY2.T1`](../../../../../specification/enforcement/execution-and-consumer.md#req-enfsm-1-dkjcy2.t1)

- [x] `UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-4-P97736.P1` — a transition that fails the plain run at the on-chain cost passes the replay with the chain's post-state, and its events follow the marker
- [x] `UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-4-P97736.P2` — one gas below the on-chain cost both runs fail
- [x] `UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-4-P97736.P3` — the replay returns the transition's outbound messages
- [x] `UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-4-P97736.P4` — a transition that passes the plain run does not set the state again; a double-checked one sets it once
- [x] `UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-4-P97736.P5` — a failure of the replay outside the transition is thrown, not a verdict, and leaves the state unchanged
