# frontierStateKeys.ts

> **Source:** [src/evm/p2pRuntime/rpcNodes/lightClient/proof/substrate/frontierStateKeys.ts](../../../../../../../../../../../src/evm/p2pRuntime/rpcNodes/lightClient/proof/substrate/frontierStateKeys.ts)

## Requirements

- [`REQ-STPROOF-2-ABCQR7` (One verifier per proof representation)](../../../../../../../../../specification/runtime/storage-proofs.md#req-stproof-2-abcqr7)
- [`REQ-STPROOF-4-XK5S64` (An account's nonce, balance and code are accepted only when the proof decides…)](../../../../../../../../../specification/runtime/storage-proofs.md#req-stproof-4-xk5s64)
- [`REQ-STPROOF-5-HRDXEG` (A read from a node yields only what its proof decides, at one block)](../../../../../../../../../specification/runtime/storage-proofs.md#req-stproof-5-hrdxeg)
- [`REQ-STPROOF-6-CASBQP` (The block values a call reads are accepted only as the block commits to them)](../../../../../../../../../specification/runtime/storage-proofs.md#req-stproof-6-casbqp)
- [`REQ-LC-22-794TN8` (BLOCKHASH answers as the chain does, from the hashes its state proves)](../../../../../../../../../specification/runtime/light-client.md#req-lc-22-794tn8)
