# ContractExecutor.test.ts

Test file: [test/evm/ContractExecutor.test.ts](../../../../../../test/evm/ContractExecutor.test.ts)
Exercises: [ContractExecutor.ts](../../../../implementation/source/src/evm/contractExecutor/ContractExecutor.ts.md)

## Overview

Covers inline execution, dedicated Node workers, supplied and runtime clocks, a dedicated worker following the runtime Clock forward onto a new block (on a private chain with 1 s blocks), a replacement Clock on an 8 s old head whose time is behind the worker's last read, and a closed worker that a later correction and replacement leave alone, constructor time, simulation rollback, the factory before Clock initialization, and each call as one transaction: journal bookkeeping that stays
bounded, cold slots, a warm origin, target, built-in precompiles and custom precompile in every call,
and the unwinding of a call an EVM-thrown error ended.

## Tests

- `should successfully execute a call to get a value`: none
- `should successfully execute a call to set a value`: none
- `should successfully set state using bytes`: none
- `should return RPC-style logs`: none
- `should simulate a mutating call without persisting it`: none
- `keeps the EVM journal the same size over many calls and simulations`: UNIT-TEST-CONTRACT-EXECUTOR-4-77QXWA.P1, UNIT-TEST-CONTRACT-EXECUTOR-4-77QXWA.P2
- `starts every call with the slots an earlier call read cold`: UNIT-TEST-CONTRACT-EXECUTOR-4-77QXWA.P3, REQ-ENFSM-1-DKJCY2.T1.P27
- `starts every call with its origin, its target and the built-in precompiles warm`: UNIT-TEST-CONTRACT-EXECUTOR-4-77QXWA.P4, REQ-ENFSM-1-DKJCY2.T1.P28
- `starts every call with an integrator's custom precompile warm`: UNIT-TEST-CONTRACT-EXECUTOR-4-77QXWA.P6, REQ-ENFSM-1-DKJCY2.T1.P31
- `drops the writes of a call or simulation an EVM-thrown error ended and keeps working`: UNIT-TEST-CONTRACT-EXECUTOR-4-77QXWA.P5, UNIT-TEST-CONTRACT-EXECUTOR-4-77QXWA.P7
- `should not expand the underlying EVM DB on simulated mutating calls`: none
- `should expand the underlying EVM DB on canonical mutating calls`: none
- `should make simulations wait while a canonical call holds the mutex`: none
- `should simulate from the committed state after a canonical call releases`: none
- `should serialize detached simulations`: none
- `should serialize many detached canonical increments and simulations without corrupting state`: REQ-RUNTIME-2-KBXKTG.T1.P1
- `should serialize canonical detached calls before entering evm.runCall`: none
- `should throw an error for invalid function calls`: none
- `should properly decode Solidity revert errors`: none
- `a bare executor stamps exactly its clock source's value`: UNIT-TEST-CONTRACT-EXECUTOR-1-JHG6KJ.P1
- `the runtime inline executor observes the adjusted Clock and advances`: REQ-TIME-5-S9NQXK.T1.P1
- `the runtime dedicated executor observes the adjusted Clock and advances`: REQ-TIME-5-S9NQXK.T1.P2, REQ-RUNTIME-6-6F4SSM.T1.P1
- `the runtime dedicated executor follows the Clock forward onto a new block`: REQ-TIME-5-S9NQXK.T1.P4, REQ-RUNTIME-6-6F4SSM.T1.P3
- `the runtime dedicated executor follows a replacement Clock's own time`: REQ-RUNTIME-6-6F4SSM.T1.P4
- `a closed runtime dedicated executor no longer follows the Clock`: UNIT-TEST-WORKER-CONTRACT-EXECUTOR-1-GQGAW7.P22
- `deployment records the supplied timestamp in constructor storage`: UNIT-TEST-CONTRACT-EXECUTOR-1-JHG6KJ.P2
- `simulation observes the supplied timestamp without persisting its storage write`: UNIT-TEST-CONTRACT-EXECUTOR-1-JHG6KJ.P3
- `reads a changed shared Clock after inline executor construction`: none
