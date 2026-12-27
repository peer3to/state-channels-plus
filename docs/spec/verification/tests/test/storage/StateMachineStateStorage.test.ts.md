# StateMachineStateStorage.test.ts

Test file: [test/storage/StateMachineStateStorage.test.ts](../../../../../../test/storage/StateMachineStateStorage.test.ts)
Exercises: [StateMachineStateStorage.ts](../../../../implementation/source/src/storage/StateMachineStateStorage.ts.md)

## Overview

The suite calls `StateMachineStateStorage` directly with random 64-byte states. It checks the round
trip under the state's own hash, the refusal of a state that does not hash to the given key, an absent
key, and the owner count: a state stays while one owner holds it and goes with the last one. Empty and
large states are not exercised.

## Tests

- `should store state under its hash for its owner`: UNIT-TEST-STATE-MACHINE-STATE-STORAGE-1-E4M0K6.P1, INV-SNAPSTORE-1-DPHPJE.T1.P4
- `should refuse a state that does not hash to the given hash`: UNIT-TEST-STATE-MACHINE-STATE-STORAGE-1-E4M0K6.P6
- `should get state by hash`: none
- `should return undefined for non-existent hash`: UNIT-TEST-STATE-MACHINE-STATE-STORAGE-1-E4M0K6.P3
- `a state two owners retain stays when one releases it`: UNIT-TEST-STATE-MACHINE-STATE-STORAGE-1-E4M0K6.P7
- `the state goes with its last owner`: UNIT-TEST-STATE-MACHINE-STATE-STORAGE-1-E4M0K6.P8
- `releasing an owner that does not hold the state keeps it`: UNIT-TEST-STATE-MACHINE-STATE-STORAGE-1-E4M0K6.P9
