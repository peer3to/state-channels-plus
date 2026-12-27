# Dispute Acknowledgment Round

> **Agent status:** Maintained reverse-engineered draft.
> **Engineer verification:** Pending.
> **Status:** Draft.
> **Scope:** The one-round acknowledgment protocol run when a dispute window opens on a fork.
> Shared communication rules: [rpc.md](./rpc.md). Dispute-window semantics:
> [disputes.md](../disputes/disputes.md).

## Contents

- [Purpose and observable contract](#purpose-and-observable-contract)
- [Algorithm](#algorithm)
- [System interactions](#system-interactions)
- [Failure outcomes](#failure-outcomes)
- [Requirements and invariants](#requirements-and-invariants)
- [Assumptions and constraints](#assumptions-and-constraints)
- [Security considerations](#security-considerations)
- [Verification and test plan](#verification-and-test-plan)
- [Future Work](#future-work)

## Purpose and observable contract

When a dispute is committed on chain against fork `F`, each node asks every connected peer, once per
disputed fork, to acknowledge this chain-verifiable fact. A recorded acknowledgment says that the peer
knows about the dispute. It does not change how a block on `F` is judged: that depends only on the
receiver's own fork and the arrival time
([`REQ-BLOCK-PIPE-12-Z0T6BY` (Paused queue of a disputed fork)](../block-progression/block-processing.md#req-block-pipe-12-z0t6by),
[`REQ-BLOCK-PIPE-13-F31AE4` (Blocks of a left fork)](../block-progression/block-processing.md#req-block-pipe-13-f31ae4)).

## Algorithm

1. **Trigger.** On observing the dispute-window event for fork `F`, when the dispute is _relevant_ (it is the
   node's current fork, or a final dispute with pending local recovery work), start one acknowledgment round.
2. **One round per fork.** Mark `F` locally so the round runs at most once per fork; peers
   connecting later are covered by their own observation duty, not by repeated rounds.
3. **Ask every connected peer** by request/response, bounded by twice the agreement window: "do you
   acknowledge that (channel, `F`) is disputed?"
4. **Responder.** A duplicate request for a fork already answered to this peer is a protocol
   violation. Otherwise the responder reads the chain; it acknowledges when the dispute exists and records that
   it acknowledged `F` to this peer.
5. **Record results.** An acknowledging peer is recorded as knowing the dispute. A peer that
   rejects, errors, or stays silent through the window takes a counted close under
   [`REQ-RPC-6-E60S4J` (Ordered ingress verification)](rpc.md#req-rpc-6-e60s4j): refusing a chain-verifiable fact is suspect but
   not proof, so the close spends one of the peer's bounded retries and records no verdict, and the
   close that reaches the bound suspends the peer for the session (see
   [Security considerations](#security-considerations) for the safety analysis of that rule).

## System interactions

| System                                     | Interaction                                                                                        |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| [Disputes](../disputes/disputes.md)        | The window event triggers the round; the successor fork is where execution resumes.                |
| [Enforcement](../enforcement/contracts.md) | The chain's dispute-window state is the fact being acknowledged; responders may verify against it. |
| [Storage](../storage/dispute-evidence.md)  | Disputed-fork flags persist; acknowledgment records key by peer identity.                          |

## Failure outcomes

| Failure                                                  | Outcome                                                                                                                        |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Duplicate acknowledgment request (same fork, same peers) | Protocol violation: terminate and exclude the requester.                                                                       |
| Request for a fork the chain does not show disputed      | Counted close against the requester (the responder's own chain view may lag); nothing is recorded.                             |
| Malformed request fields                                 | Request error only; the connection is kept and nothing is recorded.                                                            |
| Responder rejects, errors, or times out                  | Counted close against the responder; no verdict below the bound (chain-verifiable-fact rule).                                  |
| Request to a peer that has not yet observed the dispute  | The responder's chain read resolves it; a peer whose chain view genuinely lags spends one retry — see the open decision below. |

## Requirements and invariants

**<a id="req-dack-1-eseggg"></a>`REQ-DACK-1-ESEGGG` — One round per fork per peer pair.** Acknowledgment requests run at most once per
disputed fork toward each peer, and a peer answers each fork at most once; duplicates in either
direction are protocol violations. The round starts on a relevant dispute-window event, asks the
peers connected at round start, and allows each reply twice the agreement window; peers connecting
later are neither asked nor penalized for that fork. At most one acknowledgment is recorded per
direction, peer and fork.

**<a id="req-dack-2-mjzenj"></a>`REQ-DACK-2-MJZENJ` — Bilateral records.** Both sides record the acknowledgment: the requester records
that the peer knows, the responder records that it acknowledged. Records key by peer identity and
survive transport churn.

**<a id="req-ifd-2-13862z"></a>`REQ-IFD-2-13862Z` — Acknowledge only verified disputes.** A responder MUST
acknowledge only a fork it has verified disputed on the chain for this request, and MUST record the
acknowledgment before replying. A request for a fork that the chain does not
show disputed takes a counted close against the requester and records nothing: the responder's own
chain view may lag the requester's, so the refusal is no verdict.

## Assumptions and constraints

- The acknowledged fact is chain-verifiable; both sides can check it independently
  ([`REQ-IX-7-A004VZ` (Chain observation)](../interactions.md#req-ix-7-a004vz)).
- The round is relevance-gated to avoid acknowledging forks the node has no stake in tracking.
- Timing bound: two agreement windows per request, tolerating one chain-read round trip on the
  responder; the window must exceed honest event propagation plus chain-read latency.
- The chain view is trusted: a lying chain provider can make an honest responder refuse a true
  claim or acknowledge a false one.
- A node that never observes the dispute event never asks.

## Security considerations

The rule for
silence or refusal assumes every honest connected peer can verify the fact within the window; a peer
with a lagging or failing chain view fails it despite honesty. The counted close bounds that cost: one
retry per failure, suspension for the session only at the bound, and never a recorded verdict. The
residual conflation of unavailability with misbehavior at the bound is the same open fault-taxonomy
decision as the sync service's [`DEF-5-E8TP9N`](../../audit/open-findings.md#def-5-e8tp9n) family. A malicious requester probing with rounds for
undisputed forks is bounded by the responder's chain read (the claim is checkable), the counted
close of each false claim, and the duplicate rule.

An acknowledgment is an unsigned reply. It binds only inside the requester: it cannot be shown to a
third party, cannot back a fraud proof and does not survive restart. Any
affirmative reply counts, which is harmless because it only records the responder against itself.
An acknowledgment is the settlement of one correlated request and is recorded under the fork the
requester asked about, so it cannot be replayed across forks. Records grow only with forks that are
really disputed on-chain. Each request for a new peer-fork pair can cost the responder one chain
read, bounded per identity by the duplicate and false-claim rules but not rate-limited
([`OQ-6-4JPNE5` (P2P gossip rate limiting)](../open-questions.md#oq-6-4jpne5)). A malformed request costs no penalty while a well-formed false claim
spends one of the sender's retries; this inverted severity is part of the failure-outcome policy in
[`OQ-34-FY08V2` (RPC boundary decisions)](../open-questions.md#oq-34-fy08v2). Whoever uploads a dispute controls when the round starts, so a participant
can time one to a victim's outage; the counted close bounds the victim's cost to retries, and
safety is unaffected because dispute and reduction data are on-chain.

## Verification and test plan

### Requirement test matrix

| Plan item                                               | Requirements / invariants                                          | Setup and stimulus                                                                            | Expected result                                                                                         | Required permutations                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| <a id="req-dack-1-eseggg.t1"></a>`REQ-DACK-1-ESEGGG.T1` | [`REQ-DACK-1-ESEGGG`](dispute-acknowledgment.md#req-dack-1-eseggg) | Run rounds normally, repeat requests for the same fork, and answer a fork twice.              | Single round per fork per pair; duplicates in either direction are violations with their consequences.  | <a id="req-dack-1-eseggg.t1.p1"></a>`REQ-DACK-1-ESEGGG.T1.P1` — normal round; <a id="req-dack-1-eseggg.t1.p2"></a>`REQ-DACK-1-ESEGGG.T1.P2` — duplicate request violation; <a id="req-dack-1-eseggg.t1.p3"></a>`REQ-DACK-1-ESEGGG.T1.P3` — duplicate answer violation; <a id="req-dack-1-eseggg.t1.p4"></a>`REQ-DACK-1-ESEGGG.T1.P4` — distinct forks are distinct rounds; <a id="req-dack-1-eseggg.t1.p5"></a>`REQ-DACK-1-ESEGGG.T1.P5` — a repeated round trigger for an already-asked fork starts no second round and the recorded acknowledgments stand. |
| <a id="req-dack-2-mjzenj.t1"></a>`REQ-DACK-2-MJZENJ.T1` | [`REQ-DACK-2-MJZENJ`](dispute-acknowledgment.md#req-dack-2-mjzenj) | Complete rounds, then replace transports and reconnect.                                       | Records persist by identity across churn on both sides.                                                 | <a id="req-dack-2-mjzenj.t1.p1"></a>`REQ-DACK-2-MJZENJ.T1.P1` — bilateral recording; <a id="req-dack-2-mjzenj.t1.p2"></a>`REQ-DACK-2-MJZENJ.T1.P2` — record survives transport upgrade; <a id="req-dack-2-mjzenj.t1.p3"></a>`REQ-DACK-2-MJZENJ.T1.P3` — record survives reconnect.                                                                                                                                                                                                                                                                           |
| <a id="req-ifd-2-13862z.t1"></a>`REQ-IFD-2-13862Z.T1`   | [`REQ-IFD-2-13862Z`](dispute-acknowledgment.md#req-ifd-2-13862z)   | Request acknowledgment for a fork that the chain shows disputed and for one that it does not. | Verified forks are recorded then acknowledged; a false claim takes a counted close and records nothing. | <a id="req-ifd-2-13862z.t1.p1"></a>`REQ-IFD-2-13862Z.T1.P1` — only a fork verified disputed is acknowledged; a false claim takes a counted close of the requester, no blacklist.                                                                                                                                                                                                                                                                                                                                                                             |

## Future Work

_Non-normative._ Split honest-unavailable from refusing responders below the bound (a grace round
before the counted close — the [`DEF-5-E8TP9N`](../../audit/open-findings.md#def-5-e8tp9n) fault taxonomy); consider carrying compact dispute references in the request so a lagging
responder can verify without its own chain round trip; signed acknowledgments, making dead-fork
building portable evidence; binding each request to the node's own channel and keying records by
channel and fork; pruning acknowledgment records once a fork's successor finalizes.
