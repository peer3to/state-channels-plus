# config.ts

> **Source:** [src/utils/config.ts](../../../../../../src/utils/config.ts)

## Requirements

- [`REQ-GOSSIP-6-79B0PE` (Block size limit)](../../../../specification/peer-communication/block-gossip.md#req-gossip-6-79b0pe)
- [`REQ-CONFIG-1-PDHA8T` (Explicit precedence)](../../../../specification/runtime/configuration.md#req-config-1-pdha8t)
- [`REQ-TRUST-2-X8GCZ7` (A client MUST have at least one available, honest RPC connection through which…)](../../../../specification/security/trust-model.md#req-trust-2-x8gcz7)
- [`INV-CONFIG-1-0FJ2HX` (Deterministic effective configuration)](../../../../specification/runtime/configuration.md#inv-config-1-0fj2hx)
- [`REQ-TJOIN-7-NNGTAY` (Terminal channel leave)](../../../../specification/peer-communication/targeted-channel-join.md#req-tjoin-7-nngtay)
- [`INV-MEMBERSHIP-PENDING-1-2H1T75` (Submitted joins are locally pending before acknowledgement)](../../../../specification/peer-communication/join-authorization.md#inv-membership-pending-1-2h1t75)
- [`REQ-LOG-11-F5TJQC` (An aborting runtime uploads its logs before it disposes)](../../../../specification/runtime/log-collection.md#req-log-11-f5tjqc)
- [`REQ-ENFSM-1-DKJCY2` (Injected context, bounded gas)](../../../../specification/enforcement/execution-and-consumer.md#req-enfsm-1-dkjcy2)
- [`REQ-RUN-13-27YE2T` (Isolated placement is the default)](../../../../specification/runtime/execution.md#req-run-13-27ye2t)
- [`REQ-RUNTIME-3-VQXW59` (Lifecycle convergence)](../../../../specification/runtime/execution.md#req-runtime-3-vqxw59)
- [`REQ-LC-4-E29Y46` (The light client is on when the endpoint serves it)](../../../../specification/runtime/light-client.md#req-lc-4-e29y46)
- [`REQ-LC-11-MTCBF9` (With the reads compared, each answer is checked against the endpoint's at its…)](../../../../specification/runtime/light-client.md#req-lc-11-mtcbf9)
- [`REQ-LC-13-A4P3HJ` (The light client runs in a root of its own, one per participant, in the thread…)](../../../../specification/runtime/light-client.md#req-lc-13-a4p3hj)
- [`REQ-SP-13-HDX4ZE` (A milestone holds at most 32 blocks, its first block included)](../../../../specification/disputes/state-proofs.md#req-sp-13-hdx4ze)
- [`REQ-SYNC-7-C4NHG9` (Incoming-proof limits)](../../../../specification/peer-communication/synchronization.md#req-sync-7-c4nhg9)
