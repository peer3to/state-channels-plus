# Open Security Review

> **Status:** Draft — the **formal completeness review is pending** (§4.1). The document defines
> the required method, records known unanalyzed surfaces, and already holds the code-backed
> findings that targeted analysis produced while specifying other subsystems (§4.2).
> **Scope:** The standing requirement for a dedicated fraud-proof-completeness and attack-coverage
> review, plus open security design items that gate the P2P security model. Sibling documents:
> [trust-model.md](../specification/security/trust-model.md), [data-availability.md](../specification/security/data-availability.md).

Root lifecycle changes retain internal endpoint composition and exact transport response matching. No internal logger, signer, lifecycle or bridge service is registered on the network root. Parent/child registration constrains error and lifecycle control messages. Port possession remains an internal capability; forwarding a bridge port does not add a peer-wire endpoint. Disposal before broker attachment closes that capability and rejects waiting negotiation. This assessment does not approve the standing protocol-security queues below.

The shared frame decoder keeps the size gate before parsing and response-first classification for dual-shaped input. Lobby policy callbacks run after the same malformed-input and reservation checks. Negotiation preserves raw nonce/challenge comparison and malformed-address failure. No authorization, punishment, timeout or signed-attempt release policy changes; implementation-only coercion helpers do not broaden trust. The review follow-up changes the bytes32 type assertion and import order without adding a trust-boundary branch.

## Current Codex Security findings

The [finding reassessment](./codex-security-triage.md) checks the 7 protocol findings of the
supplied scan against current `dispute` source. Two remain confirmed by static evidence: `pruned-inbound`
and `sync-genesis-time`. The all-skipped milestone replacement was already fixed; the zero-target
dispute kill, the unlinked previous-snapshot slash, the expired opening signatures and the sync
inbound data findings are fixed since. The scan's 5 developer-tooling findings are tracked in
the tooling's own documentation. The [open finding entries](./open-findings.md#codex-security-reassessment)
link the affected paths, counterevidence and proposed regression work. This does not complete the
formal security review, establish runtime reproduction, or record engineer risk acceptance.

## Awaited RPC dispatch

Router ingress awaits service.runRPC. Guards retain their existing response suppression and replay behavior. Shared RpcDispatch handles endpoint execution and response construction, with service-local policies and no exception wrapper or extra service-shape requirements. Error response construction remains separate from peer punishment: request endpoint errors return failures; synchronous one-way throws retain disconnect/blacklist behavior, and asynchronous one-way rejection retains disconnect-only behavior. Failed response sends have one attempt. Internal uncaught dispatch failures reach the root error handler from the port callback. Message callbacks remain independent, so a held invocation does not block reply or cancellation traffic.

## RPC category and ingress ownership

Network frame limits, response-first parsing and authenticated same-peer response admission live in the manager’s single NetworkRpcRouter. Peer penalties remain manager operations. Internal roots and services are explicitly composed under their own category; centralized exports do not register them on the peer root. Typed transport constructors reject cross-category routers. Shared forwarding adds no universal closed guard: closed internal input remains ignored and network late-frame admission is preserved. Live MessagePort/data-channel transfers continue to use structured clone and explicit transfer lists, without a new attachment protocol.

## Shared runtime RPC trust boundary

The refactor keeps peer authentication and penalties on NetworkTransport/P2PManager. Internal
transports cannot enter peer recipient selection, profile registration, handshake or blacklist
policy. Structural predicates recognize complete service/transport shapes across module graphs;
they do not authenticate senders. Internal responses must match the exact owning connection.
Network responses retain authenticated same-peer replacement admission before pending settlement.

Shared dispatch rejects constructors, base helpers, accessors and non-function shadows. Each
invocation keeps its own sender, including interleaved awaited and detached work. Domain services
prepare serializable errors; the router does not choose codecs based on trust or method names.
Network JSON still rejects raw BigInt. Ethers structs retain named Codec encodings.

The approved test controls are internal construction dependencies. Ordinary SDK creation installs
no probe; test worker entries use production bootstrap and retain live references locally. These
controls do not add a production default service or a new authentication bypass. The broader
security review below remains pending.

## 1. Purpose

The implemented fraud-proof list
([contracts/V1/types/ProofTypes.sol](../../../contracts/V1/types/ProofTypes.sol),
[../protocol/fraud-proofs.md](../specification/disputes/fraud-proofs.md)) MUST NOT be treated as complete. It
enumerates what the code proves today; nothing yet establishes that every objectively provable
violation is covered or that every attack path is prevented, detected, or recoverable. The threat
table in [trust-model.md](../specification/security/trust-model.md) carries the same caveat.

**<a id="req-sec-1-sns1ga"></a>`REQ-SEC-1-SNS1GA`.** Before this specification is finalized, a dedicated security review of the full
protocol MUST be performed that explicitly asks:

1. Which objectively provable violations are NOT yet covered by a fraud proof?
2. Which attack paths are not prevented, detected, or recoverable under the current design?

This document is the placeholder and the method for that review. Its findings are recorded here
(§4) when the review is performed. Until then, the system is not recommended for production, and
the root [README](../README.md) says so.

## 2. Required scope

**<a id="req-sec-2-xpgsc3"></a>`REQ-SEC-2-XPGSC3`.** The review MUST cover, at minimum, every surface below. For each, it examines the
objective claims the protocol makes, the proofs and validations that police them, and the failure
and recovery behavior.

| Surface                                        | Primary references                                                                                                                                                      |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Block production                               | [../protocol/finality.md](../specification/protocol-model/finality.md), [block-progression/block-processing.md](../specification/block-progression/block-processing.md) |
| Signatures and equivocation                    | [../protocol/fraud-proofs.md](../specification/disputes/fraud-proofs.md)                                                                                                |
| Virtual voting                                 | [../protocol/finality.md](../specification/protocol-model/finality.md)                                                                                                  |
| State proofs and milestone hops                | [../protocol/state-proofs.md](../specification/disputes/state-proofs.md)                                                                                                |
| Membership changes (join, removal, thresholds) | [../protocol/cross-layer-messages.md](../specification/settlement/cross-layer-messages.md), [../protocol/state-proofs.md](../specification/disputes/state-proofs.md)    |
| Inbound and outbound streams                   | [../protocol/cross-layer-messages.md](../specification/settlement/cross-layer-messages.md)                                                                              |
| Snapshot updates                               | [../protocol/lifecycle.md](../specification/settlement/lifecycle.md)                                                                                                    |
| Fraud-proof and dispute-proof submission       | [../protocol/fraud-proofs.md](../specification/disputes/fraud-proofs.md), [disputes/dispute-processing.md](../specification/disputes/dispute-processing.md)             |
| Slash-set handling                             | [../protocol/fraud-proofs.md](../specification/disputes/fraud-proofs.md)                                                                                                |
| Reduction                                      | [../protocol/disputes.md](../specification/disputes/disputes.md)                                                                                                        |
| Timing                                         | [../protocol/time.md](../specification/protocol-model/time.md)                                                                                                          |
| Data availability                              | [data-availability.md](../specification/security/data-availability.md)                                                                                                  |
| RPC trust                                      | [trust-model.md](../specification/security/trust-model.md) §5                                                                                                           |
| Leader election                                | [../protocol/finality.md](../specification/protocol-model/finality.md)                                                                                                  |
| Cross-layer interactions                       | [../protocol/cross-layer-messages.md](../specification/settlement/cross-layer-messages.md), [enforcement/contracts.md](../specification/enforcement/contracts.md)       |

