# DisputeReplay.ts

> **Source:** [src/stateManager/dispute/DisputeReplay.ts](../../../../../../../src/stateManager/dispute/DisputeReplay.ts)

## Requirements

- [`REQ-DISPUTE-PIPE-2-MJRJV1` (Ordered complete verification)](../../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-2-mjrjv1)
- [`REQ-DISPUTE-PIPE-5-RZZB48` (Mirrored canonical audit)](../../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-5-rzzb48)
- [`REQ-SP-9-V7XH7J` (Both synchronization and dispute audit try the peer's latest finalized state,…)](../../../../../specification/disputes/state-proofs.md#req-sp-9-v7xh7j)
- [`REQ-SP-10-JMVHTB` (A peer keeps the blocks of its maintained proof, the snapshots of the proof's…)](../../../../../specification/disputes/state-proofs.md#req-sp-10-jmvhtb)
- [`REQ-FP-11-DS17KY` (A dispute whose posted auditing data carries a finalized state other than the…)](../../../../../specification/disputes/fraud-proofs.md#req-fp-11-ds17ky)
- [`REQ-DIS-12-AXY60R` (Posted auditing data MUST carry an outbound run that, cut at the current…)](../../../../../specification/disputes/disputes.md#req-dis-12-axy60r)
