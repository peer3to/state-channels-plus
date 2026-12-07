# Time Model

> **Agent status:** Maintained reverse-engineered draft.
> **Engineer verification:** Pending.
> **Status:** Draft; pending engineer verification.
> **Scope:** Defines the implementation-neutral time model behavior, assumptions, constraints, security properties, and black-box test plan.
> **Related:** [../concepts/state-machines.md](./state-machines.md) (`_tx.header.timestamp`
> is the only time a state machine may read),
> [../concepts/history-and-commitments.md](./history-and-commitments.md) (where
> timestamps live in the data model), [disputes.md](../disputes/disputes.md) (timeout reduction),
> [fraud-proofs.md](../disputes/fraud-proofs.md) (`InvalidTimestamp` enforcement),
> [../security/trust-model.md](../security/trust-model.md) (RPC trust behind chain reads).

## Contents

- [Purpose and authoritative chain time](#1-purpose-and-authoritative-chain-time)
- [Estimated chain time: the Clock](#2-estimated-chain-time-the-clock)
- [Timing windows are configuration trade-offs](#3-timing-windows-are-configuration-trade-offs)
- [Authoring timestamps](#4-authoring-timestamps)
- [From local impression to objective claim](#5-from-local-impression-to-objective-claim)
- [Assumptions and constraints](#assumptions-and-constraints)
- [Security considerations](#security-considerations)
- [Requirements and invariants](#requirements-and-invariants)
- [Verification and test plan](#verification-and-test-plan)
- [Future Work](#future-work)

## 1. Purpose and authoritative chain time

**Purpose & observable contract.**

- **[`REQ-TIME-1-FM4651`](time.md#req-time-1-fm4651)** — The connected blockchain's time is authoritative for the protocol. Local wall
  clocks are not a source of truth: no protocol decision (timeout, timestamp validity, window
  expiry) may rest on a wall-clock reading that has not been anchored to chain time.

Every timing rule in the system is ultimately expressed against chain-observable quantities:
block timestamps of the underlying chain, timestamps carried in signed protocol artifacts
(transaction headers, snapshots), and the on-chain observation times bound into
`postBlockCalldata` commitments. A participant's wall clock is only an implementation aid for
estimating chain time between chain reads.

**Assumptions & dependencies.** Chain time is only as good as the participant's view of the
chain: an unavailable, lagging, or dishonest RPC endpoint skews the estimate. This is part of the
RPC trust assumption ([../security/trust-model.md](../security/trust-model.md)), not a separate
one.

## 2. Estimated chain time: the Clock

Each participant tracks an **estimated chain time** and uses it as its local protocol clock.

- The local protocol clock is `wallClock + clockAdjustmentSeconds`
  (`Clock.getTimeInSeconds()`).
- On initialization (`Clock.init`, called once at runtime-host start
  (P2pRuntimeHost) and again only if the
  provider is replaced), `syncClock`:
    1. Reads the latest block and computes
       `difference = latestBlock.timestamp − wallClock`.
    2. Computes `averageBlockTime` over up to the last 10 block intervals, never the genesis one
       (`(latest.timestamp − past.timestamp) / n`, `n = min(height − 1, 10)`); a chain at height 1
       or below measures 0.
    3. When `averageBlockTime` is 0 (a fresh chain), adopts `difference` directly. When
       `|difference| ≤ averageBlockTime`, keeps the wall clock. Otherwise the head may be stale (a
       stalled chain or RPC node serves an old head, and nothing tells the two apart): the
       adjustment becomes `difference`, and the start waits up to two average block times, and at
       most 10 s, for a new block, whose check (below) replaces it. When no block comes in that time (a stalled
       chain, or a chain that mines only on demand), the head's adjustment stands; it runs behind
       chain time, the safe side, until the next block.
- **Block checks.** From initialization until its runtime releases the provider (or a replacement
  provider takes over), the Clock checks every new block the provider announces:
  `difference = block.timestamp − (wallClock at the announcement + adjustment)`. With
  `tolerance = max(averageBlockTime, 1 s)`, it adds `difference` to the adjustment when
  `difference > tolerance` (the clock is behind a time the chain already holds) or
  `difference < −2 · tolerance` (the clock is ahead of a block just made). A late announcement
  makes a block look older than it is, hence the wider backward margin. A failed block read leaves
  the check to the next block.
- **Never backward.** For one provider's session, `Clock.getTimeInSeconds()` never returns less
  than a value it returned before: a backward correction holds the time the clock showed at the
  correction until `wallClock + adjustment` passes it. A forward correction is a jump. A
  replacement Clock (a new provider) starts its own sequence.
- **Isolated executor.** A contract executor in its own thread has no Clock: the runtime sends it
  the adjustment and the held time when it configures it and at every correction, and the
  executor reads `max(held time, wallClock + adjustment)`, never less than a time it read before.
- `Clock.getBlockchainTime()` bypasses the estimate and reads the chain head directly; the off-chain participant
  uses it where an authoritative read is worth an RPC round trip (e.g. before join deadlines in
  JoinChannelService, and to
  double-check apparent timeouts in participant state manager).

**Bias and lag, by construction.** The estimate is aligned to the chain head's _timestamp_, which
itself trails real time by up to roughly one block interval, and block checks correct it only past
one average block time forward or two back. The estimate therefore deliberately runs behind wall-clock "now" and is only
accurate to a band of about one block interval. This lag is a feature for safety-side decisions
(a participant is less likely to falsely judge a peer late) and a cost for responsiveness.

- **[`REQ-TIME-2-VG94S7`](time.md#req-time-2-vg94s7)** — Each honest participant MUST keep its local protocol clock within the
  specified skew bound of chain time, normally by estimating from recent block timestamps.
  Timing windows (§3) are dimensioned assuming this bound holds for honest participants.
- **[`REQ-TIME-7-P2RMVT`](time.md#req-time-7-p2rmvt)** — A runtime's estimated chain time MUST follow the blocks it sees arrive, so
  runtimes of one chain agree for their whole session whenever they started: a runtime MUST NOT
  keep the adjustment of a head it cannot tell is fresh when a new block arrives within its start's
  wait; it MUST correct the adjustment against new blocks for the rest of the session; and its
  clock MUST NOT run backward.

The margins are decided (the clock model below): one block interval to judge the start's head
stale and to move forward, two to move back. Measuring them is Future Work.

**Clock model ([`OQ-SPEC-CLOCK-1-Z8TBFE` (Keeping runtime clocks in agreement over a session)](../open-questions.md#oq-spec-clock-1-z8tbfe), resolved 2026-12-03 by Luke):** the
clock re-syncs on every new block (event-driven), takes its start adjustment from a fresh block,
and never runs backward ([`REQ-TIME-7-P2RMVT`](time.md#req-time-7-p2rmvt)). Consequences:

- A runtime started while its chain or RPC node stalls runs behind chain time by the head's age
  only until the next block arrives; afterwards it agrees with the runtimes started earlier.
- When chain time drifts from wall time during a session, every runtime follows the drift within
  one tolerance forward and two backward.
- Clock-skew rejection in the handshake and its retry and suspension policy are unchanged: they
  keep the shared-time assumption and bound handshake replay. A runtime still skewed when it
  handshakes (its chain stalled longer than the start's wait, and no block came before the peer's
  retries ran out) is suspended as before.
- A correction moves deadlines that are measured on the local clock. A forward jump moves the
  clock onto a time the chain already holds, so a deadline it passes has passed on chain as well;
  a backward one holds the clock still, so no local window opens again.
- An isolated contract executor follows every correction and the hold, so it reads the runtime
  clock's time within one second
  ([`REQ-RUNTIME-6-6F4SSM` (Cross-context clock equivalence)](../runtime/execution.md#req-runtime-6-6f4ssm)).

**Open question:** there is no explicitly specified **maximum clock skew** number for honest
participants. The protocol requires "within about one average chain block time of the chain
head timestamp", and the protocol windows (§3) absorb the rest. An explicit bound, chosen and
validated empirically, is required before the timing model can be declared complete.

## 3. Timing windows are configuration trade-offs

Four windows are fixed at manager deployment
(StateChannelManagerProxy
deployment configuration; mirrored in the off-chain participant as
`TimeConfig`):

| Window              | Default (s) | Role                                                                                                                              |
| ------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `p2pTime`           | 15          | How far a block's timestamp may advance past its predecessor's relevant timestamp; the per-turn authoring budget.                 |
| `agreementTime`     | 5           | How long peers subjectively allow for a block to arrive and gather signatures before treating the p2p path as stalled.            |
| `chainFallbackTime` | 30          | Extra budget to reach the chain (post calldata) once the p2p path has stalled.                                                    |
| `evidenceTime`      | 30          | Dispute evidence window; also granted as extra grace to a fork's first block (`firstBlockGrace`: height 0 gets `+ evidenceTime`). |

These are deliberate trade-offs, not derived constants. Tighter windows improve responsiveness
and shorten the exposure to stalling peers, but raise the false-failure rate under network delay,
block-timestamp variation, and clock skew; looser windows reduce false failures but slow every
time-dependent recovery path (timeouts, disputes, settlement).

- **[`REQ-TIME-3-MT1MMF`](time.md#req-time-3-mt1mmf)** — Deployments MUST treat the window values and the clock-skew bound as explicit
  configuration with the trade-off above; the windows MUST be large relative to the maximum
  honest clock skew and the chain's block-time variance.

Sizing `evidenceTime` (guidance, not a requirement): it should cover an honest auditor's whole
kill, because an invalid dispute that no honest auditor kills inside the kill period survives into
the reduction. That work is the audit, building the auditor's own dispute, estimating and sending the
transaction, and waiting for inclusion, so `evidenceTime` should exceed that work under the expected
load plus a margin of a few block times. On a 12 second block chain the 30 second default leaves
about one block of margin.

**Open question:** the default values (15/5/30/30 seconds) are development defaults and have not
been empirically validated under representative delay, skew, reorganization, and block-production
conditions. Exact production values are unresolved.

## 4. Authoring timestamps

When authoring, the off-chain participant stamps the transaction header with the estimated chain time
(`timestamp: Clock.getTimeInSeconds()` in
LocalP2pSigner.sendTransaction), then clamps it
into the objectively valid range before signing
(the corresponding participant-state operation):

- at least the local estimate plus 1 second of execution allowance,
- at least the previous block's (or genesis snapshot's) timestamp (monotonicity),
- at most `previousRelevantTimestamp + firstBlockGrace + p2pTime` (the objective ceiling, §5.2).

An honest author with a correctly synced clock therefore cannot produce a timestamp that is
objectively invalid; the clamp converts clock error into using the boundary value instead.

## 5. From local impression to objective claim

A participant's immediate judgment that an event is "on time" or "late" is **local and
fallible**: it depends on its own estimated clock and on when the network delivered the event. A
recorded timestamp becomes an **objective protocol claim** only when it is validated against the
chain-time rules and tolerances below — rules whose inputs (signed predecessor timestamps,
snapshot timestamps, on-chain posting times) any party and the chain itself can check.

- **[`REQ-TIME-4-83V27Z`](time.md#req-time-4-83v27z)** — Every timeout, fraud proof, and slashing condition MUST be defined over
  objectively validatable timestamps only. A subjective timeliness assessment MAY gate local
  behavior (stop signing, escalate, requeue) but MUST NOT be slashable evidence by itself.

The implementation separates the two explicitly
(the corresponding block-validation operation labels
each check `objective` or `subjective`).

### 5.1 Subjective checks (local gates, never slashable)

- Arrival window: a block whose `|now − block.timestamp| > agreementTime` (by the local estimated
  clock) is treated as `NOT_ENOUGH_TIME` under normal execution — the peer declines to build the
  p2p agreement on it and the fallback path takes over. This is explicitly fallible: a slow
  network or a skewed local clock produces the same observation as a late author.

### 5.2 Objective timestamp validity (fraud-provable)

The on-chain rule
(fraud-proof verifier.\_hasInvalidTimestamp,
evaluated by building the same proof and calling the adjudicator on the chain, never on the local mirror):

**First block of a fork (height 0),** linked to the genesis snapshot:

```
valid  ⇔  genesis.timestamp ≤ ts ≤ genesis.timestamp + evidenceTime + p2pTime
```

**Height > 0,** linked to the previous block:

```
valid  ⇔  previousBlock.timestamp ≤ ts ≤ relevantTimestamp + p2pTime
```

where `relevantTimestamp` is:

1. `previousBlock.timestamp`, if the author had signed the previous block
   (**forfeit-of-extra-time**: a participant who attested to the predecessor cannot claim they
   saw it late); otherwise
2. the on-chain observation timestamp bound into the previous block's `postBlockCalldata`
   commitment, if one exists (the proof must supply the pre-image matching
   `keccak256(abi.encode(signedBlock, postingTime))`); otherwise
3. `previousBlock.timestamp`.

The off-chain participant-side counterpart of rule 2 is
Block.getRelevantTimestamp: if the next author signed the
block, its own timestamp governs; otherwise `max(onChainTimestamp, timestamp)`. Before accusing,
the validator attempts to recover the previous block's on-chain timestamp from chain events so it
never builds a fraud proof from incomplete timing data
(the corresponding block-validation operation). The recovery comes first: the chain reads the previous block's on-chain timestamp from the proof it is given and cannot prove an invalid timestamp when that value is unknown (zero), so a validator that asked before recovering would let an invalid block pass undisputed. When the previous block's on-chain timestamp is unknown and the chain holds that block's calldata commitment, the validator recovers the calldata, records the timestamp on the block and in storage, and only then asks the chain; when the chain holds no commitment it asks at once. A timestamp the recovery makes valid is accepted, and one it leaves invalid is disputed ([`REQ-TIME-4-83V27Z`](time.md#req-time-4-83v27z)).

**Boundary behavior (normative, as specified):** both bounds are inclusive — the adjudicator flags
fraud only for `ts < lower` or `ts > upper`, so a timestamp exactly at either bound is valid.

**Late on-chain posting** is objectively checkable too: a block whose calldata was posted on-chain
later than

```
previousRelevantTimestamp + firstBlockGrace + p2pTime + agreementTime + chainFallbackTime
```

is invalid (`OnChainPostTiming.TOO_LATE`), while posting exactly at the deadline is on time
(inclusive boundary; covered by a dedicated unit test).

**Where the posting time is read.** A block received within `agreementTime` of the local estimated
clock (`|now − block.timestamp| ≤ agreementTime`) whose on-chain posting timestamp is not already
stored is not looked up on chain: it is treated as not posted and the subjective in-time check
(§5.1) accepts it. A stored on-chain posting timestamp is still checked, so `TOO_LATE` still
disputes. A block received outside `agreementTime` (a late arrival, a replay) has its posting
looked up as before, and an on-time posting is persisted. The read cannot change the verdict of a
block received in time: once the objective check passed, `block.timestamp ≤ R + grace + p2pTime`,
with `R` the previous relevant timestamp and `grace` the `firstBlockGrace`; received in time,
`now ≤ block.timestamp + agreementTime`; a post that already exists has an on-chain timestamp no
later than the chain head, which is at most `now + d`, where `d` is how far the chain head can run
ahead of the local estimated clock. `TOO_LATE` needs a posting later than
`R + grace + p2pTime + agreementTime + chainFallbackTime`, which is impossible while
`d < chainFallbackTime`. Peers therefore cannot disagree because of the skip. A post made late
after the block was accepted is judged by the chain event synchronization as before.

### 5.3 Timeouts and slashing boundaries

Unavailability claims carry their own time floor: a `Timeout` names the participant, the block
height, and a `minTimeStamp` before which the claim is invalid. The off-chain participant schedules its
timeout attempts from estimated chain time and waits out `minTimeStamp` before submitting
(participant state manager); premature or otherwise invalid
claims are themselves fraud-provable (`TimeoutTooEarly`, `TimeoutCalldataPosted`, and the other
`Timeout*` dispute fraud proofs — see [fraud-proofs.md](../disputes/fraud-proofs.md), and
[disputes.md](../disputes/disputes.md) for timeout precedence in reduction).

**Open question:** the exact boundary comparisons of the `Timeout*` dispute-fraud-proof rules
(inclusive vs. exclusive at `minTimeStamp`, and how `minTimeStamp` must be derived from the timed
out block's predecessor timestamps) are not yet specified here; they must be reverse-engineered
from
DisputeFraudProofFacet
and stated normatively before the dispute documents are approved.

**Open question:** underlying-chain timestamp quality is assumed but unquantified: block
timestamps are miner/validator-controlled within consensus bounds, and the protocol windows
must dominate that manipulation margin on the target chain. The acceptable chains and their
timestamp-manipulation bounds are unspecified.

## Assumptions and constraints

The time model assumes a live chain whose timestamp rules and finality are acceptable for the deployment, an
RPC view that eventually reflects that chain, bounded clock-estimation error, and configured windows larger
than expected chain inclusion, observation, network, and processing delays. Local wall time is never objective
evidence. Timestamp comparisons must define inclusive/exclusive boundaries, overflow behavior, stale reads,
reorganizations, and the maximum supported skew.

The clock model ([`REQ-TIME-7-P2RMVT`](time.md#req-time-7-p2rmvt)) assumes the provider announces new blocks soon after they are made
(a subscription, or polling much faster than the block time): the delay between a block and its
announcement counts as clock error. A chain that makes no block on its own (automine, manual
seal) leaves a start on a stale head behind chain time until its next block.

The skip of the posting lookup for a block received in time (§5.2) assumes `d < chainFallbackTime`,
where `d` is how far the chain head can run ahead of the local estimated clock; this is
[`REQ-TIME-3-MT1MMF`](time.md#req-time-3-mt1mmf) (windows dominate skew) applied to
`chainFallbackTime`. A deployment that breaks it can accept a block that was posted too late.

## Security considerations

Time controls when data may be posted, disputes mature, timeouts become valid, and penalties can be applied.
Threats include dishonest/lagging RPC views, miner/validator timestamp latitude, boundary off-by-one errors,
future timestamps, stale estimates, integer overflow, delayed inclusion, and treating subjective local delay as
slashable evidence. Tests must vary authoritative and estimated time independently and prove that subjective
checks only gate local behavior while objective claims use chain-verifiable values.

Block checks give the RPC node more influence over the clock than a single read at start: a node
that serves future timestamps moves the clock forward at its next block, and one that announces
old blocks as new moves it back after two tolerances. Both stay inside the RPC trust assumption,
since the same node already set the adjustment at start and feeds every chain read. A wrong clock
gates only local behavior: on-chain timeouts, disputes and deadlines are checked against block
timestamps.

The hold makes one bad forward block outlast the honest blocks after it: a block D seconds in the
future moves the clock D seconds forward, the next honest block moves the adjustment back, and the
clock then stands still for about D seconds until the wall clock catches up. During that time the
runtime's local deadlines (join deadlines, turn and timeout checks), its block-timestamp acceptance
window and its handshake times read the frozen time. This stays inside the RPC trust assumption;
bounding a single forward step or the length of a hold would be a separate decision.

An `evidenceTime` too short for the honest kill (see the sizing guidance in §3) lets an invalid
dispute survive into the reduction: an auditor slower than expected (a heavily loaded host,
back-to-back disputes) or inclusion delayed by fees, congestion or censorship makes the honest kill
land after the kill period ends. No mechanism enforces the sizing; it is a deployment choice.

## Requirements and invariants

**<a id="req-time-1-fm4651"></a>`REQ-TIME-1-FM4651`.** Chain time is authoritative; wall clocks are not a source of truth

**<a id="req-time-2-vg94s7"></a>`REQ-TIME-2-VG94S7`.** Honest participants keep estimated chain time within the skew bound (estimated from recent block timestamps)

**<a id="req-time-3-mt1mmf"></a>`REQ-TIME-3-MT1MMF`.** Window values and skew bound are explicit configuration trade-offs; windows dominate honest skew

**<a id="req-time-4-83v27z"></a>`REQ-TIME-4-83V27Z`.** Timeouts/fraud proofs/slashing use only objectively validated timestamps; subjective assessments gate local behavior only

**<a id="req-time-5-s9nqxk"></a>`REQ-TIME-5-S9NQXK`.** Every local contract execution observes the runtime's current estimated chain time (§2) as ambient `block.timestamp`, read at call time so it keeps advancing; an isolated executor receives the Clock's adjustment and held time at initialization, at every correction and at a Clock replacement, and reads `max(held time, wallClock + adjustment)` from its own wall clock. This is the time that manager and protocol views defined against current time (kill periods, evidence windows) see in the local mirror. State-machine transitions stay deterministic: they MUST use `_tx.header.timestamp` and MUST NOT read ambient `block.timestamp`.

**<a id="req-time-6-61c1ev"></a>`REQ-TIME-6-61C1EV`.** The turn hook passes the runtime's current estimated chain time (§2) next to the turn's start timestamp, both on that clock, so an application measures the turn's elapsed time as their difference and never reads its own wall clock as chain time.

**<a id="req-time-7-p2rmvt"></a>`REQ-TIME-7-P2RMVT`.** A runtime's estimated chain time follows the blocks it sees arrive: a fresh start adjustment, block checks for the session, never backward

## Verification and test plan

Required by this specification:

- **Honest clock skew:** peers whose wall clocks disagree within the assumed bound must reach
  agreement with no false escalations; just beyond the bound, only subjective gates may fire.
  required downstream coverage.
- **Delayed observation:** a valid block delivered late must fail only subjective checks, never
  produce an `InvalidTimestamp` proof. Partially covered by the calldata-recovery unit tests;
  no dedicated delayed-delivery scenario. `gap`.
- **Adversarial timestamps:** authors stamping maximally early/late, exactly at bounds, and one
  second past bounds, off-chain and on-chain consistently. Partially covered (see above);
  boundary-exact cases exist for the posting deadline but not systematically for every rule.
  `gap`.
- **Near-threshold disagreement:** two honest peers observing an event on opposite sides of a
  window boundary must converge (through the objective rules or the dispute path) without either
  being slashed. required downstream coverage.
- **Clock estimation accuracy:** syncClock behavior under irregular block times, chain
  reorganizations, and lagging RPC endpoints. required downstream coverage. Stalled heads at
  start and block checks during the session are planned in [`REQ-TIME-7-P2RMVT.T1`](time.md#req-time-7-p2rmvt.t1).

### Requirement test matrix

Each row is a planned black-box test obligation, not an additional specification requirement. The requirement remains the authority. Execute the row through public protocol inputs from every applicable pre-state defined by this document. Every required permutation has a stable `P1`…`PN` suffix under its plan item. The list is exhaustive unless it explicitly says that boundary or pairwise representatives are sufficient; an omitted permutation needs an engineer-approved rationale.

| Plan item                                               | Requirements / invariants                        | Setup and stimulus                                                                                                                                                                                           | Expected result                                                                                                                                                                                                                                                                                                  | Required permutations                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| <a id="req-time-1-fm4651.t1"></a>`REQ-TIME-1-FM4651.T1` | [`REQ-TIME-1-FM4651`](time.md#req-time-1-fm4651) | Use the applicable black-box method in the verification strategy above; exercise the behavior through public inputs without implementation internals.                                                        | Chain time is authoritative; wall clocks are not a source of truth                                                                                                                                                                                                                                               | <a id="req-time-1-fm4651.t1.p1"></a>`REQ-TIME-1-FM4651.T1.P1` — valid case<br><a id="req-time-1-fm4651.t1.p2"></a>`REQ-TIME-1-FM4651.T1.P2` — correct identity and signature<br><a id="req-time-1-fm4651.t1.p3"></a>`REQ-TIME-1-FM4651.T1.P3` — before deadline<br><a id="req-time-1-fm4651.t1.p4"></a>`REQ-TIME-1-FM4651.T1.P4` — direct invalid/opposite case<br><a id="req-time-1-fm4651.t1.p5"></a>`REQ-TIME-1-FM4651.T1.P5` — wrong-identity signature<br><a id="req-time-1-fm4651.t1.p6"></a>`REQ-TIME-1-FM4651.T1.P6` — missing signature<br><a id="req-time-1-fm4651.t1.p7"></a>`REQ-TIME-1-FM4651.T1.P7` — duplicate signature<br><a id="req-time-1-fm4651.t1.p8"></a>`REQ-TIME-1-FM4651.T1.P8` — forged signature<br><a id="req-time-1-fm4651.t1.p9"></a>`REQ-TIME-1-FM4651.T1.P9` — membership-boundary signer<br><a id="req-time-1-fm4651.t1.p10"></a>`REQ-TIME-1-FM4651.T1.P10` — at deadline<br><a id="req-time-1-fm4651.t1.p11"></a>`REQ-TIME-1-FM4651.T1.P11` — after deadline<br><a id="req-time-1-fm4651.t1.p12"></a>`REQ-TIME-1-FM4651.T1.P12` — maximum honest skew                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| <a id="req-time-5-s9nqxk.t1"></a>`REQ-TIME-5-S9NQXK.T1` | [`REQ-TIME-5-S9NQXK`](time.md#req-time-5-s9nqxk) | Execute a contract returning `block.timestamp` through the inline and the isolated executor under a non-zero clock adjustment, and read it again after a second.                                             | Both values match the runtime Clock within the one-second sampling boundary and advance.                                                                                                                                                                                                                         | <a id="req-time-5-s9nqxk.t1.p1"></a>`REQ-TIME-5-S9NQXK.T1.P1` — inline executor; <a id="req-time-5-s9nqxk.t1.p2"></a>`REQ-TIME-5-S9NQXK.T1.P2` — Node isolated executor; <a id="req-time-5-s9nqxk.t1.p3"></a>`REQ-TIME-5-S9NQXK.T1.P3` — browser isolated executor; <a id="req-time-5-s9nqxk.t1.p4"></a>`REQ-TIME-5-S9NQXK.T1.P4` — Node isolated executor after a forward block correction; <a id="req-time-5-s9nqxk.t1.p5"></a>`REQ-TIME-5-S9NQXK.T1.P5` — Node isolated executor after a backward block correction, held like the runtime clock.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| <a id="req-time-6-61c1ev.t1"></a>`REQ-TIME-6-61C1EV.T1` | [`REQ-TIME-6-61C1EV`](time.md#req-time-6-61c1ev) | Advance a real channel with every runtime's clock held a fixed non-zero offset ahead of the host wall clock, and observe every `onTurn` on the main-thread runtime events.                                   | Each turn carries a numeric start and current chain time whose difference is the just-started turn's elapsed time, within the one-second sampling boundary and the turn time; the current chain time matches the runtime clock within the sampling boundary and differs from the host wall clock by that offset. | <a id="req-time-6-61c1ev.t1.p1"></a>`REQ-TIME-6-61C1EV.T1.P1` — inline runtime; <a id="req-time-6-61c1ev.t1.p2"></a>`REQ-TIME-6-61C1EV.T1.P2` — SDK worker runtime.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| <a id="req-time-7-p2rmvt.t1"></a>`REQ-TIME-7-P2RMVT.T1` | [`REQ-TIME-7-P2RMVT`](time.md#req-time-7-p2rmvt) | Start the Clock on a private chain whose head is fresh or stale, then mine blocks at chosen timestamps; at system level, start one runtime behind an RPC node whose head stopped, then let the node recover. | The adjustment follows the rules of §2 (start wait, forward and backward margins, release); `getTimeInSeconds` never decreases; the late runtime handshakes and matches with no suspension.                                                                                                                      | <a id="req-time-7-p2rmvt.t1.p1"></a>`REQ-TIME-7-P2RMVT.T1.P1` — a head within one block interval of the wall clock at start keeps the wall clock, with no wait<br><a id="req-time-7-p2rmvt.t1.p2"></a>`REQ-TIME-7-P2RMVT.T1.P2` — a stale head at start and a new block within the start's wait: the adjustment comes from the new block<br><a id="req-time-7-p2rmvt.t1.p3"></a>`REQ-TIME-7-P2RMVT.T1.P3` — a stale head at start and no block within two block intervals: the start ends at the bound with the head's adjustment<br><a id="req-time-7-p2rmvt.t1.p4"></a>`REQ-TIME-7-P2RMVT.T1.P4` — the first new block after a stale start moves the clock forward onto chain time<br><a id="req-time-7-p2rmvt.t1.p5"></a>`REQ-TIME-7-P2RMVT.T1.P5` — a new block within the tolerance of the clock leaves the adjustment<br><a id="req-time-7-p2rmvt.t1.p6"></a>`REQ-TIME-7-P2RMVT.T1.P6` — a new block more than two tolerances behind the clock moves the adjustment back while the clock holds the time it showed at the correction<br><a id="req-time-7-p2rmvt.t1.p7"></a>`REQ-TIME-7-P2RMVT.T1.P7` — after the provider is released, new blocks leave the adjustment<br><a id="req-time-7-p2rmvt.t1.p8"></a>`REQ-TIME-7-P2RMVT.T1.P8` — system: a runtime started on an RPC node serving a head older than the agreement window agrees with an earlier runtime once the node recovers, and the two match through the lobby without a suspension<br><a id="req-time-7-p2rmvt.t1.p9"></a>`REQ-TIME-7-P2RMVT.T1.P9` — a new block exactly one tolerance ahead of the clock leaves the adjustment, one second more moves it forward<br><a id="req-time-7-p2rmvt.t1.p10"></a>`REQ-TIME-7-P2RMVT.T1.P10` — a new block exactly two tolerances behind the clock leaves the adjustment, one second more moves it back<br><a id="req-time-7-p2rmvt.t1.p11"></a>`REQ-TIME-7-P2RMVT.T1.P11` — on a chain with no measured block time the tolerance is one second<br><a id="req-time-7-p2rmvt.t1.p12"></a>`REQ-TIME-7-P2RMVT.T1.P12` — the held clock moves again once the adjusted wall clock passes the held time<br><a id="req-time-7-p2rmvt.t1.p13"></a>`REQ-TIME-7-P2RMVT.T1.P13` — a failed block read neither corrects the adjustment nor ends the start's wait; the next block does<br><a id="req-time-7-p2rmvt.t1.p14"></a>`REQ-TIME-7-P2RMVT.T1.P14` — a new block during a stale start ends the start well before its bound<br><a id="req-time-7-p2rmvt.t1.p15"></a>`REQ-TIME-7-P2RMVT.T1.P15` — a stale start whose two block intervals are longer than 10 s ends at 10 s with the head's adjustment<br><a id="req-time-7-p2rmvt.t1.p16"></a>`REQ-TIME-7-P2RMVT.T1.P16` — system: a runtime whose first RPC node's head stopped before the start, while a second node announces new blocks, agrees with an earlier runtime |
| <a id="req-time-2-vg94s7.t1"></a>`REQ-TIME-2-VG94S7.T1` | [`REQ-TIME-2-VG94S7`](time.md#req-time-2-vg94s7) | Use the applicable black-box method in the verification strategy above; exercise the behavior through public inputs without implementation internals.                                                        | Honest participants keep estimated chain time within the skew bound (estimated from recent block timestamps)                                                                                                                                                                                                     | <a id="req-time-2-vg94s7.t1.p1"></a>`REQ-TIME-2-VG94S7.T1.P1` — valid case<br><a id="req-time-2-vg94s7.t1.p2"></a>`REQ-TIME-2-VG94S7.T1.P2` — correct identity and signature<br><a id="req-time-2-vg94s7.t1.p3"></a>`REQ-TIME-2-VG94S7.T1.P3` — before deadline<br><a id="req-time-2-vg94s7.t1.p4"></a>`REQ-TIME-2-VG94S7.T1.P4` — direct invalid/opposite case<br><a id="req-time-2-vg94s7.t1.p5"></a>`REQ-TIME-2-VG94S7.T1.P5` — wrong-identity signature<br><a id="req-time-2-vg94s7.t1.p6"></a>`REQ-TIME-2-VG94S7.T1.P6` — missing signature<br><a id="req-time-2-vg94s7.t1.p7"></a>`REQ-TIME-2-VG94S7.T1.P7` — duplicate signature<br><a id="req-time-2-vg94s7.t1.p8"></a>`REQ-TIME-2-VG94S7.T1.P8` — forged signature<br><a id="req-time-2-vg94s7.t1.p9"></a>`REQ-TIME-2-VG94S7.T1.P9` — membership-boundary signer<br><a id="req-time-2-vg94s7.t1.p10"></a>`REQ-TIME-2-VG94S7.T1.P10` — at deadline<br><a id="req-time-2-vg94s7.t1.p11"></a>`REQ-TIME-2-VG94S7.T1.P11` — after deadline<br><a id="req-time-2-vg94s7.t1.p12"></a>`REQ-TIME-2-VG94S7.T1.P12` — maximum honest skew                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| <a id="req-time-3-mt1mmf.t1"></a>`REQ-TIME-3-MT1MMF.T1` | [`REQ-TIME-3-MT1MMF`](time.md#req-time-3-mt1mmf) | Use the applicable black-box method in the verification strategy above; exercise the behavior through public inputs without implementation internals.                                                        | Window values and skew bound are explicit configuration trade-offs; windows dominate honest skew                                                                                                                                                                                                                 | <a id="req-time-3-mt1mmf.t1.p1"></a>`REQ-TIME-3-MT1MMF.T1.P1` — valid case<br><a id="req-time-3-mt1mmf.t1.p2"></a>`REQ-TIME-3-MT1MMF.T1.P2` — before deadline<br><a id="req-time-3-mt1mmf.t1.p3"></a>`REQ-TIME-3-MT1MMF.T1.P3` — zero value<br><a id="req-time-3-mt1mmf.t1.p4"></a>`REQ-TIME-3-MT1MMF.T1.P4` — static review of every named alternative<br><a id="req-time-3-mt1mmf.t1.p5"></a>`REQ-TIME-3-MT1MMF.T1.P5` — direct invalid/opposite case<br><a id="req-time-3-mt1mmf.t1.p6"></a>`REQ-TIME-3-MT1MMF.T1.P6` — at deadline<br><a id="req-time-3-mt1mmf.t1.p7"></a>`REQ-TIME-3-MT1MMF.T1.P7` — after deadline<br><a id="req-time-3-mt1mmf.t1.p8"></a>`REQ-TIME-3-MT1MMF.T1.P8` — maximum honest skew<br><a id="req-time-3-mt1mmf.t1.p9"></a>`REQ-TIME-3-MT1MMF.T1.P9` — exact balance/boundary value<br><a id="req-time-3-mt1mmf.t1.p10"></a>`REQ-TIME-3-MT1MMF.T1.P10` — one beyond boundary<br><a id="req-time-3-mt1mmf.t1.p11"></a>`REQ-TIME-3-MT1MMF.T1.P11` — maximum value<br><a id="req-time-3-mt1mmf.t1.p12"></a>`REQ-TIME-3-MT1MMF.T1.P12` — conservation check<br><a id="req-time-3-mt1mmf.t1.p13"></a>`REQ-TIME-3-MT1MMF.T1.P13` — omitted category<br><a id="req-time-3-mt1mmf.t1.p14"></a>`REQ-TIME-3-MT1MMF.T1.P14` — changed assumption                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| <a id="req-time-4-83v27z.t1"></a>`REQ-TIME-4-83V27Z.T1` | [`REQ-TIME-4-83V27Z`](time.md#req-time-4-83v27z) | Use the applicable black-box method in the verification strategy above; exercise the behavior through public inputs without implementation internals.                                                        | Timeouts/fraud proofs/slashing use only objectively validated timestamps; subjective assessments gate local behavior only                                                                                                                                                                                        | <a id="req-time-4-83v27z.t1.p1"></a>`REQ-TIME-4-83V27Z.T1.P1` — valid case<br><a id="req-time-4-83v27z.t1.p2"></a>`REQ-TIME-4-83V27Z.T1.P2` — before deadline<br><a id="req-time-4-83v27z.t1.p3"></a>`REQ-TIME-4-83V27Z.T1.P3` — new participant<br><a id="req-time-4-83v27z.t1.p4"></a>`REQ-TIME-4-83V27Z.T1.P4` — malformed input<br><a id="req-time-4-83v27z.t1.p5"></a>`REQ-TIME-4-83V27Z.T1.P5` — direct invalid/opposite case<br><a id="req-time-4-83v27z.t1.p6"></a>`REQ-TIME-4-83V27Z.T1.P6` — at deadline<br><a id="req-time-4-83v27z.t1.p7"></a>`REQ-TIME-4-83V27Z.T1.P7` — after deadline<br><a id="req-time-4-83v27z.t1.p8"></a>`REQ-TIME-4-83V27Z.T1.P8` — maximum honest skew<br><a id="req-time-4-83v27z.t1.p9"></a>`REQ-TIME-4-83V27Z.T1.P9` — existing participant<br><a id="req-time-4-83v27z.t1.p10"></a>`REQ-TIME-4-83V27Z.T1.P10` — removed participant<br><a id="req-time-4-83v27z.t1.p11"></a>`REQ-TIME-4-83V27Z.T1.P11` — slashed participant<br><a id="req-time-4-83v27z.t1.p12"></a>`REQ-TIME-4-83V27Z.T1.P12` — concurrent membership change<br><a id="req-time-4-83v27z.t1.p13"></a>`REQ-TIME-4-83V27Z.T1.P13` — adversarial input<br><a id="req-time-4-83v27z.t1.p14"></a>`REQ-TIME-4-83V27Z.T1.P14` — partial failure<br><a id="req-time-4-83v27z.t1.p15"></a>`REQ-TIME-4-83V27Z.T1.P15` — retry and recovery<br><a id="req-time-4-83v27z.t1.p16"></a>`REQ-TIME-4-83V27Z.T1.P16` — the previous block's calldata is on the chain but its on-chain timestamp is unknown: the validator recovers it first (one recovery), so the chain's timestamp check sees the posting time and a block valid under it is accepted and the timestamp is stored<br><a id="req-time-4-83v27z.t1.p17"></a>`REQ-TIME-4-83V27Z.T1.P17` — the previous block's calldata is recovered and the block is still invalid under the recovered posting time: the chain's check disputes it with an invalid-timestamp proof                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

## Future Work

_Non-normative._

- Empirically choose and validate the window defaults and an explicit maximum-skew constant under
  representative delay, skew, reorg, and block-production conditions (closes the §3 open
  question).
- Clock drift telemetry (the handshake already
  exchanges local times — InitHandshakeService
  — which could feed a cross-peer skew estimate without trusting peers).
- Check the decided sync margins (one block interval forward and for a stale head, two back)
  with measurements rather than intuition.
- Consider deriving per-chain window presets from observed block-time distributions instead of
  one global default.
