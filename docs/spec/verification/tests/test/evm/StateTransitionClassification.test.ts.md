# StateTransitionClassification.test.ts

Test file: [test/evm/StateTransitionClassification.test.ts](../../../../../../test/evm/StateTransitionClassification.test.ts)

## Overview

Compares the canonical local transition (`EvmDiamondStateMachine.stateTransition`, which runs `LocalDisputeExecutor.replayStateTransition`) with the manager's `executeStateTransition` on a hardhat chain, each over a machine whose storage already holds the same state. The first test searches locally for the smallest budget a Math machine's `add(1)` passes with, deploys chain machines at one below, equal to and one above it, and checks the chain's verdicts are fail, pass, pass; it also checks that `add(1)` in a call of its own fails at that budget. The second runs a machine whose `addIfCheap` adds 1 only when reading the number fits in 1,500 gas: the local and chain post-states are equal and the sum is 6, while in a call of its own the sum stays 5.

## Tests

- `classifies a transition as the chain does just below, at and above its on-chain cost`: REQ-ENFSM-1-DKJCY2.T1.P2, REQ-ENFSM-1-DKJCY2.T1.P3, INTEGRATION-TEST-ENFSM-1-4MEQ8R.P1, INV-ENFSM-1-762ACD.T2.P13
- `leaves the chain's post-state after a transition whose result depends on gas`: REQ-ENFSM-1-DKJCY2.T1.P29
