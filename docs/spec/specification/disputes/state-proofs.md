# State proofs and milestones

> **Status:** Maintained design; pending engineer verification.
> **Scope:** Finality evidence, trusted starts, the maintained proof, verification and pruning.

## Contents

- [Proof model](#proof-model)
- [Trusted start and genesis](#trusted-start-and-genesis)
- [Membership and finality](#membership-and-finality)
- [Maintained proof](#maintained-proof)
- [Growth limits](#growth-limits)
- [Freeze](#freeze)
- [Pruning and retention](#pruning-and-retention)
- [Verification and replay](#verification-and-replay)
- [Assumptions and constraints](#assumptions-and-constraints)
- [Security considerations](#security-considerations)
- [Verification and test plan](#verification-and-test-plan)
- [Future work](#future-work)

## Proof model

A state proof is an ordered, nonempty list of milestones. Each milestone is a consecutive, hash-linked run
of block confirmations. There is no separate signed-block tail. Snapshots and full state are
supporting data, bound by the proof's commitments.

**Progress order.** All comparisons of progress use the pair `(inboundHeight, height)`: inbound height
first, then block height. Each block carries `inboundHeight`, which equals the inbound height of its
snapshot. The number of blocks or bytes in a proof has no weight.

**<a id="req-sp-1-9yaby1"></a>`REQ-SP-1-9YABY1`.** Every milestone starts with a final block. That block
is final because its hop's required signers signed it, directly or through linked descendants, or
because it is the block of the trusted start: the chain anchor or genesis block zero. The blocks after
the first block of the last milestone are later evidence and the unfinalized tail.

**<a id="req-sp-2-st4jj4"></a>`REQ-SP-2-ST4JJ4`.** Proofs connect the trusted start through required
final membership hops to the latest claimed state. The latest state need not be final. A later
final point may need its own milestone even when its evidence overlaps an earlier milestone.

**<a id="req-sp-5-mte4rv"></a>`REQ-SP-5-MTE4RV`.** The last block of the last milestone commits the
latest claimed state. The walk determines the latest trusted or proved final point. It can be the first block of the last milestone, the matching anchor inside a run, or an advanced anchor beyond every supplied block. The latest claim and final point need not be equal. A snapshot update still requires a newer threshold-proved target, not a stale first block.

**<a id="inv-sp-6-gnw74h"></a>`INV-SP-6-GNW74H`.** A non-final tail remains accountable through
non-equivocating signatures. Conflicting commitments expose signing evidence; dispute
reduction ranks the submitted views by their final point and compatible tail
([disputes.md §5](./disputes.md#5-reduction-rules-and-order-independence)). This does not
prove every application transition correct; transition challenges remain necessary.

## Trusted start and genesis

**<a id="req-sp-4-ncsex4"></a>`REQ-SP-4-NCSEX4`.** Every fork has one deterministic genesis block at
height zero. Its author is the zero address and it holds no transactions. Its snapshot hash names the
fork's genesis snapshot, its fork is that fork, and its timestamp and inbound height come from that
snapshot. All peers derive the same block and hash, also for a fork that a reduction created. Genesis
block zero is final without signatures. The first peer-produced block is block one and links to block
zero by hash. A proof with no milestones is invalid; when genesis is the final point, the last milestone
starts with block zero. A different fork uses its own genesis.

The walk starts at the same-fork chain anchor when one exists, otherwise at genesis block zero. A
matching anchor is already final without fresh threshold signatures. It matches by its exact snapshot commitment, not height alone, and can occur at the first, middle or last position of a milestone. The
walk retains the suffix from that anchor and ignores the earlier prefix. A first hop strictly above the anchor may omit the anchor block only when the required union proves the hop final; an ordinary unfinalized extension must include the anchor block. Entire milestones below
the anchor are skipped without checking their old links, signatures or membership changes.
When the anchor is beyond every supplied block, the walk has nothing left to check and succeeds;
this does not authorize a dispute claiming a state below that anchor. A separate below-anchor
counter rejects that claim, including a genesis claim after a later block became the anchor.

**<a id="req-sp-7-70emat"></a>`REQ-SP-7-70EMAT`.** In the retained region, verification checks
consecutive heights, hash links, channel and fork identity, authentic authors and confirmations,
required threshold coverage, snapshot commitments and the latest-state commitment. The inbound height of a hop's first block must match the inbound message that its snapshot names on chain. Supporting snapshot entries must match the milestone count exactly; missing or excess entries and an empty retained milestone are invalid. Malformed checked bytes are invalid. Inner bytes in a skipped prefix are not checked, but bytes needed to determine that cutoff must decode; an undecodable endpoint cannot establish that the run is wholly below the anchor. A block is decodable when its canonical encoding decodes within a gas budget fixed by its byte length: `15,000 + 400·words + words²/25`, with `words` its length in 32-byte words; there is no block-length cap (decided by Luke 2026-11-23). A funded decode answers; a decode whose failure leaves the caller at most 1/64 of the gas it had reverts and gives no verdict. The gas a caller attaches therefore decides only whether there is a verdict, never which.

## Membership and finality

**<a id="req-sp-3-sp1jg4"></a>`REQ-SP-3-SP1JG4`.** A membership hop requires signatures from the
union of the previous participants, resulting participants, and all joiners consumed in its
committed inbound interval. A joiner that is consumed and removed within one hop still belongs to that union. One block cannot do
both: it runs its transaction first and applies its inbound messages after it. Once a hop finalizes, its resulting set starts the next hop. Unfinalized membership changes remain in the replay tail and cannot be treated as finalized hops without the union evidence. Later on-chain slashes never reduce this historical threshold. The required
inbound interval must be available to establish the union. Virtual votes count distinct required
signers on the consecutive run, including signatures supplied above its first block. A signature from
outside the required set does not count and does not invalidate the proof.

A hop may end at a later block than the exact change block, and one hop may combine joins, exits and
rejoins, when its required signatures and inbound checks pass. Local and on-chain verification use the
same rules; a receiver adds no stricter rule of its own. Finality is verified without replay.

## Maintained proof

**<a id="req-sp-8-fbjvpv"></a>`REQ-SP-8-FBJVPV`.** Each peer maintains one minimal proof per fork while
the fork progresses. The proof starts at the chain's anchor
([`REQ-MIRROR-6-0WSB4V`](../enforcement/local-mirror.md#req-mirror-6-0wsb4v)) or at genesis block zero. It holds
one milestone for each later finalized participant-set change, the latest provable final point and the full
linked tail. An earlier milestone holds its change block and the shortest linked run whose authors and
signatures cover the hop's required signers. The first block of the last milestone moves forward to the
furthest provable block, but never past a participant-set change that has no milestone. A final point that differs from the
preceding hop gets its own milestone even when the runs overlap; the tail extends the preceding milestone
only when no later block is final. A dispute, a sync answer and a snapshot post read this proof; they do not search history to build it. A
snapshot post targets the first block of the last milestone, never its tail, and makes no progress when
that block is the anchor.

**<a id="req-sp-12-zs12x3"></a>`REQ-SP-12-ZS12X3`.** A valid new signature of a required signer merges into its retained block,
also at or below the final point. Finality, compaction and pruning are then computed again at once.
Finality never moves backward. A block keeps at most one signature per required signer, and a signature
from outside the required set is not stored. An outgoing dispute proof may leave out signatures that its
milestones do not need; the stored signatures stay. A duplicate that adds no signature changes no
signature and no finality.

## Growth limits

**<a id="req-sp-13-hdx4ze"></a>`REQ-SP-13-HDX4ZE`.** A milestone holds at most 32 blocks, its first block
included. The chain defines this limit and clients read it from the chain. When the last milestone still
holds 32 blocks after compaction, the peer accepts no further block on that fork and starts its own exit at
once: a dispute with self-removal. When the encoded proof, tail included, reaches the growth threshold, the
peer posts its final snapshot if that advances the anchor, and otherwise starts the same exit. The default
threshold is 16,000 bytes ([configuration.md](../runtime/configuration.md#assumptions-and-constraints)). An own proof above the milestone limit is a fatal internal failure. The limit for an incoming sync proof is owned
by [synchronization.md](../peer-communication/synchronization.md); the upload limits are owned by
[`REQ-DIS-17-YXP422`](disputes.md#req-dis-17-yxp422).

## Freeze

**<a id="req-sp-14-aeczr6"></a>`REQ-SP-14-AECZR6`.** The proof freezes when this peer stops signing on the
fork to submit its own dispute ([`REQ-DISPUTE-PIPE-8-BVR8XV` (Dispute admission orders block signatures)](dispute-processing.md#req-dispute-pipe-8-bvr8xv)).
Another peer's dispute starts an audit; it does not freeze the proof. A frozen
proof takes no block, no signature, no finality advance, no compaction and no pruning. The only exception
is a newer chain anchor, which re-roots it. When signing resumes after a failed upload, the updates resume too. The
freeze keeps the state from which other views are audited and reduced.

## Pruning and retention

**<a id="req-sp-10-jmvhtb"></a>`REQ-SP-10-JMVHTB`.** A peer keeps the blocks of its maintained proof, the snapshots of the proof's start, of each milestone's first
block and of every tail block, and the full state of the latest final point and of every tail block. The other
supporting blocks of a run stay without their snapshots. Everything else is pruned. A blob that several blocks share is deleted when
its last owner releases it. There is no separate history or evidence archive. Pruned evidence can no
longer prove an old offense, so a conflict that only pruned blocks could show is ignored. Missing pruned
data is neither fraud nor a fatal error. The proof is held in memory only.

A fork that a dispute replaced keeps its proof, audit results and states read-only until the successor is
installed and the fork's reduction is final on chain. They are then deleted. Its stored fraud proofs
survive until they are sent. Local installation alone does not permit the deletion.

**<a id="req-sp-15-mzcry7"></a>`REQ-SP-15-MZCRY7`.** A newer same-fork chain anchor becomes the start of
the maintained proof, also when the local copy of its block was pruned and also while the proof is frozen.
Milestones below the anchor are dropped and the rest is verified from it. A proof that verified before the
change must still verify; a proof that was not yet proven is not judged by the change. When the anchor is ahead
of the peer's tip, or a proof that verified before does not verify from it, a spectator aborts and a participant or
pending participant fails fatally: the chain cannot finalize a block without its signature. A peer whose own exit
that anchor confirms completes its leave instead.

## Verification and replay

**<a id="req-sp-9-v7xh7j"></a>`REQ-SP-9-V7XH7J`.** Both synchronization and dispute audit try the
peer's latest finalized state, then the canonical chain; the local mirror's anchor is not a tier
([`REQ-MIRROR-6-0WSB4V`](../enforcement/local-mirror.md#req-mirror-6-0wsb4v)). An absent local
final state or a completed false result advances to the next tier. The chain determines the
verdict when earlier starts cannot establish the proof; only the chain tier establishes a fault. An independent valid counter may end an
audit before these tiers.
For example, a proof built from chain anchor 25 through 50 can fail when attempted from local
anchor 5 and still succeed from the chain's correct start. Both tiers are walks the chain evaluates: the first from the peer's own final state, supplied to the chain as the trusted start, the second (the chain walk below) from the chain's own anchor; no tier walks a local replica.

Replay follows the same tier order. Each attempt replays from that tier's verified start and
state, so a chain anchor can exclude a bad earlier transition. When the peer pruned the start of the last
milestone and the run spans the peer's newer final block, the two blocks at that height are compared. If they
match, replay continues from the peer's retained state. Internal errors, unavailable
required state and RPC failures are fatal errors. A thrown error is not
a false proof result and must not trigger fallback. A malformed retained peer block is instead
invalid evidence. An older dispute does not require a peer to recover obsolete state merely to
replay backward from its newer final view; the peer can submit its own newer evidence.

Verification and replay run on a detached copy. They change no block, signature, finality or live state
of the maintained proof. A synchronization merges only after the complete proof passed
([synchronization.md](../peer-communication/synchronization.md)); a dispute audit never merges
([dispute-processing.md](./dispute-processing.md#stage-4--audit-auditor-role)).

## Assumptions and constraints

The guarantees require collision-resistant commitments, authentic domain-separated signatures,
available required snapshots/state/inbound evidence, and deterministic membership derivation.
The trusted start determines the checked region; peers starting at different final points need
not inspect or reject the same old history. Finality evidence is distinct from application-state
validity. Pruning assumes that a peer needs no older history than its maintained proof to defend its
view. At least one honest peer signs only one history, so two conflicting histories cannot both reach a
threshold that needs its signature. Decodability within
the per-length budget holds only while that budget bounds the decode cost of every canonical
encoding on the target compiler and EVM. The budget is calibrated on forge's gas schedule and
assumes the parachain meters the in-frame decode the same; its proof-size charge is per
transaction, not per call frame.

## Security considerations

Missing membership signatures, forged snapshots, wrong forks and broken retained links can
misrepresent finality and endanger channel funds. Skipped history must not become a new accusation
or be persisted as verified history. A successful walk with no retained blocks is not sufficient
to admit a below-anchor dispute. Block-specific challenges retain their own boundary rules;
extra threshold evidence does not remove challenge eligibility above those boundaries.

A proof that grows without a limit could not be submitted in a dispute; the milestone limit and the growth
threshold act before that point. Pruning gives up the punishment of old offenses, not the safety of the
retained view. A peer that kept updating its proof after its own upload could lose the state that its
submitted view is audited from; the freeze prevents this.

The per-step invalidity counter avoids re-walking earlier milestones, but binding supplied data
still costs more as the proof grows. Its total cost is not constant. The safety argument for
unfinalized tails depends on round-robin leadership; other election policies need explicit rules.

A decode that runs out of gas must never read as "undecodable": a dishonest disputer could shape a
heavy block so that an under-funded true challenge returns "no fault" and slashes the honest
challenger. The per-length budget keeps a non-canonical block whose offsets alias one element
(decoding to far more than its bytes) judged undecodable at bounded cost. A block, canonical or
not, whose decode budget plus the rest of the check exceeds the per-transaction gas cap cannot be
judged on chain. The provisional limit on an encoded dispute keeps such a block out of a disputer's own
proof; without it a dishonest disputer could place one there. No block-size cap is selected ([`OQ-32-5NDD24` (Proof and audit size bounds)](../open-questions.md#oq-32-5ndd24)).

## Verification and test plan

### Requirement test matrix

Each entry is a planned black-box test obligation, not an additional specification requirement. The requirement remains the authority. Execute the entry through public protocol inputs from every applicable pre-state defined by this document. Every required permutation has a stable `P1`…`PN` suffix under its plan item. The list is exhaustive unless it explicitly says that boundary or pairwise representatives are sufficient; an omitted permutation needs an engineer-approved rationale.

#### <a id="req-sp-1-9yaby1.t1"></a>`REQ-SP-1-9YABY1.T1`

**Requirements / invariants:**

[`REQ-SP-1-9YABY1`](state-proofs.md#req-sp-1-9yaby1)

**Setup and stimulus:**

Use the applicable black-box method in the verification strategy above; exercise the behavior through public inputs without implementation internals.

**Expected result:**

The first block of every retained milestone is final: by its hop's required signatures, directly or through linked confirmations, or because it is the anchor or genesis block zero.

**Required permutations:**

<a id="req-sp-1-9yaby1.t1.p3"></a>`REQ-SP-1-9YABY1.T1.P3` — A dispute without auditing data whose last milestone starts with a block that lacks a required signature, for example of a joiner that never signed, is killed.

#### <a id="req-sp-2-st4jj4.t1"></a>`REQ-SP-2-ST4JJ4.T1`

**Requirements / invariants:**

[`REQ-SP-2-ST4JJ4`](state-proofs.md#req-sp-2-st4jj4)

**Setup and stimulus:**

Use the applicable black-box method in the verification strategy above; exercise the behavior through public inputs without implementation internals.

**Expected result:**

A retained tail follows its verified final point; an entirely skipped proof may end below a newer trusted anchor and is judged separately by the below-anchor rule.

**Required permutations:**

<a id="req-sp-2-st4jj4.t1.p1"></a>`REQ-SP-2-ST4JJ4.T1.P1` — A proof that connects the trusted start through each required membership hop to an unfinalized latest state verifies.

<a id="req-sp-2-st4jj4.t1.p3"></a>`REQ-SP-2-ST4JJ4.T1.P3` — A proof that leaves out a required membership hop, so that the next hop misses a signer of the wider union, is invalid.

#### <a id="req-sp-5-mte4rv.t1"></a>`REQ-SP-5-MTE4RV.T1`

**Requirements / invariants:**

[`REQ-SP-5-MTE4RV`](state-proofs.md#req-sp-5-mte4rv)

**Setup and stimulus:**

Use the applicable black-box method in the verification strategy above; exercise the behavior through public inputs without implementation internals.

**Expected result:**

The final block of the proved path supplies the state commitment the dispute game operates on.

**Required permutations:**

<a id="req-sp-5-mte4rv.t1.p1"></a>`REQ-SP-5-MTE4RV.T1.P1` — The last block of the last milestone commits the claimed latest state: the claim holds.

<a id="req-sp-5-mte4rv.t1.p5"></a>`REQ-SP-5-MTE4RV.T1.P5` — The last block commits another state than the claimed one: the claim fails.

#### <a id="inv-sp-6-gnw74h.t1"></a>`INV-SP-6-GNW74H.T1`

**Requirements / invariants:**

[`INV-SP-6-GNW74H`](state-proofs.md#inv-sp-6-gnw74h)

**Setup and stimulus:**

Use the applicable black-box method in the verification strategy above; exercise the behavior through public inputs without implementation internals.

**Expected result:**

Non-final suffixes are safe: conflicting commitments expose slashable signatures, and reduction ranks the views by final point and compatible tail.

**Required permutations:**

<a id="inv-sp-6-gnw74h.t1.p1"></a>`INV-SP-6-GNW74H.T1.P1` — A valid unfinalized tail on the winning final block: the reduction carries its tip forward.

<a id="inv-sp-6-gnw74h.t1.p5"></a>`INV-SP-6-GNW74H.T1.P5` — A participant signed two different tail blocks at one height: the two signatures prove double signing.

<a id="inv-sp-6-gnw74h.t1.p6"></a>`INV-SP-6-GNW74H.T1.P6` — A tail block commits a state that its execution does not give: a transition challenge proves it, although the proof walk succeeds.

#### <a id="req-sp-7-70emat.t1"></a>`REQ-SP-7-70EMAT.T1`

**Requirements / invariants:**

[`REQ-SP-7-70EMAT`](state-proofs.md#req-sp-7-70emat)

**Setup and stimulus:**

Use the applicable black-box method in the verification strategy above; exercise the behavior through public inputs without implementation internals.

**Expected result:**

Linkage checks: hash linkage, fork identity, authentic author signatures, threshold coverage, and latest-state commitment, in the retained checked region.

**Required permutations:**

<a id="req-sp-7-70emat.t1.p4"></a>`REQ-SP-7-70EMAT.T1.P4` — A retained run that skips a height is invalid.

<a id="req-sp-7-70emat.t1.p9"></a>`REQ-SP-7-70EMAT.T1.P9` — A retained block of another fork is invalid.

<a id="req-sp-7-70emat.t1.p15"></a>`REQ-SP-7-70EMAT.T1.P15` — A retained block of another channel is invalid.

#### <a id="req-sp-9-v7xh7j.t1"></a>`REQ-SP-9-V7XH7J.T1`

**Requirements / invariants:**

[`REQ-SP-9-V7XH7J`](state-proofs.md#req-sp-9-v7xh7j)

**Setup and stimulus:**

Exercise each stated input through the public verification, construction or audit boundary.

**Expected result:**

The explicit result in each permutation holds; rejected evidence has no unauthorized state effect.

**Required permutations:**

<a id="req-sp-9-v7xh7j.t1.p1"></a>`REQ-SP-9-V7XH7J.T1.P1` — Audit with no local final state walks the proof from the chain's anchor and accepts.

<a id="req-sp-9-v7xh7j.t1.p3"></a>`REQ-SP-9-V7XH7J.T1.P3` — Audit by a participant whose own finalized state does not accept the proof walks it from the chain's anchor and accepts.

<a id="req-sp-9-v7xh7j.t1.p6"></a>`REQ-SP-9-V7XH7J.T1.P6` — Malformed retained tail with posted auditing data produces an invalid-proof counter without crashing.

<a id="req-sp-9-v7xh7j.t1.p7"></a>`REQ-SP-9-V7XH7J.T1.P7` — Malformed retained tail with permitted omitted data produces an invalid-proof counter without crashing.

<a id="req-sp-9-v7xh7j.t1.p8"></a>`REQ-SP-9-V7XH7J.T1.P8` — Malformed inner block in a wholly skipped milestone is not checked and does not invalidate audit.

<a id="req-sp-9-v7xh7j.t1.p9"></a>`REQ-SP-9-V7XH7J.T1.P9` — Replay failing below the chain anchor restarts from the verified anchor state and accepts without accusation.

<a id="req-sp-9-v7xh7j.t1.p10"></a>`REQ-SP-9-V7XH7J.T1.P10` — A fault after the chain anchor is accused only by the canonical replay, at its actual position.

#### <a id="req-sp-10-jmvhtb.t1"></a>`REQ-SP-10-JMVHTB.T1`

**Requirements / invariants:**

[`REQ-SP-10-JMVHTB`](state-proofs.md#req-sp-10-jmvhtb)

**Setup and stimulus:**

Exercise each stated input through the public verification, construction or audit boundary.

**Expected result:**

The explicit result in each permutation holds; rejected evidence has no unauthorized state effect.

**Required permutations:**

<a id="req-sp-10-jmvhtb.t1.p1"></a>`REQ-SP-10-JMVHTB.T1.P1` — A participant that adopts a newer anchor prunes older history; its proof verifies from that anchor and it keeps the state of its latest final point and of every tail block.

<a id="req-sp-10-jmvhtb.t1.p2"></a>`REQ-SP-10-JMVHTB.T1.P2` — A spectator synced with the anchor as latest final holds its block, snapshot and exact full state, and its proof verifies from the anchor.

<a id="req-sp-10-jmvhtb.t1.p3"></a>`REQ-SP-10-JMVHTB.T1.P3` — A compact spectator with later finality and overlapping join evidence holds its latest proof and the latest final state without history below the join.

<a id="req-sp-10-jmvhtb.t1.p4"></a>`REQ-SP-10-JMVHTB.T1.P4` — Pruning a block whose state another retained block shares keeps that state; it is deleted when its last owner is released.

<a id="req-sp-10-jmvhtb.t1.p5"></a>`REQ-SP-10-JMVHTB.T1.P5` — Local installation of the successor keeps the old fork's proof and audit results; they are deleted when the reduction is also final on chain, and stored fraud proofs stay until sent.

<a id="req-sp-10-jmvhtb.t1.p6"></a>`REQ-SP-10-JMVHTB.T1.P6` — A block that conflicts with a pruned block gives no fraud proof, no peer penalty for a proven offense and no fatal error.

#### <a id="req-sp-8-fbjvpv.t1"></a>`REQ-SP-8-FBJVPV.T1`

**Requirements / invariants:**

[`REQ-SP-8-FBJVPV`](state-proofs.md#req-sp-8-fbjvpv)

**Setup and stimulus:**

Exercise each stated input through the public verification, construction or audit boundary.

**Expected result:**

The explicit result in each permutation holds; rejected evidence has no unauthorized state effect.

**Required permutations:**

<a id="req-sp-8-fbjvpv.t1.p2"></a>`REQ-SP-8-FBJVPV.T1.P2` — A newer local final state never moves the start of the maintained proof above the chain anchor.

#### <a id="req-sp-10-jmvhtb.t2"></a>`REQ-SP-10-JMVHTB.T2`

**Requirements / invariants:**

[`REQ-SP-10-JMVHTB`](state-proofs.md#req-sp-10-jmvhtb)

**Setup and stimulus:**

Exercise each stated input through the public verification, construction or audit boundary.

**Expected result:**

The explicit result in each permutation holds; rejected evidence has no unauthorized state effect.

**Required permutations:**

<a id="req-sp-10-jmvhtb.t2.p1"></a>`REQ-SP-10-JMVHTB.T2.P1` — A participant audit missing a valid tail accepts after replay, keeps the full latest application state as an audit result, leaves its maintained proof unchanged and stores no counter.

<a id="req-sp-10-jmvhtb.t2.p2"></a>`REQ-SP-10-JMVHTB.T2.P2` — A pending auditor missing a tail accepts after replay and keeps the full latest application state as an audit result, with an unchanged maintained proof and no counter.

<a id="req-sp-10-jmvhtb.t2.p3"></a>`REQ-SP-10-JMVHTB.T2.P3` — A successful dispute replay above the frozen view adds no replayed block or signature to the maintained proof; active next height, status and force-join state stay unchanged.

<a id="req-sp-10-jmvhtb.t2.p4"></a>`REQ-SP-10-JMVHTB.T2.P4` — After a replay above its view, the auditor's own dispute ends at its frozen height and snapshot.

<a id="req-sp-10-jmvhtb.t2.p5"></a>`REQ-SP-10-JMVHTB.T2.P5` — The same disconnected peer reconnects and progresses live; its own constructed dispute uses its latest active snapshot and the new head carries its author or confirmation signature.

<a id="req-sp-10-jmvhtb.t2.p6"></a>`REQ-SP-10-JMVHTB.T2.P6` — A pending auditor replays a tail whose resulting participant set seats it; the replayed head is absent from its maintained proof, and its status, active height and force-join fields stay unchanged.

<a id="req-sp-10-jmvhtb.t2.p7"></a>`REQ-SP-10-JMVHTB.T2.P7` — A pending auditor replays a tail that leaves its join unconsumed; latest full state becomes available while pending status, active height and force-join fields stay unchanged.

#### <a id="req-sp-9-v7xh7j.t2"></a>`REQ-SP-9-V7XH7J.T2`

**Requirements / invariants:**

[`REQ-SP-9-V7XH7J`](state-proofs.md#req-sp-9-v7xh7j)

**Setup and stimulus:**

Exercise each stated input through the public verification, construction or audit boundary.

**Expected result:**

The explicit result in each permutation holds; rejected evidence has no unauthorized state effect.

**Required permutations:**

<a id="req-sp-9-v7xh7j.t2.p1"></a>`REQ-SP-9-V7XH7J.T2.P1` — A tail with forged resulting snapshot fails replay; the audit stores the wrapped transition counter at its last-milestone index, stores neither failed block nor snapshot, and a second audit rejects again with one counter.

<a id="req-sp-9-v7xh7j.t2.p2"></a>`REQ-SP-9-V7XH7J.T2.P2` — A last-milestone run repeated as an earlier milestone is rejected by the proof walk before any replay; the audit stores `DisputeInvalidStateProof` and nothing of the run.

<a id="req-sp-9-v7xh7j.t2.p3"></a>`REQ-SP-9-V7XH7J.T2.P3` — An injected internal failure on the second dispute-replay tail block throws without a counter and leaves the maintained proof and its states unchanged.

<a id="req-sp-9-v7xh7j.t2.p4"></a>`REQ-SP-9-V7XH7J.T2.P4` — An injected internal failure on the second sync-replay tail block throws, installs nothing and does not blacklist the responder.

#### <a id="req-sp-1-9yaby1.t2"></a>`REQ-SP-1-9YABY1.T2`

**Requirements / invariants:**

[`REQ-SP-1-9YABY1`](state-proofs.md#req-sp-1-9yaby1)

**Setup and stimulus:**

Exercise each stated input through the public verification, construction or audit boundary.

**Expected result:**

The explicit result in each permutation holds; rejected evidence has no unauthorized state effect.

**Required permutations:**

<a id="req-sp-1-9yaby1.t2.p1"></a>`REQ-SP-1-9YABY1.T2.P1` — A milestone-only proof survives ABI round-trip, selects the last block of its last milestone as its latest state, and walks to its proven first-block final point.

<a id="req-sp-1-9yaby1.t2.p2"></a>`REQ-SP-1-9YABY1.T2.P2` — A proof that holds only the anchor block returns the exact anchor snapshot, has no replay tail, passes latest-state linkage and is not below the anchor.

<a id="req-sp-1-9yaby1.t2.p3"></a>`REQ-SP-1-9YABY1.T2.P3` — A matching anchor at the first run position verifies, remains final and sets replay index one.

<a id="req-sp-1-9yaby1.t2.p4"></a>`REQ-SP-1-9YABY1.T2.P4` — A matching anchor at the middle run position verifies, remains final and sets replay index two.

<a id="req-sp-1-9yaby1.t2.p5"></a>`REQ-SP-1-9YABY1.T2.P5` — A matching anchor at the final run position verifies, remains final and sets replay index to run length.

<a id="req-sp-1-9yaby1.t2.p6"></a>`REQ-SP-1-9YABY1.T2.P6` — A threshold-proven first hop above the anchor verifies without an anchor block and finalizes that hop.

<a id="req-sp-1-9yaby1.t2.p7"></a>`REQ-SP-1-9YABY1.T2.P7` — An above-anchor first hop without the required signatures returns invalid.

<a id="req-sp-1-9yaby1.t2.p8"></a>`REQ-SP-1-9YABY1.T2.P8` — Including the anchor block allows an author-only extension above it while keeping the anchor as final point.

<a id="req-sp-1-9yaby1.t2.p9"></a>`REQ-SP-1-9YABY1.T2.P9` — Linkage of an author-only tail does not advance finality beyond the matching anchor.

<a id="req-sp-1-9yaby1.t2.p10"></a>`REQ-SP-1-9YABY1.T2.P10` — A valid genesis-built proof remains valid after the chain start advances to block one, preserving its later final point and replay index.

<a id="req-sp-1-9yaby1.t2.p11"></a>`REQ-SP-1-9YABY1.T2.P11` — Advancing the anchor into a proof makes that matching interior anchor its final point and adjusts replay index.

<a id="req-sp-1-9yaby1.t2.p12"></a>`REQ-SP-1-9YABY1.T2.P12` — Advancing the anchor to the proof endpoint leaves a valid walk with no replay tail.

<a id="req-sp-1-9yaby1.t2.p13"></a>`REQ-SP-1-9YABY1.T2.P13` — Advancing the anchor beyond the proof endpoint leaves a valid walk final at the anchor with no remaining tail.

<a id="req-sp-1-9yaby1.t2.p14"></a>`REQ-SP-1-9YABY1.T2.P14` — Direct signatures on one block establish a valid above-anchor threshold hop and its final point.

<a id="req-sp-1-9yaby1.t2.p15"></a>`REQ-SP-1-9YABY1.T2.P15` — Distinct author signatures across linked blocks establish virtual-voting finality of the first block.

<a id="req-sp-1-9yaby1.t2.p16"></a>`REQ-SP-1-9YABY1.T2.P16` — Direct first-block signatures plus a linked later author signature establish the same first-block final point.

<a id="req-sp-1-9yaby1.t2.p17"></a>`REQ-SP-1-9YABY1.T2.P17` — Overlapping anchor and later-final runs carrying different signature evidence for their shared block verify with the later first block finalized.

#### <a id="req-sp-4-ncsex4.t2"></a>`REQ-SP-4-NCSEX4.T2`

**Requirements / invariants:**

[`REQ-SP-4-NCSEX4`](state-proofs.md#req-sp-4-ncsex4)

**Setup and stimulus:**

Exercise each stated input through the public verification, construction or audit boundary.

**Expected result:**

The explicit result in each permutation holds; rejected evidence has no unauthorized state effect.

**Required permutations:**

<a id="req-sp-4-ncsex4.t2.p1"></a>`REQ-SP-4-NCSEX4.T2.P1` — A proof with no milestones is invalid, also at fork genesis.

<a id="req-sp-4-ncsex4.t2.p2"></a>`REQ-SP-4-NCSEX4.T2.P2` — With a non-genesis chain anchor, a proof that holds only genesis block zero walks with nothing left to check, stays final at the anchor and is separately below that anchor.

<a id="req-sp-4-ncsex4.t2.p3"></a>`REQ-SP-4-NCSEX4.T2.P3` — A proof that holds only genesis block zero verifies with genesis as its final point, no replay tail, and its genesis latest-state claim passes.

<a id="req-sp-4-ncsex4.t2.p4"></a>`REQ-SP-4-NCSEX4.T2.P4` — An author-only block one linked to genesis block zero verifies with genesis still final and the replay tail starting at block one.

<a id="req-sp-4-ncsex4.t2.p5"></a>`REQ-SP-4-NCSEX4.T2.P5` — A milestone that starts at a threshold-signed block one finalizes block one.

<a id="req-sp-4-ncsex4.t2.p6"></a>`REQ-SP-4-NCSEX4.T2.P6` — The snapshot of block one used as chain anchor finalizes block one without threshold signatures and starts replay after it.

<a id="req-sp-4-ncsex4.t2.p7"></a>`REQ-SP-4-NCSEX4.T2.P7` — A threshold-signed block one committing another snapshot does not match the block-one chain anchor, with either supplied snapshot entry.

<a id="req-sp-4-ncsex4.t2.p8"></a>`REQ-SP-4-NCSEX4.T2.P8` — A run of block zero and a threshold-signed block one that does not link to block zero makes the walk invalid.

<a id="req-sp-4-ncsex4.t2.p9"></a>`REQ-SP-4-NCSEX4.T2.P9` — A walk started from a caller-supplied trusted snapshot equal to the stored chain anchor returns exactly the result of the walk from the chain's own anchor.

<a id="req-sp-4-ncsex4.t2.p10"></a>`REQ-SP-4-NCSEX4.T2.P10` — A walk started from a trusted snapshot the chain does not hold treats that snapshot as the final start and finalizes it, where the walk from the chain's own start does not.

<a id="req-sp-4-ncsex4.t2.p11"></a>`REQ-SP-4-NCSEX4.T2.P11` — Two peers derive the same genesis block and hash for one fork, for an opened channel and for a fork that a reduction created.

<a id="req-sp-4-ncsex4.t2.p12"></a>`REQ-SP-4-NCSEX4.T2.P12` — A supplied block zero that differs from the fork's derived genesis block is not accepted as the final start.

#### <a id="req-sp-7-70emat.t2"></a>`REQ-SP-7-70EMAT.T2`

**Requirements / invariants:**

[`REQ-SP-7-70EMAT`](state-proofs.md#req-sp-7-70emat)

**Setup and stimulus:**

Exercise each stated input through the public verification, construction or audit boundary.

**Expected result:**

The explicit result in each permutation holds; rejected evidence has no unauthorized state effect.

**Required permutations:**

<a id="req-sp-7-70emat.t2.p1"></a>`REQ-SP-7-70EMAT.T2.P1` — A run block at anchor height committing another snapshot returns invalid without classifying the supplied evidence as snapshot mismatch.

<a id="req-sp-7-70emat.t2.p2"></a>`REQ-SP-7-70EMAT.T2.P2` — A broken retained link after the anchor makes the walk invalid.

<a id="req-sp-7-70emat.t2.p3"></a>`REQ-SP-7-70EMAT.T2.P3` — Wholly pre-anchor milestones and a crossing-run prefix are skipped despite junk, missing threshold and forged entries; retained anchor and replay index remain correct.

<a id="req-sp-7-70emat.t2.p4"></a>`REQ-SP-7-70EMAT.T2.P4` — A foreign-fork first block below the matching anchor in a crossing run is skipped and the retained walk succeeds.

<a id="req-sp-7-70emat.t2.p5"></a>`REQ-SP-7-70EMAT.T2.P5` — A supplied hop snapshot at another height returns invalid with snapshotMismatch true.

<a id="req-sp-7-70emat.t2.p6"></a>`REQ-SP-7-70EMAT.T2.P6` — A supplied snapshot with the correct height but wrong state hash returns invalid with snapshotMismatch true.

<a id="req-sp-7-70emat.t2.p7"></a>`REQ-SP-7-70EMAT.T2.P7` — An empty milestone returns invalid without snapshotMismatch.

<a id="req-sp-7-70emat.t2.p8"></a>`REQ-SP-7-70EMAT.T2.P8` — A missing milestone snapshot entry returns invalid with snapshotMismatch.

<a id="req-sp-7-70emat.t2.p9"></a>`REQ-SP-7-70EMAT.T2.P9` — An excess milestone snapshot entry returns invalid with snapshotMismatch.

<a id="req-sp-7-70emat.t2.p10"></a>`REQ-SP-7-70EMAT.T2.P10` — Exactly one correct snapshot entry for a single hop verifies and yields the correct final point and replay index.

<a id="req-sp-7-70emat.t2.p11"></a>`REQ-SP-7-70EMAT.T2.P11` — A changed shared block in the second overlapping run breaks the proof even when its supplied snapshot matches that changed block.

<a id="req-sp-7-70emat.t2.p20"></a>`REQ-SP-7-70EMAT.T2.P20` — A finalized hop whose first block claims an inbound height other than that of its verified on-chain inbound message is invalid.

#### <a id="req-sp-3-sp1jg4.t2"></a>`REQ-SP-3-SP1JG4.T2`

**Requirements / invariants:**

[`REQ-SP-3-SP1JG4`](state-proofs.md#req-sp-3-sp1jg4)

**Setup and stimulus:**

Exercise each stated input through the public verification, construction or audit boundary.

**Expected result:**

The explicit result in each permutation holds; rejected evidence has no unauthorized state effect.

**Required permutations:**

<a id="req-sp-3-sp1jg4.t2.p1"></a>`REQ-SP-3-SP1JG4.T2.P1` — A participant-addition hop with old and new union signatures verifies and finalizes its authenticated snapshot.

<a id="req-sp-3-sp1jg4.t2.p2"></a>`REQ-SP-3-SP1JG4.T2.P2` — A participant-removal hop with the old and new union signatures verifies and finalizes its authenticated snapshot.

<a id="req-sp-3-sp1jg4.t2.p3"></a>`REQ-SP-3-SP1JG4.T2.P3` — A proven departure followed by a proven join uses each hop's own union, so the departed signer is not needed for the later join.

<a id="req-sp-3-sp1jg4.t2.p4"></a>`REQ-SP-3-SP1JG4.T2.P4` — Omitting the earlier departure hop leaves its signer required by the anchor-to-join union; missing that signature rejects the hop.

<a id="req-sp-3-sp1jg4.t2.p5"></a>`REQ-SP-3-SP1JG4.T2.P5` — Below-threshold signatures on an above-anchor hop return invalid.

<a id="req-sp-3-sp1jg4.t2.p6"></a>`REQ-SP-3-SP1JG4.T2.P6` — Exactly the required signer set finalizes an above-anchor hop.

<a id="req-sp-3-sp1jg4.t2.p7"></a>`REQ-SP-3-SP1JG4.T2.P7` — A complete required signer set plus an outside signer still finalizes the hop.

<a id="req-sp-3-sp1jg4.t2.p8"></a>`REQ-SP-3-SP1JG4.T2.P8` — A removal hop missing the departing old-set member signature is invalid.

<a id="req-sp-3-sp1jg4.t2.p9"></a>`REQ-SP-3-SP1JG4.T2.P9` — An addition hop missing the joining new-set member signature is invalid.

<a id="req-sp-3-sp1jg4.t2.p10"></a>`REQ-SP-3-SP1JG4.T2.P10` — Several unfinalized membership changes committed in one anchor run remain a valid replay tail without advancing the finalized point.

<a id="req-sp-3-sp1jg4.t2.p11"></a>`REQ-SP-3-SP1JG4.T2.P11` — Separating unsigned membership changes into claimed final hops returns invalid.

<a id="req-sp-3-sp1jg4.t2.p12"></a>`REQ-SP-3-SP1JG4.T2.P12` — Duplicate signatures from one required participant cannot replace the missing required signer.

<a id="req-sp-3-sp1jg4.t2.p13"></a>`REQ-SP-3-SP1JG4.T2.P13` — An outside signer cannot replace a missing required participant.

<a id="req-sp-3-sp1jg4.t2.p14"></a>`REQ-SP-3-SP1JG4.T2.P14` — A block-one addition with the complete old/new/consumed-joiner union finalizes block one.

<a id="req-sp-3-sp1jg4.t2.p15"></a>`REQ-SP-3-SP1JG4.T2.P15` — A block-one removal with the old/new union including the leaver finalizes block one.

<a id="req-sp-3-sp1jg4.t2.p16"></a>`REQ-SP-3-SP1JG4.T2.P16` — A block-one removal missing the leaver signature remains a valid unfinalized tail of genesis block zero.

<a id="req-sp-3-sp1jg4.t2.p17"></a>`REQ-SP-3-SP1JG4.T2.P17` — A block-one addition missing the joiner signature remains a valid unfinalized tail of genesis block zero.

<a id="req-sp-3-sp1jg4.t2.p18"></a>`REQ-SP-3-SP1JG4.T2.P18` — A later on-chain slash preserves validity of a complete historical proof and does not remove the slashed signer from its required threshold.

<a id="req-sp-3-sp1jg4.t2.p19"></a>`REQ-SP-3-SP1JG4.T2.P19` — A hop consuming a JOIN while the joiner is absent from both endpoint sets fails without that joiner signature, with authenticated snapshot evidence.

<a id="req-sp-3-sp1jg4.t2.p20"></a>`REQ-SP-3-SP1JG4.T2.P20` — A hop consuming a JOIN while the joiner is absent from both endpoint sets verifies with that joiner signature and finalizes its snapshot.

<a id="req-sp-3-sp1jg4.t2.p21"></a>`REQ-SP-3-SP1JG4.T2.P21` — One hop that combines a join, an exit and a rejoin and ends at a later block than the change block verifies with the complete union and fails without one required signer.

#### <a id="req-sp-8-fbjvpv.t2"></a>`REQ-SP-8-FBJVPV.T2`

**Requirements / invariants:**

[`REQ-SP-8-FBJVPV`](state-proofs.md#req-sp-8-fbjvpv)

**Setup and stimulus:**

Exercise each stated input through the public verification, construction or audit boundary.

**Expected result:**

The explicit result in each permutation holds; rejected evidence has no unauthorized state effect.

**Required permutations:**

<a id="req-sp-8-fbjvpv.t2.p2"></a>`REQ-SP-8-FBJVPV.T2.P2` — The last milestone starts at the latest provable final block and holds its unfinalized tail inside one chain-valid milestone.

<a id="req-sp-8-fbjvpv.t2.p3"></a>`REQ-SP-8-FBJVPV.T2.P3` — A join hop whose supporting run overlaps a later final point keeps that point as a separate last milestone and the chain verifies both.

<a id="req-sp-8-fbjvpv.t2.p4"></a>`REQ-SP-8-FBJVPV.T2.P4` — Two membership changes each keep the shortest run that covers their required signers; the latest fully signed head becomes a separate final milestone.

<a id="req-sp-8-fbjvpv.t2.p5"></a>`REQ-SP-8-FBJVPV.T2.P5` — When no block after the preceding join milestone's start is final, the tail extends that milestone through the latest block without duplicating its start.

<a id="req-sp-8-fbjvpv.t2.p6"></a>`REQ-SP-8-FBJVPV.T2.P6` — When block n+1 supplies finality evidence for n, the proof keeps n+1; snapshot preparation targets n and has update calldata.

<a id="req-sp-8-fbjvpv.t2.p7"></a>`REQ-SP-8-FBJVPV.T2.P7` — A maintained proof that starts at the chain's anchor keeps only later final hops and verifies from that anchor.

<a id="req-sp-8-fbjvpv.t2.p9"></a>`REQ-SP-8-FBJVPV.T2.P9` — A private final point above the anchor supplies the verification start while the maintained proof stays rooted at the chain's anchor.

<a id="req-sp-8-fbjvpv.t2.p14"></a>`REQ-SP-8-FBJVPV.T2.P14` — When a snapshot that the maintained proof needs is missing, the peer's own dispute fails fatally and leaves the chain dispute window without commitments.

<a id="req-sp-8-fbjvpv.t2.p15"></a>`REQ-SP-8-FBJVPV.T2.P15` — When a snapshot that the maintained proof needs is missing, sync payload generation throws and serves no shorter proof.

<a id="req-sp-8-fbjvpv.t2.p17"></a>`REQ-SP-8-FBJVPV.T2.P17` — With required proof material present, snapshot posting sends updateStateSnapshotSameFork and the chain adopts the newer last-milestone final point.

#### <a id="req-sp-3-sp1jg4.t3"></a>`REQ-SP-3-SP1JG4.T3`

**Requirements / invariants:**

[`REQ-SP-3-SP1JG4`](state-proofs.md#req-sp-3-sp1jg4)

**Setup and stimulus:**

Exercise each stated input through the public verification, construction or audit boundary.

**Expected result:**

The explicit result in each permutation holds; rejected evidence has no unauthorized state effect.

**Required permutations:**

<a id="req-sp-3-sp1jg4.t3.p1"></a>`REQ-SP-3-SP1JG4.T3.P1` — A hop consuming then removing a joiner, absent from both endpoint participant sets, is not final without that joiner; adding its signature makes SDK construction retain it and the chain's canonical walk verify.

<a id="req-sp-3-sp1jg4.t3.p2"></a>`REQ-SP-3-SP1JG4.T3.P2` — An ordinary join hop retains exactly the previous/resulting participant union signatures and produces chain-valid finalized-only and tailed proofs.

#### <a id="req-sp-4-ncsex4.t3"></a>`REQ-SP-4-NCSEX4.T3`

**Requirements / invariants:**

[`REQ-SP-4-NCSEX4`](state-proofs.md#req-sp-4-ncsex4)

**Setup and stimulus:**

Exercise each stated input through the public verification, construction or audit boundary.

**Expected result:**

The explicit result in each permutation holds; rejected evidence has no unauthorized state effect.

**Required permutations:**

<a id="req-sp-4-ncsex4.t3.p1"></a>`REQ-SP-4-NCSEX4.T3.P1` — Before successor anchor adoption, a proof of the successor's genesis block zero alone uses the successor genesis at the chain tier, never the ancestor anchor.

<a id="req-sp-4-ncsex4.t3.p2"></a>`REQ-SP-4-NCSEX4.T3.P2` — Before successor anchor adoption, an unfinalized block one linked to genesis block zero uses the successor genesis at the chain tier and replays from block one.

<a id="req-sp-4-ncsex4.t3.p3"></a>`REQ-SP-4-NCSEX4.T3.P3` — Ancestor genesis evidence supplied for a successor fork fails chain verification.

<a id="req-sp-4-ncsex4.t3.p4"></a>`REQ-SP-4-NCSEX4.T3.P4` — Genuine successor genesis verifies, but substituting its origin fork causes chain verification to fail.

<a id="req-sp-4-ncsex4.t3.p5"></a>`REQ-SP-4-NCSEX4.T3.P5` — Undecodable material inside a wholly skipped pre-anchor milestone does not prevent sync; planted historical block and snapshot are not stored.

<a id="req-sp-4-ncsex4.t3.p6"></a>`REQ-SP-4-NCSEX4.T3.P6` — A proof of genesis block zero alone with its one snapshot entry syncs successfully and installs the genesis state at height zero.

#### <a id="req-sp-9-v7xh7j.t3"></a>`REQ-SP-9-V7XH7J.T3`

**Requirements / invariants:**

[`REQ-SP-9-V7XH7J`](state-proofs.md#req-sp-9-v7xh7j)

**Setup and stimulus:**

Exercise each stated input through the public verification, construction or audit boundary.

**Expected result:**

The explicit result in each permutation holds; rejected evidence has no unauthorized state effect.

**Required permutations:**

<a id="req-sp-9-v7xh7j.t3.p1"></a>`REQ-SP-9-V7XH7J.T3.P1` — Shared proof verification accepts its latest private final start without invoking the chain walk.

<a id="req-sp-9-v7xh7j.t3.p2"></a>`REQ-SP-9-V7XH7J.T3.P2` — With no private final state above the anchor, shared verification accepts the chain walk and never reads the mirror.

<a id="req-sp-9-v7xh7j.t3.p3"></a>`REQ-SP-9-V7XH7J.T3.P3` — A proof conflicting at private final height returns false there but is accepted from the chain's anchor.

<a id="req-sp-9-v7xh7j.t3.p4"></a>`REQ-SP-9-V7XH7J.T3.P4` — A requester with no finalized state that accepts the proof walks it from the chain's anchor, which establishes the same proof.

<a id="req-sp-9-v7xh7j.t3.p6"></a>`REQ-SP-9-V7XH7J.T3.P6` — An unlinked block causes the private-final and chain tiers to return false; shared verification returns the chain invalid verdict without throwing.

<a id="req-sp-9-v7xh7j.t3.p7"></a>`REQ-SP-9-V7XH7J.T3.P7` — When the local final point's own data is missing, verification throws and no later proof tier runs.

<a id="req-sp-9-v7xh7j.t3.p9"></a>`REQ-SP-9-V7XH7J.T3.P9` — A node RPC failure during the chain walk throws without an invalid-proof verdict.

<a id="req-sp-9-v7xh7j.t3.p10"></a>`REQ-SP-9-V7XH7J.T3.P10` — A participant sync accepts its local finalized tier without a chain walk or responder penalty.

<a id="req-sp-9-v7xh7j.t3.p11"></a>`REQ-SP-9-V7XH7J.T3.P11` — After local-final proof verification succeeds, a forged latest-fork outbound block still fails the independent sync check.

<a id="req-sp-9-v7xh7j.t3.p12"></a>`REQ-SP-9-V7XH7J.T3.P12` — A fresh requester skips absent private finality, accepts the chain proof walk and does not read the mirror.

<a id="req-sp-9-v7xh7j.t3.p14"></a>`REQ-SP-9-V7XH7J.T3.P14` — A conflicting proof fails the private-final walk but passes the chain walk, and the served full state is not the state of the proof's final point: sync rejects it before any replay and blacklists the responder.

<a id="req-sp-9-v7xh7j.t3.p15"></a>`REQ-SP-9-V7XH7J.T3.P15` — A requester whose own finalized state is below a newer chain anchor accepts sync through chain-anchor verification.

<a id="req-sp-9-v7xh7j.t3.p17"></a>`REQ-SP-9-V7XH7J.T3.P17` — Undecodable retained last-block bytes return false at both proof tiers; sync rejects as invalid milestones and blacklists the responder without throwing.

<a id="req-sp-9-v7xh7j.t3.p18"></a>`REQ-SP-9-V7XH7J.T3.P18` — Local-final executor failure during sync throws with no later walk, proof-rejection reason or blacklist.

<a id="req-sp-9-v7xh7j.t3.p20"></a>`REQ-SP-9-V7XH7J.T3.P20` — Node RPC failure during the chain walk of a fresh sync throws without installing a head or penalizing the responder.

#### <a id="req-sp-7-70emat.t3"></a>`REQ-SP-7-70EMAT.T3`

**Requirements / invariants:**

[`REQ-SP-7-70EMAT`](state-proofs.md#req-sp-7-70emat)

**Setup and stimulus:**

Exercise each stated input through the public verification, construction or audit boundary.

**Expected result:**

The explicit result in each permutation holds; rejected evidence has no unauthorized state effect.

**Required permutations:**

<a id="req-sp-7-70emat.t3.p1"></a>`REQ-SP-7-70EMAT.T3.P1` — A checked block signed by a real participant other than its author makes sync reject/blacklist without storing proof blocks.

<a id="req-sp-7-70emat.t3.p2"></a>`REQ-SP-7-70EMAT.T3.P2` — An unrecoverable required confirmation makes sync reject/blacklist as invalid proof, without throwing or storing proof blocks.

<a id="req-sp-7-70emat.t3.p3"></a>`REQ-SP-7-70EMAT.T3.P3` — Excess milestone snapshots make sync reject/blacklist and store neither proof blocks nor excess snapshots/states/change points.

<a id="req-sp-7-70emat.t3.p4"></a>`REQ-SP-7-70EMAT.T3.P4` — Missing milestone snapshot makes sync reject/blacklist without storing proof blocks or change points.

<a id="req-sp-7-70emat.t3.p5"></a>`REQ-SP-7-70EMAT.T3.P5` — Exact one-snapshot-per-milestone payload syncs successfully, stores the checked head, and holds a chain-valid proof.

#### <a id="req-sp-10-jmvhtb.t3"></a>`REQ-SP-10-JMVHTB.T3`

**Requirements / invariants:**

[`REQ-SP-10-JMVHTB`](state-proofs.md#req-sp-10-jmvhtb)

**Setup and stimulus:**

Exercise each stated input through the public verification, construction or audit boundary.

**Expected result:**

The explicit result in each permutation holds; rejected evidence has no unauthorized state effect.

**Required permutations:**

<a id="req-sp-10-jmvhtb.t3.p1"></a>`REQ-SP-10-JMVHTB.T3.P1` — Compact sync installs above an already queued gossip block while omitting its history; release drops that block without closing the spectator or blacklisting honest sources, and the spectator then follows a new live head.

#### <a id="req-sp-10-jmvhtb.t4"></a>`REQ-SP-10-JMVHTB.T4`

**Requirements / invariants:**

[`REQ-SP-10-JMVHTB`](state-proofs.md#req-sp-10-jmvhtb)

**Setup and stimulus:**

Exercise each stated input through the public verification, construction or audit boundary.

**Expected result:**

The explicit result in each permutation holds; rejected evidence has no unauthorized state effect.

**Required permutations:**

<a id="req-sp-10-jmvhtb.t4.p1"></a>`REQ-SP-10-JMVHTB.T4.P1` — A participant missing an unfinalized block one syncs and replays it from genesis block zero, reaches the same block and state, then authors onward; the progressed proof verifies on chain.

<a id="req-sp-10-jmvhtb.t4.p2"></a>`REQ-SP-10-JMVHTB.T4.P2` — A later joiner synced past a finalized join keeps its participant-change hop, holds a genesis-start proof after joining and progress, and constructs a dispute whose proof verifies on chain.

<a id="req-sp-10-jmvhtb.t4.p3"></a>`REQ-SP-10-JMVHTB.T4.P3` — After a departure and later join, a synced peer retains both change hops, serves its proof that synchronizes a fresh spectator to the same state, and posts a chain snapshot with the departed member absent and the joiner present.

<a id="req-sp-10-jmvhtb.t4.p4"></a>`REQ-SP-10-JMVHTB.T4.P4` — Two unfinalized participant changes remain inside the final milestone tail rather than starting milestones; a sync-only observer replays them, obtains the same state and participants, and holds a verified proof.

<a id="req-sp-10-jmvhtb.t4.p5"></a>`REQ-SP-10-JMVHTB.T4.P5` — When the chain anchor advances into an in-flight proof range, sync succeeds without blacklisting, persists the anchor block and newer state while omitting below-anchor history, and holds an anchor-start proof that synchronizes a fresh spectator.

<a id="req-sp-10-jmvhtb.t4.p6"></a>`REQ-SP-10-JMVHTB.T4.P6` — A spectator synced across an unposted departure retains the departure hop and holds verified proofs before and after progress; after adopting the exit snapshot its proof starts at that anchor without older proof blocks.

<a id="req-sp-10-jmvhtb.t4.p7"></a>`REQ-SP-10-JMVHTB.T4.P7` — After exit-anchor adoption pruned older blocks and snapshots, a synced spectator serves a verified proof, constructs a chain-verified dispute proof, then posts a newer snapshot.

<a id="req-sp-10-jmvhtb.t4.p8"></a>`REQ-SP-10-JMVHTB.T4.P8` — A sync-only observer persists separated milestone runs supported by several-block virtual voting, leaves every gap block absent, holds the same runs and constructs a chain-verified dispute proof.

<a id="req-sp-10-jmvhtb.t4.p9"></a>`REQ-SP-10-JMVHTB.T4.P9` — A sync-only observer accepts overlapping compact milestones, retains matching shared-block hashes and signer sets with no gap history, and holds the same chain-verified runs and a chain-verified dispute proof.

<a id="req-sp-10-jmvhtb.t4.p10"></a>`REQ-SP-10-JMVHTB.T4.P10` — A tail block also used as earlier-change support is replayed during real observer sync; every tail block hash and latest application-state hash match the responder.

<a id="req-sp-10-jmvhtb.t4.p11"></a>`REQ-SP-10-JMVHTB.T4.P11` — A forged transition in a repeated tail block passes the proof walk but fails tail replay; a fresh spectator installs nothing and closes, while the honest responder proof remains valid.

<a id="req-sp-10-jmvhtb.t4.p12"></a>`REQ-SP-10-JMVHTB.T4.P12` — A peer holds chain-valid proofs while synced, pending, participating and after progress, retains the finalized join hop, then re-roots at a moved anchor and constructs a chain-verified dispute proof.

<a id="req-sp-10-jmvhtb.t4.p13"></a>`REQ-SP-10-JMVHTB.T4.P13` — A former spectator now participating prunes older blocks and snapshots after anchor movement, serves a verified proof, constructs a chain-verified dispute proof and posts a newer snapshot.

<a id="req-sp-10-jmvhtb.t4.p14"></a>`REQ-SP-10-JMVHTB.T4.P14` — A peer frozen by its own dispute audits a higher view and keeps its accepted latest state, adds no own confirmation or active-view advance, keeps its own dispute at the frozen commitment, and resolves using the higher state.

#### <a id="req-sp-8-fbjvpv.t3"></a>`REQ-SP-8-FBJVPV.T3`

**Requirements / invariants:**

[`REQ-SP-8-FBJVPV`](state-proofs.md#req-sp-8-fbjvpv)

**Setup and stimulus:**

Exercise each stated input through the public verification, construction or audit boundary.

**Expected result:**

The explicit result in each permutation holds; rejected evidence has no unauthorized state effect.

**Required permutations:**

<a id="req-sp-8-fbjvpv.t3.p1"></a>`REQ-SP-8-FBJVPV.T3.P1` — A peer whose own final state is below the chain anchor holds the same proof as a current peer after it adopts the anchor; chain verification and a real spectator sync accept it.

<a id="req-sp-8-fbjvpv.t3.p2"></a>`REQ-SP-8-FBJVPV.T3.P2` — Before successor adoption a participant and a fresh synced spectator hold chain-valid proofs from the successor's genesis block zero while the chain snapshot stays on the source fork; after adoption and progress the spectator's proof starts at the successor anchor.

#### <a id="req-sp-9-v7xh7j.t4"></a>`REQ-SP-9-V7XH7J.T4`

**Requirements / invariants:**

[`REQ-SP-9-V7XH7J`](state-proofs.md#req-sp-9-v7xh7j)

**Setup and stimulus:**

Exercise each stated input through the public verification, construction or audit boundary.

**Expected result:**

The explicit result in each permutation holds; rejected evidence has no unauthorized state effect.

**Required permutations:**

<a id="req-sp-9-v7xh7j.t4.p1"></a>`REQ-SP-9-V7XH7J.T4.P1` — A spectator with its own later finalized point accepts an earlier-start proof containing a newer unfinalized tail, preserves its finalized block, reaches the same latest state, and does not blacklist the responder.

<a id="req-sp-9-v7xh7j.t4.p2"></a>`REQ-SP-9-V7XH7J.T4.P2` — A request names a height and the responder serves a valid proof that ends below it: the spectator rejects the proof, blacklists the responder and keeps its height and application-state hash.

<a id="req-sp-9-v7xh7j.t4.p3"></a>`REQ-SP-9-V7XH7J.T4.P3` — An honest isolated spectator serves its own valid proof, which meets the request but ends below the requester's final point: the requester keeps its newer view and state, and nobody is blacklisted.

<a id="req-sp-9-v7xh7j.t4.p4"></a>`REQ-SP-9-V7XH7J.T4.P4` — An honest responder restarted with the same key serves its own older valid proof, which meets the request: the requester keeps its final block and application-state hash, and nobody is blacklisted.

<a id="req-sp-9-v7xh7j.t4.p5"></a>`REQ-SP-9-V7XH7J.T4.P5` — A pending auditor with no conflicting final block and no required anchor state throws on an otherwise real anchored history without storing any counter.

#### <a id="req-sp-10-jmvhtb.t5"></a>`REQ-SP-10-JMVHTB.T5`

**Requirements / invariants:**

[`REQ-SP-10-JMVHTB`](state-proofs.md#req-sp-10-jmvhtb)

**Setup and stimulus:**

Exercise each stated input through the public verification, construction or audit boundary.

**Expected result:**

The explicit result in each permutation holds; rejected evidence has no unauthorized state effect.

**Required permutations:**

<a id="req-sp-10-jmvhtb.t5.p1"></a>`REQ-SP-10-JMVHTB.T5.P1` — Applying the same anchor-rooted proof twice while its head is locally final accepts both, performs no second state install or replay, and preserves exact stored block hashes/signers and state hash.

<a id="req-sp-10-jmvhtb.t5.p2"></a>`REQ-SP-10-JMVHTB.T5.P2` — Applying an older proof then a newer final proof accepts both, installs the new state and prunes blocks below the new final point that the proof does not need.

<a id="req-sp-10-jmvhtb.t5.p3"></a>`REQ-SP-10-JMVHTB.T5.P3` — After installing the anchor state, receiving a valid run with earlier genuine supplied state still accepts and replays using held state to reach the responder tip without blacklist.

<a id="req-sp-10-jmvhtb.t5.p4"></a>`REQ-SP-10-JMVHTB.T5.P4` — Receiving a proof rooted before a newly adopted anchor retains the observed anchor and suffix, and holds a chain-valid proof whose material starts no earlier than that anchor.

<a id="req-sp-10-jmvhtb.t5.p5"></a>`REQ-SP-10-JMVHTB.T5.P5` — Syncing past an unposted finalized departure stores its participant-change point and holds a valid multi-milestone proof including the departure hop.

<a id="req-sp-10-jmvhtb.t5.p6"></a>`REQ-SP-10-JMVHTB.T5.P6` — After a first sync, a newer proof verifies from private finality without another chain walk, while the maintained proof still starts at the original chain anchor.

<a id="req-sp-10-jmvhtb.t5.p7"></a>`REQ-SP-10-JMVHTB.T5.P7` — Applying known proof data twice then new data installs state on the first and third application only, replays nothing on repetition, and yields the new state and a chain-valid proof.

<a id="req-sp-10-jmvhtb.t5.p8"></a>`REQ-SP-10-JMVHTB.T5.P8` — A synced unfinalized tail persists both replayed blocks, their snapshots and full states and advances the active head through the tail.

<a id="req-sp-10-jmvhtb.t5.p9"></a>`REQ-SP-10-JMVHTB.T5.P9` — A wholly pre-anchor milestone with forged participant snapshot is skipped without storing its block/snapshot/change point; retained proof syncs and verifies from the anchor.

<a id="req-sp-10-jmvhtb.t5.p10"></a>`REQ-SP-10-JMVHTB.T5.P10` — A forged participant-change prefix inside an anchor-containing run is clipped; its block/snapshot/change point is absent while retained suffix syncs and verifies from the anchor.

<a id="req-sp-10-jmvhtb.t5.p11"></a>`REQ-SP-10-JMVHTB.T5.P11` — A later support block retains the signature needed for virtual finality, gap history is absent, and a proof ending at that support block uses the two-block run and verifies.

<a id="req-sp-10-jmvhtb.t5.p12"></a>`REQ-SP-10-JMVHTB.T5.P12` — Verified support evidence outside replay is stored as a block with its signatures but does not cause its resulting snapshot or full state to be stored.

<a id="req-sp-10-jmvhtb.t5.p13"></a>`REQ-SP-10-JMVHTB.T5.P13` — Repeated occurrences of the same block contribute distinct signatures that merge in storage; the tail applies and a proof ending at the merged block proves it final as a one-block milestone.

<a id="req-sp-10-jmvhtb.t5.p14"></a>`REQ-SP-10-JMVHTB.T5.P14` — A threshold hop above the anchor syncs without contiguous gap history; those gap heights remain absent and the proof verifies from the anchor.

<a id="req-sp-10-jmvhtb.t5.p15"></a>`REQ-SP-10-JMVHTB.T5.P15` — After compact sync, two later final blocks advance the spectator's final point to the new head, and support evidence that no hop needs is pruned.

<a id="req-sp-10-jmvhtb.t5.p16"></a>`REQ-SP-10-JMVHTB.T5.P16` — After compact sync and progress, a new chain anchor becomes the start of the proof, and blocks and snapshots below it are pruned.

<a id="req-sp-10-jmvhtb.t5.p17"></a>`REQ-SP-10-JMVHTB.T5.P17` — When requester latest height equals the served finalized replay base, sync replays from its own state, reaches the tip and matches responder state without blacklist.

<a id="req-sp-10-jmvhtb.t5.p18"></a>`REQ-SP-10-JMVHTB.T5.P18` — When requester latest height is one below the served finalized replay base, sync installs the base, reaches the tip and matches responder state without blacklist.

<a id="req-sp-10-jmvhtb.t5.p19"></a>`REQ-SP-10-JMVHTB.T5.P19` — When the served finalized replay base has a lower block height and a higher inbound height than the requester latest block, sync installs the base without blacklist.

#### <a id="req-sp-7-70emat.t4"></a>`REQ-SP-7-70EMAT.T4`

**Requirements / invariants:**

[`REQ-SP-7-70EMAT`](state-proofs.md#req-sp-7-70emat)

**Setup and stimulus:**

Exercise each stated input through the public verification, construction or audit boundary.

**Expected result:**

The explicit result in each permutation holds; rejected evidence has no unauthorized state effect.

**Required permutations:**

<a id="req-sp-7-70emat.t4.p1"></a>`REQ-SP-7-70EMAT.T4.P1` — An overlapping occurrence with different authenticated contents at the same height/author is rejected as different blocks at one height, blacklists its responder and stores none of the inspected proof blocks.

#### <a id="req-sp-8-fbjvpv.t4"></a>`REQ-SP-8-FBJVPV.T4`

**Requirements / invariants:**

[`REQ-SP-8-FBJVPV`](state-proofs.md#req-sp-8-fbjvpv)

**Setup and stimulus:**

Exercise each stated input through the public verification, construction or audit boundary.

**Expected result:**

The explicit result in each permutation holds; rejected evidence has no unauthorized state effect.

**Required permutations:**

<a id="req-sp-8-fbjvpv.t4.p1"></a>`REQ-SP-8-FBJVPV.T4.P1` — A final first block with later unfinalized tail yields update calldata only for that finalized snapshot; posting sends updateStateSnapshotSameFork and chain adopts it.

<a id="req-sp-8-fbjvpv.t4.p2"></a>`REQ-SP-8-FBJVPV.T4.P2` — Sufficient direct finality at the last milestone first block yields update calldata and chain adoption of that snapshot.

<a id="req-sp-8-fbjvpv.t4.p3"></a>`REQ-SP-8-FBJVPV.T4.P3` — With only genesis block zero final, snapshot preparation has no calldata or target, and posting resolves without a send or anchor change.

<a id="req-sp-8-fbjvpv.t4.p4"></a>`REQ-SP-8-FBJVPV.T4.P4` — A threshold-final block one yields update evidence and replaces genesis with its resulting snapshot.

<a id="req-sp-8-fbjvpv.t4.p5"></a>`REQ-SP-8-FBJVPV.T4.P5` — An unfinalized block one yields no update target or calldata; posting resolves with zero sends and an unchanged genesis anchor.

<a id="req-sp-8-fbjvpv.t4.p6"></a>`REQ-SP-8-FBJVPV.T4.P6` — When the only final point is the current anchor and all later blocks are unfinalized, snapshot preparation has no target/calldata and posting sends nothing or changes no anchor.

<a id="req-sp-8-fbjvpv.t4.p7"></a>`REQ-SP-8-FBJVPV.T4.P7` — Overlapping join support and a later finalized point remain separate milestones in the update evidence; the submitted update adopts the later point, not the join block.

#### <a id="req-sp-9-v7xh7j.t5"></a>`REQ-SP-9-V7XH7J.T5`

**Requirements / invariants:**

[`REQ-SP-9-V7XH7J`](state-proofs.md#req-sp-9-v7xh7j)

**Setup and stimulus:**

Exercise each stated input through the public verification, construction or audit boundary.

**Expected result:**

The explicit result in each permutation holds; rejected evidence has no unauthorized state effect.

**Required permutations:**

<a id="req-sp-9-v7xh7j.t5.p1"></a>`REQ-SP-9-V7XH7J.T5.P1` — A compact-synced auditor missing older application state accepts a current dispute and stores no counter.

<a id="req-sp-9-v7xh7j.t5.p2"></a>`REQ-SP-9-V7XH7J.T5.P2` — A late pending auditor without the departure application state accepts an eligible leaver's last-signed dispute, stores no counter, leaves old state absent and constructs its own proof above the departure height.

<a id="req-sp-9-v7xh7j.t5.p3"></a>`REQ-SP-9-V7XH7J.T5.P3` — A late pending auditor accepts an older pending-participant dispute using a trusted start, performs no local or chain balance check, leaves old application state absent and submits exactly one newer dispute committed on-chain.

<a id="req-sp-9-v7xh7j.t5.p4"></a>`REQ-SP-9-V7XH7J.T5.P4` — The late auditor responds to an older pending-participant dispute with a newer on-chain commitment in posted-auditing-data form when the last run lacks that pending participant signature and chain omission permission is false.

<a id="req-sp-9-v7xh7j.t5.p5"></a>`REQ-SP-9-V7XH7J.T5.P5` — A late pending auditor accepts an eligible departed submitter's older dispute using a trusted start without local or chain balance checks or recovery of departure state, then submits exactly one newer committed dispute.

<a id="req-sp-9-v7xh7j.t5.p6"></a>`REQ-SP-9-V7XH7J.T5.P6` — An honest consumed join in an unfinalized last-milestone tail with posted auditing data is accepted without any stored fraud proof.

<a id="req-sp-9-v7xh7j.t5.p7"></a>`REQ-SP-9-V7XH7J.T5.P7` — A transport failure of the chain's verification read during a committed dispute audit is a fatal error: the audit stores no fraud proof, submits no kill or dispute, and leaves the original commitment present.

<a id="req-sp-9-v7xh7j.t5.p8"></a>`REQ-SP-9-V7XH7J.T5.P8` — When an auditor lacks the full state at its finalized replay base and the higher dispute posts no auditing data, audit fails fatally without a fraud proof, kill or dispute upload and keeps its active next height.

#### <a id="req-sp-8-fbjvpv.t5"></a>`REQ-SP-8-FBJVPV.T5`

**Requirements / invariants:**

[`REQ-SP-8-FBJVPV`](state-proofs.md#req-sp-8-fbjvpv)

**Setup and stimulus:**

Exercise each stated input through the public verification, construction or audit boundary.

**Expected result:**

The explicit result in each permutation holds; rejected evidence has no unauthorized state effect.

**Required permutations:**

<a id="req-sp-8-fbjvpv.t5.p1"></a>`REQ-SP-8-FBJVPV.T5.P1` — A poster whose head lacks finality posts only its preceding final snapshot; the canonical anchor adopts that snapshot and later live progress continues.

<a id="req-sp-8-fbjvpv.t5.p2"></a>`REQ-SP-8-FBJVPV.T5.P2` — With only unfinalized progress beyond the chain anchor, snapshot posting sends no transaction (unchanged sender nonce) and leaves anchor unchanged; after new finality, posting advances to the new head.

<a id="req-sp-8-fbjvpv.t5.p3"></a>`REQ-SP-8-FBJVPV.T5.P3` — A final point later than the membership-change hop is posted despite overlapping support, and chain snapshot matches that later block rather than the change snapshot.

#### <a id="req-sp-10-jmvhtb.t6"></a>`REQ-SP-10-JMVHTB.T6`

**Requirements / invariants:**

[`REQ-SP-10-JMVHTB`](state-proofs.md#req-sp-10-jmvhtb)

**Setup and stimulus:**

Exercise each stated input through the public verification, construction or audit boundary.

**Expected result:**

The explicit result in each permutation holds; rejected evidence has no unauthorized state effect.

**Required permutations:**

<a id="req-sp-10-jmvhtb.t6.p1"></a>`REQ-SP-10-JMVHTB.T6.P1` — A sync-only observer accepts overlapping compact proof, stores shared block hashes matching responder and holds the same canonically valid milestone runs.

#### <a id="req-sp-9-v7xh7j.t6"></a>`REQ-SP-9-V7XH7J.T6`

**Requirements / invariants:**

[`REQ-SP-9-V7XH7J`](state-proofs.md#req-sp-9-v7xh7j)

**Setup and stimulus:**

Exercise each stated input through the public verification, construction or audit boundary.

**Expected result:**

The explicit result in each permutation holds; rejected evidence has no unauthorized state effect.

**Required permutations:**

<a id="req-sp-9-v7xh7j.t6.p1"></a>`REQ-SP-9-V7XH7J.T6.P1` — For an inserted above-anchor hop lacking required confirmations, the earlier-start auditor kills with exactly InvalidStateProof and is not slashed, while newer-start auditors confirm the same dispute and store no counters.

<a id="req-sp-9-v7xh7j.t6.p2"></a>`REQ-SP-9-V7XH7J.T6.P2` — For an inserted earlier retained run skipping an intermediate height, the earlier-start auditor kills with exactly InvalidStateProof and is not slashed, while newer-start auditors confirm the same dispute and store no counters.

<a id="req-sp-9-v7xh7j.t6.p3"></a>`REQ-SP-9-V7XH7J.T6.P3` — For a posted earlier-milestone snapshot row substituted with the final head snapshot, the earlier-start auditor kills with exactly InvalidStateProof and is not slashed, while newer-start auditors confirm the same dispute and store no counters.

<a id="req-sp-9-v7xh7j.t6.p4"></a>`REQ-SP-9-V7XH7J.T6.P4` — A malformed milestone wholly below the chain anchor is skipped: auditors confirm the dispute, hold no block below the anchor, never store the forged block and do not slash the submitter.

<a id="req-sp-9-v7xh7j.t6.p5"></a>`REQ-SP-9-V7XH7J.T6.P5` — An omitted-data last run containing undecodable bytes before its interior chain anchor is confirmed by every listed auditor with no stored counter and no submitter slash; the channel resolves.

<a id="req-sp-9-v7xh7j.t6.p6"></a>`REQ-SP-9-V7XH7J.T6.P6` — A blind pending auditor confirms the real final head and correct tail using required posted data before gossip restoration; all listed auditors then confirm, store no counter and do not slash the self-removing submitter.

<a id="req-sp-9-v7xh7j.t6.p7"></a>`REQ-SP-9-V7XH7J.T6.P7` — A participant initially holding only the anchor height accepts an omitted-data dispute spanning the anchor and unfinalized tail, obtains latest snapshot and application state, and stores no counter despite a pending signer absent from the first block.

<a id="req-sp-9-v7xh7j.t6.p8"></a>`REQ-SP-9-V7XH7J.T6.P8` — A pending participant initially holding only anchor height accepts an omitted-data anchored tail, persists latest snapshot and application state, stores no counter and remains pending.

<a id="req-sp-9-v7xh7j.t6.p9"></a>`REQ-SP-9-V7XH7J.T6.P9` — With last-run head above the chain anchor and signatures from every required peer including pending joiner, chain omission permission is true; blind participant and pending auditor accept and recover the latest tail state from their own final head.

<a id="req-sp-9-v7xh7j.t6.p10"></a>`REQ-SP-9-V7XH7J.T6.P10` — When a pending signer makes omission impermissible, auditors accept the posted-data dispute; a direct copy marked unposted instead returns the availability counter, while normal resolution slashes the original block offender.

<a id="req-sp-9-v7xh7j.t6.p11"></a>`REQ-SP-9-V7XH7J.T6.P11` — An auditor whose own finalized state does not accept the proof reaches the chain proof tier, stores the same after-anchor transition-counter index one as an auditor walking from its own finalized state, and the dispute is killed with only submitter slashed.

<a id="req-sp-9-v7xh7j.t6.p12"></a>`REQ-SP-9-V7XH7J.T6.P12` — With chain anchor at index two inside the last run, an auditor on the chain tier and one on its own finalized state both store the tail transition counter at original index three; a kill lands and only submitter is slashed.

<a id="req-sp-9-v7xh7j.t6.p13"></a>`REQ-SP-9-V7XH7J.T6.P13` — For a nonauthentic block immediately after an interior anchor, an auditor on the chain tier stores the structure counter at original index three, the dispute is killed and only submitter is slashed.

<a id="req-sp-9-v7xh7j.t6.p14"></a>`REQ-SP-9-V7XH7J.T6.P14` — A forged below-chain-anchor block followed by an honest retained tail reaches the chain tier; through kill expiry auditors store no counters, observe no kill and nobody is slashed.

<a id="req-sp-9-v7xh7j.t6.p15"></a>`REQ-SP-9-V7XH7J.T6.P15` — A forged below-anchor prefix does not hide an invalid transition two blocks after the anchor: an auditor on the chain tier stores the tail transition counter at original index four, a kill lands and only submitter is slashed.

<a id="req-sp-9-v7xh7j.t6.p16"></a>`REQ-SP-9-V7XH7J.T6.P16` — A proof ending at the chain anchor with a forged block below it reaches the chain tier but remains without counters, kills or slashes through kill expiry.

<a id="req-sp-9-v7xh7j.t6.p17"></a>`REQ-SP-9-V7XH7J.T6.P17` — After the same forged below-anchor history, a genuine invalid transition immediately after the chain cutoff produces original index-three transition evidence; a kill lands and only submitter is slashed.

#### <a id="req-sp-9-v7xh7j.t7"></a>`REQ-SP-9-V7XH7J.T7`

**Requirements / invariants:**

[`REQ-SP-9-V7XH7J`](state-proofs.md#req-sp-9-v7xh7j)

**Setup and stimulus:**

Exercise each stated input through the public verification, construction or audit boundary.

**Expected result:**

The explicit result in each permutation holds; rejected evidence has no unauthorized state effect.

**Required permutations:**

<a id="req-sp-9-v7xh7j.t7.p1"></a>`REQ-SP-9-V7XH7J.T7.P1` — Audit accepts from its known local final point, produces no counter, and does not walk the chain.

<a id="req-sp-9-v7xh7j.t7.p2"></a>`REQ-SP-9-V7XH7J.T7.P2` — Substituting the genesis snapshot for the posted snapshot of the last milestone's first block makes audit reject with InvalidStateProof after one chain walk.

<a id="req-sp-9-v7xh7j.t7.p3"></a>`REQ-SP-9-V7XH7J.T7.P3` — When the local final point's own data is missing, audit throws before any chain walk and produces no counter.

<a id="req-sp-9-v7xh7j.t7.p4"></a>`REQ-SP-9-V7XH7J.T7.P4` — When no local final point establishes the proof, a chain transport failure makes audit throw with no counter.

<a id="req-sp-9-v7xh7j.t7.p5"></a>`REQ-SP-9-V7XH7J.T7.P5` — An unproven prefix below the local final point is skipped: trusted-start walk accepts without a chain walk and without counter.

<a id="req-sp-9-v7xh7j.t7.p6"></a>`REQ-SP-9-V7XH7J.T7.P6` — An unproven prefix above the genesis trusted start produces InvalidStateProof pointing inside that prefix without a block index; canonical step verification accepts it, and the auditor kills the dispute and slashes submitter.

<a id="req-sp-9-v7xh7j.t7.p7"></a>`REQ-SP-9-V7XH7J.T7.P7` — When no tier can supply a forged hop snapshot, the auditor holds no block at that height and auditing data is omitted, audit throws for missing milestone snapshots without a counter.

<a id="req-sp-9-v7xh7j.t7.p8"></a>`REQ-SP-9-V7XH7J.T7.P8` — A pending auditor lacking the proved final state accepts verified posted state bytes, produces no counter, and keeps the accepted latest state for reduction.

<a id="req-sp-9-v7xh7j.t7.p9"></a>`REQ-SP-9-V7XH7J.T7.P9` — Posted finalized-state bytes with the wrong hash are not used for replay; the audit stores `DisputeInvalidFinalizedState`, with and without a local copy of the real state.

<a id="req-sp-9-v7xh7j.t7.p10"></a>`REQ-SP-9-V7XH7J.T7.P10` — A missed tail with another participant’s real signature substituted for its author signature returns InvalidBlockStructure and stores none of the tail blocks.

<a id="req-sp-9-v7xh7j.t7.p11"></a>`REQ-SP-9-V7XH7J.T7.P11` — An unrecoverable confirmation signature in the last milestone’s first block returns InvalidStateProof and stores none of the missed tail blocks.

<a id="req-sp-9-v7xh7j.t7.p12"></a>`REQ-SP-9-V7XH7J.T7.P12` — With preanchor blocks pruned, auditors on their own finalized state and on the chain tier both counter the postanchor fault at last-milestone index one; chain eligibility excludes anchor and past-run indices.

<a id="req-sp-9-v7xh7j.t7.p13"></a>`REQ-SP-9-V7XH7J.T7.P13` — A genesis-linked last milestone containing an invalid preanchor block is accepted without counters by an auditor on its own finalized state and one on the chain tier; only the latter needs the canonical chain tier, and every supplied block is challenge-ineligible.

<a id="req-sp-9-v7xh7j.t7.p14"></a>`REQ-SP-9-V7XH7J.T7.P14` — With the anchor inside a milestone containing both a preanchor invalid block and postanchor fault, auditors on their own finalized state and on the chain tier counter only the postanchor fault at its actual index; anchor and past-run indices are ineligible.

<a id="req-sp-9-v7xh7j.t7.p15"></a>`REQ-SP-9-V7XH7J.T7.P15` — The auditor pruned the last milestone's start and the run contains the auditor's newer final block: replay continues from the retained state and the audit accepts.

#### <a id="req-sp-7-70emat.t5"></a>`REQ-SP-7-70EMAT.T5`

**Requirements / invariants:**

[`REQ-SP-7-70EMAT`](state-proofs.md#req-sp-7-70emat)

**Setup and stimulus:**

Exercise each stated input through the public verification, construction or audit boundary.

**Expected result:**

The explicit result in each permutation holds; rejected evidence has no unauthorized state effect.

**Required permutations:**

<a id="req-sp-7-70emat.t5.p1"></a>`REQ-SP-7-70EMAT.T5.P1` — A step challenge whose supplied auditing data differs from the committed hash returns false.

<a id="req-sp-7-70emat.t5.p2"></a>`REQ-SP-7-70EMAT.T5.P2` — A step challenge identifies undecodable retained milestone bytes as invalid without reverting.

<a id="req-sp-7-70emat.t5.p3"></a>`REQ-SP-7-70EMAT.T5.P3` — Latest-state verification returns false for an undecodable latest block without reverting.

<a id="req-sp-7-70emat.t5.p4"></a>`REQ-SP-7-70EMAT.T5.P4` — A milestone walk over undecodable retained bytes returns invalid with snapshotMismatch false.

<a id="req-sp-7-70emat.t5.p5"></a>`REQ-SP-7-70EMAT.T5.P5` — Standalone milestone finality returns false and a zero final hash for undecodable block bytes.

<a id="req-sp-7-70emat.t5.p6"></a>`REQ-SP-7-70EMAT.T5.P6` — A step challenge against the same step with a decodable authentic block one linked to block zero finds no fault.

<a id="req-sp-7-70emat.t5.p7"></a>`REQ-SP-7-70EMAT.T5.P7` — Latest-state verification accepts a decodable authentic block committing the claimed latest snapshot.

<a id="req-sp-7-70emat.t5.p8"></a>`REQ-SP-7-70EMAT.T5.P8` — A milestone walk accepts the run of block zero and a decodable authentic block one with snapshotMismatch false.

<a id="req-sp-7-70emat.t5.p9"></a>`REQ-SP-7-70EMAT.T5.P9` — Standalone milestone finality accepts an authentic block one when its author is the entire supplied threshold set, returning the latest snapshot hash.

<a id="req-sp-7-70emat.t5.p10"></a>`REQ-SP-7-70EMAT.T5.P10` — An under-funded true pointer challenge whose predecessor decode runs out of gas reverts with no verdict: the dispute stays committed and the challenger is not slashed.

<a id="req-sp-7-70emat.t5.p11"></a>`REQ-SP-7-70EMAT.T5.P11` — An under-funded false challenge at a heavy honest block never kills the dispute.

<a id="req-sp-7-70emat.t5.p12"></a>`REQ-SP-7-70EMAT.T5.P12` — An under-funded block-structure challenge whose eligibility read runs out of gas reverts with no verdict.

<a id="req-sp-7-70emat.t5.p13"></a>`REQ-SP-7-70EMAT.T5.P13` — A malformed block whose length field runs past its bytes is judged undecodable without a revert at bounded gas.

<a id="req-sp-7-70emat.t5.p14"></a>`REQ-SP-7-70EMAT.T5.P14` — A pointer challenge at an alias-offset block in the anchor run kills the dispute at bounded gas.

<a id="req-sp-7-70emat.t5.p15"></a>`REQ-SP-7-70EMAT.T5.P15` — A canonical block of every calibrated worst-case shape decodes within its budget.

<a id="req-sp-7-70emat.t5.p16"></a>`REQ-SP-7-70EMAT.T5.P16` — End to end on both chains, an auditor's under-funded kill, sent in a bundle of independent calls, is mined and reverts with no verdict, an auditor's kill lands, the submitter is slashed and no auditor is.

<a id="req-sp-7-70emat.t5.p17"></a>`REQ-SP-7-70EMAT.T5.P17` — A pointer challenge at a malformed block whose length field runs past its bytes kills the dispute at bounded gas.

<a id="req-sp-7-70emat.t5.p18"></a>`REQ-SP-7-70EMAT.T5.P18` — An under-funded true header challenge whose last block is heavy and names another fork reverts or kills, never slashes the challenger.

<a id="req-sp-7-70emat.t5.p20"></a>`REQ-SP-7-70EMAT.T5.P20` — An under-funded applied invalid-timestamp proof whose predecessor authenticity check decodes a heavy block reverts or kills, never slashes the challenger.

<a id="req-sp-7-70emat.t5.p21"></a>`REQ-SP-7-70EMAT.T5.P21` — An under-funded true pointer challenge whose run's heavy first block gives the checked run start reverts with no verdict, never slashes the challenger.

<a id="req-sp-7-70emat.t5.p22"></a>`REQ-SP-7-70EMAT.T5.P22` — An under-funded false pointer challenge whose latest-state check decodes a heavy latest block reverts in the decode guard or keeps the dispute and slashes the challenger, never kills the dispute.

<a id="req-sp-7-70emat.t5.p23"></a>`REQ-SP-7-70EMAT.T5.P23` — An under-funded false block-structure challenge at a heavy honest block reverts in the decode guard or keeps the dispute and slashes the challenger, never kills the dispute.

<a id="req-sp-7-70emat.t5.p24"></a>`REQ-SP-7-70EMAT.T5.P24` — An alias-offset block is judged undecodable within its decode budget plus a bounded allowance.

#### <a id="req-sp-10-jmvhtb.t7"></a>`REQ-SP-10-JMVHTB.T7`

**Requirements / invariants:**

[`REQ-SP-10-JMVHTB`](state-proofs.md#req-sp-10-jmvhtb)

**Setup and stimulus:**

Exercise each stated input through the public verification, construction or audit boundary.

**Expected result:**

The explicit result in each permutation holds; rejected evidence has no unauthorized state effect.

**Required permutations:**

<a id="req-sp-10-jmvhtb.t7.p1"></a>`REQ-SP-10-JMVHTB.T7.P1` — After a peer suppresses its next block and commits a self-removal dispute carrying that higher block, honest peers observe the commitment without advancing their original-fork active height, then resolve the dispute.

#### <a id="req-sp-8-fbjvpv.t6"></a>`REQ-SP-8-FBJVPV.T6`

**Requirements / invariants:**

[`REQ-SP-8-FBJVPV`](state-proofs.md#req-sp-8-fbjvpv)

**Setup and stimulus:**

Exercise each stated input through the public verification, construction or audit boundary.

**Expected result:**

The explicit result in each permutation holds; rejected evidence has no unauthorized state effect.

**Required permutations:**

<a id="req-sp-8-fbjvpv.t6.p1"></a>`REQ-SP-8-FBJVPV.T6.P1` — With a block one that lacks a required signer, the proof is one milestone of blocks zero and one; the canonical walk accepts, replay begins at block one, and the finalized snapshot remains genesis.

#### <a id="req-sp-12-zs12x3.t1"></a>`REQ-SP-12-ZS12X3.T1`

**Requirements / invariants:**

[`REQ-SP-12-ZS12X3`](state-proofs.md#req-sp-12-zs12x3)

**Setup and stimulus:**

Drive block, signature and anchor updates through the public participant inputs and read the proof through a dispute, a sync answer or a snapshot post.

**Expected result:**

Finality only advances, the proof stays minimal and chain-valid, and equal evidence gives equal progress in any arrival order.

**Required permutations:**

<a id="req-sp-12-zs12x3.t1.p1"></a>`REQ-SP-12-ZS12X3.T1.P1` — A late required signature on a block above the final point completes its threshold: finality advances and the proof compacts at once.

<a id="req-sp-12-zs12x3.t1.p2"></a>`REQ-SP-12-ZS12X3.T1.P2` — A late required signature on a retained block at or below the final point merges and shortens the evidence run of its hop.

<a id="req-sp-12-zs12x3.t1.p3"></a>`REQ-SP-12-ZS12X3.T1.P3` — A duplicate confirmation adds no signature, does not change finality and causes no rebroadcast.

<a id="req-sp-12-zs12x3.t1.p4"></a>`REQ-SP-12-ZS12X3.T1.P4` — A signature from outside the required set is not stored and does not change finality.

<a id="req-sp-12-zs12x3.t1.p5"></a>`REQ-SP-12-ZS12X3.T1.P5` — Different arrival orders of the same signatures give equivalent proofs with the same final point.

<a id="req-sp-12-zs12x3.t1.p6"></a>`REQ-SP-12-ZS12X3.T1.P6` — A signature-only advance and a block append each report the advance of finality once.

<a id="req-sp-12-zs12x3.t1.p7"></a>`REQ-SP-12-ZS12X3.T1.P7` — An outgoing dispute proof without redundant signatures verifies on chain, and the stored signatures stay.

#### <a id="req-sp-13-hdx4ze.t1"></a>`REQ-SP-13-HDX4ZE.T1`

**Requirements / invariants:**

[`REQ-SP-13-HDX4ZE`](state-proofs.md#req-sp-13-hdx4ze)

**Setup and stimulus:**

Drive block, signature and anchor updates through the public participant inputs and read the proof through a dispute, a sync answer or a snapshot post.

**Expected result:**

Each limit acts at its exact boundary and no block above the milestone limit is accepted.

**Required permutations:**

<a id="req-sp-13-hdx4ze.t1.p1"></a>`REQ-SP-13-HDX4ZE.T1.P1` — The last milestone reaches 31 blocks: no dispute.

<a id="req-sp-13-hdx4ze.t1.p2"></a>`REQ-SP-13-HDX4ZE.T1.P2` — The last milestone still holds 32 blocks after compaction: a dispute with self-removal starts at once.

<a id="req-sp-13-hdx4ze.t1.p3"></a>`REQ-SP-13-HDX4ZE.T1.P3` — Block 33 arrives while that dispute is pending, also with concurrent confirmations: it is not accepted.

<a id="req-sp-13-hdx4ze.t1.p4"></a>`REQ-SP-13-HDX4ZE.T1.P4` — A signature compacts the last milestone at the 32-block limit: no dispute starts.

<a id="req-sp-13-hdx4ze.t1.p5"></a>`REQ-SP-13-HDX4ZE.T1.P5` — The encoded proof reaches the growth threshold with a final point above the anchor: the snapshot is posted.

<a id="req-sp-13-hdx4ze.t1.p6"></a>`REQ-SP-13-HDX4ZE.T1.P6` — The encoded proof reaches the growth threshold with no final point above the anchor: a dispute with self-removal starts.

<a id="req-sp-13-hdx4ze.t1.p7"></a>`REQ-SP-13-HDX4ZE.T1.P7` — The encoded proof stays below the growth threshold: neither action occurs.

<a id="req-sp-13-hdx4ze.t1.p8"></a>`REQ-SP-13-HDX4ZE.T1.P8` — A submitted earlier milestone above 32 blocks is refused on chain.

#### <a id="req-sp-14-aeczr6.t1"></a>`REQ-SP-14-AECZR6.T1`

**Requirements / invariants:**

[`REQ-SP-14-AECZR6`](state-proofs.md#req-sp-14-aeczr6)

**Setup and stimulus:**

Stop signing for an own dispute, then deliver blocks, signatures and anchors; separately observe another peer's dispute without an own upload.

**Expected result:**

The frozen proof changes only through a newer chain anchor; updates resume with signing.

**Required permutations:**

<a id="req-sp-14-aeczr6.t1.p1"></a>`REQ-SP-14-AECZR6.T1.P1` — A late signature that would advance finality arrives after the freeze: the proof and its replay state are unchanged.

<a id="req-sp-14-aeczr6.t1.p2"></a>`REQ-SP-14-AECZR6.T1.P2` — A block arrives after the freeze: it is not appended.

<a id="req-sp-14-aeczr6.t1.p3"></a>`REQ-SP-14-AECZR6.T1.P3` — Another peer's dispute arrives while no own dispute is submitted: the proof is not frozen.

<a id="req-sp-14-aeczr6.t1.p4"></a>`REQ-SP-14-AECZR6.T1.P4` — A newer chain anchor arrives during the freeze: the proof is re-rooted.

<a id="req-sp-14-aeczr6.t1.p5"></a>`REQ-SP-14-AECZR6.T1.P5` — The own upload fails and signing resumes: the next signature merges and finality advances.

<a id="req-sp-14-aeczr6.t1.p6"></a>`REQ-SP-14-AECZR6.T1.P6` — A competing view that branches below the later possible final point is audited from the frozen state.

#### <a id="req-sp-15-mzcry7.t1"></a>`REQ-SP-15-MZCRY7.T1`

**Requirements / invariants:**

[`REQ-SP-15-MZCRY7`](state-proofs.md#req-sp-15-mzcry7)

**Setup and stimulus:**

Advance the chain anchor to blocks that the peer holds, pruned, or never had, for each role.

**Expected result:**

A verifiable proof continues from the new anchor; otherwise the role's failure applies.

**Required permutations:**

<a id="req-sp-15-mzcry7.t1.p1"></a>`REQ-SP-15-MZCRY7.T1.P1` — The anchor is a pruned intermediate block between two milestones: the later hops verify from it and the tail is kept.

<a id="req-sp-15-mzcry7.t1.p2"></a>`REQ-SP-15-MZCRY7.T1.P2` — The anchor is inside the last milestone: the proof starts at it.

<a id="req-sp-15-mzcry7.t1.p3"></a>`REQ-SP-15-MZCRY7.T1.P3` — The anchor is ahead of a spectator's tip: the spectator aborts and penalizes nobody.

<a id="req-sp-15-mzcry7.t1.p4"></a>`REQ-SP-15-MZCRY7.T1.P4` — The anchor is ahead of the tip of a participant or pending participant: fatal failure.

<a id="req-sp-15-mzcry7.t1.p5"></a>`REQ-SP-15-MZCRY7.T1.P5` — The proof verified before and the rest does not verify from the anchor: a spectator aborts, a participant fails fatally.

<a id="req-sp-15-mzcry7.t1.p6"></a>`REQ-SP-15-MZCRY7.T1.P6` — The anchor ahead of the tip confirms the peer's own exit: the leave completes and no fatal failure occurs.

## Future work

_Non-normative._ Persistence of the maintained proof across a restart remains open. So does the
cost of hashing/copying large proof data for a per-step challenge. Signature aggregation may
reduce size but is not part of this model.
