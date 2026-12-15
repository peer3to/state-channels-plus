# AStateMachineManagerOnly.t.sol

Test file: [test/V1/AStateMachineManagerOnly.t.sol](../../../../../../test/V1/AStateMachineManagerOnly.t.sol)
Exercises: [AStateMachine.sol](../../../../implementation/source/contracts/V1/AStateMachine.sol.md), [StateChannelManagerProxy.sol](../../../../implementation/source/contracts/V1/StateChannelDiamondProxy/StateChannelManagerProxy.sol.md)

## Overview

A Foundry suite for the rule that only the manager writes its machine's state. It deploys the
`DiamondHarness` manager over a Math machine, which the manager's constructor binds. Binding it
again from another account reverts with `ErrorStateChannelManagerAlreadyBound`. Each entry point
that writes the machine's state (`setState`, `getNextToWriteOf`, `stateTransition`,
`processInboundMessage`, `joinChannel`, `slashParticipant`, `removeParticipant`), called from
another account, reverts with `ErrorOnlyStateChannelManager` naming that account, and so does a
direct call of the application transition `add(1)` from another account, both over a state with
participants and over one with none (where the turn check alone would pass). The manager's
`executeStateTransition` (pranked as the diamond, as its fraud-proof facets call it) still sets the
state and runs `add(1)`, and the machine holds the sum 1 afterwards. A fresh Math machine no manager
is bound to takes `setState` from any account.

## Tests

- `test_constructor_bindsTheMachineToTheManager`: INV-ENFSM-1-762ACD.T2.P1
- `test_setState_rejectsAnOutsider`: INV-ENFSM-1-762ACD.T2.P2
- `test_getNextToWriteOf_rejectsAnOutsider`: INV-ENFSM-1-762ACD.T2.P3
- `test_stateTransition_rejectsAnOutsider`: INV-ENFSM-1-762ACD.T2.P4
- `test_processInboundMessage_rejectsAnOutsider`: INV-ENFSM-1-762ACD.T2.P5
- `test_joinChannel_rejectsAnOutsider`: INV-ENFSM-1-762ACD.T2.P6
- `test_slashParticipant_rejectsAnOutsider`: INV-ENFSM-1-762ACD.T2.P7
- `test_removeParticipant_rejectsAnOutsider`: INV-ENFSM-1-762ACD.T2.P8
- `test_executeStateTransition_managerStillWritesTheMachine`: INV-ENFSM-1-762ACD.T2.P9
- `test_setState_unboundMachineAcceptsAnyCaller`: INV-ENFSM-1-762ACD.T2.P10
- `test_add_rejectsAnOutsider`: INV-ENFSM-1-762ACD.T2.P11
- `test_add_rejectsAnOutsiderWhenTheStateHasNoParticipants`: INV-ENFSM-1-762ACD.T2.P12
