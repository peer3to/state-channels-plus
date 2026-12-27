# StateMachineStateStorage.ts

> **Source:** [src/storage/StateMachineStateStorage.ts](../../../../../../src/storage/StateMachineStateStorage.ts)

## Requirements

- [`INV-SNAPSTORE-1-DPHPJE` (Content addressing)](../../../../specification/storage/snapshots-and-states.md#inv-snapstore-1-dphpje)
- [`REQ-SNAPSTORE-3-VR0VBM` (Genesis identity outlives genesis state)](../../../../specification/storage/snapshots-and-states.md#req-snapstore-3-vr0vbm)
- [`REQ-SP-10-JMVHTB` (A peer keeps the blocks of its maintained proof, the snapshots of the proof's…)](../../../../specification/disputes/state-proofs.md#req-sp-10-jmvhtb)

## UNIT-TEST-STATE-MACHINE-STATE-STORAGE-1-E4M0K6

Content addressing and ownership

- Setup: Retain states under their hash for one or two owners, release them, and read back
- Oracle: Byte-exact round trips; a state that does not hash to its key is refused; a state stays while an owner holds it and goes with its last owner; absence explicit

- [x] `UNIT-TEST-STATE-MACHINE-STATE-STORAGE-1-E4M0K6.P1` — a state stored under its hash for its owner round-trips
- [x] `UNIT-TEST-STATE-MACHINE-STATE-STORAGE-1-E4M0K6.P3` — absent key
- [ ] `UNIT-TEST-STATE-MACHINE-STATE-STORAGE-1-E4M0K6.P4` — empty state bytes
- [ ] `UNIT-TEST-STATE-MACHINE-STATE-STORAGE-1-E4M0K6.P5` — large state bytes
- [x] `UNIT-TEST-STATE-MACHINE-STATE-STORAGE-1-E4M0K6.P6` — a state that does not hash to the given hash is refused
- [x] `UNIT-TEST-STATE-MACHINE-STATE-STORAGE-1-E4M0K6.P7` — a state that two owners hold stays when one of them releases it
- [x] `UNIT-TEST-STATE-MACHINE-STATE-STORAGE-1-E4M0K6.P8` — a state goes with its last owner
- [x] `UNIT-TEST-STATE-MACHINE-STATE-STORAGE-1-E4M0K6.P9` — a release by an owner that does not hold the state keeps it
