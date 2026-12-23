# E2E-InitialParticipantSync.test.ts

Test file: [test/e2e/E2E-InitialParticipantSync.test.ts](../../../../../../test/e2e/E2E-InitialParticipantSync.test.ts)
Exercises: [InitialSync.ts](../../../../implementation/source/src/rpc/network/services/spectate/InitialSync.ts.md)

## Overview

A participant misses the opening event or restarts without saved state, then connects to the others. The chain is at the opening, past it, or at a reduced fork's genesis. The cases check the resulting status, authored and signed blocks, and the abort at the initial sync's deadline.

## Tests

- `a participant that missed the opening event connects for the first time → it syncs from the others, authors and signs, and its late opening event is ignored`: REQ-SYNC-12-VYJAZG.T1.P1
- `a participant restarts with no saved state while the chain is at the opening and the others author → it syncs from the others, authors and signs`: UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P25
- `no other participant can sync it → it aborts once at the initial sync's deadline, nothing installed, no fatal failure and nobody blacklisted`: REQ-SYNC-12-VYJAZG.T1.P2
- `the others hold a block posted after its author's deadline when the participant connects → its syncs abstain, it neither takes nor signs that block and aborts once at the initial sync's deadline, nobody blacklisted`: UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P24
- `a participant restarts with no saved state while the chain is past the genesis and seats it → it syncs from the others, authors and signs`: REQ-SYNC-12-VYJAZG.T1.P3
- `a participant restarts with no saved state while the chain is at a reduced fork's genesis that seats it → it syncs from the others, authors and signs`: REQ-SYNC-12-VYJAZG.T1.P4
