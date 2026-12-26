# Cross-System Interaction Contracts

> **Agent status:** Maintained reverse-engineered draft.
> **Engineer verification:** Pending.
> **Status:** Draft.
> **Scope:** The normative contracts for every producer/consumer edge between the nine protocol
> systems. Each edge defines its data, validity rules, timing and ordering assumptions, trust
> boundary, and failure behavior. The mechanisms themselves stay in the owning system's documents;
> this document owns only what must be true _at the boundary_.

## Contents

- [Purpose and observable model](#purpose-and-observable-model)
- [Edge index](#edge-index)
- [Requirements and invariants](#requirements-and-invariants)
- [Assumptions and constraints](#assumptions-and-constraints)
- [Security considerations](#security-considerations)
- [Verification and test plan](#verification-and-test-plan)
- [Future Work](#future-work)

## Purpose and observable model

The system-dependency map in [README.md](./README.md) shows the nine systems and their edges. An
edge is a contract: the producer promises a data shape, validity conditions, and ordering; the
consumer promises validation, a defined failure response, and that it will not silently strengthen or
weaken the promise. An implementation may place both sides in one process or split them arbitrarily —
the observable boundary behavior is what conformance is judged against.

## Edge index

| Edge                                      | Producer → Consumer                                  | Contract                                                |
| ----------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------- |
| Peer block ingress                        | Peer communication → Block progression               | [`REQ-IX-1-WTJ0D1`](interactions.md#req-ix-1-wtj0d1)    |
| Deterministic execution and commitment    | Block progression → Protocol model                   | [`REQ-IX-2-2PY2EF`](interactions.md#req-ix-2-2py2ef)    |
| Inbound inclusion and join flow           | Settlement ↔ Block progression / Peer communication | [`REQ-IX-3-H8WCVY`](interactions.md#req-ix-3-h8wcvy)    |
| Proof material                            | Block progression → Disputes                         | [`REQ-IX-4-BB35GC`](disputes/README.md#req-ix-4-bb35gc) |
| On-chain adjudication                     | Disputes → Enforcement                               | [`REQ-IX-5-6XHJJB`](interactions.md#req-ix-5-6xhjjb)    |
| Snapshot adoption and outbound processing | Settlement → Enforcement                             | [`REQ-IX-6-A4Y7KB`](interactions.md#req-ix-6-a4y7kb)    |
| Chain observation                         | Enforcement → Runtime → all systems                  | [`REQ-IX-7-A004VZ`](interactions.md#req-ix-7-a004vz)    |
| Execution equivalence                     | Runtime → all systems                                | [`REQ-IX-8-FY54AV`](interactions.md#req-ix-8-fy54av)    |
| Storage fidelity                          | All systems ↔ Storage                               | [`REQ-IX-9-AV56NR`](interactions.md#req-ix-9-av56nr)    |

## Requirements and invariants

**<a id="req-ix-1-wtj0d1"></a>`REQ-IX-1-WTJ0D1` — Peer block ingress.** Block confirmations reaching block progression from a peer MUST
have passed, in order: session authentication ([`INV-RPC-1-SJS2T6` (Identity-bound dispatch)](peer-communication/rpc.md#inv-rpc-1-sjs2t6)), envelope
and frame validation ([`REQ-RPC-1-FF89Z0` (Typed wire contract)](peer-communication/rpc.md#req-rpc-1-ff89z0)), and canonical struct decoding — and MUST then receive the full
pipeline validation of [`REQ-BLOCK-PIPE-2-PCXNT6` (Complete pre-execution validation)](block-progression/block-processing.md#req-block-pipe-2-pcxnt6) as if the
transport had proven nothing. Data: an encoded signed block plus its confirmation signature set, with
source attribution retained ([`REQ-BLOCK-PIPE-1-SS24D1` (Unified work item)](block-progression/block-processing.md#req-block-pipe-1-ss24d1)). Ordering: none promised — duplicated, unordered,
partial delivery is in-contract. Trust boundary: untrusted peer ingress. Failure: every deviation is
classified by [`REQ-BLOCK-PIPE-3-WW2SB7` (Strategy-complete deviations)](block-progression/block-processing.md#req-block-pipe-3-ww2sb7) with its context consequence; transport-level failure consequences
(disconnect/blacklist) are owned by [`REQ-RPC-6-E60S4J` (Ordered ingress verification)](peer-communication/rpc.md#req-rpc-6-e60s4j) and never substitute for pipeline validation.

**<a id="req-ix-2-2py2ef"></a>`REQ-IX-2-2PY2EF` — Deterministic execution and commitment.** Block progression executes state transitions
only through the protocol model's injected execution context
([`REQ-SM-1-Y72CKX`](protocol-model/state-machines.md#req-sm-1-y72ckx) family) and commits results only through the
commitment hierarchy ([`INV-HIST-1-5N44K9`](protocol-model/history-and-commitments.md#inv-hist-1-5n44k9)). Data: the
canonical pre-state, the transaction, and the claimed post-state commitment. Validity: replaying the
same transition from the same pre-state MUST reproduce the claimed commitment on every conforming
implementation, off-chain and on-chain. Timing: transition timestamps validate against chain-time
rules ([time.md](./protocol-model/time.md)). Trust boundary: internal, but the _claim_ is
adversarial — a mismatch is objective fraud evidence
([fraud-proofs.md](./disputes/fraud-proofs.md)), never a retry.

**<a id="req-ix-3-h8wcvy"></a>`REQ-IX-3-H8WCVY` — Inbound inclusion and join flow.** Settlement produces the ordered inbound stream; block
authors MUST include due inbound messages promptly (liveness expectation of
[cross-layer-messages.md](./settlement/cross-layer-messages.md)); peer communication carries the
unanimous join-authorization collection. Data: hash-linked inbound message blocks; signed join
authorizations. Validity: inclusion advances the applied inbound tip exactly along the chain
committed on the base layer; a join binds channel, fork, snapshot, deadline, and every required
signature. Ordering: strictly by stream linkage; no skipping. Trust boundary: base-layer events are
authoritative; peer-collected signatures are untrusted until verified. The joiner takes its seat at the acceptance of the including block, not at its finality
([`REQ-LIF-18-RXK98D` (Membership follows accepted blocks)](settlement/lifecycle.md#req-lif-18-rxk98d)). Failure: stalled inclusion is
recoverable through the forced-inclusion dispute input
([`REQ-DIS-1-XAJ1VA`](disputes/disputes.md#req-dis-1-xaj1va), input 4), started at the force-join bound
([`INV-MEMBERSHIP-PENDING-1-2H1T75` (Submitted joins are locally pending before acknowledgement)](peer-communication/join-authorization.md#inv-membership-pending-1-2h1t75)); a failed join leaves the depositor with the
dispute-forced path and refund/exit behavior defined by settlement.

**[`REQ-IX-4-BB35GC`](disputes/README.md#req-ix-4-bb35gc) — Proof material.** Block progression produces the material disputes consume: milestones,
threshold-signed blocks, the signed non-final suffix, and posted calldata commitments. Validity: the
material MUST satisfy the state-proof rules ([state-proofs.md](./disputes/state-proofs.md)) —
finality anchors, membership hops, linkage — without dispute-side reinterpretation. Timing: material
is admissible relative to the dispute window's chain-time bounds. Trust boundary: proof material is
adversarial input to on-chain verification even when produced honestly. Failure: insufficient or
invalid material yields a rejected or killed claim; it MUST NOT corrupt the audit of other claims
([`REQ-DISPUTE-PIPE-2-MJRJV1` (Ordered complete verification)](disputes/dispute-processing.md#req-dispute-pipe-2-mjrjv1)).

**<a id="req-ix-5-6xhjjb"></a>`REQ-IX-5-6XHJJB` — On-chain adjudication.** Disputes drive enforcement through the adjudication operations
(upload, kill, reduce/finalize, challenge). Data: signed dispute claims, auditing data committed by
hash and posted as calldata when required, fraud proofs, and the exact committed dispute set at
reduction. Validity: enforcement recomputes every protocol predicate itself
([`REQ-CONTRACT-ARCH-2-BE651C` (Shared validation)](enforcement/contracts.md#req-contract-arch-2-be651c)); the off-chain auditor's conclusion is advice,
never authority — both MUST reach the same result from the same inputs ([`INV-DISPUTE-PIPE-1-BN0K81` (Equivalent audit)](disputes/dispute-processing.md#inv-dispute-pipe-1-bn0k81)).
The party casts one view per dispute, and its state proof stays frozen from that moment
([`REQ-SP-14-AECZR6`](disputes/state-proofs.md#req-sp-14-aeczr6)). Ordering: the chain serializes submissions, but the reduced result MUST be order-independent
([`INV-DIS-5-J1QZ92`](disputes/disputes.md#inv-dis-5-j1qz92)). Trust boundary: every submission is adversarial. Failure: invalid submissions revert
atomically or are killed. A kill and a slash are independent effects: a proof can add a slash to an already killed dispute, and an existing slash
does not stop a kill. Duplicate chain actions MUST be idempotent or
rejected ([`REQ-DISPUTE-PIPE-4-3YVDSA` (Atomic recovery)](disputes/dispute-processing.md#req-dispute-pipe-4-3yvdsa)).

**<a id="req-ix-6-a4y7kb"></a>`REQ-IX-6-A4Y7KB` — Snapshot adoption and outbound processing.** Settlement advances the on-chain snapshot
by same-fork finality proof or along expired reduced-result links
([`REQ-LIF-2-Z3Z9Y3`](settlement/lifecycle.md#req-lif-2-z3z9y3), [`REQ-DIS-9-64WHCD`](disputes/disputes.md#req-dis-9-64whcd)). Data: the new
snapshot, its finality or successor-fork proof, and the linked outbound message-block range from the
processed tip to the new committed tip. Validity: enforcement verifies the range's linkage, discards
already-processed blocks, releases each withdrawal at most once, and keeps `totalWithdrawals ≤
totalDeposits` ([`INV-MSG-3-PCR3KT`](settlement/cross-layer-messages.md#inv-msg-3-pcr3kt)/[`INV-MSG-4-6E5G7V`](settlement/cross-layer-messages.md#inv-msg-4-6e5g7v)](./settlement/cross-layer-messages.md)). Ordering: strictly
by outbound linkage; any batch split of the same range MUST give the same final state. An advance
that leaves zero participants then releases the channel's residual once, in the same operation, as an
exit to the zero address that the consumer routes ([`REQ-ENFSNAP-5-WY8M4P` (Close-out of a channel's residual)](enforcement/snapshot-adoption.md#req-enfsnap-5-wy8m4p)). Trust
boundary: adversarial submission against escrowed funds. Failure: a rejected advance leaves the prior
snapshot and tip authoritative with no partial release. Timing: settlement posts when the maintained proof grows
([`REQ-LIF-14-A6EXF8` (Automatic snapshot posting)](settlement/lifecycle.md#req-lif-14-a6exf8)). A same-fork advance of a disputed fork is refused
([`REQ-ENFSNAP-4-ESP98F` (Disputed-fork advance rule)](enforcement/snapshot-adoption.md#req-enfsnap-4-esp98f)), so the anchor of a
disputed fork cannot move under the dispute. Each peer re-roots its maintained proof at the new snapshot
([`REQ-SP-15-MZCRY7`](disputes/state-proofs.md#req-sp-15-mzcry7)).

**<a id="req-ix-7-a004vz"></a>`REQ-IX-7-A004VZ` — Chain observation.** Runtime observes enforcement's events and calldata through RPC
providers and feeds every system. Data: contract events, posted calldata, and chain timestamps.
Validity: observed intake re-enters the owning system's validation ([`REQ-BLOCK-PIPE-4-CF52J6` (Recovery without bypass)](block-progression/block-processing.md#req-block-pipe-4-cf52j6) for recovered
blocks, [`REQ-DISPUTE-PIPE-1-HRBFP7` (Bound intake)](disputes/dispute-processing.md#req-dispute-pipe-1-hrbfp7) for observed disputes) — observation grants no trust. Timing: freshness
is bounded by the trust model's honest-RPC assumption
([trust-model.md](./security/trust-model.md)); protocol windows MUST tolerate the stated observation
lag. Trust boundary: RPC providers may be unavailable, lagging, or dishonest; redundancy reduces but
does not remove the assumption. State behind an event is read at the latest block
([`REQ-CHAINOBS-7-MECSW6` (Protocol state is read at the latest block)](runtime/chain-observation.md#req-chainobs-7-mecsw6)), so events are
hints and their order proves nothing. Failure: a required read that no endpoint answers is fatal in every system and penalizes no peer
([`REQ-CHAINOBS-8-RD871G` (Exhausted chain read is fatal)](runtime/chain-observation.md#req-chainobs-8-rd871g)). After one endpoint
reconnects, the runtime reads the missed events again
([`REQ-CHAINOBS-3-N137ZP` (Per-endpoint observation with reconnect and catch-up)](runtime/chain-observation.md#req-chainobs-3-n137zp)).

**<a id="req-ix-8-fy54av"></a>`REQ-IX-8-FY54AV` — Execution equivalence.** Runtime hosts every system inline or across isolated contexts;
given the same inputs and state, results, committed effects, events, and failure classification MUST
be identical ([`INV-RUNTIME-1-AKRHAK` (Execution equivalence)](runtime/execution.md#inv-runtime-1-akrhak)). Data: every cross-context protocol value
crosses in the canonical transfer-safe encoding ([`REQ-RUNTIME-1-RSM6MZ` (Transfer-safe boundary)](runtime/execution.md#req-runtime-1-rsm6mz)). Ordering: ownership and causal
order per [`REQ-RUNTIME-2-KBXKTG` (Ownership and ordering)](runtime/execution.md#req-runtime-2-kbxktg). Trust boundary: isolation contains faults but never launders untrusted
protocol data into trusted state. Failure: context failure settles or rejects owned work exactly
once ([`REQ-RUNTIME-3-VQXW59` (Lifecycle convergence)](runtime/execution.md#req-runtime-3-vqxw59)); it MUST NOT surface as a protocol-level disagreement between two honest
deployments of the same node.

**<a id="req-ix-9-av56nr"></a>`REQ-IX-9-AV56NR` — Storage fidelity.** Every system persists and reads its local protocol knowledge
through the storage system ([storage/README.md](./storage/README.md)). Data: each module's defined
records and keys. Validity: storage returns exactly what its producer committed — no fabrication,
substitution, reinterpretation, or gap-bridging — and grants no validity: read-back data re-enters
the owning system's validation ([`REQ-STOR-3-4RJGER` (Restart recovery without trust)](storage/durability.md#req-stor-3-4rjger)). Ordering: single operations are atomic; merge
operations are monotone, idempotent, and arrival-order independent within whatever retention bound the
owning module declares; multi-module consistency at an
operation boundary is the calling system's commit obligation ([`REQ-STOR-2-TARP8S` (Commit-aligned durability)](storage/durability.md#req-stor-2-tarp8s)). Trust boundary:
storage is inside the node, but what flows into it originates from untrusted sources — attribution
and evidence MUST survive storage exactly so they remain usable as evidence. Pruning: a system asks for a block below the final point and gets nothing;
it works from the maintained proof and never assumes a full block history
([`REQ-SP-10-JMVHTB`](disputes/state-proofs.md#req-sp-10-jmvhtb)). Failure: an absent
record reads as nothing rather than a default that masquerades as protocol state; a failed
multi-module write leaves the operation retryable per [`REQ-STOR-2-TARP8S` (Commit-aligned durability)](storage/durability.md#req-stor-2-tarp8s).

At peer block ingress, the authenticated transport owns its admitted signature contribution. Source
eligibility is checked before both queue insertion and stored-block merging ([`REQ-GOSSIP-4-J5Z4DF` (Eligible transport contribution)](peer-communication/block-gossip.md#req-gossip-4-j5z4df)).
Verified state application and block commit publish the current off-chain membership cache atomically;
chain observation supplies current/pending membership and slash precedence. The retained queue owns
per-source allowances through all processing snapshots ([`REQ-QSTORE-2-VYWJAQ` (Independent source allowances)](storage/queue.md#req-qstore-2-vywjaq)). Explicit chain and proof
origins keep objective evidence separate and avoid recursive source-admission sync. A disputed current fork keeps the same source
admission and holds the admitted blocks in its paused queue ([`REQ-QSTORE-3-DEKYG6` (Queue scheduling)](storage/queue.md#req-qstore-3-dekyg6)). Participating peers
in a block's participant union relay its accepted growth above their final point; spectators and pending joiners retain it without relaying ([`REQ-GOSSIP-3-HQZNQX` (Re-broadcast on growth)](peer-communication/block-gossip.md#req-gossip-3-hqznqx)).

## Assumptions and constraints

- Every edge presumes both endpoint systems honor their own owned requirements; an interaction
  contract never weakens an endpoint obligation.
- The trust boundary named on each edge is authoritative for what may be assumed about the data
  crossing it; an implementation MUST NOT collapse an untrusted boundary because both sides happen to
  run in one process.
- Edges are stated between systems, not between source files; splitting or merging components does
  not change the contract.

## Security considerations

The edges are where trust changes hands, so they are where laundering bugs live: transport
authentication mistaken for payload validity (edge 1), off-chain audit conclusions trusted on-chain
(edge 5), observation mistaken for verification (edge 7), and isolation mistaken for sanitization
(edge 8). Every edge's failure mode must be exercised from the adversarial side of its trust
boundary. Residual risks stay with the endpoint systems' security sections; this document adds none.

## Verification and test plan

### Requirement test matrix

Each row is a planned black-box obligation exercised across the _real_ boundary — both endpoint
mechanisms live, with the stimulus injected on the producer side and the oracle read on the consumer
side.

| Plan item                                           | Requirements / invariants                               | Setup and stimulus                                                                                                                         | Expected result                                                                                                                                  | Required permutations                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| <a id="req-ix-1-wtj0d1.t1"></a>`REQ-IX-1-WTJ0D1.T1` | [`REQ-IX-1-WTJ0D1`](interactions.md#req-ix-1-wtj0d1)    | Deliver valid, duplicate, malformed, and forged confirmations from authenticated and unauthenticated peers.                                | Only authenticated, envelope-valid frames reach the pipeline; every one still receives full validation.                                          | <a id="req-ix-1-wtj0d1.t1.p1"></a>`REQ-IX-1-WTJ0D1.T1.P1` — valid path end to end; <a id="req-ix-1-wtj0d1.t1.p2"></a>`REQ-IX-1-WTJ0D1.T1.P2` — pre-auth delivery; <a id="req-ix-1-wtj0d1.t1.p3"></a>`REQ-IX-1-WTJ0D1.T1.P3` — valid envelope, protocol-invalid block; <a id="req-ix-1-wtj0d1.t1.p4"></a>`REQ-IX-1-WTJ0D1.T1.P4` — duplicate delivery; <a id="req-ix-1-wtj0d1.t1.p5"></a>`REQ-IX-1-WTJ0D1.T1.P5` — forged-identity delivery; <a id="req-ix-1-wtj0d1.t1.p6"></a>`REQ-IX-1-WTJ0D1.T1.P6` — out-of-order delivery.                                                                                                                                                                                                                                      |
| <a id="req-ix-2-2py2ef.t1"></a>`REQ-IX-2-2PY2EF.T1` | [`REQ-IX-2-2PY2EF`](interactions.md#req-ix-2-2py2ef)    | Execute the same transitions through every conforming execution path (off-chain, replay, on-chain).                                        | Identical post-state commitments; an induced mismatch surfaces as fraud evidence, not a retry.                                                   | <a id="req-ix-2-2py2ef.t1.p1"></a>`REQ-IX-2-2PY2EF.T1.P1` — equivalence across paths; <a id="req-ix-2-2py2ef.t1.p2"></a>`REQ-IX-2-2PY2EF.T1.P2` — injected nondeterminism detected; <a id="req-ix-2-2py2ef.t1.p3"></a>`REQ-IX-2-2PY2EF.T1.P3` — timestamp boundary cases.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| <a id="req-ix-3-h8wcvy.t1"></a>`REQ-IX-3-H8WCVY.T1` | [`REQ-IX-3-H8WCVY`](interactions.md#req-ix-3-h8wcvy)    | Drive deposits/joins through acknowledgement, inclusion, and stalled-inclusion scenarios.                                                  | Inclusion follows stream linkage exactly; stalling is recoverable by forced inclusion; failed joins leave no partial membership.                 | <a id="req-ix-3-h8wcvy.t1.p1"></a>`REQ-IX-3-H8WCVY.T1.P1` — prompt honest inclusion; <a id="req-ix-3-h8wcvy.t1.p2"></a>`REQ-IX-3-H8WCVY.T1.P2` — non-responsive authors, forced inclusion; <a id="req-ix-3-h8wcvy.t1.p3"></a>`REQ-IX-3-H8WCVY.T1.P3` — invalid join signatures; <a id="req-ix-3-h8wcvy.t1.p4"></a>`REQ-IX-3-H8WCVY.T1.P4` — skipped inbound blocks rejected; <a id="req-ix-3-h8wcvy.t1.p5"></a>`REQ-IX-3-H8WCVY.T1.P5` — incomplete join signatures; <a id="req-ix-3-h8wcvy.t1.p6"></a>`REQ-IX-3-H8WCVY.T1.P6` — reordered inbound blocks rejected; <a id="req-ix-3-h8wcvy.t1.p7"></a>`REQ-IX-3-H8WCVY.T1.P7` — the joiner takes its seat at the acceptance of the including block.                                                                 |
| <a id="req-ix-4-bb35gc.t1"></a>`REQ-IX-4-BB35GC.T1` | [`REQ-IX-4-BB35GC`](disputes/README.md#req-ix-4-bb35gc) | Build proof material from honest and manipulated histories and submit it to dispute audit.                                                 | Valid material verifies under the state-proof rules; manipulated material is rejected without corrupting other claims.                           | <a id="req-ix-4-bb35gc.t1.p1"></a>`REQ-IX-4-BB35GC.T1.P1` — anchors, hops, suffix accepted; <a id="req-ix-4-bb35gc.t1.p2"></a>`REQ-IX-4-BB35GC.T1.P2` — truncated material; <a id="req-ix-4-bb35gc.t1.p3"></a>`REQ-IX-4-BB35GC.T1.P3` — stale-window material; <a id="req-ix-4-bb35gc.t1.p4"></a>`REQ-IX-4-BB35GC.T1.P4` — reordered material.                                                                                                                                                                                                                                                                                                                                                                                                                      |
| <a id="req-ix-5-6xhjjb.t1"></a>`REQ-IX-5-6XHJJB.T1` | [`REQ-IX-5-6XHJJB`](interactions.md#req-ix-5-6xhjjb)    | Submit disputes whose off-chain audit verdict and on-chain recomputation are forced to agree and to disagree.                              | Enforcement's own recomputation decides; order permutations of the same committed set reduce identically.                                        | <a id="req-ix-5-6xhjjb.t1.p1"></a>`REQ-IX-5-6XHJJB.T1.P1` — agreement path; <a id="req-ix-5-6xhjjb.t1.p2"></a>`REQ-IX-5-6XHJJB.T1.P2` — dishonest off-chain advice ignored; <a id="req-ix-5-6xhjjb.t1.p3"></a>`REQ-IX-5-6XHJJB.T1.P3` — submission-order permutations; <a id="req-ix-5-6xhjjb.t1.p4"></a>`REQ-IX-5-6XHJJB.T1.P4` — duplicate chain actions; <a id="req-ix-5-6xhjjb.t1.p5"></a>`REQ-IX-5-6XHJJB.T1.P5` — replayed chain actions; <a id="req-ix-5-6xhjjb.t1.p6"></a>`REQ-IX-5-6XHJJB.T1.P6` — a proof against an already killed dispute adds its slash.                                                                                                                                                                                               |
| <a id="req-ix-6-a4y7kb.t1"></a>`REQ-IX-6-A4Y7KB.T1` | [`REQ-IX-6-A4Y7KB`](interactions.md#req-ix-6-a4y7kb)    | Advance snapshots with complete, split, overlapping, and invalid outbound ranges on both proof paths.                                      | Linked ranges verify; releases happen at most once; every batch split converges to the same state; rejects leave prior state.                    | <a id="req-ix-6-a4y7kb.t1.p1"></a>`REQ-IX-6-A4Y7KB.T1.P1` — same-fork advance; <a id="req-ix-6-a4y7kb.t1.p2"></a>`REQ-IX-6-A4Y7KB.T1.P2` — batch-split permutations; <a id="req-ix-6-a4y7kb.t1.p3"></a>`REQ-IX-6-A4Y7KB.T1.P3` — already-processed ranges; <a id="req-ix-6-a4y7kb.t1.p4"></a>`REQ-IX-6-A4Y7KB.T1.P4` — failing consumer withdrawal; <a id="req-ix-6-a4y7kb.t1.p5"></a>`REQ-IX-6-A4Y7KB.T1.P5` — successor-fork advance; <a id="req-ix-6-a4y7kb.t1.p6"></a>`REQ-IX-6-A4Y7KB.T1.P6` — non-descendant ranges; <a id="req-ix-6-a4y7kb.t1.p7"></a>`REQ-IX-6-A4Y7KB.T1.P7` — a same-fork advance of a disputed fork is refused; <a id="req-ix-6-a4y7kb.t1.p8"></a>`REQ-IX-6-A4Y7KB.T1.P8` — an automatic post moves every peer's proof to the new anchor. |
| <a id="req-ix-7-a004vz.t1"></a>`REQ-IX-7-A004VZ.T1` | [`REQ-IX-7-A004VZ`](interactions.md#req-ix-7-a004vz)    | Observe events/calldata through fresh, lagging, and dishonest RPC views and feed the owning systems.                                       | Observed intake re-enters validation; lag within bounds is tolerated; dishonest views cannot inject unvalidated state.                           | <a id="req-ix-7-a004vz.t1.p1"></a>`REQ-IX-7-A004VZ.T1.P1` — honest fresh view; <a id="req-ix-7-a004vz.t1.p2"></a>`REQ-IX-7-A004VZ.T1.P2` — bounded lag near window edges; <a id="req-ix-7-a004vz.t1.p3"></a>`REQ-IX-7-A004VZ.T1.P3` — fabricated events rejected by re-validation; <a id="req-ix-7-a004vz.t1.p4"></a>`REQ-IX-7-A004VZ.T1.P4` — reconnection recovery; <a id="req-ix-7-a004vz.t1.p5"></a>`REQ-IX-7-A004VZ.T1.P5` — a required read that no endpoint answers stops the runtime and penalizes no peer; <a id="req-ix-7-a004vz.t1.p6"></a>`REQ-IX-7-A004VZ.T1.P6` — an event delivered after a newer chain state is judged by the latest state.                                                                                                         |
| <a id="req-ix-8-fy54av.t1"></a>`REQ-IX-8-FY54AV.T1` | [`REQ-IX-8-FY54AV`](interactions.md#req-ix-8-fy54av)    | Run identical protocol workflows inline and isolated, including failures and races.                                                        | Observable results, events, ordering, and failure classes are identical; context crashes settle owned work exactly once.                         | <a id="req-ix-8-fy54av.t1.p1"></a>`REQ-IX-8-FY54AV.T1.P1` — success equivalence; <a id="req-ix-8-fy54av.t1.p2"></a>`REQ-IX-8-FY54AV.T1.P2` — failure equivalence; <a id="req-ix-8-fy54av.t1.p3"></a>`REQ-IX-8-FY54AV.T1.P3` — boundary-encoding round trips under load; <a id="req-ix-8-fy54av.t1.p4"></a>`REQ-IX-8-FY54AV.T1.P4` — crash equivalence.                                                                                                                                                                                                                                                                                                                                                                                                              |
| <a id="req-ix-9-av56nr.t1"></a>`REQ-IX-9-AV56NR.T1` | [`REQ-IX-9-AV56NR`](interactions.md#req-ix-9-av56nr)    | Drive each producing system's store/merge/read cycle through storage, including duplicates, absences, and interrupted multi-module writes. | Round trips are exact; merges converge for every order; absence is explicit; interrupted writes stay repairable; read-back re-enters validation. | <a id="req-ix-9-av56nr.t1.p1"></a>`REQ-IX-9-AV56NR.T1.P1` — exact round trip per module; <a id="req-ix-9-av56nr.t1.p2"></a>`REQ-IX-9-AV56NR.T1.P2` — duplicate merge convergence; <a id="req-ix-9-av56nr.t1.p3"></a>`REQ-IX-9-AV56NR.T1.P3` — absence vs default distinction; <a id="req-ix-9-av56nr.t1.p4"></a>`REQ-IX-9-AV56NR.T1.P4` — interrupted commit repairable; <a id="req-ix-9-av56nr.t1.p5"></a>`REQ-IX-9-AV56NR.T1.P5` — tampered read-back rejected by owner validation; <a id="req-ix-9-av56nr.t1.p6"></a>`REQ-IX-9-AV56NR.T1.P6` — out-of-order merge convergence; <a id="req-ix-9-av56nr.t1.p7"></a>`REQ-IX-9-AV56NR.T1.P7` — a pruned block reads as absent to every consumer.                                                                     |

## Future Work

_Non-normative._ Candidate additional edges as the systems deepen: an explicit watchtower-delegation
contract (runtime → disputes) once the delegation data set is specified, and a harness-control
contract (runtime → all) once test control surfaces stabilize.
