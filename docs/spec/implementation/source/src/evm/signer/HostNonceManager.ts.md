# HostNonceManager.ts

> **Source:** [src/evm/signer/HostNonceManager.ts](../../../../../../../src/evm/signer/HostNonceManager.ts)

## Requirements

- [`REQ-SDK-ARCH-2-QBZAT8` (Ordered lifecycle)](../../../../../specification/runtime/sdk.md#req-sdk-arch-2-qbzat8)
- [`REQ-RUNTIME-3-VQXW59` (Lifecycle convergence)](../../../../../specification/runtime/execution.md#req-runtime-3-vqxw59)
- [`REQ-SDK-ARCH-5-AAM7YK` (Chain submissions survive concurrent inclusion)](../../../../../specification/runtime/sdk.md#req-sdk-arch-5-aam7yk)
- [`REQ-SDK-ARCH-6-8DE4ER` (Chain spending is observable)](../../../../../specification/runtime/sdk.md#req-sdk-arch-6-8de4er)
- [`REQ-CHAINOBS-8-RD871G` (Exhausted chain read is fatal)](../../../../../specification/runtime/chain-observation.md#req-chainobs-8-rd871g)
- [`REQ-DISPUTE-PIPE-4-3YVDSA` (Atomic recovery)](../../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-4-3yvdsa)

## UNIT-TEST-HOST-NONCE-MANAGER-1-Y9EAEB

A broadcast the node refused and does not hold is recognizable as a refused submission.

- Setup: Send through the manager against a live node: a transfer the wallet cannot pay with an explicit limit (the node refuses the broadcast), and a call whose estimate reverts (nothing is broadcast).
- Oracle: `isRefusedSubmission` is true exactly for the rethrown broadcast error of a transaction the node does not hold, and that refusal takes no nonce; an error raised before the broadcast, a broadcast whose nonce read after the refusal failed (the node may hold it), any other error and a non-object are not refused submissions.

- [x] `UNIT-TEST-HOST-NONCE-MANAGER-1-Y9EAEB.P1` — the node refuses an unpayable broadcast: the rejection is a refused submission and the next send takes the same nonce
- [x] `UNIT-TEST-HOST-NONCE-MANAGER-1-Y9EAEB.P2` — a send whose estimate reverts, an unrelated error and a non-object are not refused submissions
- [x] `UNIT-TEST-HOST-NONCE-MANAGER-1-Y9EAEB.P3` — a broadcast whose nonce read after the refusal failed is not a refused submission
