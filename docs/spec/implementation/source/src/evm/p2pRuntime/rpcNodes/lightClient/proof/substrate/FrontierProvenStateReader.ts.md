# FrontierProvenStateReader.ts

> **Source:** [src/evm/p2pRuntime/rpcNodes/lightClient/proof/substrate/FrontierProvenStateReader.ts](../../../../../../../../../../../src/evm/p2pRuntime/rpcNodes/lightClient/proof/substrate/FrontierProvenStateReader.ts)

## Requirements

- [`REQ-STPROOF-5-HRDXEG` (A read from a node yields only what its proof decides, at one block)](../../../../../../../../../specification/runtime/storage-proofs.md#req-stproof-5-hrdxeg)
- [`REQ-STPROOF-3-NVJGR0` (A pushed partition is accepted only as its proof decides it under its own header)](../../../../../../../../../specification/runtime/storage-proofs.md#req-stproof-3-nvjgr0)
- [`REQ-LC-12-VPAAP0` (Named slots and keys a read had proven are kept current on the subscription of…)](../../../../../../../../../specification/runtime/light-client.md#req-lc-12-vpaap0)
- [`REQ-LC-22-794TN8` (BLOCKHASH answers as the chain does, from the hashes its state proves)](../../../../../../../../../specification/runtime/light-client.md#req-lc-22-794tn8)
