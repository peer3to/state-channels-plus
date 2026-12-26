# StateTransitionClassification.test.ts

Test file: [test/evm/StateTransitionClassification.test.ts](../../../../../../test/evm/StateTransitionClassification.test.ts)

## Overview

Compares the canonical local transition (`EvmDiamondStateMachine.stateTransition`, which runs `LocalDisputeExecutor.runStateTransition`, and `replayStateTransition` after a failure) with the manager's `executeStateTransition` on a hardhat chain, each over a machine whose storage already holds the same state. The first test searches locally for the smallest budget a Math machine's `add(1)` passes with, deploys chain machines at one below, equal to and one above it, and checks the chain's verdicts are fail, pass, pass. The second takes that budget over `SetStateLoggingMathStateMachine`, which emits `StateSet` whenever its state is set: `add(1)` in a plain call of its own fails there, the local transition passes with the chain's post-state, and its success callback gets only the transition's `Addition` and `Roster` events. The third runs `leaveChannel` at its smallest passing budget and gets the exit message of the only participant. The fourth counts the state sets of the machine: one from its deployment after a passing transition, two after a double-checked one. The fifth makes setting the state fail and runs an `add(1)` of an address that is not the next writer: the double check's error is thrown and the state stays.

## Tests

- `classifies a transition as the chain does just below, at and above its on-chain cost`: REQ-ENFSM-1-DKJCY2.T1.P2, REQ-ENFSM-1-DKJCY2.T1.P3, INTEGRATION-TEST-ENFSM-1-4MEQ8R.P1, UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-4-P97736.P2
- `double-checks a failed transition as the chain replays it, leaves the chain's post-state and publishes only the transition's events`: UNIT-TEST-EVM-DIAMOND-SM-2-D2B2BG.P6, REQ-ENFSM-1-DKJCY2.T1.P30, UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-4-P97736.P1
- `returns the outbound messages of a transition that passes only in the double check`: UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-4-P97736.P3
- `sets the state again only to double-check a failed transition`: UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-4-P97736.P4
- `throws a local failure of the double check instead of returning an invalid transition`: UNIT-TEST-LOCAL-DISPUTE-EXECUTOR-4-P97736.P5
