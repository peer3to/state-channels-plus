# Verification Open Questions

> **Status:** Maintained current register.
> **Scope:** Unresolved test cases, oracles, environments, permutations, and evidence sufficiency requiring engineer decisions.

Every question has one primary layer. Cross-layer effects remain links rather than duplicate entries.
Existing `OQ-*` IDs are preserved; new questions use the layer-scoped namespace documented in governance.

## Index

| ID                                               | Question                                                                            | Source                  | Affected documents                                                      | Status |
| ------------------------------------------------ | ----------------------------------------------------------------------------------- | ----------------------- | ----------------------------------------------------------------------- | ------ |
| [`OQ-4-JGDCNX`](open-questions.md#oq-4-jgdcnx)   | Dispute-reduction order-independence: proof and permutation testing                 | Specification analysis  | [protocol/disputes.md](../specification/disputes/disputes.md)           | Open   |
| [`OQ-46-YWF8AM`](open-questions.md#oq-46-ywf8am) | Gas usage: component-level evidence for an unused participant and a second contract | Implementation analysis | [runtime/sdk.md](../specification/runtime/sdk.md)                       | Open   |
| [`OQ-47-8W9VT0`](open-questions.md#oq-47-8w9vt0) | Live light client evidence: CI's distributed gate runs no light client test         | Verification analysis   | [runtime/storage-proofs.md](../specification/runtime/storage-proofs.md) | Open   |

<a id="oq-4-jgdcnx"></a>

## OQ-4-JGDCNX — Dispute-reduction order-independence

Reduction is intended to converge to the same result regardless of the order in which valid
dispute inputs are applied, even though the chain serializes transactions. The exact merge/
reduction rules and a proof that conflicting orderings cannot change the result are not yet
specified, and the property is not yet verified by permutation, adversarial, and on-chain
integration tests. Until then it MUST NOT be described as CRDT-like.

Code-derived sharpening: order independence is currently violated in principle. Killing a
commitment removes it by swap-with-last, reordering the survivor set that `reduce()` consumes
positionally, and order-sensitive consumers exist (slash application order can change the
serialized output state and therefore the successor `forkId`; the empty-timeout fold of [`OQ-14-5C8KV7` (Empty-timeout fold can suppress a real timeout)](../implementation/open-questions.md#oq-14-5c8kv7) is
last-writer-wins). Candidate directions: canonicalize (sort) the survivor set before reduction,
or prove and permutation-test independence including kills and slash-application order. See
[protocol/disputes.md](../specification/disputes/disputes.md) §5 ([`INV-DIS-5-J1QZ92` (The reduced result is independent of the order in which valid dispute inputs…)](../specification/disputes/disputes.md#inv-dis-5-j1qz92)).

<a id="oq-46-ywf8am"></a>

## OQ-46-YWF8AM — Component-level gas usage evidence

[`REQ-SDK-ARCH-6-8DE4ER.T1.P1`](../specification/runtime/sdk.md#req-sdk-arch-6-8de4er.t1.p1) (a participant that sent nothing) and [`REQ-SDK-ARCH-6-8DE4ER.T1.P5`](../specification/runtime/sdk.md#req-sdk-arch-6-8de4er.t1.p5) (one selector on
two contract addresses) keep component-level evidence on the pure table. A session has only one
manager contract, so no existing fixture can drive either through a live participant.

<a id="oq-47-8w9vt0"></a>

## OQ-47-8W9VT0 — Live light client evidence outside CI

Every Mocha file under `test/lightClient/` starts a peer3 dev node (`PEER3_NODE_BIN`, else
`zero-fee-node` on `PATH`) and runs only with `--lc-tests`. Each carries
`@distributed-requires: lightClient`, which only a protocol 17 worker advertises, and the CI gate does not pass `--lc-tests`, so it leaves all of them out. The requirements whose
evidence is one of these suites, among them the live push check
[`REQ-STPROOF-3-NVJGR0.T2`](../specification/runtime/storage-proofs.md#req-stproof-3-nvjgr0.t2), count as
tested on that local evidence alone. A break on the live path (the node's push and proof format, the
Frontier digest layout, the provider's reads of pushed state) shows only when someone runs the suites by
hand. [`REQ-STPROOF-3-NVJGR0.T1`](../specification/runtime/storage-proofs.md#req-stproof-3-nvjgr0.t1)
keeps checking the proof logic in CI on recorded blocks.

Engineer decision of 2026-11-20: accepted for now. The question closes when CI runs these suites,
either through a CI job that fetches a pinned `zero-fee-node` and runs them on the local runner, or
through a runner image that carries the binary (the farm rollout of the Light Clients card).

The runner image (`PEER3_NODE_IMAGE` in `runner-image.Dockerfile`) carries `zero-fee-node` from
peer3-parachain `e1cc583` on `PATH`. That node serves the light client endpoints (PR #3) and stores the
precompile revert stub (PR #11). The light client fixture finds the binary by the same rule as `--parachain`
(engineer decision of 2026-11-28). Protocol 17 advertises `lightClient`; protocol 16 does not, because its
image had no light client node (engineer decision of 2026-11-29). A `--parachain` run that forwards
`PEER3_NODE_LIGHT_CLIENT=1` leases only protocol 17 hosts (engineer decision of 2026-12-09), so no run mixes
plain and light client slot nodes. A PR that moves the runner image runs `LightClientEndpoints.test.ts` and
`LightClientPrecompileStub.test.ts` in that image on the local runner. The steps left: move the worker hosts to
protocol 17, and run the suites with `--lc-tests` in CI's distributed gate.

Engineer decision of 2026-11-21: running these suites on the local runner is a named exception to
the repository rule that keeps the local runner to about ten tests. The exception ends with the farm
rollout, when the workers carry the node binary and the distributed runner runs the suites.
Status on 2026-12-08: the exception still applies, because no worker host runs protocol 17 yet.
