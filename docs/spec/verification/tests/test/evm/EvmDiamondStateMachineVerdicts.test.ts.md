# EvmDiamondStateMachineVerdicts.test.ts

Test file: [test/evm/EvmDiamondStateMachineVerdicts.test.ts](../../../../../../test/evm/EvmDiamondStateMachineVerdicts.test.ts)
Exercises: [EvmDiamondStateMachine.ts](../../../../implementation/source/src/evm/EvmDiamondStateMachine.ts.md)

## Overview

The suite checks that only a failure inside the machine, within the transition's full budget, is an
invalid state transition, through `EvmDiamondStateMachine.stateTransition` over a Math machine
(`deployMathMachine` and `createDiamondStateMachine` in `test/fixtures/LocalEvmCallGas.fixture.ts`)
on a real executor: an inline `ContractExecutor`, or an SDK-owned executor
(`createSdkOwnedExecutor`) whose next `executeCall` request is corrupted
(`corruptNextSdkExecutorRequest`). A `leaveChannel` by the only participant passes with one exit
message naming it and leaves no participants. An `add(1)` with 4 MiB of extra input exhausts the
call's own frame and is thrown as a local EVM failure with the sum unchanged. An `add(1)` by an
address that is not the next writer returns `success: false` with no messages and the sum unchanged.
A machine whose 17M budget needs more than the executor's default call gas throws
`ErrorInsufficientGasForStateTransition`, and the corrupted executor request throws an error without
the revert marker; in both the sum stays 0. Over `SetStateLoggingMathStateMachine`, which emits
`StateSet` whenever its state is set, a passing `add(1)` hands its success callback only the
transition's `Addition` and `Roster` events.

## Tests

- `stateTransition returns a passing transition's messages and leaves its state`: UNIT-TEST-EVM-DIAMOND-SM-2-D2B2BG.P4
- `stateTransition throws an out-of-gas of the call's own frame instead of returning an invalid transition`: UNIT-TEST-EVM-DIAMOND-SM-2-D2B2BG.P5, REQ-ENFSM-1-DKJCY2.T1.P14
- `stateTransition returns an invalid transition for a transition that reverts`: UNIT-TEST-EVM-DIAMOND-SM-2-D2B2BG.P1, REQ-ENFSM-1-DKJCY2.T1.P16
- `stateTransition throws a refusal to run under-funded instead of returning an invalid transition`: UNIT-TEST-EVM-DIAMOND-SM-2-D2B2BG.P2
- `stateTransition throws a failed executor connection instead of returning an invalid transition`: UNIT-TEST-EVM-DIAMOND-SM-2-D2B2BG.P3, REQ-ENFSM-1-DKJCY2.T1.P15
- `stateTransition publishes only the events of the transition, not those of setting its state`: UNIT-TEST-EVM-DIAMOND-SM-2-D2B2BG.P6, REQ-ENFSM-1-DKJCY2.T1.P30
