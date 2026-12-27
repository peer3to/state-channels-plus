# Cross-Layer Message Streams

> **Agent status:** Maintained reverse-engineered draft.
> **Engineer verification:** Pending.
> **Status:** Draft; pending engineer verification.
> **Scope:** Defines the implementation-neutral cross-layer message streams behavior, assumptions, constraints, security properties, and black-box test plan.

Related documents: [concepts/history-and-commitments.md](../protocol-model/history-and-commitments.md)
(snapshot commitment hierarchy), [protocol/disputes.md](../disputes/disputes.md) (forced inbound inclusion
as a dispute input; successor forks), [protocol/finality.md](../protocol-model/finality.md) (milestone finality
required by snapshot advance), [protocol/fraud-proofs.md](../disputes/fraud-proofs.md)
(`ForgedInboundMessageBlock`, `DisputeInvalidBalanceInvariant`),
[security/trust-model.md](../security/trust-model.md).

---

## Contents

- [Purpose and shared stream infrastructure](#1-purpose-and-shared-stream-infrastructure)
- [Withdrawal: incremental outbound processing during snapshot advance](#2-withdrawal-incremental-outbound-processing-during-snapshot-advance)
- [Spectate-before-join](#3-spectate-before-join)
- [Join and admission (inbound-stream consumer)](#4-join-and-admission-inbound-stream-consumer)
- [Exit, removal, and slashing (outbound-stream consumers)](#5-exit-removal-and-slashing-outbound-stream-consumers)
- [The channel-balance invariant](#6-the-channel-balance-invariant)
- [Assumptions and constraints](#assumptions-and-constraints)
- [Security considerations](#security-considerations)
- [Requirements and invariants](#requirements-and-invariants)
- [Verification and test plan](#verification-and-test-plan)
- [Future Work](#future-work)

## 1. Purpose and shared stream infrastructure

### 1.1 Purpose & observable contract

The channel and the base layer communicate exclusively through two **mirror-image,
general-purpose, ordered message streams**. They are _not_ join- and exit-specific special cases;
joins, top-ups, exits, withdrawals, removals, and slashes are consumers of the same machinery
(§§4–7).

- **Inbound stream (L1 → L2).** The base layer appends; the channel consumes. Carries `JOIN`
  messages today and is dispatched by type, so it can carry any base-layer-to-channel
  instruction (`the corresponding state-machine operation`
  routes unknown types to the integrator hook `_processCustomInboundMessage`).
- **Outbound stream (L2 → L1).** The channel appends; the base layer consumes. Carries `EXIT`
  messages today and is likewise dispatched by type
  (`the corresponding common adjudication operation`).

Each stream is a hash-linked chain of **message blocks**. In either direction, the destination
tracks its **processed source-stream tip**, verifies a supplied linked range from that tip to a
newer committed tip, applies the range in order, and advances its marker. The committed tips make
it possible to prove ordering, prevent replay and omission, and catch up incrementally.

**Message format:**

| Struct         | Fields                                                                        | Notes                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Message`      | `messageType`, `participant`, `balance`, `data`                               | `messageType` is a canonical hashed type identifier; standard join and exit identifiers derive from `JOIN_CHANNEL_MESSAGE` and `EXIT_CHANNEL_MESSAGE`. `data` is the canonical encoded payload (`JoinChannel` / `ExitChannel`). `balance` MUST equal the payload's balance.                                                                                                                      |
| `MessageBlock` | `previousBlockHash`, `blockHeight`, `messages[]`, `totalBalance`, `timestamp` | Block identity is `keccak256(abi.encode(messageBlock))`. `previousBlockHash` links to the parent (`bytes32(0)` at stream genesis). `blockHeight` increments by exactly 1 per block. `totalBalance` is the **running cumulative sum** of every message balance from stream genesis through this block — cumulative deposits on the inbound stream, cumulative withdrawals on the outbound stream. |

**Commitments.** A channel block commits to the inbound blocks it consumes by embedding them
(`Block.messageBlocks`). A state snapshot commits to both stream tips:
`SnapshotData.latestInboundMessageBlockHash/Height`, `latestOutboundMessageBlockHash/Height`,
plus the cumulative `totalDeposits` and `totalWithdrawals`. Dispute reduction outputs commit to
the same fields in the successor-fork genesis snapshot
(`the corresponding dispute-verification operation`).
The chain's own progress markers live in
`ChannelBalance` (`StateChannelManagerStorage`):
`latestInboundMessageBlockHash/Height`, `latestOutboundMessageBlockHeight`, `totalDeposits`,
`totalWithdrawals`.

### 1.2 Inbound stream

The base layer is the sole author of inbound blocks, so they need no signatures: existence in
chain storage is the proof of authenticity.

- **Append.** Each base-layer deposit (open, join, top-up) appends one block whose parent is the
  current inbound tip, whose height is the tip height plus one, and whose `totalBalance` is the
  previous deposit total plus each message balance under the balance algebra. The chain persists
  the block's link, height, timestamp, deposit total and JOIN participants under the full block's
  hash; the full block is in the event. A duplicate block is rejected, and the chain's inbound tip and deposit total advance
  ([`INV-MSG-1-36Y41Q`](cross-layer-messages.md#inv-msg-1-36y41q), [`INV-MSG-3-PCR3KT`](cross-layer-messages.md#inv-msg-3-pcr3kt)).
- **Consumption.** The channel's processed inbound tip is the one committed by its latest snapshot.
  A block author packages the pending inbound range into its next channel block; applying the block
  applies each message in order and rolls the deposit total forward to the last packaged block's
  `totalBalance`. Every packaged message MUST be processed successfully; only an exhausted execution
  budget may fail, and the author then packages fewer pending blocks
  ([`REQ-SM-12-J6QD9B`](../protocol-model/state-machines.md#req-sm-12-j6qd9b)).
- **Validation.** Every validator checks that the packaged inbound blocks chain from the previous
  snapshot's inbound tip (a break is an invalid state transition) and that every packaged block is
  persisted on chain (a fabricated block is provable fraud) ([`REQ-MSG-3-YY569F`](cross-layer-messages.md#req-msg-3-yy569f)).
- **Dispute anchor.** A dispute's claimed inbound tip equals the chain's inbound head at upload,
  in hash and height ([`REQ-MSG-2-7YAD1A`](cross-layer-messages.md#req-msg-2-7yad1a)), so a committed dispute's tip is always an ancestor of (or equal to) the later
  chain tip.
- **Pruning.** A snapshot advance on an open channel deletes the persisted inbound blocks below the
  new snapshot's tip and keeps the tip block, so its height stays readable for a later reduction, a
  dispute anchored at it and the next inbound block. Each advance deletes the blocks below its own
  tip; a tip kept by an earlier advance is deleted once a later advance has a newer tip. Closing the
  channel deletes the tip too. Where the tip block is pruned, the deposit total at that tip is the
  snapshot's committed `totalDeposits`.

### 1.3 Outbound stream

The channel is the author of outbound blocks; the base layer never stores them. It stores only its
processed tip and totals, and verifies a claimed range against a snapshot whose validity is
established separately (finality proof or finalized reduction, §2).

- **Append.** A channel block whose transitions emit outbound messages carries exactly one outbound
  block: parent is the previous snapshot's outbound tip, height plus one, and `totalBalance` is the
  previous withdrawal total plus the new message balances. The snapshot the block commits carries
  the new outbound tip. Dispute reduction appends at most one outbound block the same way, with a
  zero timestamp so the output is deterministic.
- **Range verification.** Between a lower and an upper snapshot, checks run in this order: hash
  linkage from the lower tip and height contiguity, then the final height and hash equal the upper
  snapshot's tip, and only then the sum of message balances equals the upper snapshot's
  `totalWithdrawals`. Each failed check rejects the range without reverting, so a forged range whose
  balances would overflow is rejected cleanly. A range authenticated by the upper tip whose balances
  overflow still reverts.
- **Duplicate skipping.** The already-processed prefix of a supplied range is dropped: blocks are
  discarded up to the first whose parent is the chain's processed tip. If nothing links to that tip,
  range verification decides; a fully processed range prunes to empty and verifies only when the
  tips already match ([`REQ-MSG-4-SC1FEX`](cross-layer-messages.md#req-msg-4-sc1fex)).
- **Processing.** First the whole range is counted: after each message
  `totalWithdrawals ≤ totalDeposits` holds ([`INV-MSG-4-6E5G7V`](cross-layer-messages.md#inv-msg-4-6e5g7v)), then the withdrawal total and processed
  height advance, a withdrawal event is emitted and the new snapshot is stored. Only then do the
  messages apply, in order: an `EXIT` releases funds through the application's withdrawal boundary.
  An outbound type other than `EXIT` is rejected and reverts the whole advance.

### 1.4 Incremental catch-up and batching

The recursive hash linkage permits incremental catch-up. If the base layer has processed outbound
tip _A_ and receives proof of a finalized snapshot committing to descendant tip _B_, it processes
the linked _A → B_ difference and advances its marker to _B_.

- **[`REQ-MSG-5-5XB7DB`](cross-layer-messages.md#req-msg-5-5xb7db) (batchability).** Catch-up MUST be splittable into smaller ranges without changing
  the result: processing _A → M_ then _M → B_ (via any intermediate committed snapshot _M_) MUST
  leave the same marker, totals, and consumer effects as processing _A → B_ at once.
  **For this protocol version:** supported operationally — `updateStateSnapshotSameFork` accepts any newer proven
  milestone snapshot as the upper bound and can be called repeatedly; `_pruneOutboundMessageBlocks`
  skips the already-processed prefix, so overlapping submissions are safe. There is no on-chain
  check that _forces_ full catch-up in one transaction; the snapshot chosen as upper bound defines
  the batch. No test exercises split-batch equivalence explicitly (required downstream coverage in traceability).
- **Atomicity.** A snapshot advance is atomic: any failure in range verification or message
  processing reverts the whole update (no partial marker progress within one transaction).
  Partial progress across transactions exists only at snapshot granularity ([`REQ-MSG-5-5XB7DB`](cross-layer-messages.md#req-msg-5-5xb7db)).
- **Ancestry proof.** Ordering/ancestry is proven by the hash-linked range itself, anchored at the
  chain's stored tip; the _authority_ of the upper tip comes from the snapshot's own proof path
  (milestone finality or finalized reduction, §2). A tip that is not a descendant of the processed
  tip cannot produce a verifying range (`ErrorOutboundMessageBlocksInvalid`).
- **Failure behavior.** Invalid ranges revert with `ErrorOutboundMessageBlocksInvalid` (outbound)
  or the structured `ErrorDisputeInboundMessageBlocksInvalid` diagnostics (inbound, in
  reduction). Reverts leave both markers untouched.

**Note (inbound height check).** `_verifyInboundMessageBlocks` checks height contiguity only
_between_ supplied blocks; the first supplied block's height is not checked against the lower
tip's height. Hash linkage makes the height redundant for ancestry, and the on-chain append
assigns heights canonically, so this is not exploitable on inbound data the chain itself
persisted. **Open question:** should the first-block height be bound to the lower snapshot for
defense in depth?

### 1.5 Assumptions, constraints & dependencies

- The state machine's `Balance` algebra (`addBalance`, `areBalancesEqual`,
  `isBalanceLesserThan`) is deterministic and total for all balances that enter either stream
  (see [concepts/state-machines.md](../protocol-model/state-machines.md)).
- Outbound-range processing depends on snapshot validity being established _before_
  `_updateStateSnapshot` runs (finality proof or finalized reduction — §2). The stream layer does
  not re-verify signatures.
- Inbound-block authenticity depends on the chain being the sole author (append happens only via
  `onlySelf`-guarded deposit paths).
- Consumer `withdraw` is integrator code; a reverting or `false`-returning withdraw blocks the
  entire snapshot advance (`ErrorWithdrawalFailed`, or `ErrorResidualWithdrawalFailed` for a closing
  channel's residual). The consumer also receives that residual as an exit to the zero address and
  must route it to a destination it owns ([`REQ-ENFSNAP-5-WY8M4P` (Close-out of a channel's residual)](../enforcement/snapshot-adoption.md#req-enfsnap-5-wy8m4p)). **Open question:** a malicious or broken
  consumer asset (e.g. a token that reverts on transfer to a specific address) can wedge the
  outbound stream for everyone; is per-message skip/quarantine needed?

### 1.6 Invariants

- **[`INV-MSG-1-36Y41Q`](cross-layer-messages.md#inv-msg-1-36y41q) (ordered, linked streams).** Each stream is a single hash-linked chain per channel
  with heights increasing by exactly 1; a message block's identity is
  `keccak256(abi.encode(block))`.
- **[`INV-MSG-2-PQ0T1K`](cross-layer-messages.md#inv-msg-2-pq0t1k) (no replay, no omission).** The destination processes each message block exactly
  once and in order: already-processed blocks are skipped (inbound: persistence guard; outbound:
  prefix pruning), and a range that omits or reorders blocks cannot verify against the committed
  tips.
- **[`INV-MSG-3-PCR3KT`](cross-layer-messages.md#inv-msg-3-pcr3kt) (cumulative totals).** `totalBalance` of the stream tip equals the balance-algebra
  sum of all message balances since stream genesis; on-chain `totalDeposits` /
  `totalWithdrawals` equal the tip totals of the processed prefixes. The one exception ends the
  channel: a zero-participant close then deletes the totals, pays the residual, an exit outside the outbound stream, and reports the
  final total in `WithdrawalsUpdated` ([`REQ-ENFSNAP-5-WY8M4P` (Close-out of a channel's residual)](../enforcement/snapshot-adoption.md#req-enfsnap-5-wy8m4p)).
- **[`INV-MSG-4-6E5G7V`](cross-layer-messages.md#inv-msg-4-6e5g7v) (withdrawals capped by deposits).** At every point of outbound processing,
  `totalWithdrawals ≤ totalDeposits` (`CantWithdrawMoreThanDeposits`).
- **[`INV-MSG-5-YC48R5`](cross-layer-messages.md#inv-msg-5-yc48r5) (marker monotonicity).** Processed tips only advance to descendants of the current
  tip; snapshot advance requires strictly newer snapshots (`isSnapshotNewer` /
  `RaceConditionBlockHeightTooOld`). The genesis stands for block zero, so a posted
  snapshot has at least height one.

### 1.7 Verification

---

## 2. Withdrawal: incremental outbound processing during snapshot advance

### 2.1 Purpose & observable contract

An `ExitChannel` is **not** submitted standalone. It is an outbound message inside the ordered
L2 → L1 stream, and it is _processed_ — funds released — only when the on-chain snapshot advances
past the outbound block that contains it. Producing an exit off-chain requires no finality;
finality (or a finalized dispute reduction) is required at the moment a snapshot is submitted
on-chain.

Two snapshot-advance paths exist:

1. **Same-fork update.** Prove the finality of a newer snapshot
   on the canonical fork: milestone proofs are verified against the current on-chain snapshot's
   threshold context, the new snapshot must be strictly newer, and its inbound tip must equal the
   chain's inbound head: a same-fork advance is blocked until the channel has consumed every
   pending inbound message.
   A post on a fork that has a dispute is refused, so the anchor of a disputed fork cannot move.
2. **Successor-fork update.** After a dispute reduces and its
   reduction challenge period expires, adopt the successor fork's genesis snapshot: the contract
   walks the reduced-result chain from the current on-chain fork, requiring each hop's challenge
   period to be expired, until it reaches the target fork; the submitted snapshot must be the
   genesis-shaped snapshot of that fork with the recorded genesis timestamp.

In **either** path, snapshot advancement compares the chain's processed outbound tip (current
snapshot) with the new snapshot's committed tip, prunes the already-processed prefix, verifies the
linked difference, advances the marker and withdrawal totals, stores the new snapshot, and only then
pays the new blocks (`EXIT` → consumer `withdraw`). When the new snapshot has no participants, the
same transaction also clears the channel before it pays. If a residual is left (deposits at the
snapshot's inbound head minus every withdrawal), it emits a second `WithdrawalsUpdated` with the
final total and, last, withdraws the residual as one exit to the zero address ([`REQ-ENFSNAP-5-WY8M4P` (Close-out of a channel's residual)](../enforcement/snapshot-adoption.md#req-enfsnap-5-wy8m4p)).

### 2.2 Snapshot-advance sequence

```mermaid
sequenceDiagram
    participant Submitter as Submitter (off-chain participant / anyone with the proof)
    participant SSF as StateSnapshotFacet (L1)
    participant SPF as state-proof verifier / DisputeWindows
    participant CF as ConsumerFacet

    Note over Submitter: holds newer snapshot S_new committing outbound tip B,<br/>plus the linked outbound range and the proof path
    Submitter->>SSF: updateStateSnapshotSameFork(milestoneProofs, snapshots, range)<br/>or updateStateSnapshotFork(S_new, range)
    alt same-fork path
        SSF->>SPF: verifyMilestones(fork, proofs, snapshots, S_current)
        SSF->>SSF: require S_new newer + inbound tip == chain inbound head
    else successor-fork path
        SSF->>SPF: walk reducedResult chain, require each<br/>reduce-challenge period expired, S_new is fork genesis
    end
    SSF->>SSF: prune range prefix already processed<br/>(old tip A = S_current.outbound tip)
    SSF->>SSF: verify linked range A -> B<br/>(hash links, heights, running totals)
    loop each new outbound message
        SSF->>SSF: totalWithdrawals += balance,<br/>require totalWithdrawals <= totalDeposits
    end
    SSF->>SSF: store S_new, advance outbound marker to B,<br/>at 0 participants clear the channel,<br/>and report the final total with a residual,<br/>emit WithdrawalsUpdated, StateSnapshotUpdated
    Note over SSF: every effect is stored: a recipient's code that calls<br/>the manager again meets the final state
    loop each new outbound message
        SSF->>CF: withdraw(ExitChannel) via withdrawAssetsComposable
        CF-->>SSF: assets released to participant
    end
    opt S_new has no participants and a non-zero residual
        SSF->>CF: withdraw(ExitChannel{address(0), residual}) via withdrawAssetsComposable
        CF-->>SSF: residual routed to the consumer's destination
    end
```

### 2.4 Verification

---

## 3. Spectate-before-join

### 3.1 Purpose & observable contract

Spectating is a **pre-commit synchronization mode, not an on-chain transaction**. A prospective
participant (or any observer) queries chain data, connects to channel peers, obtains the channel's
history proof, verifies it against the on-chain source of truth, verifies internal finality, and
replicates state — all without committing funds or incurring any channel obligation.

Spectating is **fail-closed**: there is exactly one successful synchronization outcome, and _any_
data-availability, validation, finality, or peer-behavior failure lets the
spectator abort with nothing at risk. An exhausted chain read is fatal
([`REQ-CHAINOBS-8-RD871G` (Exhausted chain read is fatal)](../runtime/chain-observation.md#req-chainobs-8-rd871g)). Aborting is a safe, expected outcome — it is not evidence
that a dispute is needed. No step of a spectator's sync sends an on-chain transaction: all contract
verification is read-only against the spectator's execution environment and chain provider.

**Early cooperation check.** Spectating doubles as a zero-commitment probe of the participant
set: it confirms the participants are cooperating _before_ the prospective joiner commits any
funds. That purpose fixes the consequence split for misbehavior observed while spectating:

- **Misbehavior of a participant or pending participant** (provable fraud, or junk carrying its
  signature or sent by it) → **abort the spectate entirely**. The participant set has already
  demonstrated non-cooperation while walking away is still free; the prospective joiner aborts
  early and goes to interact with someone else instead of committing funds to a channel that
  would misbehave after they were bonded to it.
- **Misbehavior of anyone else**, another spectator included →
  **drop the sender and keep spectating**. With several sources, each source is judged separately. A non-participant must never be able to force an
  abort — otherwise any outsider could deny channels new joiners.

The per-verdict consequences are specified in the spectating validation context
([block-processing.md](../block-progression/block-processing.md#validation-contexts-and-consequence-classes)).

**Requester flow.** A spectator sends a synchronization request identifying the channel and,
optionally, a pinned fork and height. A responder returns the reduced dispute-window chain from the on-chain
snapshot's fork to the tip fork (with the disputes, latest states, and inbound blocks needed to
re-run each reduction), the tip fork's genesis snapshot + encoded state, a `StateProof`
(milestones with the tail inside the last one), milestone snapshots, the latest finalized encoded state,
and the outbound message-block ranges covering on-chain tip → fork genesis → latest finalized
snapshot. The state proof is the responder's maintained proof
([`REQ-SP-8-FBJVPV`](../disputes/state-proofs.md#req-sp-8-fbjvpv)). The requester verifies the lineage, state proof and message ranges through the
[synchronization procedure](../peer-communication/synchronization.md#requester-algorithm-verification-before-effect) and replays
the unfinalized blocks through ordinary validation, all on a detached copy. Only a completely verified result is
merged into its canonical view. It does not simulate snapshot adoption.

**Races with the chain.** The proof is verified against the chain's snapshot at verification time. When a spectator can no longer follow the chain, it aborts and penalizes nobody ([`REQ-SYNC-9-NGJ447` (Spectator that cannot follow the chain)](../peer-communication/synchronization.md#req-sync-9-ngj447)).

### 3.3 Verification

[The synchronization owner](../peer-communication/synchronization.md) defines the ordered checks,
trusted starts, replay-state selection and failure consequences. Proof verification uses the
local-final and chain tiers. Lineage and channel balances remain anchored to chain
facts; successful sync creates no on-chain obligation for the requester.

Verification and tail replay run detached from the canonical view. A failure installs nothing of the proof.
Inbound messages verified against the chain are the exception: they are canonical and stay stored
([`REQ-MSGSTORE-1-6ME9D7` (Content-addressed store with tip tracking)](../storage/message-blocks.md#req-msgstore-1-6me9d7)). A spectator's
sync submits no transaction and creates no deposit or signing obligation, which is what makes it fail-closed
([`REQ-MSG-9-BFN9P5`](cross-layer-messages.md#req-msg-9-bfn9p5)).

---

## 4. Join and admission (inbound-stream consumer)

### 4.1 Purpose & observable contract

Joining expands the on-chain participant set and requires **unanimous authorization**: the joiner
signs the `JoinChannel`, and every currently eligible participant — snapshot participants ∪
pending participants, minus on-chain-slashed — must countersign
(`JoinChannelFacet._processJoinChannel`
via `verifyThresholdSigned`). Join admission is a current-state chain decision, not a proof about
history, so its set is the chain's live eligibility view — the same slash-excluding rule that
governs disputes — rather than the historical milestone agreement set defined by
[finality.md §6](../protocol-model/finality.md#6-the-three-finality-routes-and-the-exact-threshold). An on-chain-slashed participant MUST NOT be
able to block later admissions. The flow:

1. **Sync first (§3).** The joiner spectates to the latest proven state before committing funds.
2. **Collect signatures (off-chain).**
   `JoinChannelService.collectJoinChannelConfirmation`
   pins the expected on-chain snapshot hash and fork, signs the `JoinChannel`
   (`channelId`, `participant`, `deadlineTimestamp`, `balance`), and requests a signature from
   every threshold participant. Peers validate in `signJoinRequest`: requester's transport
   identity == joiner == signer of the join, channel matches, deadline not passed, and the local
   signer is in the threshold set. Its signature covers the encoded join together with the hash of the
   snapshot the peer reads on the chain, and the adjudicator counts it only for that snapshot
   ([`REQ-JOINSIG-1-D5P6WP` (Pinned-state authorization)](../peer-communication/join-authorization.md#req-joinsig-1-d5p6wp)). The per-request
   timeout is `min(agreementTime, deadline − chainTime)`.
3. **Submit + deposit (on-chain).** The joiner submits
   `joinChannel(confirmation, expectedSnapshotHash, expectedForkId)`; `msg.sender` must be the
   joiner. the adjudicator checks that the participant is not the zero address
   ([`REQ-ENFADM-5-4BC624`](../enforcement/admission-and-funds.md#req-enfadm-5-4bc624)), the deadline, the pinned snapshot/fork (race guards), that the joiner
   is not already in the threshold set, that the fork is not disputed, the joiner's signature,
   and the threshold signatures; then `depositAssetsComposable` appends a `JOIN` message block to the **inbound stream** (§1.2) and
   pulls the deposit through the application boundary, in one atomic step. Deposit
   acknowledgment on the base layer _is_ the production of the inbound message.
4. **Off-chain inclusion.** A block author packages the pending inbound block(s) into its next
   channel block; applying them runs `_joinChannel` on the state machine, which admits the member
   and credits the balance. From that block's snapshot on, the joiner is a snapshot participant. The joiner takes its seat when it accepts that
   block, before the block is final
   ([`REQ-LIF-18-RXK98D` (Membership follows accepted blocks)](lifecycle.md#req-lif-18-rxk98d)).
5. **Forced inclusion (fallback).** If prompt inclusion fails, the joiner forces it through the
   dispute game — forced inbound-message inclusion is one of the four dispute inputs
   (cross-ref [protocol/disputes.md](../disputes/disputes.md)). [`INV-MEMBERSHIP-PENDING-1-2H1T75` (Submitted joins are locally pending before acknowledgement)](../peer-communication/join-authorization.md#inv-membership-pending-1-2h1t75)
   defines when the joiner starts it. A join the chain never shows before its authorization
   expires ends, and the joiner returns to `SYNCED`. Reduction selects as the successor fork's inbound tip the
   chain's inbound head as of the dispute-window expiry (walking back past newer blocks) and
   applies the pending inbound blocks — including the join — to the output state
   (`the corresponding dispute-verification operation` / `reduceOutputToSnapshotData`).
   The successor-fork genesis therefore contains the joiner as a participant; from then on the
   joiner is covered by leader election and receives its authoring slot.

**Pending participants matter before inclusion.** `getPendingParticipants` derives joiners from
the `JOIN` participants recorded for each persisted inbound block that the channel's current
snapshot has not consumed: the walk from the inbound head stops at the snapshot's own inbound hash, so a join the
snapshot already applied (including the original participants' open joins) is never pending.
Reduction does not use this set for slash eligibility: it applies only slashes of participants of
the reduced latest state with its pending joins ([disputes.md §5](../disputes/disputes.md)), so a late reducer whose channel snapshot has
already moved past the slashed signers still computes the reduction already on chain.
Pending participants are already part of the slash-excluding eligibility set for later joins and
disputes (`getOnChainThresholdSet`, `canParticipateInDisputes`) even before any channel block
includes them.

**Top-up.** `topUpBalance` runs the same pipeline with `isTopUp = true`: the participant must
already exist, the fork must not be disputed (as for a join), and the resulting inbound `JOIN` message is
applied by `_joinChannel`, which — per its contract
(`the corresponding state-machine operation`) — adds a new
participant _or_ credits an existing participant's balance without changing membership.

**Deadline and concurrency.** The joiner chooses the join deadline; the base layer only rejects a
submission after it. Because every join pins the expected snapshot, any snapshot advance between
signature collection and submission invalidates the join, so concurrent admissions race.

### 4.3 Verification

---

## 5. Exit, removal, and slashing (outbound-stream consumers)

A normal state transition **may, but need not**, produce an outbound exit: application logic calls
`the corresponding state-machine operation` (or
`_addOutboundMessage` for other types), and the author packages the transition's outbound
messages into the block's outbound message block (§1.3). Producing the message requires no
finality; the exit becomes withdrawable when a snapshot committing to (or past) its outbound
block is adopted on-chain (§2).

Dispute-derived exits use the same stream: reduction applies slashes (`_slashParticipant`),
removals/timeouts and self-removals (`_removeParticipant`) to the output state and packages the
resulting `ExitChannel`s into one deterministic outbound block committed by the successor-fork
genesis snapshot (`_generateDisputeOutputState`). Normal exits, dispute-derived exits, and any
future outbound instruction are processed by the identical incremental mechanism — there is no
separate withdrawal transaction type.

Removal and slashing MUST record exits through the same observable outbound-message path. Removal
differs from slashing only in balance semantics: it may preserve the participant's full held
balance, while slashing applies the protocol-defined penalty ([`REQ-SM-8-8CHSQ8`](../protocol-model/state-machines.md#req-sm-8-8chsq8)).

---

## 6. The channel-balance invariant

### 6.1 Purpose

Channels grow, and a late joiner synchronizes from a finalized snapshot instead of replaying
history from genesis. Existing participants have verified every transition, so an inflated
balance could never get past an honest validator — but a _unanimous colluding_ participant set
can finalize any state it likes. Agreement alone does not prove economic soundness. Before
joining, depositing, or relying on a synced state, anyone must be able to verify that the
channel's **aggregate** claimed balance is backed by deposits minus withdrawals under the
application's balance algebra. The invariant is about aggregate accounting, not distribution:
it does not care whether Bob has 4 and Alice 6 or Bob 8 and Alice 2 — only that the total is 10.

**The attack it prevents:** colluding participants finalize a snapshot whose in-channel balances
sum to more than the channel controls, induce a newcomer to deposit, withdraw the real collateral
through valid-looking exits, and leave the newcomer holding an unpayable in-channel balance.

### 6.2 Definition

A claimed snapshot satisfies the invariant iff, under the application's balance algebra:

1. its state hash equals the hash of the supplied encoded state;
2. its `totalDeposits` equals the on-chain deposit total at the snapshot's inbound tip — deposits
   happen only on chain, so a snapshot cannot claim deposits the chain has not seen;
3. its `totalWithdrawals` is at least the on-chain processed withdrawal total — a snapshot cannot
   un-process a withdrawal the chain already paid out;
4. `totalDeposits == totalWithdrawals + totalStateBalance(state)`, the invariant proper
   ([`INV-MSG-6-1C22RD`](cross-layer-messages.md#inv-msg-6-1c22rd)); the integrator supplies the
   total state balance per balance model, and a composite or multi-asset model encodes the aggregate in
   its balance algebra.

Inputs are the snapshot data, its full encoded state, and inbound/outbound ranges connecting the
snapshot's tips to the chain; the ranges are verified before the invariant is evaluated. The
check needs only on-chain data plus those inputs, so any party can run it without trusting a
participant ([`REQ-MSG-12-1RRB0W`](cross-layer-messages.md#req-msg-12-1rrb0w)).

### 6.3 Where it is checked

- A spectator checks the latest finalized snapshot before joining and aborts on failure.
- A dispute whose proven latest finalized state violates the invariant is disproved by fraud proof
  and its disputer slashed.
- Whether a base-layer snapshot update or a join submission must also check it is undecided
  ([`OQ-19-Y8FDQX` (Channel-balance invariant enforcement points)](../../implementation/open-questions.md#oq-19-y8fdqx)); until then neither does, and a joiner is expected to have spectated first.

### 6.4 Verification

---

## Assumptions and constraints

Both streams assume canonical message encoding and hashing, persistent monotonic cursors, available message
pre-images, deterministic ordered processing, and a live base chain for forced inclusion and settlement. A
consumer may batch consecutive messages but may not skip, duplicate, reorder, or reinterpret them. Stream and
message sizes, participant counts, gas, storage, and catch-up latency are bounded by deployment limits that must
be made explicit. Retries and reconnects must resume from committed cursors without repeating effects.

## Security considerations

The streams cross the chain/channel trust boundary and carry value-affecting joins, top-ups, exits, removals,
slashes, and withdrawals. Threats include forged messages, commitment/pre-image mismatch, omission,
duplication, reordering, replay across channels/forks, stale cursors, partial batch failure, unavailable data,
and balance-invariant bypass. Verification must prove atomic cursor/effect updates, idempotent recovery where
specified, exact authorization and type dispatch, failure without partial value movement, and conservation
across concurrent inbound/outbound activity.

## Requirements and invariants

The join-authorization service constructs and signs a full-balance join request; the membership service alone
submits the first-join transaction and classifies its receipt. A successful receipt establishes
`PENDING_PARTICIPANT` and satisfies requested membership. Block acceptance later owns cooperative promotion to
`PARTICIPATING`; dispute and forced-inclusion owners remain available if cooperation stops. A pending or
participating top-up remains a membership-service transaction and cannot detach the committed runtime on
failure.

**<a id="inv-msg-1-36y41q"></a>`INV-MSG-1-36Y41Q`.** Each stream is one hash-linked chain per channel; heights +1; identity = `keccak256(abi.encode(block))`

**<a id="inv-msg-2-pq0t1k"></a>`INV-MSG-2-PQ0T1K`.** No replay, no omission: each block processed exactly once, in order

**<a id="inv-msg-3-pcr3kt"></a>`INV-MSG-3-PCR3KT`.** Tip `totalBalance` = cumulative sum of message balances; chain totals match processed prefixes, except that a zero-participant close reports a final withdrawal total that includes its residual, outside the stream ([`REQ-ENFSNAP-5-WY8M4P` (Close-out of a channel's residual)](../enforcement/snapshot-adoption.md#req-enfsnap-5-wy8m4p))

**<a id="inv-msg-4-6e5g7v"></a>`INV-MSG-4-6E5G7V`.** `totalWithdrawals ≤ totalDeposits` at every outbound processing step

**<a id="inv-msg-5-yc48r5"></a>`INV-MSG-5-YC48R5`.** Processed tips advance only to strictly newer descendants

**<a id="inv-msg-6-1c22rd"></a>`INV-MSG-6-1C22RD`.** Balance invariant: `totalDeposits == totalWithdrawals + getTotalStateBalance(state)` with chain-anchored deposits/withdrawals; it holds for every snapshot of an open channel, and the residual a zero-participant close withdraws is that last state's balance, after which the closed channel keeps no snapshot to check ([`REQ-ENFSNAP-5-WY8M4P` (Close-out of a channel's residual)](../enforcement/snapshot-adoption.md#req-enfsnap-5-wy8m4p))

**<a id="req-msg-1-ay3a77"></a>`REQ-MSG-1-AY3A77`.** Snapshots MUST commit both stream tips + totals; dispute outputs likewise

**<a id="req-msg-2-7yad1a"></a>`REQ-MSG-2-7YAD1A`.** A dispute's claimed inbound tip MUST be an ancestor of the chain tip with matching height

**<a id="req-msg-3-yy569f"></a>`REQ-MSG-3-YY569F`.** Packaged inbound blocks MUST chain from the previous snapshot tip and exist on-chain; fabrication is provable fraud

**<a id="req-msg-4-sc1fex"></a>`REQ-MSG-4-SC1FEX`.** Outbound processing MUST verify the linked range and skip the processed prefix before consuming

**<a id="req-msg-5-5xb7db"></a>`REQ-MSG-5-5XB7DB`.** Catch-up MUST be batchable into smaller ranges with identical results

**<a id="req-msg-6-mznqam"></a>`REQ-MSG-6-MZNQAM`.** Snapshot advance MUST require finality (same-fork) or finalized reduction + expired challenge period (successor fork)

**<a id="req-msg-7-q40q3r"></a>`REQ-MSG-7-Q40Q3R`.** Same-fork advance MUST consume all pending inbound messages

**<a id="req-msg-8-n1ecj5"></a>`REQ-MSG-8-N1ECJ5`.** Exits MUST be withdrawable only through snapshot advance (no standalone submission)

**<a id="req-msg-9-bfn9p5"></a>`REQ-MSG-9-BFN9P5`.** Spectating MUST be fail-closed: any failure aborts with no funds or obligations at risk

**<a id="req-msg-10-7js45q"></a>`REQ-MSG-10-7JS45Q`.** Joining MUST carry the joiner's signature plus the full threshold set's signatures, pinned to an expected snapshot/fork

**<a id="req-msg-11-vs3zgc"></a>`REQ-MSG-11-VS3ZGC`.** A deposited-but-unincluded joiner MUST be able to force inclusion via the dispute game and then be covered by leader election

**<a id="req-msg-12-1rrb0w"></a>`REQ-MSG-12-1RRB0W`.** Anyone MUST be able to verify the balance invariant trustlessly for a claimed snapshot, using only on-chain data plus the snapshot's state and linked stream ranges

## Verification and test plan

The per-mechanism verification paragraphs above define required behavior. The complete plan additionally needs
black-box cases for empty/single/maximum batches, duplicate and missing indices, out-of-order delivery,
reconnect/retry after every durable boundary, malformed/unknown message types, concurrent join/withdrawal,
forced inclusion, snapshot advancement, partial failure, and one-above-limit rejection. Each case must assert
the ordered message commitment, cursor, state-machine effect, balance conservation, emitted chain effect, and
absence of duplicate effects. Existing tests must be mapped to those cases; every unmapped permutation remains
required downstream coverage in the verification layer.

### Requirement test matrix

Each row is a planned black-box test obligation, not an additional specification requirement. The requirement remains the authority. Execute the row through public protocol inputs from every applicable pre-state defined by this document. Every required permutation has a stable `P1`…`PN` suffix under its plan item. The list is exhaustive unless it explicitly says that boundary or pairwise representatives are sufficient; an omitted permutation needs an engineer-approved rationale.

| Plan item                                               | Requirements / invariants                                        | Setup and stimulus                                                                                                                                    | Expected result                                                                                                                                                                                                                                                                                                                       | Required permutations                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| <a id="inv-msg-1-36y41q.t1"></a>`INV-MSG-1-36Y41Q.T1`   | [`INV-MSG-1-36Y41Q`](cross-layer-messages.md#inv-msg-1-36y41q)   | Use the applicable black-box method in the verification strategy above; exercise the behavior through public inputs without implementation internals. | Each stream is one hash-linked chain per channel; heights +1; identity = `keccak256(abi.encode(block))`                                                                                                                                                                                                                               | <a id="inv-msg-1-36y41q.t1.p1"></a>`INV-MSG-1-36Y41Q.T1.P1` — valid case<br><a id="inv-msg-1-36y41q.t1.p4"></a>`INV-MSG-1-36Y41Q.T1.P4` — direct invalid/opposite case<br><a id="inv-msg-1-36y41q.t1.p2"></a>`INV-MSG-1-36Y41Q.T1.P2` — matching commitment<br><a id="inv-msg-1-36y41q.t1.p5"></a>`INV-MSG-1-36Y41Q.T1.P5` — mismatched commitment<br><a id="inv-msg-1-36y41q.t1.p6"></a>`INV-MSG-1-36Y41Q.T1.P6` — predecessor snapshot<br><a id="inv-msg-1-36y41q.t1.p7"></a>`INV-MSG-1-36Y41Q.T1.P7` — genesis snapshot<br><a id="inv-msg-1-36y41q.t1.p8"></a>`INV-MSG-1-36Y41Q.T1.P8` — stale fork<br><a id="inv-msg-1-36y41q.t1.p9"></a>`INV-MSG-1-36Y41Q.T1.P9` — foreign fork<br><a id="inv-msg-1-36y41q.t1.p3"></a>`INV-MSG-1-36Y41Q.T1.P3` — correct identity/signature<br><a id="inv-msg-1-36y41q.t1.p10"></a>`INV-MSG-1-36Y41Q.T1.P10` — wrong identity/signature<br><a id="inv-msg-1-36y41q.t1.p11"></a>`INV-MSG-1-36Y41Q.T1.P11` — missing identity/signature<br><a id="inv-msg-1-36y41q.t1.p12"></a>`INV-MSG-1-36Y41Q.T1.P12` — duplicate identity/signature<br><a id="inv-msg-1-36y41q.t1.p13"></a>`INV-MSG-1-36Y41Q.T1.P13` — forged identity/signature<br><a id="inv-msg-1-36y41q.t1.p14"></a>`INV-MSG-1-36Y41Q.T1.P14` — membership boundary<br><a id="inv-msg-1-36y41q.t1.p15"></a>`INV-MSG-1-36Y41Q.T1.P15` — a join persists its inbound block under the full block's hash; the same block with an altered message is absent                                                                                                                                                                                                                                                                                                             |
| <a id="inv-msg-2-pq0t1k.t1"></a>`INV-MSG-2-PQ0T1K.T1`   | [`INV-MSG-2-PQ0T1K`](cross-layer-messages.md#inv-msg-2-pq0t1k)   | Use the applicable black-box method in the verification strategy above; exercise the behavior through public inputs without implementation internals. | No replay, no omission: each block processed exactly once, in order                                                                                                                                                                                                                                                                   | <a id="inv-msg-2-pq0t1k.t1.p1"></a>`INV-MSG-2-PQ0T1K.T1.P1` — valid case<br><a id="inv-msg-2-pq0t1k.t1.p3"></a>`INV-MSG-2-PQ0T1K.T1.P3` — direct invalid/opposite case<br><a id="inv-msg-2-pq0t1k.t1.p2"></a>`INV-MSG-2-PQ0T1K.T1.P2` — duplicate delivery<br><a id="inv-msg-2-pq0t1k.t1.p4"></a>`INV-MSG-2-PQ0T1K.T1.P4` — replay of processed block<br><a id="inv-msg-2-pq0t1k.t1.p5"></a>`INV-MSG-2-PQ0T1K.T1.P5` — omitted block<br><a id="inv-msg-2-pq0t1k.t1.p6"></a>`INV-MSG-2-PQ0T1K.T1.P6` — reordered blocks<br><a id="inv-msg-2-pq0t1k.t1.p7"></a>`INV-MSG-2-PQ0T1K.T1.P7` — concurrent delivery                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| <a id="inv-msg-3-pcr3kt.t1"></a>`INV-MSG-3-PCR3KT.T1`   | [`INV-MSG-3-PCR3KT`](cross-layer-messages.md#inv-msg-3-pcr3kt)   | Use the applicable black-box method in the verification strategy above; exercise the behavior through public inputs without implementation internals. | Tip `totalBalance` = cumulative sum of message balances; chain totals match processed prefixes, except that a zero-participant close deletes the stored totals and its last `WithdrawalsUpdated` also counts the residual ([`REQ-ENFSNAP-5-WY8M4P`](../enforcement/snapshot-adoption.md#req-enfsnap-5-wy8m4p))                        | <a id="inv-msg-3-pcr3kt.t1.p1"></a>`INV-MSG-3-PCR3KT.T1.P1` — valid case<br><a id="inv-msg-3-pcr3kt.t1.p3"></a>`INV-MSG-3-PCR3KT.T1.P3` — direct invalid/opposite case<br><a id="inv-msg-3-pcr3kt.t1.p2"></a>`INV-MSG-3-PCR3KT.T1.P2` — zero balance<br><a id="inv-msg-3-pcr3kt.t1.p4"></a>`INV-MSG-3-PCR3KT.T1.P4` — exact balance boundary<br><a id="inv-msg-3-pcr3kt.t1.p5"></a>`INV-MSG-3-PCR3KT.T1.P5` — one beyond boundary<br><a id="inv-msg-3-pcr3kt.t1.p6"></a>`INV-MSG-3-PCR3KT.T1.P6` — maximum value<br><a id="inv-msg-3-pcr3kt.t1.p7"></a>`INV-MSG-3-PCR3KT.T1.P7` — conservation check                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| <a id="inv-msg-4-6e5g7v.t1"></a>`INV-MSG-4-6E5G7V.T1`   | [`INV-MSG-4-6E5G7V`](cross-layer-messages.md#inv-msg-4-6e5g7v)   | Use the applicable black-box method in the verification strategy above; exercise the behavior through public inputs without implementation internals. | `totalWithdrawals ≤ totalDeposits` at every outbound processing step                                                                                                                                                                                                                                                                  | <a id="inv-msg-4-6e5g7v.t1.p1"></a>`INV-MSG-4-6E5G7V.T1.P1` — valid case<br><a id="inv-msg-4-6e5g7v.t1.p3"></a>`INV-MSG-4-6E5G7V.T1.P3` — direct invalid/opposite case<br><a id="inv-msg-4-6e5g7v.t1.p2"></a>`INV-MSG-4-6E5G7V.T1.P2` — zero balance<br><a id="inv-msg-4-6e5g7v.t1.p4"></a>`INV-MSG-4-6E5G7V.T1.P4` — exact balance boundary<br><a id="inv-msg-4-6e5g7v.t1.p5"></a>`INV-MSG-4-6E5G7V.T1.P5` — one beyond boundary<br><a id="inv-msg-4-6e5g7v.t1.p6"></a>`INV-MSG-4-6E5G7V.T1.P6` — maximum value<br><a id="inv-msg-4-6e5g7v.t1.p7"></a>`INV-MSG-4-6E5G7V.T1.P7` — conservation check                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| <a id="inv-msg-5-yc48r5.t1"></a>`INV-MSG-5-YC48R5.T1`   | [`INV-MSG-5-YC48R5`](cross-layer-messages.md#inv-msg-5-yc48r5)   | Use the applicable black-box method in the verification strategy above; exercise the behavior through public inputs without implementation internals. | Processed tips advance only to strictly newer descendants                                                                                                                                                                                                                                                                             | <a id="inv-msg-5-yc48r5.t1.p1"></a>`INV-MSG-5-YC48R5.T1.P1` — valid case<br><a id="inv-msg-5-yc48r5.t1.p3"></a>`INV-MSG-5-YC48R5.T1.P3` — direct invalid/opposite case<br><a id="inv-msg-5-yc48r5.t1.p2"></a>`INV-MSG-5-YC48R5.T1.P2` — matching commitment<br><a id="inv-msg-5-yc48r5.t1.p4"></a>`INV-MSG-5-YC48R5.T1.P4` — mismatched commitment<br><a id="inv-msg-5-yc48r5.t1.p5"></a>`INV-MSG-5-YC48R5.T1.P5` — predecessor snapshot<br><a id="inv-msg-5-yc48r5.t1.p6"></a>`INV-MSG-5-YC48R5.T1.P6` — genesis snapshot<br><a id="inv-msg-5-yc48r5.t1.p7"></a>`INV-MSG-5-YC48R5.T1.P7` — stale fork<br><a id="inv-msg-5-yc48r5.t1.p8"></a>`INV-MSG-5-YC48R5.T1.P8` — foreign fork                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| <a id="inv-msg-6-1c22rd.t1"></a>`INV-MSG-6-1C22RD.T1`   | [`INV-MSG-6-1C22RD`](cross-layer-messages.md#inv-msg-6-1c22rd)   | Use the applicable black-box method in the verification strategy above; exercise the behavior through public inputs without implementation internals. | Balance invariant: `totalDeposits == totalWithdrawals + getTotalStateBalance(state)` with chain-anchored deposits/withdrawals for every snapshot of an open channel; a zero-participant close withdraws the last state's balance as the residual ([`REQ-ENFSNAP-5-WY8M4P`](../enforcement/snapshot-adoption.md#req-enfsnap-5-wy8m4p)) | <a id="inv-msg-6-1c22rd.t1.p1"></a>`INV-MSG-6-1C22RD.T1.P1` — valid case<br><a id="inv-msg-6-1c22rd.t1.p3"></a>`INV-MSG-6-1C22RD.T1.P3` — direct invalid/opposite case<br><a id="inv-msg-6-1c22rd.t1.p2"></a>`INV-MSG-6-1C22RD.T1.P2` — zero balance<br><a id="inv-msg-6-1c22rd.t1.p4"></a>`INV-MSG-6-1C22RD.T1.P4` — exact balance boundary<br><a id="inv-msg-6-1c22rd.t1.p5"></a>`INV-MSG-6-1C22RD.T1.P5` — one beyond boundary<br><a id="inv-msg-6-1c22rd.t1.p6"></a>`INV-MSG-6-1C22RD.T1.P6` — maximum value<br><a id="inv-msg-6-1c22rd.t1.p7"></a>`INV-MSG-6-1C22RD.T1.P7` — conservation check                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| <a id="req-msg-1-ay3a77.t1"></a>`REQ-MSG-1-AY3A77.T1`   | [`REQ-MSG-1-AY3A77`](cross-layer-messages.md#req-msg-1-ay3a77)   | Use the applicable black-box method in the verification strategy above; exercise the behavior through public inputs without implementation internals. | Snapshots MUST commit both stream tips + totals; dispute outputs likewise                                                                                                                                                                                                                                                             | <a id="req-msg-1-ay3a77.t1.p1"></a>`REQ-MSG-1-AY3A77.T1.P1` — valid case<br><a id="req-msg-1-ay3a77.t1.p4"></a>`REQ-MSG-1-AY3A77.T1.P4` — direct invalid/opposite case<br><a id="req-msg-1-ay3a77.t1.p2"></a>`REQ-MSG-1-AY3A77.T1.P2` — matching commitment<br><a id="req-msg-1-ay3a77.t1.p5"></a>`REQ-MSG-1-AY3A77.T1.P5` — mismatched commitment<br><a id="req-msg-1-ay3a77.t1.p6"></a>`REQ-MSG-1-AY3A77.T1.P6` — predecessor snapshot<br><a id="req-msg-1-ay3a77.t1.p7"></a>`REQ-MSG-1-AY3A77.T1.P7` — genesis snapshot<br><a id="req-msg-1-ay3a77.t1.p8"></a>`REQ-MSG-1-AY3A77.T1.P8` — stale fork<br><a id="req-msg-1-ay3a77.t1.p9"></a>`REQ-MSG-1-AY3A77.T1.P9` — foreign fork<br><a id="req-msg-1-ay3a77.t1.p3"></a>`REQ-MSG-1-AY3A77.T1.P3` — malformed input<br><a id="req-msg-1-ay3a77.t1.p10"></a>`REQ-MSG-1-AY3A77.T1.P10` — adversarial input<br><a id="req-msg-1-ay3a77.t1.p11"></a>`REQ-MSG-1-AY3A77.T1.P11` — partial failure<br><a id="req-msg-1-ay3a77.t1.p12"></a>`REQ-MSG-1-AY3A77.T1.P12` — retry and recovery                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| <a id="req-msg-2-7yad1a.t1"></a>`REQ-MSG-2-7YAD1A.T1`   | [`REQ-MSG-2-7YAD1A`](cross-layer-messages.md#req-msg-2-7yad1a)   | Use the applicable black-box method in the verification strategy above; exercise the behavior through public inputs without implementation internals. | A dispute's claimed inbound tip MUST be an ancestor of the chain tip with matching height                                                                                                                                                                                                                                             | <a id="req-msg-2-7yad1a.t1.p1"></a>`REQ-MSG-2-7YAD1A.T1.P1` — valid case<br><a id="req-msg-2-7yad1a.t1.p4"></a>`REQ-MSG-2-7YAD1A.T1.P4` — direct invalid/opposite case<br><a id="req-msg-2-7yad1a.t1.p2"></a>`REQ-MSG-2-7YAD1A.T1.P2` — matching commitment<br><a id="req-msg-2-7yad1a.t1.p5"></a>`REQ-MSG-2-7YAD1A.T1.P5` — mismatched commitment<br><a id="req-msg-2-7yad1a.t1.p6"></a>`REQ-MSG-2-7YAD1A.T1.P6` — predecessor snapshot<br><a id="req-msg-2-7yad1a.t1.p7"></a>`REQ-MSG-2-7YAD1A.T1.P7` — genesis snapshot<br><a id="req-msg-2-7yad1a.t1.p8"></a>`REQ-MSG-2-7YAD1A.T1.P8` — stale fork<br><a id="req-msg-2-7yad1a.t1.p9"></a>`REQ-MSG-2-7YAD1A.T1.P9` — foreign fork<br><a id="req-msg-2-7yad1a.t1.p3"></a>`REQ-MSG-2-7YAD1A.T1.P3` — malformed input<br><a id="req-msg-2-7yad1a.t1.p10"></a>`REQ-MSG-2-7YAD1A.T1.P10` — adversarial input<br><a id="req-msg-2-7yad1a.t1.p11"></a>`REQ-MSG-2-7YAD1A.T1.P11` — partial failure<br><a id="req-msg-2-7yad1a.t1.p12"></a>`REQ-MSG-2-7YAD1A.T1.P12` — retry and recovery                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| <a id="req-msg-3-yy569f.t1"></a>`REQ-MSG-3-YY569F.T1`   | [`REQ-MSG-3-YY569F`](cross-layer-messages.md#req-msg-3-yy569f)   | Use the applicable black-box method in the verification strategy above; exercise the behavior through public inputs without implementation internals. | Packaged inbound blocks MUST chain from the previous snapshot tip and exist on-chain; fabrication is provable fraud                                                                                                                                                                                                                   | <a id="req-msg-3-yy569f.t1.p1"></a>`REQ-MSG-3-YY569F.T1.P1` — valid case<br><a id="req-msg-3-yy569f.t1.p4"></a>`REQ-MSG-3-YY569F.T1.P4` — direct invalid/opposite case<br><a id="req-msg-3-yy569f.t1.p2"></a>`REQ-MSG-3-YY569F.T1.P2` — matching commitment<br><a id="req-msg-3-yy569f.t1.p5"></a>`REQ-MSG-3-YY569F.T1.P5` — mismatched commitment<br><a id="req-msg-3-yy569f.t1.p6"></a>`REQ-MSG-3-YY569F.T1.P6` — predecessor snapshot<br><a id="req-msg-3-yy569f.t1.p7"></a>`REQ-MSG-3-YY569F.T1.P7` — genesis snapshot<br><a id="req-msg-3-yy569f.t1.p8"></a>`REQ-MSG-3-YY569F.T1.P8` — stale fork<br><a id="req-msg-3-yy569f.t1.p9"></a>`REQ-MSG-3-YY569F.T1.P9` — foreign fork<br><a id="req-msg-3-yy569f.t1.p3"></a>`REQ-MSG-3-YY569F.T1.P3` — malformed input<br><a id="req-msg-3-yy569f.t1.p10"></a>`REQ-MSG-3-YY569F.T1.P10` — adversarial input<br><a id="req-msg-3-yy569f.t1.p11"></a>`REQ-MSG-3-YY569F.T1.P11` — partial failure<br><a id="req-msg-3-yy569f.t1.p12"></a>`REQ-MSG-3-YY569F.T1.P12` — retry and recovery<br><a id="req-msg-3-yy569f.t1.p13"></a>`REQ-MSG-3-YY569F.T1.P13` — a reduction after a snapshot advance that pruned the inbound history keeps the chain's inbound height, so the next inbound block chains from the reduced snapshot tip                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| <a id="req-msg-4-sc1fex.t1"></a>`REQ-MSG-4-SC1FEX.T1`   | [`REQ-MSG-4-SC1FEX`](cross-layer-messages.md#req-msg-4-sc1fex)   | Use the applicable black-box method in the verification strategy above; exercise the behavior through public inputs without implementation internals. | Outbound processing MUST verify the linked range and skip the processed prefix before consuming                                                                                                                                                                                                                                       | <a id="req-msg-4-sc1fex.t1.p1"></a>`REQ-MSG-4-SC1FEX.T1.P1` — valid case<br><a id="req-msg-4-sc1fex.t1.p3"></a>`REQ-MSG-4-SC1FEX.T1.P3` — direct invalid/opposite case<br><a id="req-msg-4-sc1fex.t1.p2"></a>`REQ-MSG-4-SC1FEX.T1.P2` — matching commitment<br><a id="req-msg-4-sc1fex.t1.p4"></a>`REQ-MSG-4-SC1FEX.T1.P4` — mismatched commitment<br><a id="req-msg-4-sc1fex.t1.p5"></a>`REQ-MSG-4-SC1FEX.T1.P5` — predecessor snapshot<br><a id="req-msg-4-sc1fex.t1.p6"></a>`REQ-MSG-4-SC1FEX.T1.P6` — genesis snapshot<br><a id="req-msg-4-sc1fex.t1.p7"></a>`REQ-MSG-4-SC1FEX.T1.P7` — stale fork<br><a id="req-msg-4-sc1fex.t1.p8"></a>`REQ-MSG-4-SC1FEX.T1.P8` — foreign fork                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| <a id="req-msg-5-5xb7db.t1"></a>`REQ-MSG-5-5XB7DB.T1`   | [`REQ-MSG-5-5XB7DB`](cross-layer-messages.md#req-msg-5-5xb7db)   | Use the applicable black-box method in the verification strategy above; exercise the behavior through public inputs without implementation internals. | Catch-up MUST be batchable into smaller ranges with identical results                                                                                                                                                                                                                                                                 | <a id="req-msg-5-5xb7db.t1.p1"></a>`REQ-MSG-5-5XB7DB.T1.P1` — valid case<br><a id="req-msg-5-5xb7db.t1.p3"></a>`REQ-MSG-5-5XB7DB.T1.P3` — direct invalid/opposite case<br><a id="req-msg-5-5xb7db.t1.p2"></a>`REQ-MSG-5-5XB7DB.T1.P2` — zero/empty/no-op case<br><a id="req-msg-5-5xb7db.t1.p4"></a>`REQ-MSG-5-5XB7DB.T1.P4` — exact boundary<br><a id="req-msg-5-5xb7db.t1.p5"></a>`REQ-MSG-5-5XB7DB.T1.P5` — failure and recovery<br><a id="req-msg-5-5xb7db.t1.p6"></a>`REQ-MSG-5-5XB7DB.T1.P6` — relevant race                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| <a id="req-msg-6-mznqam.t1"></a>`REQ-MSG-6-MZNQAM.T1`   | [`REQ-MSG-6-MZNQAM`](cross-layer-messages.md#req-msg-6-mznqam)   | Use the applicable black-box method in the verification strategy above; exercise the behavior through public inputs without implementation internals. | Snapshot advance MUST require finality (same-fork) or finalized reduction + expired challenge period (successor fork)                                                                                                                                                                                                                 | <a id="req-msg-6-mznqam.t1.p1"></a>`REQ-MSG-6-MZNQAM.T1.P1` — valid case<br><a id="req-msg-6-mznqam.t1.p4"></a>`REQ-MSG-6-MZNQAM.T1.P4` — direct invalid/opposite case<br><a id="req-msg-6-mznqam.t1.p2"></a>`REQ-MSG-6-MZNQAM.T1.P2` — matching commitment<br><a id="req-msg-6-mznqam.t1.p5"></a>`REQ-MSG-6-MZNQAM.T1.P5` — mismatched commitment<br><a id="req-msg-6-mznqam.t1.p6"></a>`REQ-MSG-6-MZNQAM.T1.P6` — predecessor snapshot<br><a id="req-msg-6-mznqam.t1.p7"></a>`REQ-MSG-6-MZNQAM.T1.P7` — genesis snapshot<br><a id="req-msg-6-mznqam.t1.p8"></a>`REQ-MSG-6-MZNQAM.T1.P8` — stale fork<br><a id="req-msg-6-mznqam.t1.p9"></a>`REQ-MSG-6-MZNQAM.T1.P9` — foreign fork<br><a id="req-msg-6-mznqam.t1.p3"></a>`REQ-MSG-6-MZNQAM.T1.P3` — before deadline<br><a id="req-msg-6-mznqam.t1.p10"></a>`REQ-MSG-6-MZNQAM.T1.P10` — at deadline<br><a id="req-msg-6-mznqam.t1.p11"></a>`REQ-MSG-6-MZNQAM.T1.P11` — after deadline<br><a id="req-msg-6-mznqam.t1.p12"></a>`REQ-MSG-6-MZNQAM.T1.P12` — maximum honest skew                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| <a id="req-msg-7-q40q3r.t1"></a>`REQ-MSG-7-Q40Q3R.T1`   | [`REQ-MSG-7-Q40Q3R`](cross-layer-messages.md#req-msg-7-q40q3r)   | Use the applicable black-box method in the verification strategy above; exercise the behavior through public inputs without implementation internals. | Same-fork advance MUST consume all pending inbound messages                                                                                                                                                                                                                                                                           | <a id="req-msg-7-q40q3r.t1.p1"></a>`REQ-MSG-7-Q40Q3R.T1.P1` — valid case<br><a id="req-msg-7-q40q3r.t1.p3"></a>`REQ-MSG-7-Q40Q3R.T1.P3` — direct invalid/opposite case<br><a id="req-msg-7-q40q3r.t1.p2"></a>`REQ-MSG-7-Q40Q3R.T1.P2` — matching commitment<br><a id="req-msg-7-q40q3r.t1.p4"></a>`REQ-MSG-7-Q40Q3R.T1.P4` — mismatched commitment<br><a id="req-msg-7-q40q3r.t1.p5"></a>`REQ-MSG-7-Q40Q3R.T1.P5` — predecessor snapshot<br><a id="req-msg-7-q40q3r.t1.p6"></a>`REQ-MSG-7-Q40Q3R.T1.P6` — genesis snapshot<br><a id="req-msg-7-q40q3r.t1.p7"></a>`REQ-MSG-7-Q40Q3R.T1.P7` — stale fork<br><a id="req-msg-7-q40q3r.t1.p8"></a>`REQ-MSG-7-Q40Q3R.T1.P8` — foreign fork                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| <a id="req-msg-8-n1ecj5.t1"></a>`REQ-MSG-8-N1ECJ5.T1`   | [`REQ-MSG-8-N1ECJ5`](cross-layer-messages.md#req-msg-8-n1ecj5)   | Use the applicable black-box method in the verification strategy above; exercise the behavior through public inputs without implementation internals. | Exits MUST be withdrawable only through snapshot advance (no standalone submission)                                                                                                                                                                                                                                                   | <a id="req-msg-8-n1ecj5.t1.p1"></a>`REQ-MSG-8-N1ECJ5.T1.P1` — valid case<br><a id="req-msg-8-n1ecj5.t1.p4"></a>`REQ-MSG-8-N1ECJ5.T1.P4` — direct invalid/opposite case<br><a id="req-msg-8-n1ecj5.t1.p2"></a>`REQ-MSG-8-N1ECJ5.T1.P2` — matching commitment<br><a id="req-msg-8-n1ecj5.t1.p5"></a>`REQ-MSG-8-N1ECJ5.T1.P5` — mismatched commitment<br><a id="req-msg-8-n1ecj5.t1.p6"></a>`REQ-MSG-8-N1ECJ5.T1.P6` — predecessor snapshot<br><a id="req-msg-8-n1ecj5.t1.p7"></a>`REQ-MSG-8-N1ECJ5.T1.P7` — genesis snapshot<br><a id="req-msg-8-n1ecj5.t1.p8"></a>`REQ-MSG-8-N1ECJ5.T1.P8` — stale fork<br><a id="req-msg-8-n1ecj5.t1.p9"></a>`REQ-MSG-8-N1ECJ5.T1.P9` — foreign fork<br><a id="req-msg-8-n1ecj5.t1.p3"></a>`REQ-MSG-8-N1ECJ5.T1.P3` — zero balance<br><a id="req-msg-8-n1ecj5.t1.p10"></a>`REQ-MSG-8-N1ECJ5.T1.P10` — exact balance boundary<br><a id="req-msg-8-n1ecj5.t1.p11"></a>`REQ-MSG-8-N1ECJ5.T1.P11` — one beyond boundary<br><a id="req-msg-8-n1ecj5.t1.p12"></a>`REQ-MSG-8-N1ECJ5.T1.P12` — maximum value<br><a id="req-msg-8-n1ecj5.t1.p13"></a>`REQ-MSG-8-N1ECJ5.T1.P13` — conservation check                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| <a id="req-msg-9-bfn9p5.t1"></a>`REQ-MSG-9-BFN9P5.T1`   | [`REQ-MSG-9-BFN9P5`](cross-layer-messages.md#req-msg-9-bfn9p5)   | Use the applicable black-box method in the verification strategy above; exercise the behavior through public inputs without implementation internals. | Spectating MUST be fail-closed: any failure aborts with no funds or obligations at risk                                                                                                                                                                                                                                               | <a id="req-msg-9-bfn9p5.t1.p1"></a>`REQ-MSG-9-BFN9P5.T1.P1` — valid case<br><a id="req-msg-9-bfn9p5.t1.p3"></a>`REQ-MSG-9-BFN9P5.T1.P3` — direct invalid/opposite case<br><a id="req-msg-9-bfn9p5.t1.p2"></a>`REQ-MSG-9-BFN9P5.T1.P2` — malformed input<br><a id="req-msg-9-bfn9p5.t1.p4"></a>`REQ-MSG-9-BFN9P5.T1.P4` — adversarial input<br><a id="req-msg-9-bfn9p5.t1.p5"></a>`REQ-MSG-9-BFN9P5.T1.P5` — partial failure<br><a id="req-msg-9-bfn9p5.t1.p6"></a>`REQ-MSG-9-BFN9P5.T1.P6` — retry and recovery                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| <a id="req-msg-10-7js45q.t1"></a>`REQ-MSG-10-7JS45Q.T1` | [`REQ-MSG-10-7JS45Q`](cross-layer-messages.md#req-msg-10-7js45q) | Use the applicable black-box method in the verification strategy above; exercise the behavior through public inputs without implementation internals. | Joining MUST carry the joiner's signature plus the full threshold set's signatures, pinned to an expected snapshot/fork                                                                                                                                                                                                               | <a id="req-msg-10-7js45q.t1.p1"></a>`REQ-MSG-10-7JS45Q.T1.P1` — valid case<br><a id="req-msg-10-7js45q.t1.p5"></a>`REQ-MSG-10-7JS45Q.T1.P5` — direct invalid/opposite case<br><a id="req-msg-10-7js45q.t1.p2"></a>`REQ-MSG-10-7JS45Q.T1.P2` — matching commitment<br><a id="req-msg-10-7js45q.t1.p6"></a>`REQ-MSG-10-7JS45Q.T1.P6` — mismatched commitment<br><a id="req-msg-10-7js45q.t1.p7"></a>`REQ-MSG-10-7JS45Q.T1.P7` — predecessor snapshot<br><a id="req-msg-10-7js45q.t1.p8"></a>`REQ-MSG-10-7JS45Q.T1.P8` — genesis snapshot<br><a id="req-msg-10-7js45q.t1.p9"></a>`REQ-MSG-10-7JS45Q.T1.P9` — stale fork<br><a id="req-msg-10-7js45q.t1.p10"></a>`REQ-MSG-10-7JS45Q.T1.P10` — foreign fork<br><a id="req-msg-10-7js45q.t1.p3"></a>`REQ-MSG-10-7JS45Q.T1.P3` — correct identity/signature<br><a id="req-msg-10-7js45q.t1.p11"></a>`REQ-MSG-10-7JS45Q.T1.P11` — wrong identity/signature<br><a id="req-msg-10-7js45q.t1.p12"></a>`REQ-MSG-10-7JS45Q.T1.P12` — missing identity/signature<br><a id="req-msg-10-7js45q.t1.p13"></a>`REQ-MSG-10-7JS45Q.T1.P13` — duplicate identity/signature<br><a id="req-msg-10-7js45q.t1.p14"></a>`REQ-MSG-10-7JS45Q.T1.P14` — forged identity/signature<br><a id="req-msg-10-7js45q.t1.p15"></a>`REQ-MSG-10-7JS45Q.T1.P15` — membership boundary<br><a id="req-msg-10-7js45q.t1.p4"></a>`REQ-MSG-10-7JS45Q.T1.P4` — new participant<br><a id="req-msg-10-7js45q.t1.p16"></a>`REQ-MSG-10-7JS45Q.T1.P16` — existing participant<br><a id="req-msg-10-7js45q.t1.p17"></a>`REQ-MSG-10-7JS45Q.T1.P17` — removed participant<br><a id="req-msg-10-7js45q.t1.p18"></a>`REQ-MSG-10-7JS45Q.T1.P18` — slashed participant<br><a id="req-msg-10-7js45q.t1.p19"></a>`REQ-MSG-10-7JS45Q.T1.P19` — concurrent membership change |
| <a id="req-msg-11-vs3zgc.t1"></a>`REQ-MSG-11-VS3ZGC.T1` | [`REQ-MSG-11-VS3ZGC`](cross-layer-messages.md#req-msg-11-vs3zgc) | Use the applicable black-box method in the verification strategy above; exercise the behavior through public inputs without implementation internals. | A deposited-but-unincluded joiner MUST be able to force inclusion via the dispute game and then be covered by leader election                                                                                                                                                                                                         | <a id="req-msg-11-vs3zgc.t1.p1"></a>`REQ-MSG-11-VS3ZGC.T1.P1` — valid case<br><a id="req-msg-11-vs3zgc.t1.p5"></a>`REQ-MSG-11-VS3ZGC.T1.P5` — direct invalid/opposite case<br><a id="req-msg-11-vs3zgc.t1.p2"></a>`REQ-MSG-11-VS3ZGC.T1.P2` — zero balance<br><a id="req-msg-11-vs3zgc.t1.p6"></a>`REQ-MSG-11-VS3ZGC.T1.P6` — exact balance boundary<br><a id="req-msg-11-vs3zgc.t1.p7"></a>`REQ-MSG-11-VS3ZGC.T1.P7` — one beyond boundary<br><a id="req-msg-11-vs3zgc.t1.p8"></a>`REQ-MSG-11-VS3ZGC.T1.P8` — maximum value<br><a id="req-msg-11-vs3zgc.t1.p9"></a>`REQ-MSG-11-VS3ZGC.T1.P9` — conservation check<br><a id="req-msg-11-vs3zgc.t1.p3"></a>`REQ-MSG-11-VS3ZGC.T1.P3` — new participant<br><a id="req-msg-11-vs3zgc.t1.p10"></a>`REQ-MSG-11-VS3ZGC.T1.P10` — existing participant<br><a id="req-msg-11-vs3zgc.t1.p11"></a>`REQ-MSG-11-VS3ZGC.T1.P11` — removed participant<br><a id="req-msg-11-vs3zgc.t1.p12"></a>`REQ-MSG-11-VS3ZGC.T1.P12` — slashed participant<br><a id="req-msg-11-vs3zgc.t1.p13"></a>`REQ-MSG-11-VS3ZGC.T1.P13` — concurrent membership change<br><a id="req-msg-11-vs3zgc.t1.p4"></a>`REQ-MSG-11-VS3ZGC.T1.P4` — malformed input<br><a id="req-msg-11-vs3zgc.t1.p14"></a>`REQ-MSG-11-VS3ZGC.T1.P14` — adversarial input<br><a id="req-msg-11-vs3zgc.t1.p15"></a>`REQ-MSG-11-VS3ZGC.T1.P15` — partial failure<br><a id="req-msg-11-vs3zgc.t1.p16"></a>`REQ-MSG-11-VS3ZGC.T1.P16` — retry and recovery                                                                                                                                                                                                                                                                                                                    |
| <a id="req-msg-11-vs3zgc.t2"></a>`REQ-MSG-11-VS3ZGC.T2` | [`REQ-MSG-11-VS3ZGC`](cross-layer-messages.md#req-msg-11-vs3zgc) | Deposit a join, keep it pending through a dispute, then exercise forced inclusion and successor-fork authoring through public protocol inputs.        | Reduction applies the pending JOIN, forced inclusion makes the joiner a successor participant, and leader election schedules it normally.                                                                                                                                                                                             | <a id="req-msg-11-vs3zgc.t2.p1"></a>`REQ-MSG-11-VS3ZGC.T2.P1` — a pending JOIN present when another valid dispute begins is applied to the successor participant set; <a id="req-msg-11-vs3zgc.t2.p2"></a>`REQ-MSG-11-VS3ZGC.T2.P2` — omission through the force-inclusion threshold creates a dispute whose reduction includes the joiner; <a id="req-msg-11-vs3zgc.t2.p3"></a>`REQ-MSG-11-VS3ZGC.T2.P3` — the included joiner receives an assigned successor-fork authoring turn and its block is accepted. ; <a id="req-msg-11-vs3zgc.t2.p4"></a>`REQ-MSG-11-VS3ZGC.T2.P4` — the pending set holds only joins the current snapshot has not consumed: empty after open, the joiner after its deposit, and never the original participants                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| <a id="req-msg-12-1rrb0w.t1"></a>`REQ-MSG-12-1RRB0W.T1` | [`REQ-MSG-12-1RRB0W`](cross-layer-messages.md#req-msg-12-1rrb0w) | Use the applicable black-box method in the verification strategy above; exercise the behavior through public inputs without implementation internals. | Anyone MUST be able to verify the balance invariant trustlessly for a claimed snapshot                                                                                                                                                                                                                                                | <a id="req-msg-12-1rrb0w.t1.p1"></a>`REQ-MSG-12-1RRB0W.T1.P1` — valid case<br><a id="req-msg-12-1rrb0w.t1.p4"></a>`REQ-MSG-12-1RRB0W.T1.P4` — direct invalid/opposite case<br><a id="req-msg-12-1rrb0w.t1.p2"></a>`REQ-MSG-12-1RRB0W.T1.P2` — matching commitment<br><a id="req-msg-12-1rrb0w.t1.p5"></a>`REQ-MSG-12-1RRB0W.T1.P5` — mismatched commitment<br><a id="req-msg-12-1rrb0w.t1.p6"></a>`REQ-MSG-12-1RRB0W.T1.P6` — predecessor snapshot<br><a id="req-msg-12-1rrb0w.t1.p7"></a>`REQ-MSG-12-1RRB0W.T1.P7` — genesis snapshot<br><a id="req-msg-12-1rrb0w.t1.p8"></a>`REQ-MSG-12-1RRB0W.T1.P8` — stale fork<br><a id="req-msg-12-1rrb0w.t1.p9"></a>`REQ-MSG-12-1RRB0W.T1.P9` — foreign fork<br><a id="req-msg-12-1rrb0w.t1.p3"></a>`REQ-MSG-12-1RRB0W.T1.P3` — zero balance<br><a id="req-msg-12-1rrb0w.t1.p10"></a>`REQ-MSG-12-1RRB0W.T1.P10` — exact balance boundary<br><a id="req-msg-12-1rrb0w.t1.p11"></a>`REQ-MSG-12-1RRB0W.T1.P11` — one beyond boundary<br><a id="req-msg-12-1rrb0w.t1.p12"></a>`REQ-MSG-12-1RRB0W.T1.P12` — maximum value<br><a id="req-msg-12-1rrb0w.t1.p13"></a>`REQ-MSG-12-1RRB0W.T1.P13` — conservation check                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| <a id="req-msg-10-7js45q.t2"></a>`REQ-MSG-10-7JS45Q.T2` | [`REQ-MSG-10-7JS45Q`](cross-layer-messages.md#req-msg-10-7js45q) | Exercise each stated input through the public verification, construction or audit boundary.                                                           | The explicit result in each permutation holds; rejected evidence has no unauthorized state effect.                                                                                                                                                                                                                                    | <a id="req-msg-10-7js45q.t2.p1"></a>`REQ-MSG-10-7JS45Q.T2.P1` — A prepared join with snapshot pin still matching chain is admitted as pending, its inbound join is consumed by a later block, and local participation follows.<br><a id="req-msg-10-7js45q.t2.p3"></a>`REQ-MSG-10-7JS45Q.T2.P3` — A prepared join held while a newer snapshot the joiner stores lands reverts on its stale pin with the snapshot-mismatch error (shown by static replay), is collected again once against the new snapshot, and is admitted as pending without abort.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| <a id="req-msg-10-7js45q.t3"></a>`REQ-MSG-10-7JS45Q.T3` | [`REQ-MSG-10-7JS45Q`](cross-layer-messages.md#req-msg-10-7js45q) | Exercise each stated input through the public verification, construction or audit boundary.                                                           | The explicit result in each permutation holds; rejected evidence has no unauthorized state effect.                                                                                                                                                                                                                                    | <a id="req-msg-10-7js45q.t3.p1"></a>`REQ-MSG-10-7JS45Q.T3.P1` — A join targeting the current snapshot passes its guard and deposits for the authorized joiner.<br><a id="req-msg-10-7js45q.t3.p2"></a>`REQ-MSG-10-7JS45Q.T3.P2` — A same-fork join targeting a different snapshot reverts with both current and submitted snapshot hashes before any deposit.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

## Future Work

_Non-normative._

- **General-purpose outbound consumers.** Define the application hook for custom outbound message
  types symmetrically with the custom inbound-message boundary.
- **Per-message failure isolation.** Explore skip/quarantine semantics so one wedged consumer
  `withdraw` cannot block the whole outbound stream (§1.5).
- **Admission policy.** The configurable admission filter for
  `signJoinRequest`; possibly protocol-visible declines (§4.1).
- **Refund path for stranded deposits.** A first-class refund for acknowledged-but-never-included
  joins, instead of relying on force-join disputes (§4.1).
- **Batched joins.** `depositAssetsComposable` already accepts arrays and `JoinChannelBlock`
  exists in the types; specifying multi-join batching could amortize inbound-stream costs.
- **Spectate simulation stubs.** Dummy consumer contracts so spectators can simulate snapshot
  advances whose withdrawals touch external assets (§3.1).
- **Invariant on snapshot update.** If [`OQ-19-Y8FDQX` (Channel-balance invariant enforcement points)](../../implementation/open-questions.md#oq-19-y8fdqx) selects snapshot-update enforcement, run the
  balance-invariant check as the last step of every snapshot update (§2.2, §6.3).
- **Marker consolidation.** Mirror the outbound tip hash into `ChannelBalance` (§1.1).

---