**<a id="req-sec-3-nppjn5"></a>`REQ-SEC-3-NPPJN5`.** The review MUST separate **objective slashable violations** (provable misbehavior)
from **non-Byzantine failures** (disconnection, data loss, crash). The former are candidates for
fraud proofs; the latter need recovery paths, never on-chain punishment. Conflating them either lets
attackers hide as "unavailable" or punishes honest failures. Local availability faults are handled by the
bounded disconnect ladder rather than by exclusion (owner decision, 2026-09-17, superseding the lobby
exception of 2026-09-02): a peer that burns an agreement window, loses its final transport after an
accepted lease, stays silent in a handshake or acknowledgement round, or fails a sync request takes one
counted close against one per-peer bound for the session; the close that reaches the bound suspends the
peer for the session without a verdict; only proven misconduct records a verdict. This is local session
reputation, never a slashable violation, and a network partition during a handoff costs two honest peers
one retry each; see
[`OQ-AUDIT-LOBBY-1-9S3GVD` (Lobby accepted-lease exclusion versus the no-punishment rule)](open-questions.md#oq-audit-lobby-1-9s3gvd).

## 3. Required output per gap

**<a id="req-sec-4-vf81qd"></a>`REQ-SEC-4-VF81QD`.** For every identified gap, the review MUST classify the required response as exactly
one of:

- a **new fraud proof** (the violation is objectively provable and worth proving on-chain);
- a **validation rule** (the input should be rejected before it matters);
- a **dispute input** (the condition belongs in the dispute game's valid-input set);
- a **recovery path** (a non-Byzantine failure needing a way back to normal operation);
- an **explicit trust assumption** (record it in [trust-model.md](../specification/security/trust-model.md));
- an **accepted limitation** (record it plainly, with its exposure, in the relevant document).

Each finding gets a traceability ID, the affected surface, the classification, and — once
addressed — the implementing code and verifying tests.

## 4. Findings

Two distinct things live here. §4.1 is the destination for the formal review required by
[`REQ-SEC-1-SNS1GA`](security-assessment.md#req-sec-1-sns1ga), which has **not** been performed. §4.2 records findings that targeted analysis already
produced while specifying other subsystems — real, code-backed, and not a substitute for §4.1.

### 4.1 Formal completeness review — pending

**Not performed.** The systematic walk of §2's scope (block production, signatures and
equivocation, virtual voting, state proofs and milestone hops, membership changes, inbound and
outbound streams, snapshot updates, proof submission, slash-set handling, reduction, timing, data
availability, RPC trust, leader election, cross-layer interactions) has not happened. Its output
belongs in this subsection, structured per [`REQ-SEC-3-NPPJN5`](security-assessment.md#req-sec-3-nppjn5) and [`REQ-SEC-4-VF81QD`](security-assessment.md#req-sec-4-vf81qd). Until it exists, no
completeness claim may be made anywhere in this tree.

### 4.2 Known findings from targeted analysis

Produced while specifying the SDK pipelines and the RPC subtree, not by a systematic sweep. Each
is tracked in full in its owning document and the [open-questions register](../specification/open-questions.md).

Cross-module RPC-service and transport classification uses the complete public operations consumed
by dispatch instead of constructor identity. This fixes an availability failure in split production
bundles without granting peer trust: frame validation, service-method checks, guards, and payload
validation remain unchanged.

Handshake completion no longer accepts a peer-supplied membership announcement and no RPC endpoint
can promote a transport outside the local-status dispatcher. This removes an authorization-shaped
remote input from connection admission. Every transport starts with an addressless `PeerProfile`,
and its Holepunch ban handle stays on that profile while `ProfileManager` alone applies policy.
Ordinary unauthenticated close cannot ban a peer, while explicit unauthenticated blacklist can. Policy
release checks every live transport, so neither a selected WebRTC transport nor a non-preferred WebRTC
transport in upgrade grace can release the active fallback ban. Final identity attachment independently refuses a late bootstrap connection while
WebRTC is healthy and refuses every transport for an excluded identity, so an in-flight connection
cannot bypass the SDK ban handle. Authenticated-RPC queues also die with their original transport
or manager and cannot execute or punish after disposal. A late frame dispatched after local transport
close is dropped without blacklisting the identity or tearing down its healthy replacement. These changes narrow existing trust boundaries;
they do not resolve the separate open rate-limit, ICE-target, or protocol-version findings.

Runtime isolation now has one worker-error policy (plan 30, 2026-09-02). An error caught outside a
request in the sdk worker or the contract-executor worker, including the event-loop watchdog's throw,
is reported to the application as one detached runtime error and the worker keeps serving; a failure
before the worker's error funnel exists, or an exit the runtime did not request, is fatal for that
worker. A remote peer cannot make a worker die by provoking a stall: the throw is contained and
reported, so the peer's canonical EVM state survives. Whether an application disposes its runtime
on such a report stays the application's decision. The threshold policy for the test farm is
tracked in [`OQ-AUDIT-RUNTIME-1-HH601X` (Watchdog threshold under gate load)](open-questions.md#oq-audit-runtime-1-hh601x).

The RPC verification ledger now separates implemented boundary coverage from missing controls.
Endpoint hard stops, guard ordering and isolation, peer-bound response settlement, and cleanup after
implemented winners have executable evidence. Cancellation, aggregate admission limits, and
protocol-version negotiation remain open and carry no passing evidence.

Response delivery is fail-closed: a handler or guard response gets one send attempt, and a transport
failure disconnects without a retry or unhandled rejection. This resolves
[`DEF-8-HWJ10N`](open-findings.md#def-8-hwj10n).

Application-defined hook names are supplied by the local application root and use the existing runtime event
bridge. Preserving those names does not add a remote dispatch surface or bypass peer validation.

Per [`REQ-SEC-4-VF81QD`](security-assessment.md#req-sec-4-vf81qd) each finding carries **exactly one** current class — what the finding _is_ today.
The separate _proposed remediation_ column says what should change; a remediation may move the
finding to a different class once accepted, which is a decision, not a present state.

| Finding                                                                                                                                                                  | Trust boundary                                                                                                                       | Attack                                                                                                                                                                                                                                                                                                                   | Current protection                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Current class ([`REQ-SEC-4-VF81QD`](security-assessment.md#req-sec-4-vf81qd))                                               | Proposed remediation                                                                                                                                            | Required test                                                          | Status                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ----------------------------------------------------- |
| Handshake has no channel/identity binding ([`OQ-35-E5RRDF`](../implementation/open-questions.md#oq-35-e5rrdf))                                                           | Peer authentication                                                                                                                  | On-path relay of a victim's handshake signature → impersonation                                                                                                                                                                                                                                                          | None; only the `agreementTime` skew window limits it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | explicit trust assumption (A9, [trust-model.md](../specification/security/trust-model.md#4-consolidated-trust-assumptions)) | Validation rule: sign a session- and identity-bound payload; removes A9                                                                                         | relay/reflection MITM e2e                                              | Open, production gate                                 |
| No signature domain separation ([`OQ-29-EFY4NF`](../specification/open-questions.md#oq-29-efy4nf))                                                                       | Signed protocol artifacts: blocks, transactions, joins, opens, disputes (the handshake already carries an object/version domain tag) | Replay a signature across manager deployments / chains (a chosen `channelId` is free there, and a derived one binds only the participants and the salt); only a participant can submit an open, so its replay needs one of the signers; it records a genesis hash that deployment may not derive, stranding its deposits | None: opens, like every other signature, carry no deployment domain                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | validation rule                                                                                                             | EIP-712 or domain-tagged struct binding version, chain, deployment, object type                                                                                 | cross-deployment replay                                                | Open, production gate                                 |
| Cross-channel dispute-ack pollution ([`OQ-36-WEN9T1`](../implementation/open-questions.md#oq-36-wen9t1))                                                                 | `IsForkDisputedService`                                                                                                              | Throwaway disputed channel makes victims record foreign forks; free chain-read oracle                                                                                                                                                                                                                                    | None; `channelId` unchecked                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | validation rule                                                                                                             | Bind `channelId` to the local channel; key ack records by channel                                                                                               | foreign-channel ack rejection                                          | Open                                                  |
| Chain reorganization ([`FIND-EVENTS-1-3JF8FM`](open-findings.md#find-events-1-3jf8fm), reorg half of [`OQ-30-2G0Q5M`](../implementation/open-questions.md#oq-30-2g0q5m)) | SDK chain observation                                                                                                                | A reorganization reverts a log, receipt or read the node already acted on                                                                                                                                                                                                                                                | None; chain data is treated as final at first inclusion                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | explicit trust assumption (A1, [trust-model.md](../specification/security/trust-model.md#4-consolidated-trust-assumptions)) | Lift the assumption: finalized-only data, or a block-hash marker plus rollback                                                                                  | reorg replay at each decision site                                     | Pending on the chain-finality assumption (2026-10-21) |
| Out-of-order event application (ordering half of [`OQ-30-2G0Q5M`](../implementation/open-questions.md#oq-30-2g0q5m))                                                     | SDK chain observation                                                                                                                | Out-of-order log application at join/dispute/withdrawal                                                                                                                                                                                                                                                                  | Logs dispatch concurrently with no cross-log ordering                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | recovery path                                                                                                               | One ordered application per channel                                                                                                                             | out-of-order log delivery at join, dispute and withdrawal              | Open                                                  |
| Prototype-inherited RPC names reachable ([`DEF-7-PK564B`](open-findings.md#def-7-pk564b))                                                                                | RPC dispatch                                                                                                                         | Call `toString`/`constructor` etc. remotely                                                                                                                                                                                                                                                                              | Descriptor-based endpoint resolution stops before the RPC/language bases, never evaluates accessors, and captures the accepted function once                                                                                                                                                                                                                                                                                                                                                                                                                         | validation rule                                                                                                             | Implemented in [`ANetworkRpcService`](../implementation/source/src/rpc/network/ANetworkRpcService.ts.md)                                                        | component boundary matrix + authenticated-peer rejection/isolation E2E | Resolved 2026-08-17                                   |
| Honest peers blacklisted for availability / local faults ([`DEF-5-E8TP9N`](open-findings.md#def-5-e8tp9n), [`DEF-9-724SXP`](open-findings.md#def-9-724sxp))              | Peer classification                                                                                                                  | Griefer weaponizes unavailability, or our own chain-provider failure, into mutual blacklisting                                                                                                                                                                                                                           | Block intake: local intake failures are tolerated with no verdict (loose-policy decision, [`REQ-GOSSIP-2-9PMMNH`](../specification/peer-communication/block-gossip.md#req-gossip-2-9pmmnh)); invalid inputs keep explicit exclusion; a failed intake-gate sync, a dispute acknowledgment refused on the responder's own chain view, and a sync responder's own lag take a counted close, not a verdict ([`FIND-BQM-3-182X91`](open-findings.md#find-bqm-3-182x91), [`FIND-DACK-1-7C03S9`](open-findings.md#find-dack-1-7c03s9)); the other findings' paths unchanged | validation rule                                                                                                             | Separate unavailable/local-fault from Byzantine before penalizing                                                                                               | unavailability-not-blacklisted                                         | Open                                                  |
| Attacker-controlled ICE targets ([`DEF-11-JN8N6H`](open-findings.md#def-11-jn8n6h))                                                                                      | WebRTC setup                                                                                                                         | Induce STUN/connectivity traffic toward arbitrary hosts (reflection)                                                                                                                                                                                                                                                     | None; candidates unfiltered                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | validation rule                                                                                                             | Filter candidate targets, or reclassify as accepted limitation under the [`OQ-6-4JPNE5`](../specification/open-questions.md#oq-6-4jpne5) limiter with rationale | ICE target filtering                                                   | Open                                                  |
| Unguarded harness-control root is network-reachable and ships in the package ([`OQ-37-0Y7YWS`](../implementation/open-questions.md#oq-37-0y7yws))                        | RPC dispatch / peer boundary                                                                                                         | Any connected peer calls `scenario.exec` (arbitrary code via `new Function` in the host realm), `handshake.signMessage` (signing oracle), or `signer` (key import) on a peer built with the test harness — 207 endpoints, zero guards                                                                                    | None: no harness service sets `guards`, dispatch is structural over any transport, and `dist/test/...` + `exports["./test-harness"]` publish the root. Blast radius limited only by production `p2pSetup` registering the bare `MainRpcService`                                                                                                                                                                                                                                                                                                                      | validation rule                                                                                                             | Restrict harness services to the trusted loopback transport **and** exclude them from the published artifact                                                    | network-peer cannot reach a harness service                            | Open, production gate                                 |

New findings from either source append to the appropriate subsection.

## 5. Known open design items

Items already known to be missing, ahead of the full review.

### 5.1 P2P gossip rate limiting

**Open question:** the P2P layer has no gossip rate-limiting policy. It is not yet designed, and
it is required for availability, resource control, and griefing resistance.

**Current:** [NetworkRpcRouter](../../../src/rpc/router/NetworkRpcRouter.ts#L18) broadcasts RPCs to all connected
peers (full mesh), disconnects a peer that sends an oversized RPC frame, and supports
disconnect-and-blacklist of misbehaving peers. There is no rate limiting, throttling, queueing
policy, or backpressure — **gap**.

**<a id="req-sec-5-1jpj3c"></a>`REQ-SEC-5-1JPJ3C`.** Before the P2P security model can be declared complete, a rate-limiting design MUST
define:

- the **unit of limiting** (messages, bytes, RPC type, validation cost);
- the **identity scope** (per peer connection, per EVM identity, per channel);
- **burst behavior** (allowances for legitimate bursts such as catch-up sync);
- **queue and backpressure rules** (what is buffered, what is dropped, in what order);
- **prioritization of protocol-critical messages** — block confirmations, signatures, and
  dispute-relevant messages must not starve behind bulk traffic;
- **consequences for exceeding limits** (drop, delay, disconnect, blacklist) and their
  interaction with honest peers under packet loss;
- **interaction with retries, offline peers, and transport differences**
  ([src/transport](../../../src/transport), [src/Holepunch.ts](../../../src/Holepunch.ts)).

The analysis MUST cover flood attacks that stay protocol-valid — floods of well-formed blocks,
signatures, sync requests, or other gossip — since validity checks alone do not bound resource
use. The policy MUST protect CPU, memory, bandwidth, storage, and user experience without
preventing honest recovery, block confirmation, or dispute escalation. Exact thresholds and the
enforcement mechanism are unresolved engineering work; they are required before the P2P security
model is complete, but no specific values are normative yet.

### 5.2 RPC compatibility negotiation

**Current:** the RPC envelope and handshake carry no negotiated protocol version. Incompatible peers
discover drift through unknown services, unknown methods, or payload decode failures. All
[`REQ-RPC-8-44XECF` (Compatibility before protected calls)](../specification/peer-communication/rpc.md#req-rpc-8-44xecf) compatibility
permutations remain unassigned. The design decision belongs to
[`OQ-34-FY08V2` (RPC boundary decisions)](../specification/open-questions.md#oq-34-fy08v2).

## 6. Verification

- The review itself is the verification instrument for [`REQ-SEC-1-SNS1GA`](security-assessment.md#req-sec-1-sns1ga)–4; its evidence is §4.1 plus the
  per-finding tests it mandates.
- For [`REQ-SEC-5-1JPJ3C`](security-assessment.md#req-sec-5-1jpj3c), verification is adversarial: flood tests (protocol-valid message floods across
  each message class) demonstrating bounded resource use and preserved liveness for confirmation
  and dispute escalation. None exist — `none — gap`.
- Until §4.1 is populated, every "defended against" claim elsewhere in this tree is qualified as
  "implemented defense, completeness unestablished." The §4.2 findings are already-known
  exceptions to those claims, not a measure of coverage.
- Every §4.2 finding's "required test" cell is currently unwritten — `none — gap` across the
  table; each becomes evidence when its test lands.

## Future Work

_Non-normative._

- Repeat the review at every protocol-changing release; a completed review dates quickly.
- Fuzzing and formal analysis of dispute reduction and the fraud-proof facets as review inputs.
- A machine-checkable inventory: enumerate protocol claims (signed artifacts, timing rules,
  stream commitments) and map each to its policing proof or validation, so coverage gaps surface
  mechanically instead of by inspection.
- Reputation-independent peer scoring for rate-limit tuning (must stay outside enforcement per
  [trust-model.md](../specification/security/trust-model.md) [`REQ-TRUST-1-K5PS99` (Version one uses only objective, deterministic, mathematically verifiable…)](../specification/security/trust-model.md#req-trust-1-k5ps99)).

## Traceability

| ID                                                            | State          | Statement                                                                                                       | Implementation                                                                                          | Verification evidence                                                                                                                         |
| ------------------------------------------------------------- | -------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| [`REQ-SEC-1-SNS1GA`](security-assessment.md#req-sec-1-sns1ga) | Design pending | Dedicated fraud-proof-completeness and attack-coverage review required before the specification is finalized.   | `none — gap` (formal review pending, §4.1)                                                              | `none — gap` (§4.1 empty; §4.2 holds targeted findings, which do not discharge [`REQ-SEC-1-SNS1GA`](security-assessment.md#req-sec-1-sns1ga)) |
| [`REQ-SEC-2-XPGSC3`](security-assessment.md#req-sec-2-xpgsc3) | Design pending | Review covers the full surface checklist in §2.                                                                 | `none — gap`                                                                                            | `none — gap`                                                                                                                                  |
| [`REQ-SEC-3-NPPJN5`](security-assessment.md#req-sec-3-nppjn5) | Design pending | Review separates objective slashable violations from non-Byzantine failures.                                    | `none — gap`                                                                                            | `none — gap`                                                                                                                                  |
| [`REQ-SEC-4-VF81QD`](security-assessment.md#req-sec-4-vf81qd) | Design pending | Every gap classified as proof / validation / dispute input / recovery / trust assumption / accepted limitation. | `none — gap`                                                                                            | `none — gap`                                                                                                                                  |
| [`REQ-SEC-5-1JPJ3C`](security-assessment.md#req-sec-5-1jpj3c) | Design pending | Gossip rate-limiting policy designed and enforced before the P2P security model is complete.                    | `none — gap` ([src/P2PManager.ts](../../../src/P2PManager.ts) has frame-size and blacklist guards only) | `none — gap` (flood tests required)                                                                                                           |

## Targeted-join security disposition — 2026-08-31

Knowledge of the 256-bit fixed target is topic secrecy, not authorization. Authenticated eligible peers are
allowed by default; a host-loaded custom RPC module may install a local `shouldMatchPeer` filter without
serializing policy. Remote balances must decode and compare greater than the state machine's neutral zero
before signing. A foreign transport cannot settle another peer's pending RPC. While the original request
transport remains live, a response with an authenticated address is routed through that peer's current
transport; retiring the original request transport rejects the pending request. Initial sync starts from the
first connected authoritative participant. Its Boolean result lets `P2PManager` abort an uncommitted observer
on failure.

The accepted residual is the unverified normal-Hyperswarm deduplication assumption. No new peer-supplied
clock, target, matching policy, or post-match cancellation authority is introduced.

LocalDiscovery retains replacement endpoints within the owning topic even during a previous dial; retries consult the latest advertisement. This does not make registry metadata identity proof or bypass blacklist, topic leave, cleanup, or handshake admission. LocalDiscovery replacement uses authenticated identity only after the normal handshake; untrusted registry
metadata cannot promote a connection. One canonical active dial and capped backoff prevent a tight retry loop,
and the existing blacklist prevents a rejected peer from being recreated. Pre-submission pending status closes
the disposal window around potentially funded join work. Force-join escalation requires authoritative on-chain
membership and a usable dispute window, so local-only pending state cannot trigger a premature dispute.

Authenticated protocol faults now exclude the peer address instead of allowing discovery to
reconnect it immediately. Address-based attribution also covers a retired transport after upgrade.
No identity penalty is applied for network loss, silence before identity proof, response-send
failure, cleanup, or an unclassified local handler exception.

## Dispute admission, conditional contributions, and mirror time

The signing-order defect is closed by the shared state boundary described in
[DisputeManager](../implementation/source/src/disputeManager/DisputeManager.ts.md) and
[BlockCommitService](../implementation/source/src/stateManager/block/BlockCommitService.ts.md).
Held authoring, admitted commit, and pending signer calls finish before dispute capture; removing the
boundary makes all three safety tests fail. The honest-leaver workflow includes an admitted incoming
signature. An attempt that signed nothing releases the freeze; after a signature it stays, also when the upload is refused.

The signed existing-window flag is checked before submission mutates admission state. Accepted state
contributions keep their reason after opener kills, while signature, state, auditing-data and slash
eligibility checks remain active. [EventSyncService](../implementation/source/src/stateManager/eventSync/EventSyncService.ts.md)
recovers authoritative slashes with their original timestamps and deduplicates them. Empty or unchanged
observations stop; unexpected read errors reach the existing top-level error handling (direct callers reject; background attempts use the detached-error route); a changed fork or disposal prevents obsolete re-entry.
The clock repair is covered by real synchronization across an unposted reduction, not only timestamp
reader bytecode. These maintained assessments remain pending engineer review; no approval is recorded here.

### Early timeout submission recovery

[`REQ-DISPUTE-PIPE-10-BT8YAR` (Resubmit an early or outdated timeout)](../specification/disputes/dispute-processing.md#req-dispute-pipe-10-bt8yar) preserves chain admission while retrying a refused timeout submission — an early-timestamp refusal or either previous-producer posting-state mismatch. A member freezes and signs a timeout only when the chain's latest block is past the deadline and no post can refute it any more, and a refused timeout stays its reason: it is rebuilt from the posting slots as the chain holds them, forced when the writer's slot is filled, instead of being dropped. Retries stop after fork replacement or disposal and keep an older-window refusal ineligible. Repeated attempts may incur transaction cost while chain time lags; this does not relax the deadline or unrelated error policy. The calldata-posted refusal on the same path no longer strands the timeout ([`FIND-TIMEOUT-1-3KH429`](open-findings.md#find-timeout-1-3kh429), resolved): the frozen node forces it ([`REQ-DISPUTE-PIPE-11-HRGJ43` (Force a timeout refused for posted calldata)](../specification/disputes/dispute-processing.md#req-dispute-pipe-11-hrgj43)). A node that is not frozen forces a timeout only where its pipeline rejected the posted block, at the target's own turn ([`REQ-DISPUTE-PIPE-12-F85KF2` (Force a timeout only over a rejected posted block)](../specification/disputes/dispute-processing.md#req-dispute-pipe-12-f85kf2)). That narrows forcing compared with the previous behavior, which forced over any unaccepted commitment including valid calldata still in validation. The sibling previous-producer refusal is now handled instead — either direction rebuilds the timeout from the slots on chain ([`FIND-TIMEOUT-3-H1RTAH`](open-findings.md#find-timeout-3-h1rtah), resolved) — and the residual risk from that group is closed: since 2026-10-12 the on-chain forced-timeout proof verifies the posted block's author signature, and its linkage to the dispute's latest state is required, so a crafted writer can no longer kill a justified forced timeout and slash the honest forcer ([`FIND-TIMEOUT-2-J7S0TS`](open-findings.md#find-timeout-2-j7s0ts), resolved; see the timeout refutation section below). A non-canonical encoding of the posted block remains tracked in [`FIND-DECODE-1-FD1V6V`](open-findings.md#find-decode-1-fd1v6v). A separate store issue is resolved: the timeout store keeps the newest candidate, so a candidate for a height the node already passed no longer blocks the next timeout on its fork, and the chain still applies the lowest timed-out height across committed disputes ([`FIND-TOSTORE-1-3BQ7EE`](open-findings.md#find-tostore-1-3bq7ee)).

[`REQ-DISPUTE-PIPE-13-R2QJZN` (Time out only the next height)](../specification/disputes/dispute-processing.md#req-dispute-pipe-13-r2qjzn) closes a self-slashing path: a node whose synchronization installed a later state still held the skipped height's predecessor, so a check armed earlier could submit a timeout below the latest proved state, which the chain kills as not linked and slashes the honest disputer. [ParticipantTimeoutService](../implementation/source/src/stateManager/chainFallback/ParticipantTimeoutService.ts.md) now stands down unless the height is the next unfilled height, read under the state mutex at check entry and again atomically with storing the claim. Residual risk: a node whose local state lags the chain's latest proved state still holds an older next height; this guard does not cover that case.

### Slash eligibility per fork

[`REQ-DIS-11-WQK8P2` (A dispute MUST list on-chain slashes only of participants of its latest state…)](../specification/disputes/disputes.md#req-dis-11-wqk8p2) closes a liveness hole: an ancestor fork's slash, still in the channel-wide on-chain slash set, was folded into every later reduction and suppressed each later timeout, so a stalled participant could never be timed out after any slash. A dispute that lists such a slash is now killed through `InvalidDisputeReason` and its disputer slashed, and a reduction neither applies it nor lets it suppress a timeout ([`INV-DIS-7-9GGZSD` (In a fork whose reduction applies an on-chain slash of a participant of the…)](../specification/disputes/disputes.md#inv-dis-7-9ggzsd)). Eligibility comes from the reduced latest state, not the channel's current snapshot, so late reducers still agree with the reduction on chain. The rule depends on the integrator's state machine: `_slashParticipant` must refuse an absent participant and must return true for every current participant, as `AStateMachine` documents. Two residual risks follow, one per direction: a machine that reports success for an absent target suppresses the timeout again, and a machine whose `_slashParticipant` returns false for a present participant also removes the timeout target, which inverts [`INV-DIS-7-9GGZSD` (In a fork whose reduction applies an on-chain slash of a participant of the…)](../specification/disputes/disputes.md#inv-dis-7-9ggzsd) for that machine. This assessment remains pending engineer review.

### Lost evidence race after a kill

A required view that misses the evidence period is fatal, for an upload that the chain refuses and for an audit that ends after the period, before any upload: reduction would run without a state that only this node supplies ([`REQ-DISPUTE-PIPE-17-F8JXF8` (Independent submission results and retries)](../specification/disputes/dispute-processing.md#req-dispute-pipe-17-f8jxf8)). [DisputeManager](../implementation/source/src/disputeManager/DisputeManager.ts.md) owns that decision for every caller. It compares the reduction of the window's surviving disputes with and without the node's own dispute. The attempt ends quietly when both decide the same, when a kill was sent with the upload, when the dispute forces a join, or when the node no longer participates or has left the fork. A missing self-removal alone does not count; the leave then waits for the window's reduction ([`FIND-LEAVE-4-WDH0XC`](open-findings.md#find-leave-4-wdh0xc), resolved). The proofs, a kill and the upload go out as independent calls of one transaction, `multicallIndependent` ([StateChannelManagerProxy](../implementation/source/contracts/V1/StateChannelDiamondProxy/StateChannelManagerProxy.sol.md)): a refused call undoes only itself, so the kill lands even when the upload is refused ([`REQ-DISPUTE-PIPE-17-F8JXF8` (Independent submission results and retries)](../specification/disputes/dispute-processing.md#req-dispute-pipe-17-f8jxf8)). The receipt's `MulticallCallFailed` events name each refused call and its reason, and [DisputeBundleSender](../implementation/source/src/disputeManager/DisputeBundleSender.ts.md) reads only the manager's own. A call that lacks gas is no answer of the chain: it reverts the whole transaction. After the kill period a kill has no effect. Residual risks: a node that is too slow for the evidence period stops, and an upload refused behind a kill leaves the node's own evidence out of the window without a check. Two ends are undecided and end quietly now: the node's own reduction installs the successor during the check, or the comparison evidence is unavailable ([`OQ-SPEC-EVIDENCE-RACE-1-TKNWBJ` (Interpreting a lost evidence race)](../specification/open-questions.md#oq-spec-evidence-race-1-tknwbj)). These assessments remain pending engineer review.

## Accepted PR 472 fixes after the SDK refactor

A failed self-removal dispute start from the terminal-leave watchdog is fatal for the runtime, and a watchdog dispute
that loses the evidence race waits for the window's reduction (engineer decision 2026-10-10). Both outcomes have
explicit runtime-port declarations. The configured
production bound remains 15 seconds: it may pre-empt an otherwise healthy turn and incur a dispute.
This is the recorded owner policy under [terminal channel leave](../specification/peer-communication/targeted-channel-join.md#req-tjoin-7-nngtay).

Current dispute upload eligibility now uses the snapshot participant set plus the unconsumed inbound
JOIN interval, with the snapshot boundary excluded, the latest head included, and on-chain slashes
removed. Snapshot participants retain eligibility regardless of JOIN age. Historical proof thresholds
retain their historical pending walk, and the milestone-finality read is judged against the dispute's historic threshold:
the chain's snapshot participants plus the joiners up to the dispute's inbound anchor, a set no adoption can change
while its disputes can be killed (successor-fork updates only onto the latest undisputed fork, same-fork advances
refused on a disputed fork, joins and top-ups refused on a disputed fork, and uploads admitted only when anchored
exactly at the chain's inbound head), minus only the slashes the dispute lists
([`FIND-DISPUTE-2-1NNNDD`](open-findings.md#find-dispute-2-1nnndd), resolved). A leave whose exit post meets the disputed-fork refusal after the
evidence period ends waits for that window's settlement instead of rejecting ([`FIND-LEAVE-3-XZBAJQ`](open-findings.md#find-leave-3-xzbajq), resolved). See the [shared Solidity report](../implementation/source/contracts/V1/StateChannelDiamondProxy/StateChannelCommon.sol.md)
and [upload rule](../specification/disputes/disputes.md#req-dis-2-pkvz7e).

The accepted-lease liability policy is retained. [Profile-loss recovery](../specification/peer-communication/lobby-matching.md#req-lobby-8-31be0f)
already requires a healthy replacement or fallback transport to preserve the profile and attempt.
Retiring an old transport while its replacement remains attached does not emit profile loss. The
assessment's reported four-peer blacklist failure still lacks causal evidence identifying its call
site; static inspection and non-reproduction do not establish its cause. No speculative transport or
liability change is made. The implementation record keeps this limitation separate from the confirmed
profile lifecycle behavior.

Verification mappings name individual browser declarations and the new component failure and race
cases. Maintained documents remain pending engineer review; this update grants no approval and does
not resolve the assessment's five review-body findings that were explicitly left for discussion.

## Review 472 follow-up decisions

Explicit runtime disposal is local shutdown and does not await a pending dispute upload. Graceful leave is the supported route when the caller needs completed removal; the terminal-leave requirement records this distinction.

Dispute upload, reduction admission, and fraud-proof target eligibility share the bounded current snapshot/inbound set. Once a participant leaves that chain set, an old join does not keep it slashable. If the chain snapshot still lists a locally departed participant, a valid fraud proof still writes the chain slash record. Later slash/removal application to a state without that participant is an idempotent no-op under [`REQ-SM-10-JD8TSF` (Slashing or removal of a participant absent from the state being transformed…)](../specification/protocol-model/state-machines.md#req-sm-10-jd8tsf). The stale-snapshot workflow checks repeated application and unchanged withdrawal totals.

Queue-expiry probes may accept a successor only through verified reduction lineage containing the requested fork, as specified by [`REQ-SYNC-1-T2589H` (Request target)](../specification/peer-communication/synchronization.md#req-sync-1-t2589h). Ordinary pinned sync follows the same verified-successor rule; the pinned height applies only on the pinned fork. Blacklist and profile lifecycle logs now identify the path through existing call stacks; they do not change the accepted-lease policy. Non-reproduction of the earlier four-peer failure still does not establish its cause.

Synchronization replay always uses the spectating context. Uncommitted observers abort on provable participant fraud without requesting a dispute. Pending and participating peers retain their on-chain stake and delegate these faults to live fraud-proof and dispute handling. Pending participants also use live handling for arrivals, while the commit guard still excludes them from counter-signing. The exact declarations are mapped in the [validation report](../verification/tests/test/unit/ValidationService.test.ts.md).

Absent-target handling is specified separately by [`REQ-SM-10-JD8TSF` (Slashing or removal of a participant absent from the state being transformed…)](../specification/protocol-model/state-machines.md#req-sm-10-jd8tsf). Successful slash and removal now both record their returned exit under [`REQ-SM-8-8CHSQ8` (A successful slash or removal MUST return and record exactly one corresponding…)](../specification/protocol-model/state-machines.md#req-sm-8-8chsq8); [`OQ-18-2NK97T` (Exit-recording asymmetry between slash and remove)](../specification/open-questions.md#oq-18-2nk97t) is implemented. Wrapper tests cover absent, present and repeated targets separately; the dispute consumer checks one exit and a matching withdrawal delta.

Sync timeout and transport-failure liability is retained by the owner: honest peers are assumed to observe the same reality within agreementTime. No universal provider or execution bound is proved by this implementation. Local successor installation is not required to serve its already computed proof; requested same-fork heights are minimums.

Sync verification reads chain reduction finality before refreshing its local dispute windows. This preserves a conservative reduction decision when a transaction lands between the reads and prevents another sync’s local-only reduction from standing in for chain execution. Proof validation and peer liability are unchanged. One static multicall reads finality for all supplied windows. Successful local reduction verifies the expected fork in Solidity; the already-final branch uses this request’s fetched chain window. A competing sync can overwrite the shared local mirror without invalidating either proof. Payload length remains uncapped, so the batched call and local verification work still scale with supplied windows.

The retained sync design keeps each request's reduction verification complete independently
of concurrent local proof work. Local verification is not evidence of chain execution, so it
cannot alone skip a request's own reduction check. Reusing verified work remains a non-blocking
[implementation performance question](../implementation/open-questions.md#oq-impl-sync-1-hjc60d);
proof validation and blacklist liability are unchanged.

Authored departure now rejects if its dispute fallback fails after either a failed fully signed snapshot post or an unsigned exit. The failure notification checks both the operation phase and fork, so a stale task cannot reject a new operation. Observer-hook tests separate provable-fault aborts from disputed-fork discard. Disputed-fork hooks never restore the entry; committed peers retain acknowledged-supplier liability, while unacknowledged suppliers and observers are not penalized for this branch.

Internal lifecycle cleanup accepts requests from registered parent connections only. Readiness resolves only the invoking child connection. These services remain off the network root. Forced connection loss rejects pending readiness, and rejected upward cleanup does not invoke response-triggered closure.

## Root creation boundary

Root entries are selected by trusted local callers through explicit URLs; no remote module-discovery protocol or automatic service registration was added. Startup payloads cross structured clone in both modes, while local constructors, loggers and execution context stay in the receiving realm. Connections remain internal and parent-owned. Lifecycle admission and network service exposure are unchanged. A worker failure rejects its own readiness and pending calls without closing its SDK owner or siblings.

## Initialized root creation follow-up

Common internal error endpoints accept reports from registered child connections only. They remain absent from the network root. Request failures return through their response path; autonomous reports travel upward. Startup failure rejects the owning readiness promise and closes only that child. Cloneable startup data and explicit browser entry URLs retain the existing capability boundary.

Engineer approvals and review fingerprints remain engineer-owned. This update does not clear unrelated audit queues.

## Explicit root creation API

The free createRoot function now constructs local top-level roots or connected children with an explicit parent. Top-level application handlers stay local; child startup keeps the existing clone boundary. SDK root observation retains connection-before-observer and observer-before-child-start order. RootCreation adds two real SDK placement cases and retains child creation/failure recovery cases. Existing approval and impact queues remain unchanged by this API decision.

## Generic worker creation

Root classes now pass directly to createRoot. One platform worker creator takes an explicit URL, with no per-root factory or entry wrapper. Built-in roots use internal static worker entry URLs. Generic custom-root creation accepts an explicit URL; startup payloads do not carry child entry URLs. The shared worker globals use one path for all launched roots. Relevant startup, error, cleanup and browser evidence is being refreshed; engineer fingerprint approval remains pending.

## Client-root ownership and initialization

The application instance now references its initialized client root directly. The client root owns host communication and bridge resources. Application setup owns deployments and adapters; P2pInstance owns application listeners and logger cleanup. Common creation awaits initialization for every root. Top-level creation is inline and returns the root; worker creation returns the registered typed handle, and without an explicit parent it adds one hidden parent for that worker alone (see the parentless-worker section below). No raw bootstrap port is exposed by that handle.

The new creation cases exercise delayed standalone initialization, parentless worker creation and cleanup, held host readiness in both placements, independent deployments and cleanup after either deployment or client observation fails. Existing client error, timeout, disposal and browser bridge boundaries remain part of verification. A missing logger connection registration found by the report-a-bug E2E was restored; the focused collection and root-creation cases pass together. The focused teardown cases pass; the final full run is recorded in the implementation handoff. Existing generated queues remain unchanged. This update grants no engineer approval.

The engineer approved host shutdown preparation before the child cascade. Run-310 confirmed the earlier race in discovery fallback cleanup: the test body passed, then reduction calls rejected because the executor was closed. The host now invokes the existing StateManager stop-and-drain owner before common child disposal. Final local cleanup still runs after failure and repeated calls reuse completion. A separate startup cleanup change unregisters a host whose observation callback throws before parent attachment. Focused ordering, preparation-failure and teardown cases pass, including an executor read while preparation is held. Parented inline client creation uses host connection options and sends its disposal acknowledgement before closing the parent connection. Missing connection options reject before allocation. Both browser gates pass on this source state. Final full-run evidence and the unchanged generated queues are recorded in the implementation handoff.

## Application setup ownership correction

The user superseded review 4's application-heavy client root. Application setup now owns config, logger creation, adapters, two deployments and final assembly. The client root owns host communication and common lifecycle only; P2pInstance owns application cleanup. Root readiness means usable communication, while application setup still waits for deployment completion. Existing startup errors, parented and parentless workers, host preparation before child disposal and bridge behavior remain in scope. The focused and final evidence is recorded in the application-setup implementation follow-up. Engineer approval and existing queues remain unchanged.

## Logger gossip follow-up

The engineer replaced acknowledged global flushes with best-effort generation gossip. [LoggerService](../implementation/source/src/rpc/internal/services/logger/LoggerService.ts.md) owns its attached store map and one scalar index; [Logger](../implementation/source/src/utils/logging/Logger.ts.md) owns local uploading and one optional service reference in sharedResources. Common roots create logging before startup. Equal/older generations are suppressed even after the window; invalid indexes are rejected. Remote delivery is not claimed by a local promise. Late entries can wait for another generation under the accepted timing assumption. Existing HTTP retries and secret-field encoding remain with the uploader.

Since 2026-10-20 one bounded, acknowledged flush exists again, on the abort path only: an aborting runtime asks every reachable thread to upload now and then disposes as in any other abort; the disposal stops the producers and then waits for all of the uploads, until one deadline shared by every thread in the flush (the abort time plus the configured bound), before it ends any thread ([`REQ-LOG-11-F5TJQC` (An aborting runtime uploads its logs before it disposes)](../specification/runtime/log-collection.md#req-log-11-f5tjqc)). The engineer chose this because disposal ends the worker threads and lost every worker log of a real dispute. At the deadline each thread only stops waiting. A worker thread that ends cancels every upload of its realm still running, whoever started it, before its loop drains, so an open request or its retry cannot keep the worker alive past its end. Logger disposal cancels nothing, so the main thread and inline realms keep their uploads running after disposal. Ordinary gossip still never waits for acknowledgments. A receiver that never answers can delay only disposal, by at most that bound, because the producers stop while it waits; a busy thread that cannot answer also holds it only until the deadline. The flush skips a neighbour whose connection closes, reports a neighbour's flush failure that is not a closure through the error channel of the realm that sees it, at once (a thread's own upload failure stays a network outcome its uploader reports), while the flush itself never fails and keeps waiting for the other uploads, and ends cycles by a per-flush ID.

The obsolete folded-summary finding no longer describes the current contract. Source and test changes require engineer re-verification; no approval register was changed.

## Per-source queued contributions and promotion window

[`REQ-QSTORE-2-VYWJAQ` (Independent source allowances)](../specification/storage/queue.md#req-qstore-2-vywjaq) bounds one queued network entry by N sources and N supplied values per
source. Invalid values and alternate valid signatures consume only their supplier's allowance;
validation uses the carried source map to attribute those values. Dequeue ends queue retention; new copies may start independent entries. The signature count bound is not a fixed-byte memory bound. Source slots are not recycled while an entry remains queued. This
resolves shared-slot monopolization ([`FIND-QSTORE-3-1HF4V6`](open-findings.md#find-qstore-3-1hf4v6)) while leaving aggregate hashes, channels,
connections, network rate and repeated later lifetimes outside the bound.

Unknown sources use the existing awaited sync request. Intake then returns without retaining or
re-admitting the triggering copy. The removed candidate registry and agreement-window start limits
provide no resource bound in this design. Ordinary sync keeps its busy and peer-failure behavior.
Positive eligibility hits can remain stale before a slash event arrives; observed slashes override
both caches and late refresh results.

Math insertion is a bounded balance-preserving producer, not universal roster enforcement. Generic
consumer genesis, snapshot adoption and historical unions retain [`FIND-SETTLE-1-G2CPV6`](open-findings.md#find-settle-1-g2cpv6). A locally promoted
peer may sign, gossip and help finalize before chain membership grants dispute standing. Local finality,
snapshot submission and confirmed adoption are distinct. Prompt post-finality publication remains future
implementation work ([`OQ-IMPL-PROMOTION-PUBLICATION-1-T74062` (Future publication after off-chain promotion)](../implementation/open-questions.md#oq-impl-promotion-publication-1-t74062)). Current spectators and pending joiners do not
relay unsolicited blocks; future spectator accountability remains [`OQ-SPEC-SPECTATOR-RELAY-1-V6F216` (Future spectator relaying)](../specification/open-questions.md#oq-spec-spectator-relay-1-v6f216).

Verification uses real malformed/alternate signatures, transport identities, held responses and actual
membership transactions. Browser gates remain a separately required environment check; an unavailable
browser dependency cannot be credited as passing execution. Engineer approval registers are unchanged.

### Optimistic membership mirror correction

The engineer removed membership generations, pending-read invalidation and automatic read retries. Cached positives remain optimistic; concurrent misses share one in-flight chain refresh and decide from the resulting mirror. The promise clears on success or failure, permitting a later read. After ordinary ingress sync, a sender that is still ineligible is blacklisted. A busy sync can return before another request makes the sender eligible; the engineer accepted this limitation pending the sync-owner follow-up. Observed slashes still override cached membership, and channel selection clears the three plain sets. There is no metadata wrapper or channel/fork check in membership lookups. A read already in flight can complete after a newer push; no latest-generation guarantee is claimed. Queue processing and ordinary sync remain unchanged. [MembershipService](../implementation/source/src/stateManager/membership/MembershipService.ts.md) and its [exact tests](../verification/tests/test/unit/MembershipService.test.ts.md) describe the current behavior. Earlier invalidation permutations remain withdrawn; the current shared-refresh case asserts one read for concurrent misses.

Eligibility now has three enum values. A failed refresh leaves the sets unchanged; an absent sender follows ordinary sync. The earlier unavailable-result path and its separate no-sync guarantee are withdrawn by the engineer. The ordinary sync service retains its existing peer-failure behavior.

Membership events now push into the fast sets without membership reads. A miss pulls pinned snapshot/inbound/slash data and reuses event handlers to update LocalDiamond and the fast mirror. Positive-hit staleness before unseen events remains the accepted optimistic-cache policy. Focused tests verify delivered and missed JOINs, snapshot preservation of pending JOINs, slash publication, post-sync supplier exclusion, cache cleanup and failed chain-inspection rollback. Equivalent source-address casing uses one queue allowance. The full distributed gate passes all 2,539 tests; seven automatic starvation retries recovered.

## Gas-dependent verdicts — 2026-09-08

A fraud-proof replay's verdict must not depend on how much gas the submitter attached. Until
2026-09-08 it did: the stipend call in `stateTransition` received whatever the EVM had left when the
transaction was under-funded, the transition ran out of gas, and the facets treated the failed call as
an invalid transition. An honest block could be proven "fraudulent" by an under-funded proof, and the
mirror, running with ethereumjs' default call gas, could make the same mistake locally. The closing
change and its evidence are recorded in [implementation.md](./implementation.md#dispute-gas-estimation-and-the-transition-stipend--2026-09-08)
and [`FIND-STIPEND-1-9YSNWB`](open-findings.md#find-stipend-1-9ysnwb).

**Upfront funding — 2026-09-26 (engineer decision).** The 2026-09-08 rule judged a completed
transition on its result whatever gas it was granted, and left one assumption pending acceptance: a
transition's outcome must not depend on available gas through any path other than running out of
it. That assumption does not hold in general — a transition can catch an inner out-of-gas and still
succeed or fail with its own error — so the engineer rejected it and chose upfront funding instead
([`REQ-ENFSM-1-DKJCY2` (Injected context, bounded gas)](../specification/enforcement/execution-and-consumer.md#req-enfsm-1-dkjcy2)). The machine now refuses before the transition runs unless it can grant the full
`gasLimit`, so no outcome of an under-funded run exists to be judged; the manager publishes the gas
the replay call chain needs (`getStateTransitionReplayGas`). The machine copies the call input and
reads the budget before its gas check and then calls with only fixed opcodes in between, so a large
input cannot shrink the stipend after the check passed. It deletes the previous transition's
outbound messages before the input copy and the check (engineer decision, review 6 FO3): the caller
pays for the deletion outside the budget, a sender's estimate covers it, and every transition writes
its messages into empty slots, so leftover messages cannot raise a transition's cost inside its
budget. History can still lower that cost (under EIP-2200 a slot that held data at the start of
the transaction is cheaper to write again), which can only let a transition finish, never make an
honest one fail. The count-reset version this replaced made the same transition cost about 2.3 ×
more after long old payloads (932,855 against 399,861 gas). The node sends every
fraud-proof replay with `gasLimit` = its estimate without the signer's headroom plus the
requirement, capped at `MAX_TRANSACTION_GAS` and the block gas limit; a fraud-proof send that
replays nothing keeps the estimate with headroom (Luke, 2026-11-21, superseding the 2026-09-27
estimate-with-headroom-plus-requirement decision; see
[`FIND-GASEST-2-94YFZ6`](open-findings.md#find-gasest-2-94yfz6)). An estimator that reports only the gas spent (the peer3
hardhat fork used by the poker consumer) counts the gas the transition used, never the unused
budget that must be free when the replay starts, and the work before the replay (proof checks,
setting the machine's state) can exceed any fixed margin: on a poker dispute it was about 3.9M with a
5.64M requirement, so about 9.5M was needed, while the larger of the estimate and the requirement ×
1.3 gives 8.89M. The sum covers both parts. A searching estimator (geth, anvil, and the SDK's test
node, hardhat 2.22 with EDR, where this was measured) already returns at least the requirement,
because the refusal makes every lower gas fail, so there the sum declares more than needed. That
excess never changes a verdict, but it is not free: it reserves block space and must fit the block
gas limit (below). The integrator `try/catch` assumption is no longer needed.

Accepted residual (cost and transaction fit, not correctness): a replay transaction declares its
estimate without headroom plus the requirement, capped at `MAX_TRANSACTION_GAS` (the peer3
parachain's 17,916,000 by default) and the block gas limit; with a searching estimator that is about
twice the requirement. A runtime whose requirement exceeds the cap does not start (revised
2026-11-21, Luke). A dispute that bundles several replays needs about one transition budget per
replay before the last and can still need more than the cap; the node declares it at the cap, so
the chain admits it and it fails on-chain, charged its full limit, and that fraud stays unproven
on-chain; the retry after that mined revert preflights and resends at the same capped limit, so a
reproduced failure sends no second transaction and any resend stays within the cap. A submitter still cannot make an honest transition fail for lack of gas; the worst case
of the residual is a charged, failed fraud proof, never a wrong verdict.
Splitting replays across transactions is open as
[`FIND-GASEST-2-94YFZ6`](open-findings.md#find-gasest-2-94yfz6).

## Local EVM call gas — 2026-09-26

Local evaluation ([`REQ-MIRROR-4-YFM94G` (Local evaluation is funded and fails loudly)](../specification/enforcement/local-mirror.md#req-mirror-4-yfm94g)) ran dispute predicates on the auditor's own contract
executor before the chain was asked (until 2026-11-27, below), and a Byzantine disputer controls the proof those predicates
verify. The earlier 1e9-gas mirror budget let such a proof spin the executor thread about 60 times
longer than the chain would run it. The engineer replaced it: each local EVM call is funded with the
larger of the ethereumjs default call gas (0xffffff, about 16.7M), the manager's dispute-execution
budget, and twice the manager's replay requirement, all read once at host start (revised
2026-09-27). The replay requirement funds the transition's stipend and the machine's fixed setup
only; deleting the previous transition's outbound messages and copying the input come on top and
cost at most about one more budget, so twice the requirement keeps a local transition from being
refused where a funded chain replay runs it, within the chain's block gas limit. Only the second
run of a transition that failed also sets its pre-state in the same call, as the replay does; that cost grows
with the state and must fit in what the grant leaves, so a state too large for it is refused
locally (a raised error, never a verdict) where a chain replay funded by its own estimate could
still run. The rest of a
dispute call (proof checks, restoring the machine's state) is funded on chain through the sender's
estimate, and the local call gets no such addition. A local predicate whose work does not fit the
granted gas fails locally; the error propagates without a chain fallback ([`REQ-MIRROR-4-YFM94G` (Local evaluation is funded and fails loudly)](../specification/enforcement/local-mirror.md#req-mirror-4-yfm94g)), so the consequence is failed local audit work, not a false verdict. A local state transition has no chain answer to fall back to. Until
2026-09-27 every failed local `stateTransition` was read as an invalid transition, so a node whose
local call was under-funded, whose call frame ran out of gas outside the transition, or whose
executor failed would build a fraud proof against an honest author, and could start a dispute on
it. Now the local transition runs through the local dispute executor, a failed one again in the replay's shape, and only a
failure inside the machine within the full budget, as that call returns it, is an invalid
transition; every error of the call is thrown, the block ingest restores its state, and no fraud
proof or dispute follows
([`REQ-ENFSM-1-DKJCY2` (Injected context, bounded gas)](../specification/enforcement/execution-and-consumer.md#req-enfsm-1-dkjcy2)). Residual: a node whose local environment
keeps failing cannot judge that block and falls behind until it is fixed; the other peers judge it,
so this is a liveness cost for that node, never a wrong slash. The floor can exceed a dispute transaction's budget, so a local call can do
more work than one dispute transaction may. Accepted residual: the 16.7M floor. When the manager's budgets are smaller, a
Byzantine dispute can make an auditor spend up to 16.7M gas of local work per evaluated predicate
before the chain is asked. This is bounded, independent of the attacker, and the ethereumjs default
that applied before the local-first change.

While chain reads were proven the chain's proven answer was used alone, so none of this local
work ran for those predicates; the cost moved to endpoint availability. Revised 2026-11-22: the
engineer removed the two local exceptions (the ingest gate and the join countersigner's membership
check), so a slow endpoint delays block ingest and countersignatures; a failed ingest-gate read drops
a gossiped copy, which gossip delivers again, and puts queued blocks back under their queue timeouts.
Revised 2026-11-27, on the engineer's decision to replace the mirror with chain reads ([`REQ-MIRROR-6-0WSB4V` (Replicated channel state is read from the chain, proven when the light client…)](../specification/enforcement/local-mirror.md#req-mirror-6-0wsb4v)):
the dispute predicates and the other reads of replicated channel state go to the chain whether or not the
light client serves, so none of this local work runs for them and the accepted floor residual above
applies only to the evaluations that stay local. Without the light client the chain's answer is the
endpoint's word (assumption A6); with it the answer is proven. The availability cost above now holds
for every participant, and a lagging mirror can no longer make a node miss a challenge.

## Client-side authenticity parity — 2026-09-26, decoding scope revised 2026-09-27

Block author authenticity is decided in TypeScript under the signature carve-out of
[`INV-MIRROR-1-VAF778` (Single implementation)](../specification/enforcement/local-mirror.md#inv-mirror-1-vaf778) ([`FIND-AUTH-1-C1ZHBJ`](open-findings.md#find-auth-1-c1zhbj), resolved by engineer decision). The trust boundary is the
signed envelope a Byzantine author controls. Before the parity fix the TypeScript recovery accepted
compact and re-normalized signature encodings the contracts reject, which let an author place a block
in local history that no on-chain proof could carry. Now every protocol signature recovery (author,
confirmation, join, open, dispute) first applies the contracts' exact acceptance rule.
Residual: correctness now depends on the parity itself; it is covered differentially against the
contract (the signer-recovery and ECDSA acceptance cases in the verification layer) and must be
re-checked whenever the OpenZeppelin ECDSA dependency changes.

Block decoding is at parity since 2026-10-12 (partial resolution of
[`FIND-DECODE-1-FD1V6V`](open-findings.md#find-decode-1-fd1v6v)). The client decodes `Type.Block`
with `Codec`'s canonical round-trip rule and the contracts decode through
`UtilityFacet.decodeBlock` with the identical rule (`ErrorNonCanonicalEncoding`);
`postBlockCalldata` routes through it, so the posted noncanonical bypass is fixed and a trailing
zero word is rejected on both sides. Since 2026-10-14 the client rule is universal:
`Codec.decode` enforces the canonical round trip for every type it serves. Since 2026-10-15 the
canonical-encoding scope is narrowed by engineer decision: enforcement is required where bytes
become an identity, commitment, stored or emitted chain data, posted calldata, or data decoded
by clients from chain data. Both dispute uploads enforce it by requiring the recorded commitment
to equal the hash of the submitted dispute bytes, checked after the race checks and before the
commitment is recorded. Signature-bound open and join inputs are exempt because their exact bytes
are signature-verified and only their decoded fields are used afterward; the chain writes inbound
JOIN message data as the canonical encoding of each admitted join. Transient fraud-proof payloads
are exempt because they are never hashed, committed, or stored and their verdicts use decoded
fields alone; nested signed blocks remain governed by the block boundary where their bytes are
identity-bearing. Execution-internal decodes of contract-produced bytes, delegatecall results,
and `Codec.decodeEvmResult` over trusted local contract results are likewise outside the defect
scope. [`FIND-DECODE-1-FD1V6V`](open-findings.md#find-decode-1-fd1v6v) is closed on this boundary; a future change that hashes, stores,
emits, or has clients decode an exempt input must restore a canonical check at that boundary.
The ecrecover precompile memo in the local EVM and the signer-recovery memo are pure caches of
these functions and change no answer.

## Timeout refutation linkage — 2026-09-27

A `TimeoutCalldataPosted` dispute fraud proof is submitted by the participant the timeout names, and
it replays a block that participant signed and posted. Until 2026-09-27 the replay started from
whatever latest state snapshot and machine state the proof supplied, and the posted block did not
have to follow the dispute's latest proved block. The blamed author could therefore build a block on
a made-up pre-state (for example a balance it never had), post it in time, replay it successfully,
and kill an honest timeout dispute; the kill slashes the honest disputer. The facet now requires,
before the replay, that the snapshot is the one the latest proved block commits to (or the fork's
genesis), that the machine state hashes to that snapshot's state hash, and that the posted block's
`previousBlockHash` is the latest proved block (or the genesis snapshot)
([DisputeFraudProofFacet.sol](../implementation/source/contracts/V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol.md) decision 7,
[`REQ-DIS-10-SAHJBN` (Timeout claims MUST satisfy the deadline, linkage, schedule, and existence…)](../specification/disputes/disputes.md#req-dis-10-sahjbn)). A refutation that fails a link is a failed
refutation and slashes its submitter; an honest refutation still kills the dispute. The auditor's
preflight runs the same predicate, so an honest node never submits an unlinked refutation.
Fixed (2026-10-12): the posted block's author signature is verified before the replay
([`FIND-TIMEOUT-2-J7S0TS`](open-findings.md#find-timeout-2-j7s0ts)), and a non-canonical encoding of
the posted block is now rejected at posting by the canonical round-trip rule; the remaining
decode classes are disposed under the narrowed canonical-encoding boundary that closed
[`FIND-DECODE-1-FD1V6V`](open-findings.md#find-decode-1-fd1v6v) on 2026-10-15.
The refutation's replay follows the same upfront stipend rule as every other replay: an under-funded
refutation reverts with no verdict, and one funded with its cost plus the manager's replay
requirement is judged ([`REQ-ENFSM-1-DKJCY2` (Injected context, bounded gas)](../specification/enforcement/execution-and-consumer.md#req-enfsm-1-dkjcy2)).

## Dispute outbound run — 2026-10-08

A dispute's posted auditing data carries the outbound run above the chain anchor, and auditors
persist it for later withdrawals. Until 2026-10-08 nothing verified it: the chain bound only the data
hash, and auditors stored every posted block. A disputer could make honest auditors store forged
exit blocks, or omit real ones a later snapshot advance needs. Now the auditor cuts the run at the
chain's current anchor and verifies the rest up to the dispute's latest state; it persists only that
verified part. A run that does not verify makes the dispute killable by `DisputeInvalidOutboundRun`,
which the chain judges against its own stored anchor
([StateProofFacet.sol](../implementation/source/contracts/V1/StateChannelDiamondProxy/StateProofFacet.sol.md),
[`REQ-DIS-12-AXY60R` (Posted auditing data MUST carry an outbound run that, cut at the current…)](../specification/disputes/disputes.md#req-dis-12-axy60r)). The anchor only moves forward and every
on-chain snapshot is itself outbound-verified, so a run that links one anchor also links every later
anchor on its stream: a later anchor move cannot frame an honest disputer. The chain refuses a
snapshot post on a disputed fork, so that fork's own anchor does not move. The channel's snapshot moves to a later fork
when a finished reduction is adopted while a slow audit still runs. The chain then refuses the auditor's counter, and the
auditor judges the run again from the new snapshot
([DisputeReplay.ts](../implementation/source/src/stateManager/dispute/DisputeReplay.ts.md)). A refusal from the same snapshot throws. Both paths have unit cases in
`DisputeValidationServiceOutboundRun`, so
[`REQ-DIS-12-AXY60R.T1.P18`](../specification/disputes/disputes.md#req-dis-12-axy60r.t1.p18) is a kept,
tested permutation (engineer decision 2026-10-08).
The verifier checks the hash chain, the end height and the end hash before it sums balances, and
the sum is total: each `addBalance` call is in a `try`/`catch`
([StateChannelCommon.sol](../../../contracts/V1/StateChannelDiamondProxy/StateChannelCommon.sol)).
A balance that cannot be added makes the run invalid instead of a revert on every path (audit,
on-chain counter, snapshot post, sync), also when the latest state's outbound head points to the
overflowing block. Before the replay that head is backed only by the author of the proof's last
block, so a single Byzantine author could otherwise make every honest audit throw. An out-of-gas in
the sum reverts `ErrorOutboundBalanceSumOutOfGas` and gives no verdict; this assumes `addBalance`
fails within bounded gas on a balance it cannot add. The auditor also judges the run only after its
replay proved the latest state, so a forged latest state is killed as an invalid state proof first.
Forge cases in `DisputeInvalidOutboundRun.t.sol` (extra block above the latest head, overflowing
balance kills, overflowing balance is invalid and not a revert, a latest head at an overflowing
block is invalid and kills, a snapshot post with that head rejects the run, out-of-gas is no
verdict) and the E2E cases in `test/e2e/disputeValidation/outboundRun.test.ts` (`MaxUint256`
balance; forged latest state whose head is that block) cover this. Residual: omitted auditing data
posts no run, so an auditor of an omitted-data dispute relies on its own history or tail replay for
those blocks.

## One signature per signer per message — 2026-09-27

[`REQ-ID-5-GW1ZEY` (One signature per signer per message)](../specification/protocol-model/identity.md#req-id-5-gw1zey) makes a second, different signature value by one key over one message a
local exclusion offense for every protocol-object kind. The check sits in the one off-chain
recovery path, after the contracts' acceptance rule (see "Client-side authenticity parity" above):
a re-encoding of an honest signature (v 0/1, v >= 35, 64-byte compact, high s) is refused before it
reaches the check, and accepted signatures are compared in canonical 65-byte form, so a relayer
cannot frame the signer. The double-signature consequence falls on the recovered signer, never on
the relaying peer, and a node never excludes itself. Only a signer the
node's membership view knows as eligible at detection time is excluded, the same rule block ingest
applies; a report about an absent or slashed address is logged at debug level with its eligibility
and dropped, so a peer cannot grow the unbounded blacklist with fresh keys (for example two join
requests signed by one throwaway key with two nonces). No chain read is made for a report, so an
attacker cannot trigger refreshes this way. Residual risk: a one-off double signature by a joiner
this node has not yet seen goes unpunished; a signer that keeps producing new values is caught once
the node knows it. The blacklisting warning keeps the full digest and both canonical signatures so
each exclusion can be verified later, and a double signature under the node's own key is logged at
error level. Alternate valid
signatures in [`REQ-QSTORE-2-VYWJAQ` (Independent source allowances)](../specification/storage/queue.md#req-qstore-2-vywjaq) still consume only their supplier's allowance; their signer is
now also excluded.

Residual risk: detection memory is per node, per thread and bounded, so a conflict spread across
nodes, threads or beyond the bound goes unnoticed. The bound is cheap to exhaust: every fresh (message, signer)
pair still takes a memo slot, including pairs from throwaway keys such as signed join requests, so
about `SIGNER_RECOVERY_CACHE_MAX` such requests flush a real signer's first signature before it sends
the conflicting one. A listener failure is logged and cannot fail the recovery that found it. Exclusion is local and is not slashing evidence.
A participant running a random-nonce signer excludes itself from its honest peers whenever it
re-signs; deterministic signing is a stated participant assumption. In inline mode several runtimes
share one memo and all of them act on each report. Canonical-form enforcement on-chain is out of this
change.

## Host-only guard, local owners, parentless workers, and executor drain — 2026-09-29

The host-only guard this entry introduced was removed; the
[Application host root](#application-host-root--2026-10-16) entry assesses the structure that replaces it.

[`REQ-RUNTIME-3-VQXW59` (Lifecycle convergence)](../specification/runtime/execution.md#req-runtime-3-vqxw59) now gives custom RPC constructors and executor precompile factories an exact local owner
reference. The reference stays in its realm and is never serialized, so one inline runtime's extension
cannot create children under, or dispose, another runtime in the same realm; the multi-peer isolation
case exercises this. Consumers can create parentless workers; each gets its own hidden parent that is
never exposed, shared, or reused, and failure or disposal of one leaves the others usable. The main
entry exports the generic root bases and creation functions, and since the application host root also
`P2pRuntimeHostRoot` for applications to extend; it exports no executor root and no lookup of a live
SDK host. The published `./test-harness` subpath additionally exports `RootCreationControl`, whose
observation hook sees every root created while it is active. A consumer
that imports it runs in the same process as the SDK, so the residual risk is local only: that code
could reach an SDK host it could already affect in-process, but no remote peer gains anything.

Executor disposal closes admission and rejects every admitted caller at once with the disposal rejection
before children close; by Luke's decision of 2026-10-31 on [`OQ-IMPL-EXECUTOR-DRAIN-1-5D71YM` (Resolved executor admission drain bound)](../implementation/open-questions.md#oq-impl-executor-drain-1-5d71ym) it waits for
no admitted work, so a precompile call that never returns cannot delay that executor's disposal. The
operation's later outcome is dropped: it may keep running and succeed, or fail against a closed child, but
neither result reaches the caller or the host. The residual risk is local: only local executor calls are
admitted, and an application with executor work still running at shutdown loses those results. Engineer approval and risk
acceptance remain pending.

## Application host root — 2026-10-16

[`REQ-RPC-9-8FFE6S` (Application host root)](../specification/peer-communication/rpc.md#req-rpc-9-8ffe6s) replaces host-only admission. Local authority is served by internal services of
the application's host root extension, which the network dispatcher cannot name: it resolves services
only on the network service root, so a peer's request for an internal service takes the existing
unknown-service consequence and never reaches it. The defense is structural rather than a guard, so it no
longer depends on loopback being the only guard bypass or on the sender's proven identity. Residual risks:
an application that also exposes the same operation as a network service reopens it to peers, and the
SDK does not detect that; the extension runs with the full authority of the runtime host, so its module
is trusted code like the custom RPC module. The manifest crosses the runtime port as a module reference;
it carries no live object. The main entry now exports `P2pRuntimeHostRoot` so applications can extend
it; a consumer that constructs one directly gains only a root it owns, never a reference to a running
SDK host.

A host root extension loaded from a bundle separate from the SDK worker carries its own copy of the SDK
classes. The worker bootstrap applies the configuration only to the entry's copy, so an isolated root
now applies its own peer's configuration to its own copy before it builds its logger; with one shared
copy this reapplies the same values. The other worker-level state the bootstrap sets (thread name, error funnel, Node globals) is
process-global, and the root's own copy owns its logger, detached-work registry and clock consistently.
Applications emit their declared events through a typed accessor on the network root, so they need no
cast that could hide a wrong event shape.

## Multiple RPC endpoints — chain observation

The runtime now reaches the chain through an ordered endpoint list
([`REQ-CHAINOBS-1-5JTHY8` (Ordered endpoint set)](../specification/runtime/chain-observation.md#req-chainobs-1-5jthy8)). Each request uses
the first connected endpoint and fails over when it drops; a transaction is never sent to two
endpoints at once ([`REQ-CHAINOBS-2-2NCSQ3` (One endpoint per request, with failover)](../specification/runtime/chain-observation.md#req-chainobs-2-2ncsq3)). Every endpoint streams
the manager's events, reconnects with a bounded backoff, and is re-read from the completed-block
watermark after a reconnect ([`REQ-CHAINOBS-3-N137ZP` (Per-endpoint observation with reconnect and catch-up)](../specification/runtime/chain-observation.md#req-chainobs-3-n137zp)). One event is processed once
across streams; removed events are ignored and lagging deliveries below the watermark are dropped
([`INV-CHAINOBS-1-ASVKC1` (Exactly-once event processing across endpoints)](../specification/runtime/chain-observation.md#inv-chainobs-1-asvkc1)). A catch-up holds the watermark at its first block until it has read up to the
head or is abandoned, so no other query can move it past unread blocks, and every log query reads windows of at
most `LOG_QUERY_MAX_BLOCKS` blocks. The catch-up is abandoned, and the hold released at once, when its
socket ends (also while a read waits for that node to reconnect), when the subscription is cleared or
replaced, or on disposal. After a failed window the remaining windows are read through the first
connected endpoint, so a reopened endpoint that drops for good or keeps failing `eth_getLogs` (a lower
range limit, a rate limit, a pruned or hostile node) no longer holds the watermark. Those reads still
reach the reopened endpoint's head: while the first connected endpoint's head is behind it, nothing
is read and the read is retried, so a lagging endpoint cannot end the catch-up below blocks the
reopened endpoint's subscription never delivered. When the reopened endpoint answers its head request
with an error, the request is retried on it with the backoff and nothing is read meanwhile; the
catch-up never falls back to the first connected endpoint's own head. Endpoint URLs are
logged by scheme and host only. Residual risks: while the first connected endpoint itself keeps failing
the catch-up's windows (for example a `LOG_QUERY_MAX_BLOCKS` above its range limit), or stays behind
the reopened endpoint's head, or the reopened endpoint keeps failing its head request, and the reopened
socket stays open, the catch-up retries without end; the watermark stays held, so dedup entries and
block states are not pruned, every recovery query reads from the held block, and the reopened socket's
live events stay buffered; with a single endpoint this is that endpoint ([`FIND-RPC-1-E5ZHAR`](open-findings.md#find-rpc-1-e5zhar)); answers are not cross-checked between endpoints; a removed event's effects stay
applied; a socket drop in the middle of one block's events can leave part of a block below the
watermark unread until a recovery query reads it; the first endpoint to connect pins the chain id,
and nothing checks that chain id against the deployed manager. Evidence is mapped in the unit and E2E test reports; engineer approval pending.

The application chain access the SDK exports (`createRpcNodesProvider`,
[`REQ-CHAINOBS-4-JA3YF8` (Application chain access over the same endpoint set)](../specification/runtime/chain-observation.md#req-chainobs-4-ja3yf8)) uses the same trusted
endpoints, liveness check and failover, so it adds no trust boundary. Its contract-log subscriptions
deduplicate by block hash and log index over every node socket. Residual risks: a log emitted during a
full outage, or missed by a node while it was down and delivered by no other node, is never delivered
([`FIND-RPC-4-7H2R11`](open-findings.md#find-rpc-4-7h2r11)); a reorganization removal is not reported
([`FIND-RPC-6-CZ4GCV`](open-findings.md#find-rpc-6-cz4gcv)); a node's error answer to `eth_subscribe` on a live socket
is an unhandled rejection, which a host that treats unhandled rejections as fatal turns into a crash
([`FIND-RPC-5-G4WNX5`](open-findings.md#find-rpc-5-g4wnx5)); and while every endpoint is down requests wait and nothing
throws ([`FIND-RPC-3-FY8YV3`](open-findings.md#find-rpc-3-fy8yv3)).

A read that no endpoint can answer now is classified and bounded
([`REQ-CHAINOBS-2-2NCSQ3` (One endpoint per request, with failover)](../specification/runtime/chain-observation.md#req-chainobs-2-2ncsq3)): an endpoint that lacks the state it is asked for, or answers
"header not found" or an unknown block, is skipped, the read is made again in three passes one block time apart, and a
read that still has no answer ends in a typed failure that no caller takes for a verdict. The chain's own answers (a
revert with data, out of gas by the node's listed messages) are final, so a transient node fault no longer decides a
protocol step. A read pinned to a block goes only to an endpoint whose own head reached it, and waits at most four block
times for one ([`REQ-CHAINOBS-5-CKK3ZN` (A read pinned to a block number goes to an endpoint whose head reached it)](../specification/runtime/chain-observation.md#req-chainobs-5-ckk3zn)). A log window counts only after a state read at
its first block succeeded on the same endpoint ([`REQ-CHAINOBS-6-ZFK0BR` (A log window's answer counts only when its first block's state is readable)](../specification/runtime/chain-observation.md#req-chainobs-6-zfk0br)), so a pruned or
lagging endpoint can no longer answer no logs for blocks that have events and let the progress marker pass them. Residual
risks: the SDK's RPC endpoints must keep archive state, an operating condition stated as an assumption of the
specification; a channel older than the state they keep fails loudly instead of catching up. The listed
failed-execution messages are a list of the peer3 node's strings: a message the node later changes is read as a node fault
and costs three passes. A request on a live socket has no timeout ([`FIND-RPC-10-CR0QGH`](open-findings.md#find-rpc-10-cr0qgh)),
a read at the latest block has no monotonic guard across endpoints ([`FIND-RPC-11-D0JDDD`](open-findings.md#find-rpc-11-d0jddd)),
and a calldata post that fails is not sent again ([`FIND-RPC-9-07ZG44`](open-findings.md#find-rpc-9-07zg44)).

A join-signature responder checks the deadline against its own protocol time, and reads its threshold
membership and the snapshot from the chain
([`REQ-JOINSIG-1-D5P6WP` (Pinned-state authorization)](../specification/peer-communication/join-authorization.md#req-joinsig-1-d5p6wp)).
A request that passes the identity, channel and deadline checks costs the responder these two chain
reads, so an authenticated peer can make a member send them by asking repeatedly; a request that fails
an earlier check costs none. The signature is bound to the snapshot the member read: it admits the
joiner only while that snapshot is the on-chain one. A responder whose protocol time is behind chain
time can sign a join whose deadline chain time already passed; enforcement refuses that join at
submission, so this costs the joiner one failed submission and grants no authority.

A frame that arrives on a transport the participant already closed is now dropped before parsing
([`REQ-RPC-6-E60S4J` (Ordered ingress verification)](../specification/peer-communication/rpc.md#req-rpc-6-e60s4j)), so a late frame cannot reach a disposed
runtime's services or logs.

## Close-out of a channel's residual — 2026-12-06

An advance that leaves zero participants now pays what custody still holds for the channel to the
consumer as one exit to the zero address ([`REQ-ENFSNAP-5-WY8M4P` (Close-out of a channel's residual)](../specification/enforcement/snapshot-adoption.md#req-enfsnap-5-wy8m4p); decided by Luke, [`OQ-IMPL-CLOSE-RESIDUAL-1-W05638` (Resolved residual funds when a channel closes)](../implementation/open-questions.md#oq-impl-close-residual-1-w05638)).

- Trust boundary: the consumer adapter, which chooses the destination. The close pays through the
  self-only `withdrawAssetsComposable`, and the zero address is only the exit's label, never a caller,
  so a chain bug that lets a caller act as `msg.sender == address(0)` gains no authority here. The
  manager refuses an outside call to the consumer's `withdraw` ([`OQ-17-6Z5Q0J` (Consumer-facet functions are externally reachable)](../implementation/open-questions.md#oq-17-6z5q0j)), for a
  zero-address exit as for any other; a consumer's own caller check (`msg.sender == address(this)`
  under the delegatecall) is an optional second defence.
- Amount: deposits at the closing snapshot's inbound head minus every withdrawal, computed after the
  closing outbound range, so it never exceeds custody and never repays an exit in that range. Joins
  landed above that head are not part of it.
- At most once: the close deletes the snapshot and the dispute data in the same transaction, so a
  replayed same-fork post fails the fork check and a later fork adoption finds no genesis.
- Atomicity: a consumer that refuses or reverts on the residual reverts the whole close
  (`ErrorResidualWithdrawalFailed`), the last leaver's exit in that advance included.

Residual risk: a consumer that pays the exit's participant as an address burns the residual, and one
that rejects the zero receiver (for example an ERC-20 `safeTransfer`) blocks the channel's final close
and the last leaver's exit until it is fixed. The consumer cannot tell which channel a residual came
from. Behind a manager deployed before the custody hooks were refused, a consumer without the caller
check still lets anyone move pooled custody. All are the integrator's obligation, stated at the consumer-adapter boundary. The poker consumer,
`PokerConsumerFacet.withdraw` in peer3to/poker-contracts, commit `06ce39b9603584f168e2d007455adb649266efc2` (`contracts/sdk/PokerConsumerFacet.sol`),
routes `participant == address(0)` to its treasury with a non-reverting `trySafeTransfer`.

## Milestone-only proof update — current assessment

The proof format now contains milestones only. Same-fork anchor clipping and explicit genesis
semantics replace the old separate signed-tail model. Historical membership hops include all
consumed JOINs and never subtract later slashes. Shared verification/replay tiers distinguish false
proof results from fatal execution or RPC failures. Per-step invalidity, below-anchor,
timeout-superseded and same-height final-conflict counters use the common predicates.

Sync retains verified reconstruction data and the latest proved final full state. An older anchor
state is not separately required once newer finality is established. Audit replay persists evidence
without signing or advancing the active view. Inbound-head races reload, rebuild and retry on real
progress; stopped progress or failed loading is fatal. Initial responders are selected from chain
eligibility, and founder discovery and join observation/expiry handling have corresponding tests.

Residual questions remain explicit in [specification questions](../specification/open-questions.md):
loss of the sole higher commitment after admission closes, late-challenge recovery, stale or
adoption-racing honest sync blacklists, admission gas/length caps and whole-data challenge cost.
Per-step checking does not prove constant total gas. Other existing findings remain unchanged
unless separately revalidated. Documentation and mappings remain pending engineer review; this
assessment grants no human approval and does not claim the repository's baseline coverage queues
are empty.

## Clean close, cheaper open-channel list and throttle lifetime — 2026-12-24

The manager keeps its enumerable open-channel list ([`REQ-LIF-8-2HDG3A` (Enumerable open-channel lifecycle)](../specification/settlement/lifecycle.md#req-lif-8-2hdg3a)),
with two storage changes. A close moves the last entry into the freed position and lowers a separate count but
leaves the old value above the count, so the next open overwrites a written slot; pages read only below the count, so
a stale ID above it is never returned. Each channel's position sits beside its inbound height in the balance
tracker's slot, which the open writes anyway; the height is a `uint128` there, and `getChannelBalance` still returns
the full `ChannelBalance` without the position. The final close now also deletes the balance tracker, and every clear of a channel's dispute data deletes the
throttle of each sender in the cleared windows ([`REQ-LIF-13-0MH9JW` (A clean close leaves no channel state)](../specification/settlement/lifecycle.md#req-lif-13-0mh9jw),
[`REQ-DIS-2-PKVZ7E` (Upload is limited to dispute-eligible senders)](../specification/disputes/disputes.md#req-dis-2-pkvz7e)).
A reopened ID therefore reads no stale head, total or throttle. Residual risk: one fallback calldata commitment
per post stays after the close, and a close through an adopted fork that left inbound blocks above its head keeps
those unreachable blocks. A cleared throttle lets a sender upload once more per clear. Any participant can post each
newer signed milestone as its own same-fork clear, so the bound is one extra upload per newer milestone, not one per
`evidenceTime`; an upload on the current fork blocks further same-fork clears, and windows on other forks are wiped by
the next clear. Until [`FIND-JOIN-UNOPENED-1-BN4QYM`](open-findings.md#find-join-unopened-1-bn4qym) is fixed, a join
on a closed channel ID writes channel state back. The proxy's own code now reads four configuration values from
immutables set in its constructor. Three of them, the state machine, the utility facet and the participant maximum,
also stay in storage for the facets; the consumer facet is held only as an immutable. Only the constructor writes
those three storage words, so the two copies differ only if a consumer facet writes manager configuration storage, which adapter
confinement already forbids. The peer3 parachain's free lane takes dispute deadlines from `DisputeWindowUpdated`
([`REQ-ENFDIS-3-04V0Y9` (Dispute-window deadline event)](../specification/enforcement/dispute-window.md#req-enfdis-3-04v0y9)) instead of manager
storage. Every upload emits it after its window writes, and every clear of the channel's dispute data emits `(0, 0)`
once per deleted window; nothing else changes a window's ends. The emitter is the manager address, so trusting the
event rests on the deployer-trust assumption, as for `ChannelOpened` and `StateSnapshotUpdated`: a consumer facet runs
under delegatecall and could emit the same log. The runtime reads these logs inside block execution, in order, so it
holds a stale deadline only if an emit point is missing; the event is only as complete as those emit points. This
assessment grants no human approval.

## Custody hooks off the external surface — 2026-12-06

The proxy's fallback sent every unregistered selector to the consumer facet, so the
`AConsumerFacet` hooks the manager delegatecalls for custody were also reachable by any caller:
`withdraw` could pay the caller out of pooled deposits and `deposit` could pull an approving
wallet's tokens into custody with no credit. Whether this was safe depended on each integrator's
facet checking its own caller, which the reference consumers did not. Luke decided on a framework-level
guard ([`OQ-17-6Z5Q0J` (Consumer-facet functions are externally reachable)](../implementation/open-questions.md#oq-17-6z5q0j)):
the fallback now refuses an external call naming `deposit` or `withdraw`
with the `onlySelf` reason, which also covers a hook named as a `multicall` leg (the batch reverts)
or as a call of `multicallIndependent` (the call fails and is reported, nothing is paid).
`openChannelGenesis` only reads and moves nothing, so it stays callable. The manager's own delegatecalls to the hooks do not pass through the fallback and are unchanged
([`REQ-ENFSM-2-G4HBKG` (Adapter confinement)](../specification/enforcement/execution-and-consumer.md#req-enfsm-2-g4hbkg)).
Unit evidence uses a token-custody consumer and checks real balances for the refused calls
([`REQ-ENFSM-2-G4HBKG.T1.P1`](../specification/enforcement/execution-and-consumer.md#req-enfsm-2-g4hbkg.t1.p1), [`REQ-ENFSM-2-G4HBKG.T1.P5`](../specification/enforcement/execution-and-consumer.md#req-enfsm-2-g4hbkg.t1.p5), [`UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P45`](../implementation/source/contracts/V1/StateChannelDiamondProxy/StateChannelManagerProxy.sol.md#unit-test-manager-proxy-2-kjrmb8),
[`UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P46`](../implementation/source/contracts/V1/StateChannelDiamondProxy/StateChannelManagerProxy.sol.md#unit-test-manager-proxy-2-kjrmb8), [`UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P47`](../implementation/source/contracts/V1/StateChannelDiamondProxy/StateChannelManagerProxy.sol.md#unit-test-manager-proxy-2-kjrmb8)), for the self-call
that still passes ([`UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P48`](../implementation/source/contracts/V1/StateChannelDiamondProxy/StateChannelManagerProxy.sol.md#unit-test-manager-proxy-2-kjrmb8)) and for open, join, exit and close; a walk
of the compiled hook ABI that skips read-only functions ([`UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P49`](../implementation/source/contracts/V1/StateChannelDiamondProxy/StateChannelManagerProxy.sol.md#unit-test-manager-proxy-2-kjrmb8)) fails if a new custody hook is left out of
the refusal, and the custom-RPC E2E sends raw `deposit` calldata to the manager address and sees the refusal, while a
consumer-defined operation still routes through the SDK's manager binding ([`REQ-ENFSM-2-G4HBKG.T1.P7`](../specification/enforcement/execution-and-consumer.md#req-enfsm-2-g4hbkg.t1.p7)). Luka also decided
that the SDK's manager binding keeps the hooks: the manager's refusal is the one guard.

Residual risk: a self-call by the manager still reaches a hook, which is the manager's own code inside
the same trust boundary. An integrator's own custom operation that moves funds under a different
selector is outside the hook set and must authorize its caller itself. Deployed managers keep
the old routing until they are redeployed. This assessment grants no human approval.

## Who can open a channel ID — 2026-12-27

An opening confirmation is public as soon as it is sent. Before
[`REQ-ENFADM-6-3XP7ZE` (Who can open a channel ID)](../specification/enforcement/admission-and-funds.md#req-enfadm-6-3xp7ze)
any account could submit a copy of it, and any participant set could open an ID that two other peers had negotiated.
Now the manager accepts an open only from a participant of its signed terms, also inside a bundle of calls. It also
computes an ID with the derived-ID prefix again from the participants, in their order, and the salt, and refuses another
one. This stops an outsider that sends a copied opening, and another participant set that takes a negotiated ID.

Residual risk: an ID without the prefix is chosen by the application, and the chain cannot check it. The first
participant set that opens it has it, so another set can take a known ID before the intended one. The derived ID binds no
chain and no deployment: a participant that holds both signatures can submit the same opening on another deployment
until its deadline, if the deposits succeed there ([`OQ-29-EFY4NF` (Signature domain separation)](../specification/open-questions.md#oq-29-efy4nf)).
Deployed managers keep the old rules until they are redeployed. This assessment grants no human approval.

## Negotiation of a final dispute — 2026-12-28

Members send each other dispute views and signatures ([`REQ-DISPUTE-AGREE-1-FRWRTH` (Share and audit views)](../specification/disputes/dispute-processing.md#req-dispute-agree-1-frwrth) to
[`REQ-DISPUTE-AGREE-5-B0A2G6` (The negotiation never delays the chain process)](../specification/disputes/dispute-processing.md#req-dispute-agree-5-b0a2g6)). This is new input from untrusted peers, and its result skips the kill period:
the chain does not audit a final dispute, so the audit of each signer is the only protection.

- **A false view.** Every member audits every view and signs only the bytes it built. One honest required member is enough to stop a false final dispute.
- **A false fraud proof.** The chain slashes the sender of an invalid proof. A member therefore keeps a proof from a view only when a simulated call slashes every address the proof names, at least one of them was not slashed
  before, and the member itself is none of them.
- **A hidden block.** A writer can hide its block from the next writer, so that a view with the newer block states a timeout of that next writer. The merge takes the timeout that reduction applies, and merges nothing when a dispute cannot state it.
- **Two outcomes.** A member stores the outcome of the first merged dispute it signs and never signs another one on that fork. Its proof stays frozen, so a dispute it signed can never roll back a block it signs later.
- **Work.** Only required members are heard; a message of anyone else is ignored, keeps nothing and causes no read of the members. Each member has two views and two signatures per fork, malformed views included, and size limits are checked before the audit.
  For a fork that is not installed yet, one view of each known member is kept, up to the size limit of a sync answer.
- **A final dispute without an audit.** A participant that lacks its latest state replays the dispute's own proof on a detached copy. The signatures of all required members vouch for that proof.
- **Refusal to take part.** One member can always stop the final dispute. The window process then gives the same outcome, at most `agreementTime` later.

Residual risks: the freeze and the stored outcome are in memory, so a node that restarts during a round can sign a second outcome until dispute data is persisted. An invalid dispute in the window cannot be killed any more once a
final dispute settled the fork, so its author keeps its place. Signatures given before a slash can complete a final dispute without that slash; the slashed member then stays for one more fork. This assessment grants no human approval.
