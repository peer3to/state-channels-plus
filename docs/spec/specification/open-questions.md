# Specification Open Questions

> **Status:** Maintained current register.
> **Scope:** Unresolved protocol behavior, assumptions, limits, constraints, and invariants requiring engineer decisions.

Every question has one primary layer. Cross-layer effects remain links rather than duplicate entries.
Existing `OQ-*` IDs are preserved; new questions use the layer-scoped namespace documented in governance.

## Contents

- [Question index](#index)
- [Register assumptions and constraints](#register-assumptions-and-constraints)
- [Security impact](#security-impact)
- [Verification impact](#verification-impact)
- [Detailed open questions](#oq-1-ntjba1--kill-period-and-dispute-fraud-proof-slashing-semantics)

## Index

| ID                                                                                         | Question                                                                                                                                                    | Source                                        | Affected documents                                                                                                                                                                                                         | Status                                                                                                                                              |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`OQ-1-NTJBA1`](open-questions.md#oq-1-ntjba1)                                             | Exact kill-period and dispute-fraud-proof slashing semantics                                                                                                | Specification analysis                        | [protocol/disputes.md](./disputes/disputes.md), [protocol/fraud-proofs.md](./disputes/fraud-proofs.md)                                                                                                                     | Open                                                                                                                                                |
| [`OQ-2-7WTV16`](open-questions.md#oq-2-7wtv16)                                             | Penalty for submitting an invalid fraud proof                                                                                                               | Specification analysis                        | [protocol/fraud-proofs.md](./disputes/fraud-proofs.md)                                                                                                                                                                     | Resolved                                                                                                                                            |
| [`OQ-3-1AHKGW`](open-questions.md#oq-3-1ahkgw)                                             | Leader election beyond round-robin: revert attribution, long-range proofs                                                                                   | Specification analysis                        | [protocol/finality.md](./protocol-model/finality.md), [protocol/state-proofs.md](./disputes/state-proofs.md)                                                                                                               | Open                                                                                                                                                |
| [`OQ-6-4JPNE5`](open-questions.md#oq-6-4jpne5)                                             | P2P gossip rate-limiting policy                                                                                                                             | Specification analysis                        | [security/trust-model.md](./security/trust-model.md)                                                                                                                                                                       | Open                                                                                                                                                |
| [`OQ-7-M5G9M3`](open-questions.md#oq-7-m5g9m3)                                             | Whether adjudication requires a self-call-only authorization boundary                                                                                       | Specification analysis                        | [security/trust-model.md](./security/trust-model.md)                                                                                                                                                                       | Open                                                                                                                                                |
| [`OQ-8-PEYAAQ`](open-questions.md#oq-8-peyaaq)                                             | Clock-skew and bias values to be validated empirically                                                                                                      | Specification analysis                        | [protocol/time.md](./protocol-model/time.md)                                                                                                                                                                               | Open                                                                                                                                                |
| [`OQ-9-XR1MFS`](open-questions.md#oq-9-xr1mfs)                                             | Timeout precedence edge rules: same-fork definition, height comparison, evidence timing                                                                     | Specification analysis                        | [protocol/disputes.md](./disputes/disputes.md)                                                                                                                                                                             | Resolved                                                                                                                                            |
| [`OQ-10-04YNC4`](open-questions.md#oq-10-04ync4)                                           | Spectate/join failure-point details: deadlines, refunds, forced-inclusion proof                                                                             | Specification analysis                        | [protocol/cross-layer-messages.md](./settlement/cross-layer-messages.md)                                                                                                                                                   | Partially resolved                                                                                                                                  |
| [`OQ-11-38S3SE`](open-questions.md#oq-11-38s3se)                                           | Channel-balance invariant: definition per balance model and check points                                                                                    | Specification analysis                        | [protocol/cross-layer-messages.md](./settlement/cross-layer-messages.md), [concepts/state-machines.md](./protocol-model/state-machines.md)                                                                                 | Open                                                                                                                                                |
| [`OQ-12-B45Q7N`](open-questions.md#oq-12-b45q7n)                                           | Book-like overview vs. tree as the authoritative reference                                                                                                  | Specification analysis                        | [README.md](../README.md), [governance.md](../governance.md)                                                                                                                                                               | Provisionally resolved                                                                                                                              |
| [`OQ-16-6AVF5B`](open-questions.md#oq-16-6avf5b)                                           | Slash-set lifetime: cleared on channel-storage clear, questioned in code                                                                                    | Code                                          | [protocol/fraud-proofs.md](./disputes/fraud-proofs.md)                                                                                                                                                                     | Open                                                                                                                                                |
| [`OQ-18-2NK97T`](open-questions.md#oq-18-2nk97t)                                           | Whether removal and slashing use the same canonical exit-recording behavior                                                                                 | Specification analysis                        | [concepts/state-machines.md](./protocol-model/state-machines.md)                                                                                                                                                           | Resolved (implemented 2026-09-07)                                                                                                                   |
| [`OQ-20-Z9361V`](open-questions.md#oq-20-z9361v)                                           | Outbound stream is not yet general-purpose; withdraw failure wedges snapshot advance; residual funds on close                                               | Code                                          | [protocol/cross-layer-messages.md](./settlement/cross-layer-messages.md)                                                                                                                                                   | Open                                                                                                                                                |
| [`OQ-26-XH59SP`](open-questions.md#oq-26-xh59sp)                                           | Whether every adjudication path generically enforces next-author authorization                                                                              | Specification analysis                        | [concepts/state-machines.md](./protocol-model/state-machines.md)                                                                                                                                                           | Open                                                                                                                                                |
| [`OQ-27-GT4W09`](open-questions.md#oq-27-gt4w09)                                           | Reducer eligibility check is disabled in `reduceAndFinalize` — anyone can reduce                                                                            | Code                                          | [protocol/disputes.md](./disputes/disputes.md)                                                                                                                                                                             | Open                                                                                                                                                |
| [`OQ-28-RP46PW`](open-questions.md#oq-28-rp46pw)                                           | Equal-height reduction tie-break by smaller block hash — unapproved rule, hash-grinding surface                                                             | Code                                          | [protocol/disputes.md](./disputes/disputes.md)                                                                                                                                                                             | Open                                                                                                                                                |
| [`OQ-29-EFY4NF`](open-questions.md#oq-29-efy4nf)                                           | No signature domain separation: signatures replayable across deployments/chains                                                                             | Code                                          | security/open-security-review.md                                                                                                                                                                                           | Open                                                                                                                                                |
| [`OQ-32-5NDD24`](open-questions.md#oq-32-5ndd24)                                           | Proof and audit size bounds (milestones, tail blocks, signatures, auditing bytes, replay gas)                                                               | Specification analysis                        | [protocol/state-proofs.md](./disputes/state-proofs.md), [security/data-availability.md](./security/data-availability.md)                                                                                                   | Open                                                                                                                                                |
| [`OQ-33-1N5BY1`](open-questions.md#oq-33-1n5by1)                                           | Maximum participant count and required enforcement boundary                                                                                                 | Specification analysis                        | [security/trust-model.md](./security/trust-model.md)                                                                                                                                                                       | Open                                                                                                                                                |
| [`OQ-34-FY08V2`](open-questions.md#oq-34-fy08v2)                                           | RPC boundary decisions: protocol versioning, ban persistence, and failure-outcome policy                                                                    | Code and specification                        | [peer-communication/rpc.md](./peer-communication/rpc.md)                                                                                                                                                                   | Open                                                                                                                                                |
| [`OQ-38-EY27T5`](open-questions.md#oq-38-ey27t5)                                           | Runtime budgets and targets under the mid-range-phone envelope; multi-peer test scheduling determinism and isolation                                        | Code and specification                        | runtime/execution.md                                                                                                                                                                                                       | Open                                                                                                                                                |
| [`OQ-39-C3EAMN`](open-questions.md#oq-39-c3eamn)                                           | Reduce: stateful (reads on-chain slashes / inbound tip) vs stateless fold over the committed dispute inputs                                                 | Engineer question                             | [protocol/disputes.md](./disputes/disputes.md)                                                                                                                                                                             | Open                                                                                                                                                |
| [`OQ-40-M12S72`](open-questions.md#oq-40-m12s72)                                           | `challengeDisputeReduction`: dormant scaffolding for optimistic reduction, or dead code to remove                                                           | Specification analysis                        | [protocol/disputes.md](./disputes/disputes.md)                                                                                                                                                                             | Open                                                                                                                                                |
| [`OQ-43-HWRTNF`](open-questions.md#oq-43-hwrtnf)                                           | Delegated contest authorization: a keyless watchtower can only kill invalid disputes via fraud proofs - opening contests requires the participant's own key | Engineer question                             | [security/trust-model.md](./security/trust-model.md)                                                                                                                                                                       | Open                                                                                                                                                |
| [`OQ-44-3Y5MD7`](open-questions.md#oq-44-3y5md7)                                           | Watchtower deployment shape: an ordinary peer with spectator-equivalent access, versus a distinct delegate role                                             | Engineer question                             | [security/trust-model.md](./security/trust-model.md)                                                                                                                                                                       | Open                                                                                                                                                |
| [`OQ-45-ACZCDE`](open-questions.md#oq-45-aczcde)                                           | Subjective post-authentication engagement policy: how a node decides whether to keep interacting with a proven identity                                     | Engineer direction                            | [peer-communication/handshake.md](./peer-communication/handshake.md), [peer-communication/synchronization.md](./peer-communication/synchronization.md)                                                                     | Open                                                                                                                                                |
| [`OQ-SPEC-LOBBY-1-D65YTT`](open-questions.md#oq-spec-lobby-1-d65ytt)                       | Per-transport cap and overflow outcome for deferred pre-readiness RPC admission                                                                             | Security hardening                            | [peer-communication/rpc.md](./peer-communication/rpc.md), [peer-communication/channel-negotiation.md](./peer-communication/channel-negotiation.md)                                                                         | Open                                                                                                                                                |
| [`OQ-SPEC-OPEN-1-12RH7A`](open-questions.md#oq-spec-open-1-12rh7a)                         | Whether the base-layer open operation must reject opening terms whose deadline has passed                                                                   | Security review                               | [enforcement/admission-and-funds.md](./enforcement/admission-and-funds.md), [settlement/lifecycle.md](./settlement/lifecycle.md), [peer-communication/channel-negotiation.md](./peer-communication/channel-negotiation.md) | Resolved                                                                                                                                            |
| [`OQ-SPEC-OPEN-2-YQTTTB`](open-questions.md#oq-spec-open-2-yqtttb)                         | Minimum time an opening proposal's deadline must leave before the higher peer signs and submits                                                             | Security review                               | [peer-communication/channel-negotiation.md](./peer-communication/channel-negotiation.md)                                                                                                                                   | Resolved                                                                                                                                            |
| [`OQ-SPEC-SPECTATOR-RELAY-1-V6F216`](open-questions.md#oq-spec-spectator-relay-1-v6f216)   | Future spectator relaying                                                                                                                                   | Plan                                          | Current queue admission and optional promotion                                                                                                                                                                             | Future; non-blocking                                                                                                                                |
| [`OQ-SPEC-JOIN-REJOIN-1-D506RT`](open-questions.md#oq-spec-join-rejoin-1-d506rt)           | Rejoin after eviction collects against the disputed snapshot                                                                                                | Shared poker client manager plan (2026-10-26) | [peer-communication/join-authorization.md](./peer-communication/join-authorization.md)                                                                                                                                     | Open (later)                                                                                                                                        |
| [`OQ-SPEC-REDUCE-SPECTATOR-1-1YWDC5`](open-questions.md#oq-spec-reduce-spectator-1-1ywdc5) | Spectator reduction without the reduced latest state snapshot                                                                                               | Shared poker client manager plan (2026-10-26) | [disputes/dispute-processing.md](./disputes/dispute-processing.md), [peer-communication/synchronization.md](./peer-communication/synchronization.md)                                                                       | Resolved                                                                                                                                            |
| [`OQ-SPEC-RELAY-1-SW2BKP`](open-questions.md#oq-spec-relay-1-sw2bkp)                       | Confirmation re-broadcast volume delays counter-signatures past the agreement window                                                                        | Six-player browser game (2026-10-27)          | [peer-communication/block-gossip.md](./peer-communication/block-gossip.md)                                                                                                                                                 | Open (later)                                                                                                                                        |
| [`OQ-SPEC-PROOFSTORE-1-H52WPZ`](open-questions.md#oq-spec-proofstore-1-h52wpz)             | Retention rule for pruning below the on-chain snapshot                                                                                                      | Specification analysis                        | [storage/proof-store.md](./storage/proof-store.md), [storage/durability.md](./storage/durability.md)                                                                                                                       | Decided (design owner)                                                                                                                              |
| [`OQ-SPEC-PROOFSTORE-2-218XFC`](open-questions.md#oq-spec-proofstore-2-218xfc)             | Pruning above the anchor and lost exact-height checks                                                                                                       | Specification analysis                        | [storage/proof-store.md](./storage/proof-store.md), [storage/durability.md](./storage/durability.md)                                                                                                                       | Decided (design owner)                                                                                                                              |
| [`OQ-SPEC-PROOFSTORE-3-GB6462`](open-questions.md#oq-spec-proofstore-3-gb6462)             | Which membership hops the stored proof keeps                                                                                                                | Specification analysis                        | [storage/proof-store.md](./storage/proof-store.md), [disputes/state-proofs.md](./disputes/state-proofs.md)                                                                                                                 | Decided (design owner); reading decided (2026-12-04)                                                                                                |
| [`OQ-SPEC-PROOFSTORE-4-WJWVVW`](open-questions.md#oq-spec-proofstore-4-wjwvvw)             | Merging a received proof into a stored proof it does not extend                                                                                             | Specification analysis                        | [storage/proof-store.md](./storage/proof-store.md), [peer-communication/synchronization.md](./peer-communication/synchronization.md)                                                                                       | Decided (design owner)                                                                                                                              |
| [`OQ-SPEC-PROOFSTORE-5-KCS7YG`](open-questions.md#oq-spec-proofstore-5-kcs7yg)             | Old-fork data after a fork change                                                                                                                           | Specification analysis                        | [storage/proof-store.md](./storage/proof-store.md)                                                                                                                                                                         | Decided (2026-12-04)                                                                                                                                |
| [`OQ-SPEC-PROOFSTORE-6-GKNPTT`](open-questions.md#oq-spec-proofstore-6-gknptt)             | Full-state retention                                                                                                                                        | Specification analysis                        | [storage/proof-store.md](./storage/proof-store.md), [storage/snapshots-and-states.md](./storage/snapshots-and-states.md)                                                                                                   | Decided (design owner)                                                                                                                              |
| [`OQ-SPEC-PROOFSTORE-7-SQGB7C`](open-questions.md#oq-spec-proofstore-7-sqgb7c)             | Extending the stored proof on demand or with own finality                                                                                                   | Specification analysis                        | [storage/proof-store.md](./storage/proof-store.md)                                                                                                                                                                         | Decided (2026-12-04)                                                                                                                                |
| [`OQ-SPEC-PROOFSTORE-8-07YFKT`](open-questions.md#oq-spec-proofstore-8-07yfkt)             | Re-rooting and base-layer finality of the adoption                                                                                                          | Specification analysis                        | [storage/proof-store.md](./storage/proof-store.md)                                                                                                                                                                         | Decided (2026-12-04)                                                                                                                                |
| [`OQ-SPEC-PROOFSTORE-9-7CNC80`](open-questions.md#oq-spec-proofstore-9-7cnc80)             | Restart durability of the stored proof and audit results                                                                                                    | Specification analysis                        | [storage/proof-store.md](./storage/proof-store.md), [storage/durability.md](./storage/durability.md)                                                                                                                       | Decided (design owner)                                                                                                                              |
| [`OQ-SPEC-PROOFSTORE-10-66ZDB2`](open-questions.md#oq-spec-proofstore-10-66zdb2)           | Snapshot updates that bound the stored proof                                                                                                                | Specification analysis                        | [storage/proof-store.md](./storage/proof-store.md), [disputes/fraud-proofs.md](./disputes/fraud-proofs.md)                                                                                                                 | Decided (design owner, 2026-12-04); bound proposed, for the design owner                                                                            |
| [`OQ-SPEC-PROOFSTORE-11-9X8JFG`](open-questions.md#oq-spec-proofstore-11-9x8jfg)           | Missing-evidence policy with pruned storage                                                                                                                 | Specification analysis                        | [storage/proof-store.md](./storage/proof-store.md), [disputes/state-proofs.md](./disputes/state-proofs.md)                                                                                                                 | Decided (2026-12-04); reduce-data invariant error is follow-up (design owner)                                                                       |
| [`OQ-SPEC-PROOFSTORE-12-HVMC6K`](open-questions.md#oq-spec-proofstore-12-hvmc6k)           | Ordering of stored-proof writers and readers                                                                                                                | Specification analysis                        | [storage/proof-store.md](./storage/proof-store.md), [peer-communication/synchronization.md](./peer-communication/synchronization.md)                                                                                       | Decided (2026-12-04)                                                                                                                                |
| [`OQ-SPEC-KILL-SLASH-1-SKT6EY`](open-questions.md#oq-spec-kill-slash-1-skt6ey)             | Slash set of the final-history kills from a threshold-final milestone                                                                                       | Specification analysis                        | [disputes/fraud-proofs.md](./disputes/fraud-proofs.md)                                                                                                                                                                     | Decided by the design owner (review of 2026-12-04)                                                                                                  |
| [`OQ-SPEC-OMIT-1-78TWZY`](open-questions.md#oq-spec-omit-1-78twzy)                         | The one-milestone omitted-data dispute                                                                                                                      | Specification analysis                        | [security/data-availability.md](./security/data-availability.md)                                                                                                                                                           | Decided by the design owner (review of 2026-12-04); omission-rule parts and the auditor without a last-milestone snapshot open for the design owner |
| [`OQ-SPEC-NOTLATEST-1-HFXNSJ`](open-questions.md#oq-spec-notlatest-1-hfxnsj)               | A disputer that signed no block above its dispute                                                                                                           | Specification analysis                        | [disputes/fraud-proofs.md](./disputes/fraud-proofs.md), [disputes/state-proofs.md](./disputes/state-proofs.md)                                                                                                             | Decided (design owner, 2026-12-04)                                                                                                                  |
| [`OQ-SPEC-SYNC-SIDECHAIN-1-XPVQ7D`](open-questions.md#oq-spec-sync-sidechain-1-xpvq7d)     | Acting on a side chain found in synchronization                                                                                                             | Specification analysis                        | [peer-communication/synchronization.md](./peer-communication/synchronization.md), [block-progression/block-processing.md](./block-progression/block-processing.md)                                                         | Decided by the design owner (review of 2026-12-04); proof shape proposed, for the design owner                                                      |
| [`OQ-SPEC-SYNC-STALE-1-CJTJ6S`](open-questions.md#oq-spec-sync-stale-1-cjtj6s)             | Too-old sync and fork-adoption blacklist policy                                                                                                             | Specification analysis                        | [peer-communication/synchronization.md](./peer-communication/synchronization.md)                                                                                                                                           | Too-old case decided (2026-12-04); fork-adoption race accepted for now (design owner)                                                               |

## Register assumptions and constraints

This register contains unresolved specification decisions only. It does not define interim behavior, authorize
an implementation assumption, or replace the owning normative document. Every question has one primary owner,
lists affected layers, presents alternatives and consequences, and remains blocking wherever different answers
would change externally observable behavior.

## Security impact

A question affecting fund safety, authorization, finality, proof soundness, availability, timing, slashing,
privacy, or resource exhaustion is security-relevant until resolved. The owning document and audit assessment
must state the conservative current boundary; agents may analyze alternatives but only an engineer may record
the decision.

## Verification impact

Each alternative must identify the black-box cases whose stimulus or oracle changes. Resolution requires an
update to the owning specification, assumptions/constraints, security analysis, verification plan,
implementation mirrors, exact test mappings, generated reports, and any invalidated approval fingerprint.

<a id="oq-1-ntjba1"></a>

## OQ-1-NTJBA1 — Remaining dispute economics and timing policy

The selected kill rules are specified in [disputes](disputes/disputes.md) and
[fraud proofs](disputes/fraud-proofs.md). A valid counter kills the invalid commitment;
invalid eligible challenges have the specified challenger penalty. An invalid first dispute
is killed before replacement in one atomic operation. The node does not send its kill alone ahead of
its own dispute to gain time (engineer decision 2026-10-08). Those choices are no longer open.

Remaining questions concern a dispute bond, the destination of slash value, the policy for
repeatedly emptied windows, and calldata arrival after a kill decision. No additional policy
is selected here. Loss of the only higher-state commitment and late-challenge recovery have
separate questions below.

<a id="oq-2-7wtv16"></a>

## OQ-2-7WTV16 — Penalty for submitting an invalid fraud proof

Whether and how a sender is penalized for submitting an invalid **fraud proof** (as opposed to an
invalid dispute) is an open protocol detail, not an assumed rule. The penalty and its threshold
effects need engineer confirmation before they are normative.

**Resolved (2026-08-13, engineer decision):** an invalid fraud-proof submission slashes the
submitter **when the submitter is a channel participant** (dispute-eligible: current or pending,
not already slashed) — the self-slashing guard is confirmed as intended design, chosen to further
disincentivize Byzantine behavior and bogus-proof spam from channel members. Non-participants stay
unpenalized deliberately: they hold no channel stake to slash, and their invalid submissions
remain no-ops. Threshold effects follow the normal slash-set rules ([`REQ-FP-4-WHKBXP`](disputes/fraud-proofs.md#req-fp-4-whkbxp)) — a self-slashed
submitter loses dispute participation and on-chain threshold membership. Rejected alternatives:
bonded submission, no-penalty-with-rate-limit, and a penalty restricted to provably malicious
submissions. Accepted consequences: honest mistakes and preflight races are slashable, so
submitters preflight proofs before sending; the residual preflight race and the batch-atomicity
interaction remain verification items. Recorded normatively as [`REQ-FP-6-TS1QAV`](disputes/fraud-proofs.md#req-fp-6-ts1qav) in
[protocol/fraud-proofs.md](./disputes/fraud-proofs.md); the current implementation already
conforms.

<a id="oq-3-1ahkgw"></a>

## OQ-3-1AHKGW — Leader election beyond round-robin

The carried-forward-suffix safety argument depends on round-robin leader election. Under another
policy, a valid non-final suffix may be reverted, with different safety, liveness, and
accountability risks. Unresolved: the exact attribution and penalty rules for each objectively
provable violation under a non-round-robin schedule, its interaction with virtual voting and
longest-valid-chain reduction, the circumstances in which a state may revert, and how long-lived
channels keep milestone-chain proofs bounded and prevent or recover from long-range conflicting
histories.

<a id="oq-6-4jpne5"></a>

## OQ-6-4JPNE5 — P2P gossip rate limiting

No gossip rate-limiting policy is designed yet. Needed: the unit of limiting, identity/peer scope,
burst behavior, queue and backpressure rules, prioritization of protocol-critical messages,
consequences of exceeding limits, and interaction with retries, offline peers, and transport
differences — without preventing honest recovery, block confirmation, or dispute escalation. The
thresholds and enforcement mechanism are unresolved engineering work, required before the P2P
security model is complete.

**Engineer direction (2026-08-10):** enforcement lives in a **single, central rate limiter at
the RPC level**, shared across all RPC services (possibly scoped per peer) — deliberately not
per-service limits — so one clean mechanism protects everything. This limiter is also what
bounds the pre-execution block queue: a finite admission rate times the fixed entry lifetime
gives a bounded queue, so the queue needs no cap of its own
([`REQ-BLOCK-PIPE-5-WJ31RG` (Pre-execution merge layer)](block-progression/block-processing.md#req-block-pipe-5-wj31rg)). Still open:
the thresholds, burst/backpressure behavior, prioritization, and whether an additional fixed
per-peer limit is wanted. Implementation is required before production.

<a id="oq-7-m5g9m3"></a>

## OQ-7-M5G9M3 — `onlySelf` guard under the improved Diamond architecture

The planned Diamond refactor (selector-based routing, focused facets, versioned diamond storage)
changes the call topology the `onlySelf` self-call guard was designed for. Whether the guard
remains necessary must be re-evaluated from first principles before it is preserved or removed.

The guard exists because the composable deposit, withdraw, and state-transition entry points are
public on the proxy yet must only run as internal steps of a larger operation; the self-call also gives
them a fresh call frame (memory and return-data isolation) that an in-frame delegation would not.
Options: make them internal to the proxy, route them but keep the guard, or keep the self-call for
frame isolation. The refactor must pick one and state why.

<a id="oq-8-peyaaq"></a>

## OQ-8-PEYAAQ — Clock-skew and bias values

The time model requires an explicit maximum clock skew and a deliberate bias/lag that trades
responsiveness against false time-based failures. The concrete values are a configuration decision
that must be chosen and validated empirically under representative delay, skew, reorganization,
and block-production conditions.

Code-derived specifics: the sync tolerance factor is unresolved in code (1× vs. 2× average block
time, a live TODO); the clock syncs once per session (at init and on provider replacement) with no
periodic re-sync cadence defined; no explicit maximum-skew constant exists anywhere; and the
default window values (15/5/30/30 s) are development defaults. See
[protocol/time.md](./protocol-model/time.md) §2–3. Also covers the unquantified underlying-chain
timestamp-manipulation bounds relative to the protocol windows (inherited from
[`OQ-9-XR1MFS`](open-questions.md#oq-9-xr1mfs) on its resolution; [protocol/time.md](./protocol-model/time.md) §5.3).

<a id="oq-9-xr1mfs"></a>

## OQ-9-XR1MFS — Timeout precedence edge rules

The timeout reduction rules (slashes suppress timeouts in a fork; at most one timeout per fork,
targeting the lowest timed-out height) have unresolved edges: what exactly counts as _the same
fork_, how block heights are compared across different proven histories, when submitted evidence
becomes available to the timeout target, and how a fraud proof revealed by that evidence changes
an already proposed timeout.

**Resolved (2026-08-14, engineer decision):**

1. **Only a slash cancels a proposed timeout** (normatively
   [`INV-DIS-7-9GGZSD`](disputes/disputes.md#inv-dis-7-9ggzsd)). Every other valid dispute input
   — self-removal-only disputes, the accused's own counter-dispute, any slash-free dispute with
   no timeout claim — leaves the timeout applied: such inputs leak no information the timed-out
   participant could not already have known or that is relevant to it, so they cannot legitimize
   ignoring the missed slot ([`INV-DIS-8-1GY6Q5`](disputes/disputes.md#inv-dis-8-1gy6q5) amended;
   permutation [`INV-DIS-8-1GY6Q5.T1.P19`](disputes/disputes.md#inv-dis-8-1gy6q5.t1.p19)). Rationale for the slash side: if the timeout still
   applied, an attacker could remove an honest participant at the cost of a slash; with
   suppression the attacker is simply slashed and no timeout applies.
2. **"The same fork" means the `forkId`** — a reality that prevails out of the dispute game after
   a genesis — never divergent block histories inside one `forkId`. Leader election is
   deterministic as a function of state, so exactly one block exists per state: intra-`forkId`
   divergence implies a double-sign by construction.
3. **Height comparison across proven histories is sound as implemented.** Fork choice inside a
   `forkId` is longest-chain (the `latestBlock` reduction rule); a submitter bringing a divergent
   history to the dispute game discloses the double-sign, and the resulting slash suppresses any
   timeout — so raw `transactionCnt`/`blockHeight` comparison needs no one-chain proof.
4. **Evidence availability needs no finer definition.** Evidence changes an already-proposed
   timeout only via the slash set at reduction time or by killing the dispute during the kill
   period — intended; the observation moment of non-slash inputs is immaterial.

[protocol/disputes.md](./disputes/disputes.md) §5, §6.1, and §6.2 record the decisions.
The exact inclusive/exclusive boundary comparisons of the `Timeout*` dispute-fraud-proof rules
remain a mechanism question, outside this protocol decision.
Unquantified underlying-chain timestamp-manipulation bounds relative to the protocol windows
remain with [`OQ-8-PEYAAQ`](open-questions.md#oq-8-peyaaq) / [protocol/time.md](./protocol-model/time.md) §5.3.

<a id="oq-10-04ync4"></a>

## OQ-10-04YNC4 — Spectate/join failure-point details

The admission flow (spectate → unanimous join authorization → deposit → inbound inclusion →
forced inclusion via dispute if ignored) needs exact parameters for every failure point: the
deadlines, required signatures and message contents, ordering rules, the forced-inclusion proof,
and the refund or exit behavior when a deposit is acknowledged on-chain but never included.

Code-derived specifics: the SDK auto-signs any structurally valid join request (a code TODO marks
the missing admission-policy hook), so unanimity is currently signature collection, not consent;
the inclusion deadline is a heuristic (`participants + 1` blocks), not a normative rule;
concurrent-join semantics are undefined; spectate-time simulation of consumer side effects is
stubbed; and the first inbound block's height is not bound to the lower snapshot. See
[protocol/cross-layer-messages.md](./settlement/cross-layer-messages.md) §3–4.

Additional implementation gaps: the SDK promotes itself to `PENDING_PARTICIPANT`
**before** the join transaction is even sent (never waiting for a canonical chain event; a
dropped transaction leaves the node pending — candidate rule: stage locally, promote on the
canonical event, roll back on reorg; the roll-back-on-reorg part is pending on the chain-finality
assumption, [chain finality](runtime/chain-observation.md#assumptions-and-constraints)); and the spectate path **blacklists a peer for any request
failure**, including plain timeouts and transport errors — conflating unavailability with
Byzantine behavior, contrary to the fault taxonomy in
[security/trust-model.md](./security/trust-model.md).

**Partially resolved (2026-08-31):** initial channel load now selects one authenticated peer and uses
two independent local agreement windows; selected-peer failure aborts the uncommitted runtime without
fallback. First-join and top-up deadlines are assigned internally, and `PENDING_PARTICIPANT` is set only
after the membership receipt succeeds. Accepted pending or participating state is preserved after later
operational failure. Refund/exit behavior for a deposit that is never included, and the full forced-inclusion
proof contract, remain open.

<a id="oq-11-38s3se"></a>

## OQ-11-38S3SE — Channel-balance invariant definition

The aggregate channel-balance invariant (claimed in-channel value is backed by deposits minus
withdrawals under the application's balance algebra) protects late joiners syncing from a
snapshot against undercollateralized colluding states. Unresolved: the precise invariant per
supported balance model (integer, composite, non-fungible), its snapshot proof inputs, exactly
when it is checked, and how it treats joins, deposits, withdrawals, and exits.
Where it is enforced today is itself a gap — see [`OQ-19-Y8FDQX` (Channel-balance invariant enforcement points)](../implementation/open-questions.md#oq-19-y8fdqx).

<a id="oq-12-b45q7n"></a>

## OQ-12-B45Q7N — Book-like overview vs. tree as authoritative reference

How to retain a book-like, top-to-bottom onboarding overview while keeping the documentation tree
as the maintainable authority. **Current resolution:** the root [README.md](../README.md) is the
onboarding overview; the tree is the authoritative reference; both must stay consistent (see
[governance.md](../governance.md) §5). Revisit only if the two drift in practice.

<a id="oq-16-6avf5b"></a>

## OQ-16-6AVF5B — Slash-set lifetime across parallel windows

`_clearDisputeData` deletes the on-chain slash set when channel storage is cleared, and a code
`TODO!` questions this: a slash consumed by one fork's reduction could be needed by a parallel
window. Define the slash set's ownership and lifetime rules. See
[protocol/fraud-proofs.md](./disputes/fraud-proofs.md) §6.

<a id="oq-18-2nk97t"></a>

## OQ-18-2NK97T — Exit-recording asymmetry between slash and remove

**Resolved and implemented (2026-09-07):** both external wrappers record one exit through `_addExitChannel` when their hook succeeds. The hooks retain their own balance semantics. The dispute consumer uses returned exits and does not consume the machine buffer; the next SDK state transition clears that buffer before executing. Absent and repeated targets add no exit. See [`REQ-SM-8-8CHSQ8`](protocol-model/state-machines.md#req-sm-8-8chsq8) and [`REQ-SM-10-JD8TSF`](protocol-model/state-machines.md#req-sm-10-jd8tsf).

<a id="oq-20-z9361v"></a>

## OQ-20-Z9361V — Outbound stream generality and failure behavior

`_processCustomOutboundMessage` unconditionally reverts and its override point sits on
`StateChannelCommon`, which integrators do not extend, so the outbound stream is not yet
general-purpose (inbound has a proper hook on `AStateMachine`). A failing consumer `withdraw`
reverts the entire snapshot advance, wedging the stream. Residual funds on channel close are a
live `TODO` (treasury). Define the custom-outbound registration point, per-message failure
isolation, and the close-out path. See
[protocol/cross-layer-messages.md](./settlement/cross-layer-messages.md) §1–2, §5.

The failure-isolation decision is really _atomic range vs.
commit-a-prefix_ — prefix processing lowers retry cost but needs exact next-height semantics and
per-message consumer-failure classification (including reentrancy, duplicate calls, and a
consumer that succeeds then returns malformed data). The close-out decision should cover the full
empty-channel terminal rule: remaining balance destination, pending inbound value, unresolved
outbound value, slash proceeds, dispute-data retention, and who may submit final cleanup.

<a id="oq-26-xh59sp"></a>

## OQ-26-XH59SP — On-chain wrong-turn enforceability

**Decided (2026-08-10):** turn authorization is a protocol-layer responsibility, enforced
generically for all state machines — the SDK validation pipeline rejects a wrong-author block
before it reaches `stateTransition`, and in-contract turn checks are optional defense in depth
([`REQ-SM-6-BJZVQ5`](protocol-model/state-machines.md#req-sm-6-bjzvq5)).

**Remaining question — the on-chain side.** Observed facts: the
`BlockInvalidStateTransition` handler (`FraudProofFacet._handleBlockInvalidStateTransition`)
re-executes the transition and compares snapshot hashes; it never consults `getNextToWrite`.
The SDK escalates a detected wrong leader through the same `invalidStateTransitionDetected`
path as any invalid transition. The comment above `AStateMachine.stateTransition` still says
wrong-turn fraud-proof soundness depends on the implementation's own check, and the passing
wrong-turn Foundry test relies on `MathStateMachine`'s in-contract `require`.

Inferred concern: against a state machine with no in-contract guard, a wrong-turn block that
otherwise executes correctly re-executes successfully with a matching snapshot — the fraud proof
returns invalid and the self-slashing guard punishes the honest submitter.

Options for engineer resolution: (a) add a generic author-vs-`getNextToWrite` check to the
on-chain handler (or a dedicated wrong-author fraud-proof type); (b) confirm that no on-chain
wrong-turn proof is ever needed (a wrong-turn block can never finalize or enter a valid state
proof) and change the SDK escalation so it does not submit an unsound proof; or (c) some
combination. The stale source comment at `AStateMachine.stateTransition` should be updated with
the resolution.

<a id="oq-27-gt4w09"></a>

## OQ-27-GT4W09 — Reducer eligibility is disabled

`reduceAndFinalize` has its `canParticipateInDisputes(channelId, msg.sender)` check commented
out, while dispute upload and `challengeDisputeReduction` enforce it — so today anyone can
reduce, but only eligible participants can upload or challenge. Decide who may reduce: anyone
(permissionless, with anti-spam), a deterministic eligible participant first with permissionless
fallback, or a threshold-signed fast path with fallback. Then make every entry point consistent.
See [protocol/disputes.md](./disputes/disputes.md) §5.

<a id="oq-28-rp46pw"></a>

## OQ-28-RP46PW — Equal-height reduction tie-break

When two valid dispute candidates carry the same `transactionCnt`, `reduce()` picks the one with
the numerically smaller block hash. The rule is deterministic and cheap but has never been
engineer-approved, and it gives a block author a hash-grinding surface: transaction encoding can
be varied to win same-height ties. Alternatives: prefer stronger confirmation evidence, or treat
same-height distinct valid candidates as slashable equivocation. Decision criteria: no benefit
from grinding, compatibility with virtual votes and membership changes, bounded gas, and a clear
fraud target. See [protocol/disputes.md](./disputes/disputes.md) §5.

<a id="oq-29-efy4nf"></a>

## OQ-29-EFY4NF — Signature domain separation

Every protocol signature (blocks, transactions, joins, opens, disputes) is a plain
EIP-191 `signMessage(keccak256(abi.encode(struct)))` — no EIP-712 domain, no chainId, no
verifying-contract address, no protocol version, no object-type tag beyond the struct shape. And
`OpenChannel.channelId` is caller-chosen. Consequence: signatures are replayable across manager
deployments and across chains that host the same channelId. Decide the signed-domain policy
(bind protocol version, chain, manager deployment, object type; keep on-chain verification
affordable) and the migration plan for proofs signed under the old scheme. Feeds the
completeness review ([`OQ-5-4Q38M5` (Fraud-proof completeness security review)](../audit/open-questions.md#oq-5-4q38m5)). See
security/open-security-review.md.

<a id="oq-32-5ndd24"></a>

## OQ-32-5NDD24 — Proof and audit size bounds

No admission policy for milestone length or proof-walk gas has been selected. The pointed-step
counter avoids re-walking earlier milestones, but binding, copying and hashing the supplied data
still grows with proof size. These are separate limits: a short walk does not imply a constant
cost challenge, and a transport frame cap does not establish safe chain gas. Bounds need
measurements on the target chain and client. See [state proofs](./disputes/state-proofs.md) and
[data availability](./security/data-availability.md).

<a id="oq-33-1n5by1"></a>

## OQ-33-1N5BY1 — Maximum participant count is not enforced

The contracts enforce a minimum of two participants but no maximum; unbounded sets grow the
O(n²) duplicate/threshold loops and dispute/proof gas without bound. The design target is small
partitions (about six, at most roughly ten). Decide the benchmark-backed hard limit and enforce
it in `open`/`join` (and RPC) rather than degrading without bound. See
[security/trust-model.md](./security/trust-model.md) (topology).

<a id="oq-34-fy08v2"></a>

## OQ-34-FY08V2 — RPC boundary decisions

Grouped decisions surfaced while specifying the peer-RPC model
([peer-communication/rpc.md](./peer-communication/rpc.md)); each is marked in place in that document:

- **Deferred retry of request-style calls.** A guard failure that defers the call for replay after
  authentication still sends its declared rejection to a request-style caller at once, so the caller
  settles that correlation identity on the early rejection and the replayed copy's second response is
  ignored as unmatched ([`REQ-RPC-2-SZDTTM` (Request lifecycle)](peer-communication/rpc.md#req-rpc-2-szdttm)). Deferral
  therefore only benefits one-way calls. Decide whether request-style calls are held without an early
  rejection or never deferred. A second wrinkle: on a transport that is not negotiating, the failure
  handler closes the transport before the rejection is attempted on it.
- **Handshake channel binding.** Tracked in [`OQ-35-E5RRDF`](../implementation/open-questions.md#oq-35-e5rrdf).
- **Protocol versioning.** No version negotiation or compatibility scheme exists anywhere in the
  RPC layer (only the `peer3:init-handshake:v1` domain tag). Couples to [`OQ-29-EFY4NF`](open-questions.md#oq-29-efy4nf) (signature
  domains): one versioning decision should cover both.
- **Ban durability across reconnects.** Every live transport has an unauthenticated profile, so a
  pre-handshake verdict can ban its live Holepunch handle. Decide whether that ban must survive a
  new SDK peer handle or process restart before the EVM identity is authenticated.
- **Failure-outcome policy consistency.** _Resolved 2026-09-16._ Endpoint outcomes were per-service
  accidents: join-signature validation failures are penalty-free request errors (free probing), while
  spectate failures blacklist permanently ([`DEF-5-E8TP9N`](../audit/open-findings.md#def-5-e8tp9n));
  WebRTC signaling failures are silently ignored. The policy is now stated once as a four-outcome
  ladder that no close inherits from another caller — close with reconnect allowed; a counted close
  that spends one of the peer's bounded retries for the session; suspension for the session without a
  verdict, applied by the counted close that reaches the bound; and close and exclude with a persisted
  verdict — and only an attributable fault by the peer takes the last
  ([`REQ-RPC-6-E60S4J` (Ordered ingress verification)](peer-communication/rpc.md#req-rpc-6-e60s4j),
  [`REQ-AUTH-4-JWCF71` (Penalty requires proof, and clock faults are not proof)](peer-communication/handshake.md#req-auth-4-jwcf71)).
  Silence, timeouts, clock differences, a burned lobby or negotiation window, a sync request that
  fails, and a refused or silent dispute acknowledgement are counted closes; a name this deployment
  does not have ([`REQ-RPC-8-44XECF` (Compatibility before protected calls)](peer-communication/rpc.md#req-rpc-8-44xecf)),
  a peer's polite abort, and failures that may be local keep reconnect allowed with no count
  ([`REQ-LOBBY-7-BXQ1QA` (Symmetric timeout consequence)](peer-communication/lobby-matching.md#req-lobby-7-bxq1qa),
  [`REQ-NEG-4-ZQ0985` (Committed-attempt admission and recovery)](peer-communication/channel-negotiation.md#req-neg-4-zq0985)). The counter is
  one per peer for the session, keyed by the transport key before proof and the identity after, so a
  first contact that keeps failing is refused by its key. The verdict is persisted as identity and
  reason. The rejected alternative was a lobby-session do-not-rematch set beside the ladder: it added
  bookkeeping with no distinct observable behavior once the counted close exists.
  _Rationale:_ conflating unavailability with misbehavior punishes honest peers, which the security
  review forbids as a general principle; the bound keeps a peer that never succeeds from looping
  forever. _Decided 2026-09-17:_ the sync-timeout and dispute-acknowledgment silence paths retained on
  2026-09-07 ([`DEF-5-E8TP9N`](../audit/open-findings.md#def-5-e8tp9n)) now take the counted close too.

<a id="oq-spec-lobby-1-d65ytt"></a>

## OQ-SPEC-LOBBY-1-D65YTT — Deferred-admission queue bound

The two-agreement-window admission grace permits authenticated requests to wait while local service
readiness catches up. The current protocol does not define a per-transport queue cap or the exact
overflow result. A later hardening decision must choose a small bound, decide whether overflow is a
request rejection, transport disconnect, or identity exclusion, and state how already queued requests
settle. Until then, implementations must preserve the bounded wait duration and must not claim a bounded
message count for pre-readiness traffic.

<a id="oq-38-ey27t5"></a>

## OQ-38-EY27T5 — Runtime budgets, scheduling determinism, and test isolation

Follow-ons to the 2026-08-10 runtime decisions ([`REQ-RUN-13-27YE2T` (Isolated placement is the default)](runtime/execution.md#req-run-13-27ye2t)/14/15):

- **Memory budget under the phone envelope (blocks [`REQ-RUN-13-27YE2T` (Isolated placement is the default)](runtime/execution.md#req-run-13-27ye2t)).** Default-on workers put three
  execution contexts per peer on a device with a few hundred MB of usable heap. _Resolved
  2026-08-10:_ placement does not vary by device — no profile branching; the envelope is a hard
  budget the implementation must meet. _Still open:_ the concrete per-context budget, the
  aggregate per-peer ceiling, the reduced per-worker cap (1024 MB is CI containment and too high),
  and the measurement showing three contexts fit. Until these exist the default-flip is blocked.
- **Worker capability detection.** Flipping the defaults requires detecting runtimes that deny
  workers and falling back inline; the mechanism and its failure behavior are undesigned. This is
  a fallback path, not a device profile.
- **Throughput/latency targets.** None exist, so [`REQ-RUN-14-YAHYR4` (Mid-range mobile browser envelope)](runtime/execution.md#req-run-14-yahyr4) is a memory envelope only and the
  measurement §44 requires cannot be defined. Decide block-confirmation round-trip, dispute-path
  latency, and sustained rate at six participants.
- **Default-flip prerequisites.** Whether flipping the worker defaults requires runtime
  feature-detection with automatic inline fallback (browsers that deny workers).
- **Cross-kind message ordering.** A paired channel delivers in send order and the event and error
  streams rely on it ([`REQ-RUNTIME-2-KBXKTG` (Ownership and ordering)](runtime/execution.md#req-runtime-2-kbxktg)), but no
  rule states the relative order between a request's settlement and the events or host errors emitted
  around it on the same channel. Decide whether that order is guaranteed.
- **Equivalence oracle scope.** Whether event _ordering_ must match exactly or only the emitted
  multiset ([`INV-RUNTIME-1-AKRHAK` (Execution equivalence)](runtime/execution.md#inv-runtime-1-akrhak) currently says same events).
- **Test scheduling and isolation.** No cross-peer deterministic scheduler exists — coordination is
  polling plus event barriers and cooperative hold/release stubs; and the default is one shared
  chain and discovery registry per machine, with concurrent tests separated only by account-range
  slots and a stamped channel id. Decide whether to commit to a determinism mechanism and whether
  the isolation guarantee should be one chain per test process.

<a id="oq-39-c3eamn"></a>

## OQ-39-C3EAMN — Reduce: stateful (chain-reading) or stateless (commitment-only)

**Question.** Should dispute reduction read the channel's on-chain state during execution, or
statelessly fold only the committed dispute inputs? `For this protocol version:` the fold is
stateful in exactly two fields ([disputes.md §5](./disputes/disputes.md#5-reduction-rules-and-order-independence)):
`slashedParticipants` unions in the channel's authoritative on-chain slash set (filtered to
entries with timestamp ≤ window expiry and to the participant union), and
`latestInboundMessageBlockHash/Height` is taken from the chain's inbound stream walked back to
window expiry. Everything else reduces the committed dispute set alone. Reading and verifying the
included commitments is required under either answer (`areDisputesCommitted` one-to-one matching);
the question is only whether chain state beyond those commitments feeds the fold.

- **Stateless direction.** A pure fold over verified committed inputs is reproducible from the
  committed data alone (no chain view at a particular height or time), simplifies the
  order-independence and convergence analysis ([`INV-DIS-5-J1QZ92`](disputes/disputes.md#inv-dis-5-j1qz92)), keeps the off-chain
  reducer and the on-chain apply path trivially in agreement, and fits the optimistic-reduction
  direction where challengers must cheaply re-derive the result (couples to the dormant
  `challengeDisputeReduction` question, [`OQ-40-M12S72`](open-questions.md#oq-40-m12s72)). But both stateful
  reads exist for omission resistance: chain injection of the slash set is what makes per-dispute
  subset listing safe, and the chain-read inbound tip is what makes forced inbound inclusion
  effective. A stateless reduce must re-establish both guarantees explicitly — for example,
  require disputes to commit the slash set and inbound tip and enforce completeness at
  upload/commit time instead of at reduce time.
- **Stateful direction.** Keeps the chain as the authority no disputer can omit, but ties the
  reduce result to chain-read timing (the window-expiry filters), requires an equivalent chain
  view for every off-chain recomputation and audit, and widens the surface where the off-chain
  and on-chain reducers can diverge.

**Decision needed.** Choose the model. If stateless: specify where slash-set completeness and
forced inbound inclusion are enforced instead. If stateful: specify the exact chain reads —
source, expiry filtering, and the chain view an off-chain recomputation requires — as normative
inputs of the reduction.

<a id="oq-40-m12s72"></a>

## OQ-40-M12S72 — `challengeDisputeReduction`: dormant scaffolding or dead code

**Question.** `For this protocol version:` every reduction commit path passes
`reductionTimestamp = now − evidenceTime`, so the reduce-challenge period is already expired at
commit time and finalization is immediate — the reduction is recomputed on-chain from the
committed set, so the result is objectively correct at commit. Consequently
`challengeDisputeReduction` (which requires a _non-expired_ challenge period, and on a successful
challenge slashes the previous reducer and re-commits, or slashes the challenger on a failed one)
is unreachable from any current commit path ([disputes.md §4.3](./disputes/disputes.md#43-reduction-and-finalization)). Decide whether it is
intentionally dormant scaffolding for the optimistic-reduction design or dead code to remove.

`Intended:` under the optimistic design the reduced result would be committed as a bare hash with
a real challenge period; the current immediate-finalization behavior would become the fast path.

**Couplings.** The optimistic direction interacts with [`OQ-39-C3EAMN`](open-questions.md#oq-39-c3eamn) (a stateless reduce is
cheaper for challengers to re-derive) and with [`OQ-27-GT4W09`](open-questions.md#oq-27-gt4w09) (reducer eligibility is
enforced in `challengeDisputeReduction` but disabled in `reduceAndFinalize`). If dead code:
remove the function and the challenge-period machinery it implies. If scaffolding: keep it
non-normative until the optimistic design is specified, and state explicitly that no current
commit path can be challenged.

<a id="oq-43-hwrtnf"></a>

## OQ-43-HWRTNF — Delegated contest authorization

The version-one watchtower ([`REQ-TRUST-4-KW24NF`](security/trust-model.md#req-trust-4-kw24nf))
needs its contest authorization decided. Opening a dispute and contesting a timeout require
`msg.sender == disputer` plus dispute eligibility, i.e. the participant's own funds-controlling
key; a keyless watchtower is limited to submitting dispute fraud proofs
(`applyDisputeFraudProofs` accepts valid proofs from any sender). Until decided, full offline
protection needs a node holding the participant's own key.

Alternatives: (a) contest-only delegate keys registered on-chain per participant, allowed to
submit disputes/contests but not withdrawals; (b) make additional contest paths permissionless
where safe, shrinking what a delegate needs authority for; (c) accept the replica-node requirement
and document it as the operating model. Blocking effect: the watchtower requirement
([`REQ-TRUST-4-KW24NF`](security/trust-model.md#req-trust-4-kw24nf)) and any offline-participant
product claim stay conditional until decided. Requested decision: which direction, and whether it
lands before or after version one.

`Engineer direction (recorded, still open):` a watchtower does not need authority to _commit_ to a
dispute — it only needs to kill invalid ones. A channel where no valid dispute is ever opened is an
acceptable outcome as long as no invalid dispute survives: the absent participant, once back
online, can open the valid dispute itself and settle and exit provided nobody timed it out
meanwhile. That points at alternative (b) — permissionless kill paths — rather than delegate keys.
The question stays open until watchtowers are designed; the supporting game theory is specified
then, not now.

<a id="oq-44-3y5md7"></a>

## OQ-44-3Y5MD7 — Watchtower deployment shape

The version-one watchtower ([`REQ-TRUST-4-KW24NF`](security/trust-model.md#req-trust-4-kw24nf))
has its sub-assumptions specified but not its concrete shape. The direction under consideration is
a watchtower that runs as an ordinary peer with spectator-equivalent access — one more peer status
and validation strategy — indistinguishable from a spectator to the other participants, so anyone
can run one permissionlessly and the same mechanism also serves recovery.

Alternatives: (a) the spectator-equivalent peer above; (b) a distinct delegate role with its own
peer status, authorization, and data-access rules; (c) no protocol-level shape at all — a
participant runs a second node holding its own key. Deciding this fixes what the delegate learns
(the Privacy sub-assumption) and how it obtains block history and evidence (the Data availability
sub-assumption), and it interacts with [`OQ-43-HWRTNF`](open-questions.md#oq-43-hwrtnf): a
spectator-equivalent peer is keyless, so it depends on kill paths being permissionless. Requested
decision: which shape version one targets, and whether the watchtower peer status is specified
alongside the spectator status or after it.

<a id="oq-45-aczcde"></a>

## OQ-45-ACZCDE — Subjective post-authentication engagement policy

The handshake establishes objective facts only — proven key control and clock compatibility — and
at the current baseline every completed peer proceeds to continued interaction
([`REQ-AUTH-7-VJFSD5`](peer-communication/handshake.md#req-auth-7-vjfsd5),
[`INV-AUTH-3-0QP5E9` (Objective facts only)](peer-communication/handshake.md#inv-auth-3-0qp5e9)). No specification yet
defines how a node forms a local, subjective opinion about whether to keep interacting with a
proven identity. Such an opinion may differ between nodes, must not erase or contradict the
objective authentication facts, and must remain separate from channel participation
([`REQ-AUTH-5-BQG9AG` (Post-authentication engagement follows the local lifecycle)](peer-communication/synchronization.md#req-auth-5-bqg9ag)).

The future owning specification must define: admissible evidence inputs; decision outcomes and
their effect on later interaction; default behavior and policy-unavailable or policy-error
behavior; reevaluation triggers and outcome changes; persistence across reconnects or process
restarts; and the relationship between rejection, connection termination, and identity exclusion.
Candidate scenarios (non-normative, not accepted oracles): one node accepts and another rejects the
same proven identity without contradiction; a node ends later interaction without erasing the proof
result; the policy is unavailable or errors and the node must choose between continued interaction,
temporary refusal, and termination; new evidence arrives after an earlier decision and the opinion
is reevaluated. Requested decision: whether and when to specify this policy, and its default until
then (the current default is the no-opinion baseline).

<a id="oq-spec-open-1-12rh7a"></a>

## OQ-SPEC-OPEN-1-12RH7A — On-chain enforcement of the opening deadline

The opening terms carry a deadline (`OpenChannel.deadlineTimestamp`). Negotiation treats an opening
as failed when that deadline expires
([channel-negotiation.md](./peer-communication/channel-negotiation.md)). No requirement states
whether the base-layer open operation must reject terms whose deadline has passed. The open entry
point in [admission-and-funds.md](./enforcement/admission-and-funds.md) and the opening phase in
[lifecycle.md](./settlement/lifecycle.md) list no deadline check. Join and top-up do state the
rule ([`REQ-ENFADM-1-V926CA` (Self-submission with pinned state)](enforcement/admission-and-funds.md#req-enfadm-1-v926ca)).

Requested engineer decision: must open reject opening terms after their deadline?

- **Reject on-chain.** Open MUST fail when chain time is past the deadline, the same rule as join.
  A signature on opening terms then stops authorizing a channel when its window ends.
- **Leave it to the integrator.** The deadline stays an off-chain negotiation bound, and the
  integrator's deposit adapter may enforce it. A counterparty that kept the signatures can then
  open the channel at any later time, after the other side abandoned the attempt.

Blocking effect: the two answers give a different observable result for a late open, and the
question is security-relevant because it decides how long an opening signature authorizes a
channel. Until the decision, no requirement owns this behavior, so no planned test covers open
before, at, and after the deadline. The chosen rule needs a requirement and permutations in
[admission-and-funds.md](./enforcement/admission-and-funds.md), plus matching updates in the
implementation, verification, and audit layers.

**Resolved (2026-10-04, engineer decision):** reject on-chain. Open MUST fail when chain time is past
the opening deadline, with the same boundary as join: the terms are valid up to and including the
deadline. The check runs before any deposit or channel state change. The rule is normative in
[`REQ-ENFADM-4-2NN96F` (Opening terms expire at their deadline)](enforcement/admission-and-funds.md#req-enfadm-4-2nn96f), with planned permutations for open
before, at, and after the deadline and for retained signatures submitted after SDK expiry. The
opening phase in [lifecycle.md](./settlement/lifecycle.md) and the negotiation flow in
[channel-negotiation.md](./peer-communication/channel-negotiation.md) link it. Rejected alternative:
leave the deadline to the integrator, which kept a retained opening signature valid indefinitely.
Consequence: once chain time is past the deadline, retained signatures cannot open the channel for any
integrator. The SDK's own expiry observation runs `agreementTime` after the deadline on its chain-synced
clock, not on chain time, so a negotiation the SDK treats as expired cannot open the channel as long as
chain time does not trail that clock by more than `agreementTime`.

<a id="oq-spec-open-2-yqtttb"></a>

## OQ-SPEC-OPEN-2-YQTTTB — Minimum remaining window for an opening proposal

Open rejects terms past their deadline
([`REQ-ENFADM-4-2NN96F` (Opening terms expire at their deadline)](enforcement/admission-and-funds.md#req-enfadm-4-2nn96f)).
The higher peer accepted any proposed deadline after its current time and up to 120 seconds later.
A lower peer could therefore propose a deadline one or two seconds ahead. The higher peer then signs,
submits, and pays for an `open` that reverts as expired, and the failed receipt is not the proposer's
fault, so the proposer takes no strike and can repeat it.

Requested engineer decision: must the higher peer refuse a deadline that leaves less than a minimum
window, and is a too-close deadline an invalid deadline or a no-strike decline?

**Resolved (2026-10-05, engineer decision):** reject it as an invalid deadline. The higher peer rejects
a proposal whose deadline is less than 30 seconds after its current time, half of the 60-second window
an honest proposer uses. Exactly 30 seconds is accepted. The rejection is the existing invalid-deadline
outcome in [channel-negotiation.md](./peer-communication/channel-negotiation.md): exclude the proposer
before anything is signed or submitted. The rule is covered by
[`INV-NEG-1-6FW90P.T1.P11`](peer-communication/channel-negotiation.md#inv-neg-1-6fw90p.t1.p11). Rejected
alternatives: skip submission below the minimum as a no-strike decline, which saves gas but lets the
proposer waste matches without limit; and accepting and documenting the risk.

<a id="oq-spec-spectator-relay-1-v6f216"></a>

## OQ-SPEC-SPECTATOR-RELAY-1-V6F216 — Future spectator relaying

Open future design; non-blocking for the current no-relay policy ([`REQ-GOSSIP-3-HQZNQX` (Re-broadcast on growth)](peer-communication/block-gossip.md#req-gossip-3-hqznqx)).

Decide whether spectators may relay unsolicited confirmations. Relaying could improve connectivity,
but transport attribution currently makes the forwarder accountable and eligible source identities
bound retention. A future design must specify how a spectator earns a bounded source allowance,
who is punished for junk it forwards, how identity rotation is bounded, and how peers distinguish
relay authorization from author/signature membership. Keeping participant-only relaying is the
settled present behavior. A role claim or valid proof alone must not silently grant relay authority.

<a id="oq-spec-sp-recovery-1-n85p7t"></a>

## OQ-SPEC-SP-RECOVERY-1-N85P7T — Loss of the only higher-state commitment after evidence closes

A higher-state commitment can be killed after admission has closed while a lower valid commitment survives.
The peer may already have concluded that its own evidence adds nothing because its computed reduction agrees
with the higher claim. A later kill can remove that earlier prefix without creating a duplicate-upload right.
The surviving lower commitment can therefore determine reduction. Rechecking alone does not reopen admission.

Owner: [dispute processing](disputes/dispute-processing.md), particularly the more-evidence and replacement
rules. Alternatives for the engineer to choose are changing evidence retention/admission or accepting the
remaining lower-state result; neither is selected. This blocks a recovery guarantee for this scenario,
not the selected best-effort implementation. Requested decision: how, if at all, must a peer preserve or
resubmit the higher state after admission closes? The scenario remains deferred.

<a id="oq-spec-sp-late-1-t4j935"></a>

## OQ-SPEC-SP-LATE-1-T4J935 — Recovery after a late challenge fails

Audit still runs best-effort after the kill window expires. A known-expired kill preflight sends nothing;
a sent late kill that fails propagates a fatal error. Owner: [dispute processing](disputes/dispute-processing.md)
and [fraud proofs](disputes/fraud-proofs.md). The engineer must choose whether to retain the fatal stop or define
a recovery procedure, including replacement evidence. No retry or recovery is implied. This blocks a future
recovery guarantee; it does not block documentation of the selected fatal-failure behavior.

<a id="oq-spec-sync-stale-1-cjtj6s"></a>

## OQ-SPEC-SYNC-STALE-1-CJTJ6S — Too-old sync and fork-adoption blacklist policy

**Decided (2026-12-04): implementation choice under the design owner's earlier rule.** An old valid proof costs nothing. A valid proof whose endpoint is below local finality is not installed and gives no verdict: the responder is neither rejected nor blacklisted, and the requester keeps its state, unless the proof shows a conflict with the requester's record ([`REQ-SYNC-5-M7W6JX` (Install only from where the requester stands)](peer-communication/synchronization.md#req-sync-5-m7w6jx)). An honest peer that is behind sends exactly such a proof, so it is not junk. Before this change, sync rejected and blacklisted such a responder, even when the peer was honestly stale or restarted. A supplied earlier start reaching the local final point is acceptable. An honest response can also race fork adoption and be blacklisted; that adoption-time policy predates this change. Accepted for now by the design owner (review of 2026-12-04): "an honest responder supplying verifiable proof and data should not be blacklisted merely because local reductions are ahead of on-chain settlement. … the current behavior is acceptable for now"; the fix is follow-up work outside this change.

Owner: [synchronization](peer-communication/synchronization.md), its requester-anchored validation and failure
rules. Alternatives are retaining current exclusion or defining a distinct stale/racing-response outcome with
specified retry and attribution rules. The too-old case is decided above. The fork-adoption race is
accepted for now by the design owner; follow-up outside this change.

Related finding: a chain block that lands during one sync verification can fail an honest payload
([`FIND-SYNC-8-E9K3YP`](../audit/open-findings.md#find-sync-8-e9k3yp)).

<a id="oq-spec-clock-1-z8tbfe"></a>

## OQ-SPEC-CLOCK-1-Z8TBFE — Keeping runtime clocks in agreement over a session

Each runtime takes its offset to the chain head timestamp once per session and never again
([time](protocol-model/time.md) §2). When chain time drifts from wall time during a session,
runtimes that took their offsets at different moments hold different estimates of chain time.
Once two runtimes differ by more than `agreementTime`, the handshake time check rejects every
request between them, and subjective block validation refuses valid blocks for lack of time, so a
late runtime cannot reach the others and a pending joiner can drop a valid block.

Owner: [time](protocol-model/time.md), the estimated chain time and its skew bound
([`REQ-TIME-2-VG94S7`](protocol-model/time.md#req-time-2-vg94s7)). Alternatives: periodic or
event-driven re-sync of every runtime's offset (cadence, and how a jump interacts with timers already
armed); a process- or node-level offset taken once and shared by every runtime of that process; or an
explicit maximum skew that honest runtimes must hold, with the windows sized from it. Requested
engineer decision: which clock model the protocol requires. Until then, the guarantee holds only
while chain time tracks wall time within `agreementTime` for the whole session.

<a id="oq-spec-evidence-race-1-tknwbj"></a>

## OQ-SPEC-EVIDENCE-RACE-1-TKNWBJ — Interpreting a lost evidence race

Raised 2026-10-08. A kill-and-dispute (or fraud proofs and a dispute) goes out in one transaction
whose upload is best effort: the kill lands even when the upload is refused. An upload refused
because the evidence period already expired lost the race to another participant's evidence. For now
that refusal is a no-op, with or without a kill in front of it
([dispute processing](disputes/dispute-processing.md), [`REQ-DISPUTE-PIPE-6-6FZB9M` (Minimal intervention and convergence)](disputes/dispute-processing.md#req-dispute-pipe-6-6fzb9m)).

A leaver's self-removal upload can lose the same race;
[`REQ-TJOIN-7-NNGTAY` (Terminal channel leave)](peer-communication/targeted-channel-join.md#req-tjoin-7-nngtay) requires it
to wait for the committed window's reduction, which removes the leaver or restarts the exit on the successor fork
(engineer decision 2026-10-10).

Owner: [dispute processing](disputes/dispute-processing.md), the kill-and-dispute and replacement rules.
Requested engineer decision: whether the node should do more after a lost race. Examples: rebuild
and upload when a kill emptied the window after the evidence end, check that the committed evidence
covers its own, or record a metric for lost races. Until the decision, the no-op stands and no
recovery is implied. This blocks a recovery guarantee for a lost race, not the selected no-op.

<a id="oq-spec-topup-1-g3d2mf"></a>

## OQ-SPEC-TOPUP-1-G3D2MF — Snapshot pin and countersignatures for a top-up

Raised 2026-10-11. A top-up uses the same confirmation as a first join: the threshold set countersigns it,
and it is pinned to the channel's on-chain snapshot, so a snapshot move before the submission lands refuses
it and needs a fresh collection ([join authorization](peer-communication/join-authorization.md),
[`REQ-JOINSIG-1-8X1A4V` (Pinned-state authorization)](peer-communication/join-authorization.md#req-joinsig-1-8x1a4v)).
A top-up comes from a signer that is already a participant: no state can reach the chain without that
signer, so the pin protects nothing that the signer's own signatures do not already protect.

Owner: [join authorization](peer-communication/join-authorization.md), the confirmation and its pin.
Alternatives: (1) keep the pin for top-ups (current); (2) drop the snapshot-hash match on chain for a
top-up only; (3) also allow a top-up without countersignatures from the other participants. Alternative
(3) needs a bound on the inbound message queue, because unsigned top-ups could flood it. Requested
engineer decision: which alternative the protocol uses. Until then, a top-up keeps the pin and the
countersignatures. This blocks a cheaper top-up path, not the current behavior.

<a id="oq-spec-join-rejoin-1-d506rt"></a>

## OQ-SPEC-JOIN-REJOIN-1-D506RT — Rejoin after eviction collects against the disputed snapshot

Open; to address later (Luka, 2026-10-26). Found in the shared poker client manager implementation
review. A peer evicted by a dispute that rejoins at once runs `collectJoinChannelConfirmation` in
`JoinChannelService`, which pins the chain's current snapshot and reads the chain's threshold set.
Until the adoption of the reduced fork lands on chain, that snapshot is the disputed one, so the
collection and its submission race the adoption, which changes the snapshot and can change the
threshold set.

Owner: [`REQ-JOINSIG-1-8X1A4V` (Pinned-state authorization)](peer-communication/join-authorization.md#req-joinsig-1-8x1a4v).
Alternatives: (1) keep collecting against the current on-chain snapshot and rely on the snapshot-move
retry (current); (2) a collector waits until the chain shows an undisputed snapshot before it collects.
Blocking effect: none for the current behavior; a lost race costs one more collection round and
submission. Requested engineer decision: whether this race is a defect, and whether a collector should
wait for an undisputed snapshot. Affected layers: implementation
([JoinChannelService](../implementation/source/src/rpc/network/services/joinChannel/JoinChannelService.ts.md)).

<a id="oq-spec-reduce-spectator-1-1ywdc5"></a>

## OQ-SPEC-REDUCE-SPECTATOR-1-1YWDC5 — Spectator reduction without the reduced latest state snapshot

Resolved (Luke, 2026-10-30): alternative (2). A node that does not hold the reduced head's snapshot and
state has no reduction yet: a non-participant aborts cleanly, a committed participant retries after
`chainFallbackTime`, a reduction it cannot back is not challenged, and a sync responder fails the request
without blacklisting the requester ([`FIND-REDUCE-BEHIND-1-S07637`](../audit/open-findings.md#find-reduce-behind-1-s07637)).
Before: found in the shared poker client manager implementation
review. `AgreementManager.getReduceData` threw "Missing latestStateSnapshot for reducedOutput in
storage for syncing" when the reduced output's latest block is a block whose state snapshot the runtime
never stored. A spectator that never executed the reduced latest block reaches it when it computes a
reduction (`ReductionComputationService`).

Owner: [`REQ-DISPUTE-PIPE-3-PHE3SQ` (Deterministic reduction)](disputes/dispute-processing.md#req-dispute-pipe-3-phe3sq).
Alternatives: (1) throw (current); (2) the reduction returns no result, as it does when the inbound view
cannot back the chain's reduced head. Blocking effect: none for participants that executed the block; a
spectator in this case fails the reduction. Requested engineer decision: which alternative applies.
Affected layers: [synchronization](peer-communication/synchronization.md), implementation
([ReductionComputationService](../implementation/source/src/stateManager/reduction/ReductionComputationService.ts.md),
[AgreementManager](../implementation/source/src/agreementManager/AgreementManager.ts.md)).

<a id="oq-spec-relay-1-sw2bkp"></a>

## OQ-SPEC-RELAY-1-SW2BKP — Confirmation re-broadcast volume delays counter-signatures past the agreement window

Open; to address later (Luka, 2026-10-28). Seen in a six-player game (three desktop and three mobile
browsers on one LAN, every link on WebRTC and stable): authors of ordered-contribution and voluntary-quit
blocks posted their blocks' calldata on-chain because, at the author's check one `agreementTime` (4 s)
after commit, not every participant's counter-signature had arrived. The links were healthy; the time went
into processing.

In that game every player received and sent about 24 messages and 310 KB per block, with peaks near
1 MB/s, and between two commits each player ran about 20 (4–68) merges of confirmations for blocks it
already held. A merge that adds any signature re-broadcasts the whole block confirmation to every peer
(`BlockValidationStrategy.goodNewSignaturesOnExistingBlock`), also after everyone has signed, because
each peer learns a block's signatures in several steps: about n × (n − 1) × (n − 1) messages per block
for n peers. The merges run in the same per-fork queue that commits new blocks
(`BlockQueueManager.executeQueuedEntry`), so a slow device's own counter-signature waits behind them. In
bursts the mobile devices committed 2–3 s after the first player, leaving about 1 s for their signature
to reach the author. Proof verification is not the cause (about 4 ms per ordered contribution).

Owner: [`REQ-GOSSIP-3-HQZNQX` (Re-broadcast on growth)](peer-communication/block-gossip.md#req-gossip-3-hqznqx).
Alternatives: (1) keep re-broadcasting all growth (current); (2) re-broadcast only while this peer can
still add signatures, and stop once everyone has signed; (3) send only the new signatures, not the whole
block; (4) each peer sends only its own signature and nobody relays others'. `agreementTime` stays the
calldata posting deadline (Luka, 2026-10-28). Blocking effect: none for safety; avoidable calldata posts
(gas, chain load) whenever a slow device lags, growing with the number of peers. Requested engineer
decision: which relay rule applies. Affected layers: [block gossip](peer-communication/block-gossip.md),
implementation
([BlockValidationStrategy](../implementation/source/src/stateManager/validationStrategy/BlockValidationStrategy.ts.md),
[BlockQueueManager](../implementation/source/src/stateManager/ingest/BlockQueueManager.ts.md),
[CalldataPostingService](../implementation/source/src/stateManager/chainFallback/CalldataPostingService.ts.md)).

<a id="oq-spec-proofstore-1-h52wpz"></a>

## OQ-SPEC-PROOFSTORE-1-H52WPZ — Retention rule for pruning below the on-chain snapshot

**Decided by the design owner (review of 2026-11-30):** "there is no reason to make pruning optional. It should always be 'on'. ... everything that is not in that StateProof can be pruned. All the snapshots and stateMachine states can also be pruned." This replaces the earlier rule
below, which is kept as history.

**Earlier rule (2026-11-28, replaced):** option (2) with no delay. When a re-root
writes the stored proof at a new chain anchor, the node deletes the blocks, snapshots, states and
change points of that fork below the anchor, and when the mirror's anchor leaves a fork, that
fork's history; neither runs while the local mirror holds a dispute on the fork. The anchor block
with its state and the fork genesis with its state stay for synchronization serving; message
blocks, calldata, queues, fraud proofs and the stored proof are never deleted. **Rule changed (2026-12-02):** the proof-evidence store is deleted; the audit results of a fork's disputes go when the fork is released ([`REQ-PROOFSTORE-8-R38KY5` (History pruning)](storage/proof-store.md#req-proofstore-8-r38ky5)).
Pruning is a setting that is off by default. Rejected: (1) prune nothing, which the design owner's pruning
rule replaces; (3) a fixed delay, since that rule prunes when the anchor advances. Consequences: a
late signature on the anchor block reads its union without the block below; a fork left through a
cross-fork adoption is still disputed in the mirror and keeps its history. Recorded in
[`REQ-PROOFSTORE-8-R38KY5` (History pruning)](storage/proof-store.md#req-proofstore-8-r38ky5) and [`REQ-STOR-4-MF6FT6` (Obligation-bounded retention)](storage/durability.md#req-stor-4-mf6ft6); tests
[`REQ-PROOFSTORE-8-R38KY5.T1.P3`](storage/proof-store.md#req-proofstore-8-r38ky5.t1.p3) and [`REQ-PROOFSTORE-8-R38KY5.T1.P5`](storage/proof-store.md#req-proofstore-8-r38ky5.t1.p5).
**Current rule (2026-12-01), from that decision:** no setting and
no retention besides the stored proof. The node now deletes, with every write of the stored proof, everything of the
fork that the proof and its tail do not hold, also while the mirror holds a dispute; a left fork is
released when the chain anchor leaves it and the node no longer executes it. The release rule of a
left fork: Decided (2026-12-04): implementation choice under the design owner's rule.

Original question: the stored proof starts at the mirrored chain anchor, so history below it is no
longer needed by it, while other readers may still need it (open windows, synchronization duty,
the anchor block's union, a late confirmation of the anchor block, the synchronization payload).
Owner: [storage/proof-store.md](./storage/proof-store.md).

<a id="oq-spec-proofstore-2-218xfc"></a>

## OQ-SPEC-PROOFSTORE-2-218XFC — Pruning above the anchor and lost exact-height checks

**Decided by the design owner (review of 2026-11-30):** "there is no reason to make pruning optional. It should always be 'on'. ... everything that is not in that StateProof can be pruned. All the snapshots and stateMachine states can also be pruned." The earlier rule below is kept as
history.

**Earlier rule (2026-11-25, from the design owner's pruning rule; sub-points 2026-11-28, replaced):** option (3). After
each write of the stored proof, the node deletes the blocks and states above the record's anchor
and below its final point, which the proven final hop skips; the final-point block, the tail and
every snapshot stay until the anchor passes them. A state is deleted only when no other held
snapshot references it. A pruned height is absent, never evidence
([`OQ-SPEC-PROOFSTORE-11-9X8JFG`](open-questions.md#oq-spec-proofstore-11-9x8jfg)). Rejected: (1) never prune above the anchor, which the
pruning rule's second phase replaces; (2) gaps between hops only, since the first hop skips history too. Consequences:
same-height conflict detection, double-sign detection and exact final proofs are lost at pruned
heights; provable heights are the stored proof's hop points and its latest point. **Current rule
(2026-12-01), from that decision:** below the final point only the anchor and the hops with their runs
stay, and no snapshot besides theirs ([`OQ-SPEC-PROOFSTORE-1-H52WPZ`](open-questions.md#oq-spec-proofstore-1-h52wpz)). Recorded in
[`REQ-PROOFSTORE-8-R38KY5` (History pruning)](storage/proof-store.md#req-proofstore-8-r38ky5); tests
[`REQ-PROOFSTORE-8-R38KY5.T1.P2`](storage/proof-store.md#req-proofstore-8-r38ky5.t1.p2) and [`REQ-PROOFSTORE-8-R38KY5.T1.P7`](storage/proof-store.md#req-proofstore-8-r38ky5.t1.p7) to [`REQ-PROOFSTORE-8-R38KY5.T1.P10`](storage/proof-store.md#req-proofstore-8-r38ky5.t1.p10).

Original question: executed blocks between two hops, which no hop needs, could be pruned, losing
exact-height checks at a pruned height. Owner: [storage/proof-store.md](./storage/proof-store.md).

<a id="oq-spec-proofstore-3-gb6462"></a>

## OQ-SPEC-PROOFSTORE-3-GB6462 — Which membership hops the stored proof keeps

**Decided by the design owner (review of 2026-11-30):** "Doing this merge is the whole point …:
to maintain one effective state proof that is minimal." The earlier rule below is kept as
history.

**Earlier rule (2026-11-25, replaced):** a new final point replaces the last hop
when that hop changes no membership, and is appended otherwise. "Membership change" is defined on
the hop's required signer union, not on the participant list: a hop whose union is exactly the
participant set at both its ends changes nothing, so a joiner that joins and leaves inside the hop
keeps that hop. Rejected: (b) always append, which grows every proof with each final point; (c)
rebuild lazily on read, which re-walks history on every read and depends on history the node may
prune. Consequences: hops that change membership accumulate until the chain anchor passes them
([`OQ-SPEC-PROOFSTORE-10-66ZDB2`](open-questions.md#oq-spec-proofstore-10-66zdb2)). **Current rule (2026-12-01). Decided (2026-12-04): implementation choice under the design owner's
rule.** The node reads "minimal" as fewest hops first, then fewest bytes, so a hop that the next hop
covers is dropped, a join hop included, and only the hop of a leave can stay. The design owner on
this rule (review of 2026-12-02, §3): "they mostly look fine to me, but this is not a final
approval". Recorded as [`REQ-PROOFSTORE-2-DBN7SY` (Advance with own finality)](storage/proof-store.md#req-proofstore-2-dbn7sy); tests [`REQ-PROOFSTORE-2-DBN7SY.T1.P1`](storage/proof-store.md#req-proofstore-2-dbn7sy.t1.p1),
[`REQ-PROOFSTORE-2-DBN7SY.T1.P2`](storage/proof-store.md#req-proofstore-2-dbn7sy.t1.p2) and [`REQ-PROOFSTORE-2-DBN7SY.T1.P3`](storage/proof-store.md#req-proofstore-2-dbn7sy.t1.p3). Affected layers: state proofs.

<a id="oq-spec-proofstore-4-wjwvvw"></a>

## OQ-SPEC-PROOFSTORE-4-WJWVVW — Merging a received proof into a stored proof it does not extend

**Decided by the design owner (review of 2026-12-02):** alternative (2). "Fix: merge late
signatures into hop and final blocks, and merge a verified received proof into the stored proof,
then bring it back to minimal form." See [`REQ-PROOFSTORE-10-0TA996` (The verdict on a received proof)](storage/proof-store.md#req-proofstore-10-0ta996) for what is built:
an extending proof merges its hops above the own final point, a proof that proves the own final point
with a smaller form replaces the record's hops (compacted), and an agreeing proof that ends below the
own final point gives the record its smaller hops up to that point (known, since 2026-12-02); the
record is then in its minimal form. Late signatures on a hop block join that hop's run
([`REQ-PROOFSTORE-9-H50Z18` (The tail and the head)](storage/proof-store.md#req-proofstore-9-h50z18)).
A dispute audit's proof never merges. Decided by the design owner (review of 2026-12-04): "Do not
merge audited proofs into our stored proof, even when locally verified. During auditing our view and
proof stay unchanged: no extension, shrinking or compaction. … It does not change the separate
sync-proof merge policy." The audit keeps only its audit result
([`REQ-PROOFSTORE-3-FDNJYN` (Seeding from a verified synchronization)](storage/proof-store.md#req-proofstore-3-fdnjyn)).

Background (before 2026-12-02). Synchronization wrote a received proof only when it extends the node's own final point or
replaces the record from an anchor with a later final point ([`REQ-PROOFSTORE-3-FDNJYN` (Seeding from a verified synchronization)](storage/proof-store.md#req-proofstore-3-fdnjyn)). A received proof can also
agree with the record below its final point without extending it, carry more hops than the
minimal form keeps, or conflict with it. Owner: [storage/proof-store.md](./storage/proof-store.md). Alternatives: (1) replace only on a later
final point (the rule before 2026-12-02); (2) merge the agreeing prefix and bring the result to the minimal form of
[`REQ-PROOFSTORE-2-DBN7SY` (Advance with own finality)](storage/proof-store.md#req-proofstore-2-dbn7sy) (chosen, built); (3) keep a conflicting proof only as sync evidence (that store is deleted: a sync keeps nothing of a proof it does not install, [`REQ-SYNC-5-M7W6JX` (Install only from where the requester stands)](peer-communication/synchronization.md#req-sync-5-m7w6jx)). Blocking effect
before the merge: a record rooted at an anchor kept the received hops until the next advance, so
until then they could grow it toward the dispute size limits. Affected
layers: synchronization.

<a id="oq-spec-proofstore-5-kcs7yg"></a>

## OQ-SPEC-PROOFSTORE-5-KCS7YG — Old-fork data after a fork change

**Decided (2026-12-04): implementation choice under the design owner's rule** (rule of 2026-11-25 and
2026-11-27): the stored proof is kept for the active fork only; a fork change starts the new fork's record at its installed genesis, and
nothing of the old record enters it ([`REQ-PROOFSTORE-5-ZH56D4` (Reset on a fork change)](storage/proof-store.md#req-proofstore-5-zh56d4), [`REQ-PROOFSTORE-1-V5KEYP` (One stored proof, for the active fork)](storage/proof-store.md#req-proofstore-1-v5keyp)). A proof the node still needs for an old fork
(a won dispute's reduction, a synchronization of a reduced window, the final-dispute genesis) comes
from the audit results, which stay until the chain anchor leaves that fork and the node no longer executes or audits it, not on
the local fork change ([`REQ-SP-10-JMVHTB`](disputes/state-proofs.md#req-sp-10-jmvhtb), [`REQ-PROOFSTORE-8-R38KY5` (History pruning)](storage/proof-store.md#req-proofstore-8-r38ky5)). **Decided by the design owner (review of 2026-11-30):** "persisting evidence because I may see something later is not needed"; so the proof-evidence store is deleted (2026-12-02), an audit keeps only its audit result, and no proof of an old fork is kept. Rejected: keeping one stored proof per fork, which keeps proofs no
writer maintains. Recorded as [`REQ-PROOFSTORE-5-ZH56D4` (Reset on a fork change)](storage/proof-store.md#req-proofstore-5-zh56d4) and [`REQ-SP-10-JMVHTB`](disputes/state-proofs.md#req-sp-10-jmvhtb); tests [`REQ-PROOFSTORE-5-ZH56D4.T1.P1`](storage/proof-store.md#req-proofstore-5-zh56d4.t1.p1), [`REQ-PROOFSTORE-5-ZH56D4.T1.P2`](storage/proof-store.md#req-proofstore-5-zh56d4.t1.p2),
and [`INV-PROOFSTORE-2-4K6815.T1.P1`](storage/proof-store.md#inv-proofstore-2-4k6815.t1.p1).

<a id="oq-spec-proofstore-6-gknptt"></a>

## OQ-SPEC-PROOFSTORE-6-GKNPTT — Full-state retention

**Earlier rule (2026-11-25 and 2026-11-27, replaced below):** the stored proof keeps the
full state only at its final point; it is written only when the node holds that state, and a re-root
restart needs the state at the new anchor ([`REQ-PROOFSTORE-2-DBN7SY` (Advance with own finality)](storage/proof-store.md#req-proofstore-2-dbn7sy), [`REQ-PROOFSTORE-4-XB8Z9W` (Re-rooting on a chain anchor advance)](storage/proof-store.md#req-proofstore-4-xb8z9w)). Proof evidence kept the state at the
proof's final point and at the latest point it saw. **Rule changed (2026-12-02):** the proof-evidence store is deleted; an audit result keeps the latest snapshot and its state only when held ([`REQ-SP-10-JMVHTB`](disputes/state-proofs.md#req-sp-10-jmvhtb)). The state at an older anchor or hop is not
kept. Rejected: keeping the full state at every hop, which multiplies storage for no reader.
Recorded as [`REQ-PROOFSTORE-1-V5KEYP` (One stored proof, for the active fork)](storage/proof-store.md#req-proofstore-1-v5keyp) and [`REQ-SP-10-JMVHTB`](disputes/state-proofs.md#req-sp-10-jmvhtb); tests [`REQ-PROOFSTORE-3-FDNJYN.T1.P1`](storage/proof-store.md#req-proofstore-3-fdnjyn.t1.p1), [`REQ-PROOFSTORE-4-XB8Z9W.T1.P2`](storage/proof-store.md#req-proofstore-4-xb8z9w.t1.p2), and [`REQ-PROOFSTORE-5-ZH56D4.T1.P1`](storage/proof-store.md#req-proofstore-5-zh56d4.t1.p1). **Rule extended (2026-12-01):** the stored proof also keeps
the state at the executed head. **Decided by the design owner (review of 2026-12-02; 2026-11-30):** full
states are kept only at the final point and the head (and the genesis while it is the anchor); the
state after another tail block is replayed from the final point when a reader needs it, and a dispute
replay stores nothing. Quoted: "keep states only for the final point and the head. Drop replayed
blocks when the audit ends." The genesis-as-anchor exception and the replay of a tail state:
Decided (2026-12-04): implementation choice under the design owner's rule. The genesis state is kept
while it is the chain anchor, because walks start there; it is one state beyond the design owner's "final point
and the head". Recorded in [`REQ-PROOFSTORE-8-R38KY5` (History pruning)](storage/proof-store.md#req-proofstore-8-r38ky5); tests
[`REQ-PROOFSTORE-8-R38KY5.T1.P17`](storage/proof-store.md#req-proofstore-8-r38ky5.t1.p17), [`REQ-PROOFSTORE-8-R38KY5.T1.P32`](storage/proof-store.md#req-proofstore-8-r38ky5.t1.p32) and [`REQ-PROOFSTORE-8-R38KY5.T1.P33`](storage/proof-store.md#req-proofstore-8-r38ky5.t1.p33).

<a id="oq-spec-proofstore-7-sqgb7c"></a>

## OQ-SPEC-PROOFSTORE-7-SQGB7C — Extending the stored proof on demand or with own finality

**Decided (2026-12-04): implementation choice under the design owner's rules** (rule of
2026-11-25): the stored proof is extended when the node's own final point moves: after each block commit and after late signatures merge on the active
fork, it is advanced over executed history ([`REQ-PROOFSTORE-2-DBN7SY` (Advance with own finality)](storage/proof-store.md#req-proofstore-2-dbn7sy)). It is not rebuilt on read; readers compose
the stored hops with the tail ([`REQ-PROOFSTORE-6-X7FT2K` (Readers use the stored proof)](storage/proof-store.md#req-proofstore-6-x7ft2k)). Rejected: rebuilding on demand at read time, which re-walks
history each read and depends on data the node may prune. Recorded as [`REQ-PROOFSTORE-2-DBN7SY` (Advance with own finality)](storage/proof-store.md#req-proofstore-2-dbn7sy) and [`REQ-PROOFSTORE-6-X7FT2K` (Readers use the stored proof)](storage/proof-store.md#req-proofstore-6-x7ft2k); tests
[`REQ-PROOFSTORE-2-DBN7SY.T1.P1`](storage/proof-store.md#req-proofstore-2-dbn7sy.t1.p1), [`REQ-PROOFSTORE-2-DBN7SY.T1.P4`](storage/proof-store.md#req-proofstore-2-dbn7sy.t1.p4) and [`REQ-PROOFSTORE-6-X7FT2K.T1.P1`](storage/proof-store.md#req-proofstore-6-x7ft2k.t1.p1).

<a id="oq-spec-proofstore-8-07yfkt"></a>

## OQ-SPEC-PROOFSTORE-8-07YFKT — Re-rooting and base-layer finality of the adoption

Decided (2026-12-04): implementation choice under the design owner's rule: alternative (1),
re-root on observation (current). Keeping dropped hops until base-layer finality (3) would keep
history that the design owner's rule excludes ("there is no block history, just the minimal stateProof"). The trade-off: a
base-layer revert of an adoption loses the dropped hops for good, and verification falls back to
the chain tier.

The record is re-rooted when the local mirror observes a later same-fork snapshot ([`REQ-PROOFSTORE-4-XB8Z9W` (Re-rooting on a chain anchor advance)](storage/proof-store.md#req-proofstore-4-xb8z9w)).
If the base layer later reverts that adoption, the dropped hops are gone and the record starts at an
anchor the chain no longer holds; verification then falls back to the chain tier. History below
the anchor is always pruned, so this loss is permanent. Owner: [storage/proof-store.md](./storage/proof-store.md). Alternatives: (1) re-root on observation
(current); (2) re-root only after base-layer finality of the adoption; (3) re-root on observation and
keep the dropped hops until that finality. Blocking effect: a reverted adoption leaves a proof that the
chain tier alone can verify. Affected layers: local mirror.

<a id="oq-spec-proofstore-9-7cnc80"></a>

## OQ-SPEC-PROOFSTORE-9-7CNC80 — Restart durability of the stored proof and audit results

**Decided by the design owner (review of 2026-12-02, §3):** alternative (1), memory only, for now.
Quoted: "We do not do durability or persistence now. Everything is in memory, and there is no
restart recovery. That is for later. The design must work correctly in memory." The question
below stays as the record for that later work.

Both modules are process memory ([storage/proof-store.md](./storage/proof-store.md)). After a restart the node rebuilds its stored proof
from what survives, and the audit results are lost. Owner: [storage/proof-store.md](./storage/proof-store.md). Alternatives: (1) keep
memory only; (2) persist both with the other stores, read back through verification
([`REQ-STOR-3-4RJGER` (Restart recovery without trust)](storage/durability.md#req-stor-3-4rjger)), with the proof write and the state
install in one batch as [`INV-PROOFSTORE-1-0N80S6` (The proof write and the state install are one step)](storage/proof-store.md#inv-proofstore-1-0n80s6) requires. Blocking effect: no guarantee in the proof store presumes
restart survival. Affected layers: storage durability.

<a id="oq-spec-proofstore-10-66zdb2"></a>

## OQ-SPEC-PROOFSTORE-10-66ZDB2 — Snapshot updates that bound the stored proof

**Decided by the design owner (review of 2026-11-30):** "By maintaining a single minimal
stateProof, you can observe its growth, and after it passes a certain byte size, you can upload the
snapshot on-chain, which moves the anchor and prunes your stateProof." That is alternative (2).
**Decided by the design owner (review of 2026-12-04):** "after appending to our one minimal state
proof, check its byte size. If it exceeds the limit, this node automatically posts the finalized
snapshot itself. Do not wait for a designated poster or require two hops. Other peers may race to
post; that is fine for now." Every committed participant whose record is due posts; one post lands
and the chain refuses the others
([`REQ-PROOFSTORE-11-JKK01Y` (A snapshot update when the stored proof grows)](storage/proof-store.md#req-proofstore-11-jkk01y)). Coordinated posting is future work.
**Decided (2026-12-04): implementation choice that the design owner's point 6 leaves to the
author ("You may choose the exact byte limit."):** the record is due when its hops encode to more than half of the dispute
upload cap, so a dispute built from it keeps room under the cap for its tail and fixed part. **Decided (2026-12-04):
implementation choice:** the check runs after each advance of the stored proof. A refusal to post
is not a fault (alternative (3) is not taken).

Background. Hops that change membership accumulate between chain anchor advances ([`REQ-PROOFSTORE-2-DBN7SY` (Advance with own finality)](storage/proof-store.md#req-proofstore-2-dbn7sy)), and the
node's disputes and synchronization payloads carry them. The dispute upload cap and the hop count it
allows ([fraud-proofs.md](disputes/fraud-proofs.md#assumptions-and-constraints),
[`OQ-32-5NDD24`](open-questions.md#oq-32-5ndd24)) bound an honest proof only while snapshot updates
keep the hop count below that bound; participants that refuse snapshot updates can push it past.
Owner: [storage/proof-store.md](./storage/proof-store.md). Alternatives: (1) no trigger: rely on ordinary snapshot updates; (2) post a same-fork
snapshot update when the stored proof nears the hop bound; (3) as (2), and treat a refusal to sign
it as a fault. Blocking effect: an honest dispute above the cap cannot be built. Affected layers:
snapshot adoption, fraud proofs.

<a id="oq-spec-proofstore-11-9x8jfg"></a>

## OQ-SPEC-PROOFSTORE-11-9X8JFG — Missing-evidence policy with pruned storage

**Decided (2026-12-04): implementation choice under the design owner's rule of 2026-11-28:**
absent data is never evidence, and each reader has its own rule. The conflict check treats as agreed history only an executed block (since
2026-12-01 those the stored proof holds; before, the hash-linked run of stored blocks that ends at the
executed head); any other block gets no linked-conflict verdict, and no held block is no
conflict. A dispute audit that cannot judge a proof because this peer lacks a milestone snapshot the
omitted-data counter needs, or lacks the chain tier's replay base state, logs it and stores no
counter from that proof; the state-free not-latest-state check and the peer's own dispute upload
still run. Reduce data that is not held is no result and is asked again. This deferral is the
current behaviour only; it is not accepted. The design owner asks for an invariant error (review of
2026-12-04: "An honest participant must retain what reduction needs; a missing required winning
state is an invariant error, not ordinary deferral."). Treating it as an invariant error is
follow-up work outside this change. Synchronization serving is unchanged. A re-root of the stored proof first re-roots its own hops; when that fails and the state
at the new anchor is not held, the record is kept unchanged, and no extra history is retained for
it. Rejected: (1) a reader fails on absent data, which turned missing local data into a failed
audit or a throw a pruned peer could not recover from; (2) skipping every check, which would also
drop the state-free checks. Consequences: a conflict at a height whose block is not held is not
detected; an auditor without the data defers to auditors that hold it. Recorded in
[`REQ-BLOCK-PIPE-2-PCXNT6` (Complete pre-execution validation)](block-progression/block-processing.md#req-block-pipe-2-pcxnt6), [`REQ-SP-9-RNXP56`](disputes/state-proofs.md#req-sp-9-rnxp56) and
[storage/proof-store.md](./storage/proof-store.md); tests [`REQ-BLOCK-PIPE-2-PCXNT6.T2.P15`](block-progression/block-processing.md#req-block-pipe-2-pcxnt6.t2.p15),
[`REQ-SP-9-RNXP56.T4.P5`](disputes/state-proofs.md#req-sp-9-rnxp56.t4.p5), [`REQ-SP-9-RNXP56.T5.P8`](disputes/state-proofs.md#req-sp-9-rnxp56.t5.p8), [`REQ-SP-9-RNXP56.T5.P9`](disputes/state-proofs.md#req-sp-9-rnxp56.t5.p9), [`REQ-SP-9-RNXP56.T7.P7`](disputes/state-proofs.md#req-sp-9-rnxp56.t7.p7) and
[`REQ-SP-9-RNXP56.T7.P9`](disputes/state-proofs.md#req-sp-9-rnxp56.t7.p9).

<a id="oq-spec-proofstore-12-hvmc6k"></a>

## OQ-SPEC-PROOFSTORE-12-HVMC6K — Ordering of stored-proof writers and readers

**Decided (2026-12-04): implementation choice under the design owner's rule of 2026-11-27:**
writes to the stored proof are applied one at a time in queue order, and every reader sees the writes queued before its read. A write
computed from an earlier read is dropped when the record changed meanwhile or its fork is no longer
active. The synchronization write happens in the install step, and an install whose prepared proof
went stale aborts without penalty ([`INV-PROOFSTORE-1-0N80S6` (The proof write and the state install are one step)](storage/proof-store.md#inv-proofstore-1-0n80s6)). The writers after a block commit, a merge and a chain
snapshot update are not awaited, so the record may lag executed history but never leads it
([`INV-PROOFSTORE-2-4K6815` (The record may lag history but never lead it)](storage/proof-store.md#inv-proofstore-2-4k6815)). Rejected: awaiting every writer at its trigger, which can wait on chain-event recovery
while holding the state lock. Recorded as [`INV-PROOFSTORE-1-0N80S6` (The proof write and the state install are one step)](storage/proof-store.md#inv-proofstore-1-0n80s6) and [`INV-PROOFSTORE-2-4K6815` (The record may lag history but never lead it)](storage/proof-store.md#inv-proofstore-2-4k6815); tests [`INV-PROOFSTORE-1-0N80S6.T1.P2`](storage/proof-store.md#inv-proofstore-1-0n80s6.t1.p2), [`INV-PROOFSTORE-1-0N80S6.T1.P3`](storage/proof-store.md#inv-proofstore-1-0n80s6.t1.p3) and [`INV-PROOFSTORE-2-4K6815.T1.P1`](storage/proof-store.md#inv-proofstore-2-4k6815.t1.p1).

<a id="oq-spec-kill-slash-1-skt6ey"></a>

## OQ-SPEC-KILL-SLASH-1-SKT6EY — Slash set of the final-history kills from a threshold-final milestone

**Resolved (design owner, 2026-11-30, confirmed 2026-12-02):** option (3). His decision, quoted:
"My decision (11-30): option 3. Slash everyone with a contradiction, including signers that build
on top of the contradicting reality (virtual voting)." and "My decision holds (12-02). The cost
argument does not hold. It is much cheaper to slash at once when fraud is detected than to tolerate
it now and hope to slash it later." The question was whether the final-history kills
(`DisputeFinalPointRegression`, `DisputeConflictsWithFinalState`) take the slash set S only from a
dispute milestone that reaches its threshold, and from every signer that the milestone's run counts
toward that point's finality, not only the direct signers of its first block. Alternatives: (1)
keep the direct-signature rule of 2026-11-25; (2) require only that G's milestone reaches its
threshold, which does not stop the case where the other signers sign the next linked block instead
of G; (3) require the threshold and take S from every signer the milestone's run counts toward G's
finality. Under (1) a dispute whose last milestone starts at a block one node signed put that node
in S alone, while the signers of later linked blocks were not slashed. The design owner's
decision of 2026-12-04 below replaces this rule.

**Decided by the design owner (review of 2026-12-04):** the first valid kill wins, and its slash set
must not be empty. Quoted: "Keep the operation idempotent. The first valid conflict kill and its slash
set are accepted. Later attempts against the killed dispute do nothing and do not add slashes. For
simplicity, I accept that some other responsible signers may not be slashed by that first kill, but
at least one proven responsible signer must be slashed: an empty slash set is not sufficient." and
"Slash the signers proved to support both conflicting histories, including virtual voting from
linked later blocks. Do not slash honest signers merely because they signed the common prefix before
the conflict. I am not requiring the disputer itself to be in the slash set." So both final-history
kills hold only with a non-empty S; a proof whose S is empty is refused like any invalid proof, and
the auditor never stores or sends one. The alternatives were: (a) always slash the disputer when
it is in F's signer set, (b) slash the largest set the dispute proves, whatever block the sender
names, (c) accept a small set for the first kill. The decision is (c) with a non-empty set. S has
one rule: S = U_F ∩ the signers of the conflicting block X (B for a regression) and of the blocks
linked after it in X's milestone. A conflict needs no threshold on the dispute's side; a regression
needs B's threshold ([fraud-proofs.md §3](disputes/fraud-proofs.md)). An invalid dispute is killed
whether or not a given signer is slashed (review of 2026-12-02, §3: "an invalid dispute must be
killed, whether or not a given signer gets slashed by that kill").
**Decided (2026-12-04): implementation choice under the design owner's rules**, for the other
details of both kills: a regression whose F and agreed-block inbound heads are equal gives no kill,
since no regression is proven; an inbound head of F that the chain neither stores nor holds as the
anchor's head reverts, since the kill must prove F; and among the counters that fit one transaction
the auditor sends the one with the largest slash set. Affected layers: contracts, implementation,
audit.

**Decided by the design owner (2026-11-30):** "The other side chain can be killed if it is in
contradiction with the anchor, and all parties that signed it can be slashed." Built: the chain anchor
as F has its participants as U_F, so a kill against the anchor slashes the signers of the contradicting
chain ([fraud-proofs.md §3](disputes/fraud-proofs.md)).

<a id="oq-spec-omit-1-78twzy"></a>

## OQ-SPEC-OMIT-1-78TWZY — The one-milestone omitted-data dispute

**Decided by the design owner (2026-12-02):** "Make the omitted-data dispute carry only the last
milestone." Built on both sides: the disputer cuts an omitted-data dispute to its last milestone, and
the chain refuses the upload of a dispute that omits its auditing data and carries more than one
milestone; an empty proof (the fork genesis) stays allowed
([`REQ-DA-1-NVV85Z`](security/data-availability.md#req-da-1-nvv85z)). Rejected: accepting earlier
milestones that no auditor above them can judge, since an auditor whose final point is above them
holds none of their snapshots.

**Decided by the design owner (review of 2026-12-04, point 8):** "Auditing data is required when
the last milestone is not threshold-final by everyone registered as a participant on chain,
including pending participants. If that threshold is not met and the required data is omitted, kill
the dispute and slash its submitter." and "A failed verification of the last-milestone-only proof is
not a separate design rule requiring a new fallback." Built: the disputer omits its auditing data
exactly when the chain's omission rule allows it, and runs no separate walk of the one-milestone cut;
an omission the rule does not allow is killed by `DisputeLastMilestoneNotFinalAndNoAuditingData`,
which slashes the submitter.

**Proposed, for the design owner (2026-12-04):** the chain's omission rule has two older parts that
point 8 does not name: it also allows omission when the last milestone holds the same-fork chain
anchor, and its threshold set leaves out the addresses the dispute lists as slashed on chain. Both
are kept as they are until the design owner decides them. Why the chain's walk of an allowed cut does not fail on one view of the
chain: the walk hops from the chain anchor (or the fork genesis) to the milestone's first block and
needs the union of the anchor's participants, that block's participants and the joiners consumed
between them. Participants enter only through a JOIN, so that union lies inside the omission rule's
set, the chain snapshot's participants and the pending joiners; a participant that exited is in the
anchor's set, so it already blocks the omission, and the chain stores every inbound block above the
anchor's head. A walk can still fail when the chain view moves between the build and the audit (a
new anchor), and a check at build time cannot prevent that. Removed: the build-time walk of the cut,
which posted the data when the chain's walk rejected it.

**Decided by the design owner (review of 2026-12-04, point 2):** "If the submitted last milestone
spans our proven final block Y's height, compare its block at that height with Y. If they match, we
can audit forward from the retained state. If they differ, prove Y final and use the same-height
conflict proof to kill the dispute." This answers the case raised on 2026-12-03: an omitted-data
dispute whose last milestone starts at a block G below the auditor's final point Y, which the auditor
pruned, holds honest blocks, forks below Y and ends in a forged tail above every block the disputer
signed. Its block at Y's height commits another snapshot, so an auditor that can name an agreed
block of that milestone kills it with `DisputeConflictsWithFinalState` at Y
([fraud-proofs.md §3](disputes/fraud-proofs.md)). The kill slashes the signers of both Y and the
forked blocks from that height on, and an empty set is no kill
([`OQ-SPEC-KILL-SLASH-1-SKT6EY`](open-questions.md#oq-spec-kill-slash-1-skt6ey)): a forked branch that only a puppet
joiner outside Y's participants signs from Y's height on is not killed by it. Not built: posting G's
snapshot, a wider `NotLatestState`, the dispute's inbound anchor as the bound, keeping the snapshots
above the anchor, and the rule that everyone must also sign the last milestone's latest block.
Built (2026-12-04), proposed, for the design owner: the conflict also names the dispute's agreed
block B, a block of the last milestone, with its snapshot, and is refused when the inbound B consumed above Y's inbound head holds
a JOIN of an address outside Y's participants. It reads B's snapshot, not that of X, the dispute's
block at Y's height: the sender may not hold X's snapshot, since X is on the other history, and only
a check from G or B refuses a conflict
at an early hop when G consumed a later JOIN. An auditor that keeps no snapshot of any block of the
last milestone (it keeps its anchor, hops, final point, head and tail) cannot name B: its conflict at
Y can name only G with a snapshot G does not commit, so the chain refuses it, and the auditor accepts
the dispute. So the same-height conflict of point 2 is not built for that auditor; a JOIN consumed
between G and X is not covered either, since the lowest B is named. Open for the design owner.
Affected layers: contracts, implementation, verification.

<a id="oq-spec-sync-sidechain-1-xpvq7d"></a>

## OQ-SPEC-SYNC-SIDECHAIN-1-XPVQ7D — Acting on a side chain found in synchronization

**Decided by the design owner (2026-11-30):** "There is no reason to keep it as evidence. If it
shows up in a dispute, you will see it again, so there is no reason to keep it." and "if you see
something in sync, you take action immediately: if it is provable fraud, you dispute; if it is junk,
you blacklist and ignore; and in the cases where you are spectating, the system should know to abort
the channel." Built: a side chain found in synchronization is not kept; a requester whose own final
history it kills disputes the fork at once, and a spectator aborts
([`REQ-SYNC-5-M7W6JX` (Install only from where the requester stands)](peer-communication/synchronization.md#req-sync-5-m7w6jx)).

**Decided by the design owner (2026-11-30):** "This was supposed to be solved as well, not kept
open." and "during a dispute, the colluding set would have to post calldata (make it available), since
the dispute game allows omitting data only if the last milestone is threshold-final by everyone
(including the joiners)." Built: a node whose own history is the side chain is not stopped from
signing for good; it disputes the fork, and the omission rule makes the colluders post their data
([`REQ-SYNC-5-M7W6JX` (Install only from where the requester stands)](peer-communication/synchronization.md#req-sync-5-m7w6jx), [`REQ-DA-1-NVV85Z`](security/data-availability.md#req-da-1-nvv85z)).

**Decided by the design owner (2026-11-30):** "How can the node not have the genesis history? If
it was part of the set, it reduces to it like everyone else. If it is joining, it is a prerequisite
that others make the data available for the peer to verify, or it aborts otherwise." Built: every
node holds the fork's consumed inbound run from the fork genesis, so a run missing on the hop from the
fork genesis makes the block wait as on the node's own hop, not strip its signer
([`REQ-BLOCK-PIPE-11-DCHAJ2` (Signature admission by participant union)](block-progression/block-processing.md#req-block-pipe-11-dchaj2)).

**Decided (2026-12-04): implementation choice under the design owner's rule**, for how a requester
blames and acts ([`REQ-SYNC-5-M7W6JX` (Install only from where the requester stands)](peer-communication/synchronization.md#req-sync-5-m7w6jx)):
an old valid proof costs its responder nothing
([`OQ-SPEC-SYNC-STALE-1-CJTJ6S`](open-questions.md#oq-spec-sync-stale-1-cjtj6s)); the responder is
blamed only when its proof is invalid or it signed both histories, since a relay that forwards what
it holds is not proven at fault; when final-history kills hold in both directions, the requester's
own history counts as killed and the node disputes, since its history cannot win the reduction; when
the requester's own history loses, the reverse kill's slash set is not used to blame the responder,
which served the winning history; a fork the chain anchor left is released once the node no longer
executes or audits it; and a re-root verdict is acted on as an unknown snapshot for a conflict
(a spectator aborts the channel for a snapshot of its own fork, a participant or a pending joiner stops fatally), a synchronization to the snapshot for behind, and a retry at the next chain event for
undecided ([`REQ-PROOFSTORE-4-XB8Z9W` (Re-rooting on a chain anchor advance)](storage/proof-store.md#req-proofstore-4-xb8z9w)).

**Decided by the design owner (review of 2026-12-04):** act at once through the fraud flow. "on
detected double signing or proven divergence, submit the fraud proof and create our dispute in one
multicall transaction. The fraud proof can slash multiple responsible peers. Do not wait for the
conflicting history to appear as a dispute before acting on provable fraud." **Proposed, for the
design owner (2026-12-04):** alternative (1) below as the proof shape. Built: the `ConflictingFinalHistories`
fraud proof ([`REQ-FP-10-2FZ8GT` (Two conflicting final histories)](disputes/fraud-proofs.md#req-fp-10-2fz8gt))
judges the synced history with the unchanged final-history kills and slashes their whole slash set; a
requester that finds such a conflict with no dispute on chain sends the proof and its own dispute in one
transaction ([`REQ-SYNC-5-M7W6JX` (Install only from where the requester stands)](peer-communication/synchronization.md#req-sync-5-m7w6jx)).
When the proof and the upload do not fit one transaction's calldata limit, the kill's delivery rule
applies to the fraud proofs: the proof goes alone first and is mined, and the upload then lists its
slashes; a proof too large to send alone is not sent
([dispute processing](disputes/dispute-processing.md#stage-2--construction-and-submission-disputer-role), [`REQ-FP-5-ZXW0J5`](disputes/fraud-proofs.md#req-fp-5-zxw0j5)).
**Proposed, for the design owner (2026-12-05):** a failed lone send lets the upload go without the
proof's slashes and is reported after it; a lone send refused as stale builds the dispute again. An
upload left without the proofs that were its only reason asks for an open dispute window, so the
chain refuses it while none is open.
Background: when synchronization found a conflict, no address signed two blocks at one height, and
the requester's own history stood, no chain path slashed or killed the other history, and the node
took no action. Alternatives were (1) a new stand-alone fraud proof of two conflicting final proofs
from the anchor that slashes the signers of both, and (2) no new contract path. Not covered: a
conflict that only the requester's own history loses sends no such proof (the node still disputes);
a conflict at the re-root and a history whose hop names a pruned inbound head have no chain path.
Open for the design owner.
Affected layers: contracts, implementation (the synchronization's validation context), verification.

<a id="oq-spec-notlatest-1-hfxnsj"></a>

## OQ-SPEC-NOTLATEST-1-HFXNSJ — A disputer that signed no block above its dispute

**Decided by the design owner (review of 2026-12-04):** alternative (1). "Do not add a new kill merely because a newer final state exists. Alice can have exited, so newer
blocks become final without her signature. If she submits an older view and signed nothing later,
being behind alone is no reason to kill her dispute or slash her. … Use NotLatestState only when its
actual evidence exists. If no valid kill applies, submit our newer view as a dispute and let
reduction choose it." No
new kill is added; a participant with a newer view uploads it as its own dispute, and reduction
picks the newer view.

Background. The design owner's review of 2026-12-02 (§3 point 4)
kills a dispute that lacks an unpruned agreed block with `NotLatestState`. That counter needs a block
the disputer signed above the dispute's latest block on the same fork. A disputer that stopped
signing, for example a timed-out participant, has none. An auditor that cannot judge the proof (it
holds no agreed block of the last milestone with its snapshot) then accepts the dispute when it has no
timeout claim against it ([state-proofs.md](disputes/state-proofs.md), "Verification and replay";
[fraud-proofs.md §3](disputes/fraud-proofs.md)). Alternatives: (1) accept the dispute (current);
(2) a new kill that proves a threshold-final block above the dispute's latest block, with no
disputer signature needed (a new contract path; rejected). Owner: [fraud-proofs.md](disputes/fraud-proofs.md).
Affected layers: implementation (the dispute audit), verification. Related:
[`OQ-SPEC-OMIT-1-78TWZY`](open-questions.md#oq-spec-omit-1-78twzy).
