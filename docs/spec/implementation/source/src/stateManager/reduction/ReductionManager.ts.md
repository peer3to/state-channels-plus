# ReductionManager.ts

> **Source:** [src/stateManager/reduction/ReductionManager.ts](../../../../../../../src/stateManager/reduction/ReductionManager.ts)

## Requirements

- [`REQ-DISPUTE-PIPE-4-3YVDSA` (Atomic recovery)](../../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-4-3yvdsa)
- [`REQ-DIS-6-Y92H1M` (Every initiated dispute window MUST end in a canonical successor fork, genesis…)](../../../../../specification/disputes/disputes.md#req-dis-6-y92h1m)
- [`REQ-DISPUTE-PIPE-3-PHE3SQ` (Deterministic reduction)](../../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-3-phe3sq)
- [`REQ-SP-10-JMVHTB` (A peer keeps the blocks of its maintained proof, the snapshots of the proof's…)](../../../../../specification/disputes/state-proofs.md#req-sp-10-jmvhtb)

## UNIT-TEST-REDUCTION-MANAGER-1-V1Y4BM

Single completion

- Setup: Complete the same fork from multiple paths and with mismatched outcomes
- Oracle: One installation; later completions join; mismatch fatal; an attempt released after the runtime's disposal cut-off sends no transaction

- [x] `UNIT-TEST-REDUCTION-MANAGER-1-V1Y4BM.P1` — multi-path convergence
- [ ] `UNIT-TEST-REDUCTION-MANAGER-1-V1Y4BM.P2` — mismatch fatal
- [ ] `UNIT-TEST-REDUCTION-MANAGER-1-V1Y4BM.P3` — restart effects
- [x] `UNIT-TEST-REDUCTION-MANAGER-1-V1Y4BM.P7` — a fatal attempt error rejects the caller once with the original error and aborts the runtime
- [x] `UNIT-TEST-REDUCTION-MANAGER-1-V1Y4BM.P8` — live sync settles shared callers, cancels obsolete work and permits late chain-event handling
- [x] `UNIT-TEST-REDUCTION-MANAGER-1-V1Y4BM.P9` — admission read returning after sync creates no completion
- [x] `UNIT-TEST-REDUCTION-MANAGER-1-V1Y4BM.P10` — completed result survives pending-operation cleanup
- [x] `UNIT-TEST-REDUCTION-MANAGER-1-V1Y4BM.P11` — direct completion returns false and removes the operation when the fork changes inside its mutex wait
- [x] `UNIT-TEST-REDUCTION-MANAGER-1-V1Y4BM.P14` — an abort while the attempt is held: released after the cut-off, it sends no transaction
- [x] `UNIT-TEST-REDUCTION-MANAGER-1-V1Y4BM.P15` — an abort while the genesis application is held at `setState`: released after the cut-off, the attempt sends no transaction
- [x] `UNIT-TEST-REDUCTION-MANAGER-1-V1Y4BM.P17` — the reduced fork is installed before its reduction is final on chain: the left fork is kept until then and deleted at once after, with no synchronization and no snapshot post
- [x] `UNIT-TEST-REDUCTION-MANAGER-1-V1Y4BM.P18` — the reduction is final on chain before this node installs it: the left fork is kept until the installation and then deleted, with no synchronization
