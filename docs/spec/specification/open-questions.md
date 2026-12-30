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
- [Detailed open questions](#oq-1-ntjba1--remaining-dispute-economics-and-timing-policy)

## Index

| ID                                                                   | Question                                                                                                                                                    | Source                 | Affected documents                                                                                                                                     | Status                            |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------- |
| [`OQ-1-NTJBA1`](open-questions.md#oq-1-ntjba1)                       | Dispute bond, slash-value destination, repeatedly emptied windows, late calldata                                                                            | Specification analysis | [protocol/disputes.md](./disputes/disputes.md), [protocol/fraud-proofs.md](./disputes/fraud-proofs.md)                                                 | Open                              |
| [`OQ-2-7WTV16`](open-questions.md#oq-2-7wtv16)                       | Penalty for submitting an invalid fraud proof                                                                                                               | Specification analysis | [protocol/fraud-proofs.md](./disputes/fraud-proofs.md)                                                                                                 | Resolved                          |
| [`OQ-3-1AHKGW`](open-questions.md#oq-3-1ahkgw)                       | Leader election beyond round-robin: revert attribution                                                                                                      | Specification analysis | [protocol/finality.md](./protocol-model/finality.md), [protocol/state-proofs.md](./disputes/state-proofs.md)                                           | Open                              |
| [`OQ-6-4JPNE5`](open-questions.md#oq-6-4jpne5)                       | P2P gossip rate-limiting policy                                                                                                                             | Specification analysis | [security/trust-model.md](./security/trust-model.md)                                                                                                   | Open                              |
| [`OQ-7-M5G9M3`](open-questions.md#oq-7-m5g9m3)                       | Whether adjudication requires a self-call-only authorization boundary                                                                                       | Specification analysis | [security/trust-model.md](./security/trust-model.md)                                                                                                   | Open                              |
| [`OQ-8-PEYAAQ`](open-questions.md#oq-8-peyaaq)                       | Clock-skew and bias values to be validated empirically                                                                                                      | Specification analysis | [protocol/time.md](./protocol-model/time.md)                                                                                                           | Open                              |
| [`OQ-9-XR1MFS`](open-questions.md#oq-9-xr1mfs)                       | Timeout precedence edge rules: same-fork definition, height comparison, evidence timing                                                                     | Specification analysis | [protocol/disputes.md](./disputes/disputes.md)                                                                                                         | Resolved                          |
| [`OQ-10-04YNC4`](open-questions.md#oq-10-04ync4)                     | Spectate/join failure-point details: deadlines, refunds, forced-inclusion proof                                                                             | Specification analysis | [protocol/cross-layer-messages.md](./settlement/cross-layer-messages.md)                                                                               | Partially resolved                |
| [`OQ-11-38S3SE`](open-questions.md#oq-11-38s3se)                     | Channel-balance invariant: definition per balance model and check points                                                                                    | Specification analysis | [protocol/cross-layer-messages.md](./settlement/cross-layer-messages.md), [concepts/state-machines.md](./protocol-model/state-machines.md)             | Open                              |
| [`OQ-12-B45Q7N`](open-questions.md#oq-12-b45q7n)                     | Book-like overview vs. tree as the authoritative reference                                                                                                  | Specification analysis | [README.md](../README.md), [governance.md](../governance.md)                                                                                           | Provisionally resolved            |
| [`OQ-18-2NK97T`](open-questions.md#oq-18-2nk97t)                     | Whether removal and slashing use the same canonical exit-recording behavior                                                                                 | Specification analysis | [concepts/state-machines.md](./protocol-model/state-machines.md)                                                                                       | Resolved (implemented 2026-09-07) |
| [`OQ-20-Z9361V`](open-questions.md#oq-20-z9361v)                     | Outbound stream is not yet general-purpose; withdraw failure wedges snapshot advance                                                                        | Code                   | [protocol/cross-layer-messages.md](./settlement/cross-layer-messages.md)                                                                               | Open                              |
| [`OQ-26-XH59SP`](open-questions.md#oq-26-xh59sp)                     | Whether every adjudication path generically enforces next-author authorization                                                                              | Specification analysis | [concepts/state-machines.md](./protocol-model/state-machines.md)                                                                                       | Open                              |
| [`OQ-27-GT4W09`](open-questions.md#oq-27-gt4w09)                     | Reducer eligibility check is disabled in `reduceAndFinalize` — anyone can reduce                                                                            | Code                   | [protocol/disputes.md](./disputes/disputes.md)                                                                                                         | Open                              |
| [`OQ-29-EFY4NF`](open-questions.md#oq-29-efy4nf)                     | No signature domain separation: signatures replayable across deployments/chains                                                                             | Code                   | security/open-security-review.md                                                                                                                       | Open                              |
| [`OQ-32-5NDD24`](open-questions.md#oq-32-5ndd24)                     | Final dispute-size cap, auditing-data size, and aggregate reduction size                                                                                    | Specification analysis | [protocol/state-proofs.md](./disputes/state-proofs.md), [security/data-availability.md](./security/data-availability.md)                               | Open                              |
| [`OQ-33-1N5BY1`](open-questions.md#oq-33-1n5by1)                     | Maximum participant count and required enforcement boundary                                                                                                 | Specification analysis | [security/trust-model.md](./security/trust-model.md)                                                                                                   | Open                              |
| [`OQ-34-FY08V2`](open-questions.md#oq-34-fy08v2)                     | RPC boundary decisions: protocol versioning, ban persistence, and failure-outcome policy                                                                    | Code and specification | [peer-communication/rpc.md](./peer-communication/rpc.md)                                                                                               | Open                              |
| [`OQ-38-EY27T5`](open-questions.md#oq-38-ey27t5)                     | Runtime budgets and targets under the mid-range-phone envelope; multi-peer test scheduling determinism and isolation                                        | Code and specification | runtime/execution.md                                                                                                                                   | Open                              |
| [`OQ-39-C3EAMN`](open-questions.md#oq-39-c3eamn)                     | Reduce: stateful (reads on-chain slashes / inbound tip) vs stateless fold over the committed dispute inputs                                                 | Engineer question      | [protocol/disputes.md](./disputes/disputes.md)                                                                                                         | Open                              |
| [`OQ-43-HWRTNF`](open-questions.md#oq-43-hwrtnf)                     | Delegated contest authorization: a keyless watchtower can only kill invalid disputes via fraud proofs - opening contests requires the participant's own key | Engineer question      | [security/trust-model.md](./security/trust-model.md)                                                                                                   | Open                              |
| [`OQ-44-3Y5MD7`](open-questions.md#oq-44-3y5md7)                     | Watchtower deployment shape: an ordinary peer with spectator-equivalent access, versus a distinct delegate role                                             | Engineer question      | [security/trust-model.md](./security/trust-model.md)                                                                                                   | Open                              |
| [`OQ-45-ACZCDE`](open-questions.md#oq-45-aczcde)                     | Subjective post-authentication engagement policy: how a node decides whether to keep interacting with a proven identity                                     | Engineer direction     | [peer-communication/handshake.md](./peer-communication/handshake.md), [peer-communication/synchronization.md](./peer-communication/synchronization.md) | Open                              |
| [`OQ-SPEC-LOBBY-1-D65YTT`](open-questions.md#oq-spec-lobby-1-d65ytt) | Per-transport cap and overflow outcome for deferred pre-readiness RPC admission                                                                             | Security hardening     | [peer-communication/rpc.md](./peer-communication/rpc.md), [peer-communication/channel-negotiation.md](./peer-communication/channel-negotiation.md)     | Open                              |

|
[`OQ-SPEC-OPEN-3-1197S5`](open-questions.md#oq-spec-open-3-1197s5) | Repeated reverted openings against one counterparty | Security review | [peer-communication/channel-negotiation.md](./peer-communication/channel-negotiation.md) | Resolved |
| [`OQ-SPEC-SPECTATOR-RELAY-1-V6F216`](open-questions.md#oq-spec-spectator-relay-1-v6f216) | Future spectator relaying | Plan | Current queue admission and optional promotion | Future; non-blocking |
| [`OQ-SPEC-JOIN-REJOIN-1-D506RT`](open-questions.md#oq-spec-join-rejoin-1-d506rt) | Rejoin after eviction collects against the disputed snapshot | Shared poker client manager plan (2026-10-26) | [peer-communication/join-authorization.md](./peer-communication/join-authorization.md) | Open (later) |
| [`OQ-SPEC-RELAY-1-SW2BKP`](open-questions.md#oq-spec-relay-1-sw2bkp) | Confirmation re-broadcast volume delays counter-signatures past the agreement window | Six-player browser game (2026-10-27) | [peer-communication/block-gossip.md](./peer-communication/block-gossip.md) | Open (later) |
| [`OQ-SPEC-LC-1-VKHDPN`](open-questions.md#oq-spec-lc-1-vkhdpn) | Light client choices of the implementing agent | Light client card 399 (2026-11-20) | [runtime/light-client.md](./runtime/light-client.md) | Resolved |
| [`OQ-SPEC-LC-2-XQ3PR7`](open-questions.md#oq-spec-lc-2-xq3pr7) | Where the light client departs from card 399 | Light client card 399 (2026-11-22) | [runtime/light-client.md](./runtime/light-client.md) | Open |
| [`OQ-SPEC-EVIDENCE-RACE-1-TKNWBJ`](open-questions.md#oq-spec-evidence-race-1-tknwbj) | Interpreting a lost evidence race | Implementation review | [disputes/dispute-processing.md](./disputes/dispute-processing.md) | Partially resolved |
| [`OQ-SPEC-SYNC-DEADLINE-1-HRAGR3`](open-questions.md#oq-spec-sync-deadline-1-hragr3) | Whether a check or sync that runs at the initial-sync deadline may finish | Implementation review | [peer-communication/synchronization.md](./peer-communication/synchronization.md), [peer-communication/targeted-channel-join.md](./peer-communication/targeted-channel-join.md) | Resolved |
| [`OQ-SPEC-SYNC-DOUBLE-SIGN-1-C1YHPW`](open-questions.md#oq-spec-sync-double-sign-1-c1yhpw) | Whether a spectator aborts for a double signer inside one sync proof | Implementation review | [peer-communication/synchronization.md](./peer-communication/synchronization.md) | Resolved |
| [`OQ-SPEC-CLOCK-1-Z8TBFE`](open-questions.md#oq-spec-clock-1-z8tbfe) | Keeping runtime clocks in agreement over a session | Testnet lobby stall (2026-12-03) | [protocol-model/time.md](./protocol-model/time.md) | Resolved |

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
is selected here. Loss of the only higher-state commitment has a separate question below.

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
reduction, and the circumstances in which a state may revert.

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

Code-derived specifics: the clock moves forward onto a new block it is more than one average
block time behind and never back ([`REQ-TIME-7-P2RMVT`](protocol-model/time.md#req-time-7-p2rmvt)); no explicit maximum-skew constant exists anywhere; and the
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
3. **Height comparison across proven histories is sound.** Fork choice inside a
   `forkId` is the ranking of [`REQ-DIS-18-46V55N`](disputes/disputes.md#req-dis-18-46v55n); a submitter bringing a divergent
   history to the dispute game discloses the double-sign, and the resulting slash suppresses any
   timeout — so the comparison needs no one-chain proof.
4. **Evidence availability needs no finer definition.** Evidence changes an already-proposed
   timeout only via the slash set at reduction time or by killing the dispute during the kill
   period — intended; the observation moment of non-slash inputs is immaterial.

[protocol/disputes.md](./disputes/disputes.md) §5, §6.1, and §6.2 record the decisions.
[`REQ-DIS-10-SAHJBN`](disputes/disputes.md#req-dis-10-sahjbn) owns the time boundaries of the `Timeout*` rules.
Unquantified underlying-chain timestamp-manipulation bounds relative to the protocol windows
remain with [`OQ-8-PEYAAQ`](open-questions.md#oq-8-peyaaq) / [protocol/time.md](./protocol-model/time.md) §5.3.

<a id="oq-10-04ync4"></a>

## OQ-10-04YNC4 — Spectate/join failure-point details

The admission flow is spectate → unanimous join authorization → deposit → inbound inclusion →
forced inclusion via dispute if ignored. The force-join bound is specified
([`INV-MEMBERSHIP-PENDING-1-2H1T75` (Submitted joins are locally pending before acknowledgement)](peer-communication/join-authorization.md#inv-membership-pending-1-2h1t75)). Open: the refund or exit behavior when a
deposit is acknowledged on chain but can never be included, and the points below.

Code-derived specifics: the SDK auto-signs any structurally valid join request (a code TODO marks
the missing admission-policy hook), so unanimity is currently signature collection, not consent;
concurrent-join semantics are undefined; spectate-time simulation of consumer side effects is
stubbed; and the first inbound block's height is not bound to the lower snapshot. See
[protocol/cross-layer-messages.md](./settlement/cross-layer-messages.md) §3–4.

The local promotion to `PENDING_PARTICIPANT` is not rolled back on a chain reorganization. This waits for the
chain-finality decision ([chain finality](runtime/chain-observation.md#assumptions-and-constraints)).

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

<a id="oq-18-2nk97t"></a>

## OQ-18-2NK97T — Exit-recording asymmetry between slash and remove

**Resolved and implemented (2026-09-07):** both external wrappers record one exit through `_addExitChannel` when their hook succeeds. The hooks retain their own balance semantics. The dispute consumer uses returned exits and does not consume the machine buffer; the next SDK state transition clears that buffer before executing. Absent and repeated targets add no exit. See [`REQ-SM-8-8CHSQ8`](protocol-model/state-machines.md#req-sm-8-8chsq8) and [`REQ-SM-10-JD8TSF`](protocol-model/state-machines.md#req-sm-10-jd8tsf).

<a id="oq-20-z9361v"></a>

## OQ-20-Z9361V — Outbound stream generality and failure behavior

`_processCustomOutboundMessage` unconditionally reverts and its override point sits on
`StateChannelCommon`, which integrators do not extend, so the outbound stream is not yet
general-purpose (inbound has a proper hook on `AStateMachine`). A failing consumer `withdraw`
reverts the entire snapshot advance, wedging the stream. Define the custom-outbound registration
point and per-message failure isolation. The close-out path is decided (Luke, 2026-12-06, PR #631): a
closing advance pays the residual as one exit to the zero address through the consumer's ordinary
withdrawal, and the consumer routes it
([`REQ-ENFSNAP-5-WY8M4P` (Close-out of a channel's residual)](enforcement/snapshot-adoption.md#req-enfsnap-5-wy8m4p)); the decision record, its rejected alternatives
and consequences are under [`OQ-IMPL-CLOSE-RESIDUAL-1-W05638` (Resolved residual funds when a channel closes)](../implementation/open-questions.md#oq-impl-close-residual-1-w05638). See
[protocol/cross-layer-messages.md](./settlement/cross-layer-messages.md) §1–2, §5.

The failure-isolation decision is really _atomic range vs.
commit-a-prefix_ — prefix processing lowers retry cost but needs exact next-height semantics and
per-message consumer-failure classification (including reentrancy, duplicate calls, and a
consumer that succeeds then returns malformed data). The empty-channel terminal rule had six items.
The remaining balance's destination is decided above. Unresolved outbound value cannot exist at
close: the closing outbound range is applied in the same advance, before the residual. Slash
proceeds a state machine keeps are part of the residual and go to the consumer's destination.
Pending inbound value landed after the closing snapshot's head, dispute-data retention, and who may
submit final cleanup stay open.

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

<a id="oq-29-efy4nf"></a>

## OQ-29-EFY4NF — Signature domain separation

Every protocol signature (blocks, transactions, joins, opens, disputes) is a plain
EIP-191 `signMessage(keccak256(abi.encode(struct)))` — no EIP-712 domain, no chainId, no
verifying-contract address, no protocol version, no object-type tag beyond the struct shape. And
`OpenChannel.channelId` is caller-chosen. Consequence: signatures are replayable across manager
deployments and across chains that host the same channelId. Opens, like every other signature,
carry no deployment domain: since the open records the signed genesis hash unchecked, a replayed
open also records a hash that deployment's derivation may not produce, so its deposits sit in a
channel no runtime follows. Decide the signed-domain policy
(bind protocol version, chain, manager deployment, object type; keep on-chain verification
affordable) and the migration plan for proofs signed under the old scheme. Feeds the
completeness review ([`OQ-5-4Q38M5` (Fraud-proof completeness security review)](../audit/open-questions.md#oq-5-4q38m5)). See
the open security review.

<a id="oq-32-5ndd24"></a>

## OQ-32-5NDD24 — Proof and audit size bounds

A milestone has a deployed block bound, and the encoded dispute has a provisional size cap. Both limit one
proof, not the total cost. Open: the final dispute cap, the size and gas of an upload with its auditing data, and the total size
of a reduction over all committed disputes. These need measurements on the target chain and client. A short proof walk does not
imply a cheap challenge, because binding, copying, and hashing the data grow with its size. See
[state proofs](./disputes/state-proofs.md) and [data availability](./security/data-availability.md).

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
  verdict, applied by the counted close that reaches the bound, or directly for agreed opening terms
  that the genesis derivation rejects; and close and exclude with a persisted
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
entries strictly before the kill-period end and to the participant union), and
`latestInboundMessageBlockHash/Height` is taken from the chain's inbound stream walked back to
window expiry. Everything else reduces the committed dispute set alone. Reading and verifying the
included commitments is required under either answer (`areDisputesCommitted` one-to-one matching);
the question is only whether chain state beyond those commitments feeds the fold.

- **Stateless direction.** A pure fold over verified committed inputs is reproducible from the
  committed data alone (no chain view at a particular height or time), simplifies the
  order-independence and convergence analysis ([`INV-DIS-5-J1QZ92`](disputes/disputes.md#inv-dis-5-j1qz92)), keeps the off-chain
  reducer and the on-chain apply path trivially in agreement, and fits a future optimistic reduction,
  where challengers must cheaply re-derive the result. But both stateful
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

<a id="oq-spec-open-3-1197s5"></a>

## OQ-SPEC-OPEN-3-1197S5 — Repeated reverted openings against one counterparty

The higher peer sends `open` with a fixed gas limit, so a deterministic revert, for example a counterparty
whose deposit cannot be pulled, is mined at the higher peer's cost. A failed opening is not the
counterparty's fault, so it closes with no strike and the same two peers can rematch at once; the
counterparty could make the higher peer pay for reverted openings without limit.

Requested engineer decision: should a mined `open` revert stay a no-strike, immediately re-matchable
outcome the higher peer pays for every time, or should the submitter avoid paying for repeated reverted
openings against the same counterparty?

**Resolved (2026-12-06, engineer decision, Luke):** simulate before sending. The higher peer runs
`open` as a static call with the same arguments immediately before sending it. A simulated revert other
than an already-open channel takes the failed-receipt outcome of
[channel-negotiation.md](./peer-communication/channel-negotiation.md) without sending a transaction; fault
rules are unchanged. A revert that appears only between the simulation and mining still costs gas; the
Security considerations record it as residual risk, together with the no-strike rematches against a
counterparty that cannot fund, which stay unbounded in time though no longer in gas. Covered by
[`REQ-NEG-4-ZQ0985.T1.P22`](peer-communication/channel-negotiation.md#req-neg-4-zq0985.t1.p22). Rejected
alternatives: keep the behaviour and document the unbounded cost, which leaves the attack open; and count
a close against the peer when a mined receipt reverts, which bounds rematches but can strike an honest
lower peer for the higher peer's own funding failure.

**Extended (2026-12-26, engineer decision, Luka):** a double spend is an attack, so a peer whose own deposit
fails the opening is excluded: suspended for the session when the simulation names it, with a recorded
verdict when the mined opening failed on it. The manager names the participant of every failed deposit, so
the higher peer's own funding failure blames nobody. Covered by
[`REQ-NEG-4-ZQ0985.T1.P23`](peer-communication/channel-negotiation.md#req-neg-4-zq0985.t1.p23) to
[`P31`](peer-communication/channel-negotiation.md#req-neg-4-zq0985.t1.p31).

**Extended (2026-12-26, engineer decision, Luke):** a sent opening stays valid until its deadline, so after a
mined failure an ordinary attempt closes its peer at once but goes on: an observed opening completes it, and only
its expiry matches again. An opening that fails on the submitter's own deposit takes the same path. Both are
interim: a follow-up replaces the wait for the deadline.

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

**Resolved (2026-12-26, engineer decision by Luka):** event-driven re-sync, forward only. When a new
block's timestamp is more than one average block time ahead of the clock, the clock moves onto it; it
never moves back, and a block within that margin leaves it. The block's timestamp comes with its
announcement, so following the chain costs no read. The rule is normative in
[`REQ-TIME-7-P2RMVT`](protocol-model/time.md#req-time-7-p2rmvt) with its consequences in [time](protocol-model/time.md) §2. The handshake skew
check and its retry and suspension policy stay as they are. This replaces the decisions of 2026-12-03
and 2026-12-06, which also moved the clock back past two block times and made a start on a stale head
wait for a new block: more rules and one chain read per block, for a case the next block corrects.
Residual: a runtime whose clock runs ahead of chain time stays ahead until its next start, and one
whose chain or RPC node stays stalled past its peers' handshake retries is still suspended. Affected
layers: the [Clock](../implementation/source/src/Clock.ts.md) report and
[`OQ-IMPL-CLOCK-1-R6W7FM` (Runtime clock offset taken once at host start)](../implementation/open-questions.md#oq-impl-clock-1-r6w7fm), the Clock unit suite and the lobby matching suite.

<a id="oq-spec-evidence-race-1-tknwbj"></a>

## OQ-SPEC-EVIDENCE-RACE-1-TKNWBJ — Interpreting a lost evidence race

**Partially resolved (2026-12, engineer decision):** a required view that misses the evidence period is fatal. The rule is the same for an
upload that the chain refuses because the period closed and for an audit that ends after the period, before any upload. The attempt ends quietly when the window's surviving disputes
together already decide the same, when a kill was sent with the upload, when the dispute
forces a join, or when the node no longer participates or has left the fork. A missing self-removal alone is no loss
([`REQ-DISPUTE-PIPE-17-F8JXF8` (Independent submission results and retries)](disputes/dispute-processing.md#req-dispute-pipe-17-f8jxf8)).
Audit and submission run without internal cutoff timers. Rejected alternative: every lost race ends quietly. A reduction could then drop a higher state that an honest node held, and
no node would report it. Consequence: a node that is too slow for the evidence period stops.
Affected layers: specification, implementation, verification and audit.

**Open:** two cases in which the check cannot confirm the loss.

1. With one surviving dispute the kill period ends together with the evidence period, so the node's own reduction can install the
   successor fork during the check. The node has then left the fork, although its view can be missing.
2. The comparison evidence is unavailable: the window has no surviving dispute, or the record of a surviving dispute cannot be read yet. In the first case the observed
   kill triggers the node's own view again. In the second case the unread dispute can already carry the view.

Owner: [`REQ-DISPUTE-PIPE-17-F8JXF8` (Independent submission results and retries)](disputes/dispute-processing.md#req-dispute-pipe-17-f8jxf8). Alternatives for each case: (1) end quietly; (2) report the possible loss as fatal; (3) wait until the
comparison is possible. Blocking effect: none for the decided cases. Requested engineer decision: which alternative applies to each case, after an investigation.
[Follow-up](https://trello.com/c/VkoPyppX).

<a id="oq-spec-topup-1-g3d2mf"></a>

## OQ-SPEC-TOPUP-1-G3D2MF — Snapshot pin and countersignatures for a top-up

Raised 2026-10-11. A top-up uses the same confirmation as a first join: the threshold set countersigns it,
and it is pinned to the channel's on-chain snapshot, so a snapshot move before the submission lands refuses
it and needs a fresh collection ([join authorization](peer-communication/join-authorization.md),
[`REQ-JOINSIG-1-D5P6WP` (Pinned-state authorization)](peer-communication/join-authorization.md#req-joinsig-1-d5p6wp)).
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

Owner: [`REQ-JOINSIG-1-D5P6WP` (Pinned-state authorization)](peer-communication/join-authorization.md#req-joinsig-1-d5p6wp).
Alternatives: (1) keep collecting against the current on-chain snapshot and rely on the snapshot-move
retry (current); (2) a collector waits until the chain shows an undisputed snapshot before it collects.
Blocking effect: none for the current behavior; a lost race costs one more collection round and
submission. Requested engineer decision: whether this race is a defect, and whether a collector should
wait for an undisputed snapshot. Affected layers: implementation
([JoinChannelService](../implementation/source/src/rpc/network/services/joinChannel/JoinChannelService.ts.md)).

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
Alternatives: (1) keep re-broadcasting all growth above the final point (current); (2) re-broadcast only while this peer can
still add signatures, and stop once everyone has signed; (3) send only the new signatures, not the whole
block; (4) each peer sends only its own signature and nobody relays others'. `agreementTime` stays the
calldata posting deadline (Luka, 2026-10-28). Blocking effect: none for safety; avoidable calldata posts
(gas, chain load) whenever a slow device lags, growing with the number of peers. Requested engineer
decision: which relay rule applies. Affected layers: [block gossip](peer-communication/block-gossip.md),
implementation
([BlockValidationStrategy](../implementation/source/src/stateManager/validationStrategy/BlockValidationStrategy.ts.md),
[BlockQueueManager](../implementation/source/src/stateManager/ingest/BlockQueueManager.ts.md),
[CalldataPostingService](../implementation/source/src/stateManager/chainFallback/CalldataPostingService.ts.md)).

<a id="oq-spec-lc-1-vkhdpn"></a>

## OQ-SPEC-LC-1-VKHDPN — Light client choices of the implementing agent

**Resolved (2026-12-29, engineer decision).** The implementing agent made these choices while building the
card's design. The engineer has decided each of them:

1. A partition holds raw state trie keys: contract slots, code and code metadata, and the account
   (nonce and balance) of each sender and of each contract a transaction reached, so that a local call
   needs no request.
2. A pushed message carries only the trie nodes no earlier message of the subscription carried, and no
   logs. Logs come over their own subscription.
3. The endpoint forms partitions from every contract's logs unless told which contracts to follow.
4. The endpoint ends a subscription that falls 8 blocks behind; the participant subscribes again and
   syncs.
5. The local EVM runs Prague's rules, the newest its package knows, while the chain runs Osaka; an
   opcode only Osaka has fails locally and the call goes to the endpoint. A call that runs modexp goes to the
   endpoint too.
6. A call that carries value runs locally, whether the account it credits holds something or not.
7. The participant's counts reach the logs once, when its runtime ends, also when the Clock keeps
   its chain access; there is no periodic report.
8. The endpoint keeps the partitions in memory and learns them again after a restart.
9. For each new best block the endpoint takes the trie nodes the blocks since its last push wrote, found once
   for every subscription, and gives each subscribed partition those on its keys' paths; a key a partition took
   in gets its whole path. It proves every subscribed key again only when the writes do not give the
   block's state root or the blocks since the last push are not known.

Owner: [`REQ-LC-9-KWXV43`](runtime/light-client.md#req-lc-9-kwxv43).

<a id="oq-spec-lc-2-xq3pr7"></a>

## OQ-SPEC-LC-2-XQ3PR7 — Where the light client departs from card 399

Open (2026-11-22). The Light Clients card (Trello 399) is the design the light client was built to.
Where the build departs from it, the card's owner has not accepted the departure. Every item was
decided by the engineer on the date given.

1. **The event-built mirror is removed; no departure remains.** The card says to replace the mirror
   and the duplicate remote `eth_call` checks once verified. The engineer decided on 2026-11-27 that
   the reads of replicated channel state go to the chain whether or not the light client serves,
   proven while it serves, and that the mirror is removed
   ([`REQ-MIRROR-6-0WSB4V`](enforcement/local-mirror.md#req-mirror-6-0wsb4v)).
2. **Gas is answered locally where the model is exact; no departure remains.** A gas estimate, and a call with
   a gas limit, are answered from the simulation at the chain's prices, as the engineer decided on 3 December
   2026 ([`REQ-LC-20-D5P9W5`](runtime/light-client.md#req-lc-20-d5p9w5),
   [`REQ-LC-21-6C48MG`](runtime/light-client.md#req-lc-21-6c48mg)). What the model cannot run to the end, a call that runs modexp, and a call that needs gas within 5% of its limit, go to
   the endpoint ([`REQ-LC-23-SBA62Q`](runtime/light-client.md#req-lc-23-sba62q)). An estimate that reverts in the
   simulation goes to the endpoint too, as the engineer decided on 4 December 2026: the simulation runs at the
   head's timestamp and the endpoint on its pending block. The estimate carries no headroom of its own; the signers
   add 30%.
3. **Capacity has no latency target.** The card asks for the largest subscriber count that meets a
   stated block-to-verified-peer target. The report gives the whole ramp instead; a load level is
   sustained when the backlog does not grow and no update is dropped (2026-11-21).
4. **Capacity runs on one dev node.** It runs with interval sealing, not on a relay-chain network
   (2026-11-21). Collator and full-node import costs, and fast finality, are not measured.
5. **Several endpoints give failover, not parallel answers.** A read uses only what the endpoint
   serving the participant's requests pushed (2026-11-20). A block or an event of any endpoint raises the block
   reads are made at (2026-12-29). Another endpoint's pushes answer reads
   once it serves the requests, after the serving one is lost
   ([`REQ-LC-5-MM0BM9.T1.P13`](runtime/light-client.md#req-lc-5-mm0bm9.t1.p13)).
6. **Strategy 3 does not run on a second node.** The card's third fallback strategy simulates on
   another RPC node. The peer3 dev node takes no peers, so a second node cannot follow the first. The
   per-path runs measure the two costs apart instead: the current path alone on a node of its own
   gives the remote simulation's cost, and a light client path alone the serving node's push and
   proof cost (2026-11-22). Not measured: a remote simulation's latency on a node that does not also
   push. The engineer put that measurement off on 2026-12-29.
7. **Strategy 1 is chosen.** The card asks to benchmark the strategies before choosing one. Strategy 1
   (prove each miss as the call reaches it and go on) and strategy 2 (prove each pass's misses in one
   request and run the call again) were measured on 2026-11-22 (`docs/light-client-report.md`, Calls).
   In the channel flows a steady-state round needs 0.07 requests to the endpoint once received blocks
   no longer read their commitment (testing1, 2026-11-27), and 1.11 after the mirror removal, whose
   chain timestamp check reads a new commitment key at every height (accepted by the engineer on
   2026-11-27), so how a miss is fetched changes little. Strategy 2 was chosen on 2026-11-26. The engineer reversed that on
   2026-12-24 (card 482): in poker games the repeated runs of strategy 2 took 44 to 69% of the local EVM's time. A
   call now waits for each proof and goes on ([`REQ-LC-9-KWXV43`](runtime/light-client.md#req-lc-9-kwxv43)), in an
   EVM of its own, so that a slow endpoint holds up no other call
   ([`REQ-LC-16-SH35JZ`](runtime/light-client.md#req-lc-16-sh35jz)). A call makes at most two
   requests for storage slots; strategy 3, the endpoint's own simulation, runs a call that needs a third, and the
   other calls the light client leaves to the endpoint ([`REQ-LC-23-SBA62Q`](runtime/light-client.md#req-lc-23-sba62q)),
   as the engineer decided on 2026-12-29. A read that fails has no unproven answer
   ([`REQ-LC-3-W7RRHM`](runtime/light-client.md#req-lc-3-w7rrhm)).
8. **Channel flows are measured; the synthetic drivers stay for capacity.** Participants run the seven
   channel flows on a peer3 node with the light client off, on and compared (2026-11-23 to 2026-11-26,
   `docs/light-client-report.md`, Channel flows). Capacity ramps use a workload calibrated from those
   flows, not the flows themselves. The test gap of [`REQ-MIRROR-6-0WSB4V.T3`](enforcement/local-mirror.md#req-mirror-6-0wsb4v.t3)
   stays open; [`REQ-LC-8-BBYC51.T1`](runtime/light-client.md#req-lc-8-bbyc51.t1) runs on a peer3 slot node with
   `--light-client` since 2026-11-28.
9. **Watched keys go beyond the card.** The card's partitions hold the keys channel transactions
   touch; the reads a participant's own simulations make reach keys no such transaction touches
   (configuration, routing entries, the participant's account, contract code), and they were proven
   again at every block. The participant holds its state channel manager's subscription from its start
   and asks the endpoint to keep the keys it had proven current on it
   ([`REQ-LC-12-VPAAP0`](runtime/light-client.md#req-lc-12-vpaap0), decided by the engineer
   2026-11-25). The node part is a new endpoint method, `lightClient_watchStorage`. That subscription also carries the
   whole storage of the state machine contract ([`REQ-LC-24-FWD539`](runtime/light-client.md#req-lc-24-fwd539),
   decided by the engineer on 2026-12-29), and from its first message on the manager's fixed slots
   (decided by the engineer on 2026-12-29).

Two earlier departures no longer apply. The node first recorded only writes (2026-11-18), and the plan
of 2026-11-20 re-executed each block to find its reads. The node now records the keys each transaction
touches, reads included, while it executes the block, as the card asks, and executes no block twice.
One message per peer per block is met.

Blocking effect: none for safety. Items 3, 4, 6 and 8 bound what the report can claim. Items 1 and 2
no longer bound the RPC work the light client removes: neither leaves a departure. Requested decisions: the card's owner accepts or
rejects items 1 to 9. Affected layers: [light-client.md](runtime/light-client.md),
[local-mirror.md](enforcement/local-mirror.md), and the report (`docs/light-client-report.md`).

Owner: [`REQ-LC-1-JT5PKT`](runtime/light-client.md#req-lc-1-jt5pkt).

<a id="oq-spec-sync-deadline-1-hragr3"></a>

## OQ-SPEC-SYNC-DEADLINE-1-HRAGR3 — Work that runs at the initial-sync deadline

**Resolved (2026-12, engineer decision):** a participant check or sync that runs at the deadline ends first and its result counts. No check,
sync or retry starts at or after the deadline. With nothing running, an incomplete initial sync aborts
([`REQ-SYNC-10-J8A5X2` (Initial sync)](peer-communication/synchronization.md#req-sync-10-j8a5x2)). Rejected alternative: the attempt ends at the
deadline also with work running. It gives a fixed maximum wait, but it discards an almost complete sync. Consequence: the attempt can end later than
two agreement windows. Affected layers: specification, implementation and verification.

<a id="oq-spec-sync-double-sign-1-c1yhpw"></a>

## OQ-SPEC-SYNC-DOUBLE-SIGN-1-C1YHPW — Spectator and a double signer inside one sync proof

**Resolved (2026-12, engineer decision):** a spectator aborts when a participant or pending participant signed two different blocks at one
height of one sync proof. Participants and pending participants continue and dispute with the double-sign evidence. Without such a double signer the
conflict alone does not abort a spectator ([`REQ-SYNC-13-REKZQ3` (Conflict inside one proof)](peer-communication/synchronization.md#req-sync-13-rekzq3)).
Rejected alternative: the spectator only rejects the proof, blacklists the responder and asks another peer. It keeps the join possible, but in a
channel with a proven double signer. Affected layers: specification, implementation and verification.
