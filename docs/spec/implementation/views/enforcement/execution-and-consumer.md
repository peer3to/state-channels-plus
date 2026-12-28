# Execution and Consumer Adapter — Implementation

> **Specification subject:** [Execution and consumer adapter](../../../specification/enforcement/execution-and-consumer.md)

## INTEGRATION-TEST-ENFSM-1-4MEQ8R

Local and on-chain transition agreement

- Setup: A machine holding a state in the local EVM, evaluated through `EvmDiamondStateMachine.stateTransition` (which runs `LocalDisputeExecutor.runStateTransition` on `ContractExecutor`, and `replayStateTransition` after a failure), with its budget searched around the cost of `add(1)`; the manager's `executeStateTransition` on chain over a machine holding the same state.
- Oracle: The local evaluation gives the verdict the manager's replay gives at each budget.

- [x] `INTEGRATION-TEST-ENFSM-1-4MEQ8R.P1` — the local evaluation passes and fails at the same budgets as the manager's replay

## Gaps

- [`INV-ENFSM-1-762ACD` (Replay from supplied state only)](../../../specification/enforcement/execution-and-consumer.md#inv-enfsm-1-762acd)
  Partial: `executeStateTransition` prices writes inside the budget by what the shared machine stored before the replay; any account can write it, directly or through a replay in any channel, so two replays of the same pair over different leftover storage can differ near the limit or for a transition that catches an inner out-of-gas ([`FIND-ENFSM-GAS-1-1PBRMH`](../../../audit/open-findings.md#find-enfsm-gas-1-1pbrmh)).
