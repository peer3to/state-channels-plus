# State Proof Store

> **Agent status:** Maintained design draft.
> **Engineer verification:** Pending.
> **Status:** Draft.
> **Scope:** The in-memory stored proof of the active fork (what it holds, how it is started,
> extended with executed blocks and signatures, advanced, seeded by synchronization, re-rooted
> and reset, and how readers use it), and the pruning of everything of the fork that the stored
> proof does not hold.
> Proof semantics: [state-proofs.md](../disputes/state-proofs.md). Shared storage rules:
> [durability.md](./durability.md).

## Contents

- [Purpose and data model](#purpose-and-data-model)
- [Requirements and invariants](#requirements-and-invariants)
- [Assumptions and constraints](#assumptions-and-constraints)
- [Security considerations](#security-considerations)
- [Verification and test plan](#verification-and-test-plan)
- [Future Work](#future-work)

## Purpose and data model

Proof construction ([`REQ-SP-8-9ZCCEJ`](../disputes/state-proofs.md#req-sp-8-9zccej)) needs the
membership hops above the construction anchor and the latest point that can be proved final. The
node keeps them in one **stored proof** for its active fork, together with the executed blocks above
that point and the state at the head, so a reader takes the proven part, the unfinalized tail and the
head from it. Proofs the node verifies for other
purposes (a dispute audit, a synchronization) never enter executed history, and the node keeps no
copy of them: an audit keeps its audit result in the dispute store
([dispute-evidence.md](./dispute-evidence.md)) and never writes the stored proof, a proof enters the
stored proof only through the merge of a synchronization
([`REQ-PROOFSTORE-3-FDNJYN`](proof-store.md#req-proofstore-3-fdnjyn)), and a synchronization keeps nothing of a proof it
does not install ([`REQ-SYNC-5-M7W6JX` (Install only from where the requester stands)](../peer-communication/synchronization.md#req-sync-5-m7w6jx)).

Terms used in this document:

- **Anchor.** The start of the stored proof: the same-fork chain anchor as the local mirror holds
  it, or the fork genesis when the mirror holds no snapshot on that fork.
- **Hop.** One milestone of the stored proof and the snapshot it proves final. The milestone's
  first block is the hop's final block; the blocks after it carry the signatures that make it
  final. A hop's height is the height of its final block.
- **Final point.** The point the stored proof proves final: the last hop's snapshot, or the anchor
  when there is no hop. The stored proof holds the full state at it.
- **Covered hop.** A hop that the next hop replaces: the run of the next hop holds a signature of
  every signer of the direct hop from the start of the first to the end of the second. Those signers
  are the union of [`REQ-SP-3-SP1JG4`](../disputes/state-proofs.md#req-sp-3-sp1jg4) over that whole
  range. When the consumed inbound run of the range is not held, the hop is not covered.
- **Minimal form.** The stored proof with no covered hop left, and each hop's run cut to its shortest
  prefix that carries the signatures of that hop's signers, with no other signature. Fewest hops
  come first, then fewest bytes. Decided (2026-12-04): implementation choice under the design owner's
  rule ([`OQ-SPEC-PROOFSTORE-3-GB6462` (Which membership hops the stored proof keeps)](../open-questions.md#oq-spec-proofstore-3-gb6462)).
- **Tail.** The executed blocks above the final point, hash-linked from the final block to the head,
  each with every signature this node admitted for it. While no hop holds the block at a final point
  that is no genesis (the anchor, with no hop above it), the tail starts with that block.
- **Head.** The latest point the node executed or installed on the fork: its snapshot and the full
  state after it. Without a block above it the head is the final point or an installed point.

The **stored proof record** holds: the anchor snapshot; the hops in order, each with its milestone
and its snapshot; the final point snapshot; the encoded full state at the final point; the tail; the
head snapshot with its encoded full state; and the signers of the last hop's run. It is keyed by
fork, and at most one record exists: storing a record for another fork replaces it. A record is never
changed in place: each write stores a new one, so a read hands it out without a copy. The record is
memory only.

The record is the only place that holds executed blocks. Beside it the node keeps, by hash, the
**held points** of the fork: the snapshots the record names (its anchor, its hop points, its final
point and its head), the snapshot after each tail block, the full state at the final point and the
head, and the fork genesis with its state. The points of the tail are a cache: the record determines
them, and a replay of the tail from the final state gives them back. A dispute replay keeps no point.

The encoding of the record has no version: bytes written with an earlier set of fields do not decode.

For example, the anchor is the genesis of fork F with participants A, B and C. Blocks 0 to 4 are
executed and each becomes final with no membership change: the stored proof has one hop, whose
final block is 4, and holds the state at 4. D joins at block 6, which becomes final with D's
signature on block 7. The run of the hop at 6 holds the signatures of A, B, C and D, so the hop at 4
is covered and the record holds the hop at 6 alone. When 8 becomes final with the signatures of all
four, the hop at 6 is covered too. C leaves at block 10, which becomes final with C's signature:
the hop at 10 is the only hop. When 11 becomes final with the signatures of A, B and D, its run
holds no signature of C, so the hop at 10 stays and the hop at 11 follows it; when 12 becomes
final, the hop at 11 is covered. When the chain adopts the snapshot at 10, the record is re-rooted
there: the hop at 10 is dropped and the hop at 12 is kept.

## Requirements and invariants

**<a id="req-proofstore-1-v5keyp"></a>`REQ-PROOFSTORE-1-V5KEYP` — One stored proof, for the
active fork.** A node MUST hold at most one stored proof, and only for one fork; storing a proof for
another fork MUST replace the previous one. The record holds exactly the anchor, the hops, the
final point and the full state at it, the tail, the head and its full state, and the signers of the
last hop's run. Only data
that a walk from the record's anchor verified enters its anchor, hops and final point
([`REQ-SP-2-ST4JJ4`](../disputes/state-proofs.md#req-sp-2-st4jj4)); the rules of
the tail and the head are in [`REQ-PROOFSTORE-9-H50Z18`](proof-store.md#req-proofstore-9-h50z18).
The record is never checked
against other storage on read, and a signature that only a dispute replay admitted does not enter the
tail. Storage
grants no validity: a record read back after a restart re-enters verification
([`REQ-STOR-3-4RJGER` (Restart recovery without trust)](durability.md#req-stor-3-4rjger)).

**<a id="inv-proofstore-1-0n80s6"></a>`INV-PROOFSTORE-1-0N80S6` — The proof write and the state
install are one step.** When a synchronization installs a state, the stored proof that its verified
proof yields MUST be written in the same synchronous step that publishes the served history and
installs the state, with no suspension point between them. An install that aborts, whether on a
conflict found before the install or on one found between preparing the install and making it
visible, publishes neither the state nor the stored proof. When the stored proof changed after the
synchronization prepared its own from it, the install MUST abort rather than install without its
proof; that stale abort is no fault of the responder. A stored proof that changed to the prepared
final point or a later one already proves the install: the install goes on and keeps that record. A
genesis install starts the new fork's
stored proof in the same step ([`REQ-PROOFSTORE-5-ZH56D4`](proof-store.md#req-proofstore-5-zh56d4)).
When the node already holds the installed point or a later one, no state is installed and the
stored proof is still written in the persist step when it is newer.

**<a id="inv-proofstore-2-4k6815"></a>`INV-PROOFSTORE-2-4K6815` — The record may lag history but
never lead it.** The stored proof's final point MUST always be a point that a walk from its anchor
proved and whose full state the node holds: one the node executed, installed, or reached on the
anchor itself. It never names a point the node's executed or installed history has not reached.
Writes to the stored proof are applied one at a time, in the order they were queued. A write that
was computed from an earlier read MUST be dropped when the record changed since that read. The
store holds one record, so a record written for another fork is such a change, and no computed
write replaces the active fork's record. An advance and a re-root start only from a held record. While
a fork change has staged no record for the new fork, a held re-root can still re-root the left
fork's record; the first write for the active fork clears it. A reader MUST see every write queued before its read,
except signer admission, which reads the record as stored at that moment: a lagging final point only
widens this node's admission set, and the hop from the fork genesis alone decides a penalty. The
writers triggered by a block commit, a stored-block merge or a chain snapshot update are not
awaited by their trigger, so a reader can see a record whose final point is below what executed
history already proves; it then builds from that lower final point, which is still valid.

**<a id="inv-proofstore-3-vtd51g"></a>`INV-PROOFSTORE-3-VTD51G` — The final point never moves down
and never changes at one height.** No write to the stored proof of a fork MUST lower its final point
or replace it with another point at the same height. A write at the same final point changes only
how that point is proven ([`REQ-PROOFSTORE-10-0TA996`](proof-store.md#req-proofstore-10-0ta996)). Decided (2026-12-04): implementation choice under the design owner's rule.

**<a id="inv-proofstore-4-h3swxy"></a>`INV-PROOFSTORE-4-H3SWXY` — No write drops a tail block the
node signed.** No write to the stored proof MUST drop a tail block that this node signed, unless that
block is at or below a final point whose run carries this node's own signature. A received history
that differs from such a block is never installed ([`REQ-PROOFSTORE-10-0TA996`](proof-store.md#req-proofstore-10-0ta996)).
Decided (2026-12-04): implementation choice under the design owner's rules.

**<a id="req-proofstore-2-dbn7sy"></a>`REQ-PROOFSTORE-2-DBN7SY` — Advance with own finality.**
After a block is appended to the record of the active fork, and after late signatures join a block
of the record, the node MUST advance the stored proof; the append or the join itself starts the
advance. Without a record nothing is
written. It derives, over the record's tail, each later point that can be proved final
([`REQ-SP-8-9ZCCEJ`](../disputes/state-proofs.md#req-sp-8-9zccej)), appends them as hops and
brings the record to its minimal form: covered hops are dropped from the first to the last but one,
and again until none is covered, and then every run is cut. The minimal form: Decided (2026-12-04):
implementation choice under the design owner's rule. Pruning runs with every write, with no setting
([`REQ-PROOFSTORE-8-R38KY5`](proof-store.md#req-proofstore-8-r38ky5)). The result is written only when a walk from the anchor verifies it and ends at exactly the
new final point, and the node holds the state there. The walk runs on the local mirror first and
asks the chain only when the local walk completes with a false result; an error is no result and
keeps the record. When the minimal form does not verify, the node MUST try the hops as appended and
log it, so one bad drop or cut never stops the advance. An advance with no later final point writes
nothing. A dispute audit never writes the stored proof
([`REQ-PROOFSTORE-3-FDNJYN`](proof-store.md#req-proofstore-3-fdnjyn)).

**<a id="req-proofstore-3-fdnjyn"></a>`REQ-PROOFSTORE-3-FDNJYN` — Seeding from a verified
synchronization.** After a received proof verifies in synchronization
([`REQ-SP-10-JMVHTB`](../disputes/state-proofs.md#req-sp-10-jmvhtb)), the node MUST prepare the
stored proof it yields and write it in the persist step
([`INV-PROOFSTORE-1-0N80S6`](proof-store.md#inv-proofstore-1-0n80s6)). When the proof verified from
the node's own final point, the record keeps its anchor and its hops and gains the received hops
above that final point, in the minimal form an own advance gives
([`REQ-PROOFSTORE-2-DBN7SY`](proof-store.md#req-proofstore-2-dbn7sy)); when that form does not
verify from the anchor, the received hops are appended as they are. A proof that verified from the anchor or the fork genesis installs only for a node
without an own final point, or with one at or below that start
([`REQ-SYNC-5-M7W6JX` (Install only from where the requester stands)](../peer-communication/synchronization.md#req-sync-5-m7w6jx)); the
record is then the received hops rooted at that start, and a proof kept out writes nothing to it.
Such a record keeps the received hops, since a verified hop needs no other evidence, and gets its
minimal form at the next advance; its last hop is cut to the run that carries its required
signatures, because its tail is replayed as executed blocks. The record is written only when its final point is
later than the stored one, and only when the node holds the state at the walk's final point. The own
tail above that final point and the head are kept where the own tail holds that point; an own head
above it whose tail does not hold it makes the install abort as stale. Otherwise the final point
becomes the head. Such a record has no gap: a received hop holds the block at its point, and without
a hop the tail takes that block from the served proof; when the served proof does not hold it, nothing
is written. A
received proof that ends at the stored final point changes nothing it proves; the blocks replayed above
it enter the tail as executed blocks. When the run consumed by the
last hop is not held, so that hop cannot be cut, nothing is written. A received proof is merged
only through its verdict against the stored proof ([`REQ-PROOFSTORE-10-0TA996`](proof-store.md#req-proofstore-10-0ta996)).
A dispute audit never changes the stored proof or the view, also for a proof it accepts and
verifies from the node's own final point: it extends, compacts and re-roots nothing and installs no
state. The audit compares the dispute's proof with the stored proof and acts on actionable evidence;
what it keeps is its audit result, the latest point and state that a reduction to that history reads
if it wins ([`REQ-SP-10-JMVHTB`](../disputes/state-proofs.md#req-sp-10-jmvhtb)), not every replayed
block. Decided by the design owner (review of 2026-12-04): "Do not merge audited proofs into our
stored proof, even when locally verified. During auditing our view and proof stay unchanged: no
extension, shrinking or compaction." This does not change the merge of a synchronization above.
How a received proof merges with a stored proof it does not extend is
[`OQ-SPEC-PROOFSTORE-4-WJWVVW`](../open-questions.md#oq-spec-proofstore-4-wjwvvw) beyond those verdicts.

**<a id="req-proofstore-4-xb8z9w"></a>`REQ-PROOFSTORE-4-XB8Z9W` — Re-rooting on a chain anchor
advance.** When the local mirror adopts a snapshot of the record's fork that is later than the
record's anchor, the node MUST re-root the stored proof there. Hops whose final point is at or
below the new anchor are dropped. The remaining hops are kept, in the minimal form from the new
anchor, when that form or else the hops as they are verify from the new anchor to the same final
point. Otherwise the record restarts at the new anchor, when that is the record's final point or the point
of a tail block and the node holds the state there, and
then advances over its tail
([`REQ-PROOFSTORE-2-DBN7SY`](proof-store.md#req-proofstore-2-dbn7sy)). In every other case the
record is kept unchanged. The tail above the record's final point and the head stay. Re-rooting the kept hops
does not need the state at the new anchor, and nothing is retained only for the restart. Only a chain anchor
advance re-roots the record; a later own final point never does. Whether re-rooting waits for
base-layer finality of the adoption is
[`OQ-SPEC-PROOFSTORE-8-07YFKT` (Re-rooting and base-layer finality of the adoption)](../open-questions.md#oq-spec-proofstore-8-07yfkt).
The re-root gives a verdict that the node MUST act on: re-rooted; known, when the anchor is not later
than the record's, or, without a record of the fork, when the node knows the point; behind, when the
anchor is above the node's head; undecided, when the record changed while the re-root ran or its
write failed; and conflict, when the anchor is not on the node's history. Behind starts a
synchronization to the anchor. Undecided waits for the next chain event. Conflict is an unknown
snapshot: a spectator aborts the channel, as the design owner's rule (2026-11-30) requires ("in the
cases where you are spectating, the system should know to abort the channel"); a participant or a
pending joiner stops with a fatal error that aborts its runtime and is never left unhandled. A
spectator aborts only for a snapshot of the fork it followed when the snapshot arrived and still
follows: another fork's snapshot is a fork change that its reduction or a sync follows, and a fork
change since the snapshot arrived makes the verdict stale. Decided (2026-12-04): implementation
choice under the design owner's rule: another fork's snapshot is not a conflict with this spectator's
history; reduction or sync follows it, and `StateProofModule.apply` judges a received proof there.
The node's role in a conflict is its status when the snapshot arrived: a participant that the
snapshot removes and that turns synced during the re-root ends through its removal, not an abort.
Decided (2026-12-04): implementation choice under the design owner's rule: the snapshot was judged
against the history the node held as a participant, and its removal already ends that membership.
For a participant or a pending joiner, a snapshot of another fork is unknown only after the node's
own reduction of its fork did not make it known. The verdicts: Decided (2026-12-04): implementation
choice under the design owner's rules.

**<a id="req-proofstore-5-zh56d4"></a>`REQ-PROOFSTORE-5-ZH56D4` — Reset on a fork change.** When the
node installs the genesis of a fork for which it holds no stored proof, the stored proof MUST become
that genesis alone, as anchor, final point and head with no hop and no tail, with the installed
state. This replaces
the previous fork's record; nothing of the old record enters the new one. A stored proof the node
already holds for that fork is kept when it holds a block. One that holds none restarts at the
installed genesis: the same fork can be opened again at another time, since its identity does not
cover the timestamp. The node builds no proof for an old fork: what it still needs of one, the
reduce data of its window and the final-dispute genesis, comes from the audit results of that fork's
disputes ([`REQ-SP-10-JMVHTB`](../disputes/state-proofs.md#req-sp-10-jmvhtb)).

**<a id="req-proofstore-6-x7ft2k"></a>`REQ-PROOFSTORE-6-X7FT2K` — Readers use the stored proof.**
Every reader that needs a proof of its own active fork from the anchor MUST take it from the stored
proof: the synchronization responder, the node's own dispute, the snapshot update, the dispute
audit's local final tier ([`REQ-SP-9-RNXP56`](../disputes/state-proofs.md#req-sp-9-rnxp56)) and the
counters that need a proved final point. A proof at a requested height holds the record's hops whose
milestones end at or below that height, leaving out hops wholly below the local mirror's anchor, then
the linked tail from the record: appended to the last hop, or starting at the anchor
block when no hop is left. The height of a proof through the head is the head at the moment the proof
is built, not at the request. A proof of the final point only leaves out the tail. A requested height below the final point that is no hop point, and a missing or
unlinked tail block, MUST make construction fail; an incomplete proof is never returned. The node's
local final point is the record's final point when the record holds a hop, and none otherwise. The
final points the node can prove for a counter are the record's hop points above the local mirror's
anchor, fewest hops first; the exact final proof at such a point is the record's hops up to that
hop. A hop that the minimal form dropped is no longer such a point. At any other height the node has
no final proof; an audit never adds one
([`REQ-PROOFSTORE-3-FDNJYN`](proof-store.md#req-proofstore-3-fdnjyn)).

**<a id="req-proofstore-8-r38ky5"></a>`REQ-PROOFSTORE-8-R38KY5` — History pruning.** There is no
setting: every node prunes. With each write of the stored proof, in the same synchronous step, the
node MUST delete every block, snapshot, state and on-chain posting time of the fork that is not part
of the record or of the held points. A dispute on the fork does not delay it. What stays:

- the record itself: its hops, its tail, its final state and its head;
- by hash: the snapshots the record names, without a state at the anchor and the hop points below the
  final point; the snapshot after each tail block; the full state only at the final point and at the
  head; the fork genesis snapshot, which synchronization serving needs, with its state only while it
  is the record's anchor (a replay from the anchor executes its first block on that state).

The state after a tail block below the head is not kept: a reader that needs it replays the tail
from the final point (decided by the design owner, review of 2026-12-02: "keep states only
for the final point and the head. Drop replayed blocks when the audit ends."). One exception keeps
the common advance free of a replay: an append keeps the state of the head it replaces in memory, one
point only, until an advance writes or the next append replaces it, so the advance that the append
starts moves the final point to that block inside the write queue and a read right after the append
sees it (Decided (2026-12-04): implementation choice under the design owner's rules). Memory therefore stays
bounded on a live fork whose final point stalls. A dispute replay stores no block, snapshot or state:
its points live in memory until the audit ends, and its latest point is that dispute's audit result
([`REQ-SP-10-JMVHTB`](../disputes/state-proofs.md#req-sp-10-jmvhtb)). A walk reads the final point
and its state in the same step as its start and carries them, so an advance that prunes that state
during an audit does not take it from the audit.

A fork the node left has no record any more ([`REQ-PROOFSTORE-5-ZH56D4`](proof-store.md#req-proofstore-5-zh56d4)),
so nothing of it can be proven from the node's own history. What is still held by hash of it, its
genesis and the audit results of its disputes included, MUST be deleted in one step once the local
mirror's chain anchor has left it and the node no longer executes it and runs no dispute audit of it;
until then a head held only as an audit result still gives reduce data: an audit that outlasts its window ends
without a missing read, and the fork is released when the last one ends. A dispute that the mirror holds on the fork does not delay that. A fork
that the chain anchor never entered is not released. That is a known limit: its genesis and its held
points stay until the process ends.

No block at a pruned height is judged, and no penalty follows from it: a late block or signature there
changes nothing in the record. A signature that comes late for a hop block, the first block of a
hop's run, joins that hop's run; the final block is the hop block of the last hop ([`REQ-PROOFSTORE-9-H50Z18`](proof-store.md#req-proofstore-9-h50z18)). A block whose block below is deleted (the final-point or the anchor block) has no previous
relevant timestamp to bound a calldata post by, so its author MUST NOT post that block's calldata: it
posts nothing and fails no operation, whether every participant signed the block or not. A block every
participant signed is never posted in any case.

A state is keyed by its hash and can back several snapshots, so a state is deleted only when no
other held snapshot that keeps its state references it. Pruning never deletes message blocks, block
calldata, queue entries, fraud proofs, disputes or the stored proof. Pruned data is
absent, never evidence
([`OQ-SPEC-PROOFSTORE-11-9X8JFG` (Missing-evidence policy with pruned storage)](../open-questions.md#oq-spec-proofstore-11-9x8jfg)); a later verified proof that carries a pruned hop merges
without restoring the dropped history. The retention bounds are
[`REQ-STOR-4-MF6FT6` (Obligation-bounded retention)](durability.md#req-stor-4-mf6ft6).

**<a id="req-proofstore-9-h50z18"></a>`REQ-PROOFSTORE-9-H50Z18` — The tail and the head.** When a
block commits on the active fork, its block MUST join the record's tail, and the snapshot and state
after it MUST become the head, in the synchronous step that commits it. A block the tail already
holds, a block that is not at the height above the head, a block that does not link to the head, and a
block given with a snapshot it does not commit, or with a state that snapshot does not commit, MUST be
refused, with nothing written. Without a record nothing is written either. The pipeline checks all of
that under the state mutex before it executes a block, so a refused append of an executed block is an
internal fault: the commit MUST fail before the block is sent to any peer, and the node MUST stop
([`REQ-BLOCK-PIPE-6-XQ0RTT` (Total-order application)](../block-progression/block-processing.md#req-block-pipe-6-xq0rtt)).
Whether a block is the next one is decided by the record alone.

A newly admitted signature of
a tail block above the final point MUST join that block, and the next advance
([`REQ-PROOFSTORE-2-DBN7SY`](proof-store.md#req-proofstore-2-dbn7sy)) can then move the final point.
A newly admitted signature of a hop block (the first block of a hop's run; the final block for the
last hop) MUST join that hop's run when the signers of that hop admit it, and the record MUST then be
brought to its minimal form ([`REQ-PROOFSTORE-2-DBN7SY`](proof-store.md#req-proofstore-2-dbn7sy)): a
late signature on an earlier hop's block can let that run cover the hop before it, which is then
dropped. Decided by the design owner (review of 2026-12-02): "merge late signatures into hop and
final blocks". A signature of any other block changes nothing in the record. A dispute
replay writes neither a block nor a signature to the record, so a signature that only a dispute audit
merged is not kept and enters the record with the first live copy. The time at which a tail block was
posted on chain is held with the tail and dropped with it.

An advance that moves the final point leaves in the tail exactly the blocks above it, also those that
were appended while it ran, and keeps the head. An installed state of a block of the fork changes
nothing in the record: only an appended block, a synchronization install
([`REQ-PROOFSTORE-3-FDNJYN`](proof-store.md#req-proofstore-3-fdnjyn)) and a genesis install move the
head. The blocks of the last hop's run that the tail holds
are stored in the tail only, with the signatures of both; a reader gets the hop's run whole, cut to
the signers it was proven with, so a later signature on a run block does not change the proof.

The node reads its next height, the block and snapshot below the next block, the head state, the
executed block at a height and the latest signature of a participant from the record only. The
participants before and after a tail block are read from the two snapshots; for the final block, whose
block below is gone, the signers of the hop that proves it stand in for the participants before it. A
snapshot on the fork that is below the final point and is not held is known history, not an unknown
one.

**<a id="req-proofstore-10-0ta996"></a>`REQ-PROOFSTORE-10-0TA996` — The verdict on a received
proof.** A received proof MUST change the stored proof only through its verdict against it, and a
merge writes only the stored proof and the state it names. The verdict is one of:

- invalid: no trusted start accepts the proof; nothing is written;
- extended: it passes from the own final point, or from a start at or above it, and proves a later
  final point; the received hops above the own final point are merged
  ([`REQ-PROOFSTORE-3-FDNJYN`](proof-store.md#req-proofstore-3-fdnjyn));
- compacted: it proves the own final point with fewer hops, or as many hops and fewer bytes, than
  the record; those hops replace the record's up to that point. They are proven from the anchor: a
  walk from the own final point proves none of them, and a run that lacks a signature of one of its
  hop's signers proves no hop;
- known: it ends at the own final point, and its blocks above it are replayed, or it ends below the
  own final point, and nothing is installed. A proof that ends below the own final point and agrees
  with the record still gives the record smaller hops when its hops from the anchor to its final
  point, followed by the record's hops above that point and brought to the minimal form, are fewer
  hops, or as many hops in fewer bytes, than the record's and verify from the anchor; those hops then
  replace the record's, its points stay, and the responder takes no verdict. Decided by the design
  owner (review of 2026-12-02): "merge a verified received proof into the stored proof, then bring
  it back to minimal form". This compaction of an agreeing proof that ends below the own final point,
  received in a synchronization
  ([`REQ-PROOFSTORE-3-FDNJYN`](proof-store.md#req-proofstore-3-fdnjyn)), rides on the known verdict:
  the node acts as for known and only the stored hops change. Decided (2026-12-04): implementation
  choice under the design owner's rule;
- lost own block: above the own final point it holds a block this node signed and does not hold; it
  merges as an extension does and the block is replayed;
- undecided: it passes only from a start below the own final point and no final-history kill holds;
  nothing is written and the responder takes no verdict;
- conflict: a received block and a held block differ at one height, or a final-history kill holds
  with no differing held block (an inbound regression). The losing history is the received one, the
  own one, both or none, as the kills in each direction say; the signers in the slash sets of the
  forward kills are double signers. A conflict found on a proof that passes from the own final point
  loses for the own tail. Nothing is installed; what the node does then is
  [`REQ-SYNC-5-M7W6JX` (Install only from where the requester stands)](../peer-communication/synchronization.md#req-sync-5-m7w6jx).

An honest proof that passes from an earlier final point of this node also passes from every later
one it reaches: a hop that spans the final point and lies on the node's history already holds the
signatures a walk from that point needs. So such a proof is never undecided and never a conflict.
The verdicts and their order, lost own block and compacted included: Decided (2026-12-04):
implementation choice under the design owner's rules. They keep
[`INV-PROOFSTORE-3-VTD51G`](proof-store.md#inv-proofstore-3-vtd51g) and [`INV-PROOFSTORE-4-H3SWXY`](proof-store.md#inv-proofstore-4-h3swxy).

**<a id="req-proofstore-11-jkk01y"></a>`REQ-PROOFSTORE-11-JKK01Y` — A snapshot update when the stored proof
grows.** After each advance of the stored proof of the active fork
([`REQ-PROOFSTORE-2-DBN7SY`](proof-store.md#req-proofstore-2-dbn7sy)), a participant MUST check
whether the record is due for a snapshot update: its hops encode to more than half of the chain's
dispute upload cap, whatever their count. The hops are measured as a dispute carries them: the state
proof from the anchor to the final point and the milestone snapshots its walk reads. When the record
is due, the participant posts its final point itself as a same-fork snapshot update; it waits for
no designated poster. Every participant whose record is due may post the same final point: one post
lands, and the chain refuses the others, which change nothing and are only logged. No update is
sent while the fork has a dispute window, or while the chain holds an inbound block that the final
point has not consumed; the chain refuses both. A refused, failed or skipped post is asked again at
the next advance. Every peer, a poster included, moves its stored proof to the posted snapshot only
through the chain anchor advance ([`REQ-PROOFSTORE-4-XB8Z9W`](proof-store.md#req-proofstore-4-xb8z9w)).
Decided by the design owner (review of 2026-12-04): "this node automatically posts the finalized
snapshot itself. Do not wait for a designated poster or require two hops. Other peers may race to
post; that is fine for now." The byte limit and the check after each advance: Decided
(2026-12-04): implementation choice
([`OQ-SPEC-PROOFSTORE-10-66ZDB2` (Snapshot updates that bound the stored proof)](../open-questions.md#oq-spec-proofstore-10-66zdb2)).
Coordinated posting is future work.

## Assumptions and constraints

- The stored proof uses the milestone form and verification rules of
  [state-proofs.md](../disputes/state-proofs.md). It is local, off-chain data: no contract or
  verification rule changes.
- The stored proof is process memory, as are the audit results. They do not survive a restart; restart durability is
  [`OQ-SPEC-PROOFSTORE-9-7CNC80` (Restart durability of the stored proof and audit results)](../open-questions.md#oq-spec-proofstore-9-7cnc80). Each single
  operation follows [`REQ-STOR-2-TARP8S` (Commit-aligned durability)](durability.md#req-stor-2-tarp8s), and stores exchange
  values, not references ([`REQ-STOR-6-SKP0KM` (Value semantics at the store boundary)](durability.md#req-stor-6-skp0km)).
- The anchor follows the local mirror of the chain anchor, which may lag the chain but never leads
  it ([`REQ-SP-8-9ZCCEJ`](../disputes/state-proofs.md#req-sp-8-9zccej)). A private final point never
  becomes the anchor.
- Direct access is the aim. The stored proof spares the walk over history, but its size grows with
  the hops kept between anchor advances. The size-triggered snapshot update
  ([`REQ-PROOFSTORE-11-JKK01Y`](proof-store.md#req-proofstore-11-jkk01y)) bounds it only while a
  participant posts and the chain takes the update: a fork with a dispute window, or an
  inbound block that no final point consumes, holds the record at its size until that clears.
- Pruning ([`REQ-PROOFSTORE-8-R38KY5`](proof-store.md#req-proofstore-8-r38ky5)) replaces the decisions on
  [`OQ-SPEC-PROOFSTORE-1-H52WPZ` (Retention rule for pruning below the on-chain snapshot)](../open-questions.md#oq-spec-proofstore-1-h52wpz) and
  [`OQ-SPEC-PROOFSTORE-2-218XFC` (Pruning above the anchor and lost exact-height checks)](../open-questions.md#oq-spec-proofstore-2-218xfc). It is always on. Persistence of
  the stores
  ([`OQ-SPEC-PROOFSTORE-9-7CNC80` (Restart durability of the stored proof and audit results)](../open-questions.md#oq-spec-proofstore-9-7cnc80)) must
  handle the history that is not there.
- Absent data is never evidence; each reader has its own rule
  ([`OQ-SPEC-PROOFSTORE-11-9X8JFG` (Missing-evidence policy with pruned storage)](../open-questions.md#oq-spec-proofstore-11-9x8jfg), resolved). The conflict check counts only executed blocks of the record
  ([`REQ-BLOCK-PIPE-2-PCXNT6` (Complete pre-execution validation)](../block-progression/block-processing.md#req-block-pipe-2-pcxnt6)). A dispute audit that lacks a
  milestone snapshot or the replay base state does not judge that proof and stores no counter from
  it; its state-free checks and the own dispute upload still run
  ([`REQ-SP-9-RNXP56`](../disputes/state-proofs.md#req-sp-9-rnxp56)). Reduce data that is not held is no result and is asked again:
  current behaviour only; it is not accepted. The design owner asks that a missing required winning
  state be an invariant error, not ordinary deferral (review of 2026-12-04); that is follow-up work
  outside this change.
  Synchronization serving is unchanged. A re-root first re-roots the record's own hops; when that
  fails and the state at the new anchor is not held, the record is kept unchanged, and no extra
  history is retained for that fallback.
- Known limit: a base-layer revert of an adoption the node already re-rooted on leaves a stored
  proof that starts at an anchor the chain no longer holds, so only the chain tier can verify it.
  The dropped hops are not kept, so the loss is permanent
  ([`OQ-SPEC-PROOFSTORE-8-07YFKT` (Re-rooting and base-layer finality of the adoption)](../open-questions.md#oq-spec-proofstore-8-07yfkt)).
- Finality evidence is distinct from application-state validity. The stored proof proves which
  points are final; it does not prove that every application transition was correct.
- Behavior is the same on every supported host
  ([`REQ-RUNTIME-4-B0N70Y` (Platform equivalence)](../runtime/execution.md#req-runtime-4-b0n70y)).

## Security considerations

Protected assets are the node's ability to prove its latest final state, to serve verifiable
synchronization and to audit and contest disputes, and the integrity of its executed history. The
trust boundary is proof intake: a received proof is untrusted until it verifies.

- **Poisoned history.** A verified proof can carry signed blocks that never executed. Kept as
  executed history, such a block could displace an honest block or ground a false accusation against an
  honest author. An audit keeps only its audit result and never writes the stored proof, also for a
  proof it accepted ([`REQ-PROOFSTORE-3-FDNJYN`](proof-store.md#req-proofstore-3-fdnjyn)); a
  synchronization keeps nothing of a proof it does not install, and a dispute replay stores nothing
  ([`REQ-PROOFSTORE-8-R38KY5`](proof-store.md#req-proofstore-8-r38ky5)).
- **Torn install.** A state installed without its stored proof, or a stored proof published for an
  install that aborted, would let the node serve or dispute from a final point it does not hold.
  [`INV-PROOFSTORE-1-0N80S6`](proof-store.md#inv-proofstore-1-0n80s6) makes them one step and
  aborts a stale install without blaming the responder.
- **Stale writes.** An advance computed before a fork change, a re-root or a synchronization
  install could overwrite a newer record. [`INV-PROOFSTORE-2-4K6815`](proof-store.md#inv-proofstore-2-4k6815)
  drops such a write; the record may lag executed history but never names a point the node has not
  reached.
- **Missing history.** Blocks below the final point are pruned. The record is not checked against
  anything outside it
  ([`REQ-PROOFSTORE-1-V5KEYP`](proof-store.md#req-proofstore-1-v5keyp)), so their absence is never
  read as a reason to lower or drop a proven point.
- **Stuck record.** A record behind the executed state would leave the node unable to prove, serve or
  dispute. A refused append therefore stops the node before it sends the block
  ([`REQ-PROOFSTORE-9-H50Z18`](proof-store.md#req-proofstore-9-h50z18)). Every condition of a refusal
  is checked before execution, so no message of a peer reaches it.
- **Evidence flooding.** A peer can serve many different valid side proofs. A synchronization keeps
  nothing of them, so they take no memory; audit results are bounded by the chain, which accepts one
  dispute per disputer per window.
- **Anchor reversal.** If the chain removes an adoption after the node re-rooted on it, the dropped
  hops are gone and the record starts at an anchor the chain no longer holds. Verification then
  falls back to the chain tier ([`REQ-SP-9-RNXP56`](../disputes/state-proofs.md#req-sp-9-rnxp56));
  the re-root trigger is [`OQ-SPEC-PROOFSTORE-8-07YFKT` (Re-rooting and base-layer finality of the adoption)](../open-questions.md#oq-spec-proofstore-8-07yfkt).
- **Re-root without the restart state.** When no kept hop verifies from a new chain anchor and the
  node holds no state there, or the anchor is neither the final point nor a tail point, the record keeps its older anchor below the
  chain's until a later re-root passes or a synchronization replaces the record. Residual: a
  synchronization to a final point equal to the record's does not replace it, so a node with no
  later final point can keep that older anchor.
- **Pruned history.** The node gives up what the deleted history gave: double-sign
  detection and exact-height checks at pruned heights (the blocks of the kept hops and of the tail are
  still checked), the kill of a lower dispute through a block at a pruned height, and the invalid-block
  evidence whose predecessor is pruned. Without a milestone snapshot or the replay base state, the
  chain tier does not judge a proof
  ([`REQ-SP-9-RNXP56`](../disputes/state-proofs.md#req-sp-9-rnxp56)); a replay from the node's own final
  point still gives the invalid-block counter. The omitted-data counter against a dispute whose
  milestone starts below the node's final point needs a snapshot the node no longer holds and is
  missing until the dispute itself posts it. The author does not
  post the calldata of the final-point or anchor block, whose block below is deleted; no timeout
  follows from that, since a timeout claim at the final point is killed by the stored proof and the
  anchor is on chain. A dispute above the
  upload cap is not cut below the final point: no dispute is built then
  ([`REQ-DIS-2-PKVZ7E`](../disputes/disputes.md#req-dis-2-pkvz7e)). Fraud proofs and the
  stored proof are kept apart and are never pruned. Residual: a fork that the chain anchor never
  entered is not released, so its genesis and held points stay; a dispute on a fork the anchor left
  can still be audited only with what its held points and audit results hold.
- **Growth.** The hop of a leave stays until the chain anchor passes it, unless a later run carries
  the leaver's signature. With the consumed inbound runs held and a minimal form that verifies, the
  record has at most one hop for each leave since the anchor, plus one; a join adds none, and a JOIN that is consumed without seating counts like a join and a leave. A
  participant that forces many leaves still grows every peer's stored proof and the disputes built
  from it. Once the hops pass half of the dispute upload cap, every participant whose record is
  due posts the final point, one post lands and every peer re-roots there
  ([`REQ-PROOFSTORE-11-JKK01Y`](proof-store.md#req-proofstore-11-jkk01y)). Residual: the racing
  posts cost each poster the gas of a refused transaction; when one hop alone passes the bound,
  every final point is due again and is posted; a member that keeps an inbound block pending (a
  top-up each round) or keeps a dispute window open holds the record above the bound while it does.

## Verification and test plan

### Requirement test matrix

#### <a id="req-proofstore-1-v5keyp.t1"></a>`REQ-PROOFSTORE-1-V5KEYP.T1`

**Requirements / invariants:**

[`REQ-PROOFSTORE-1-V5KEYP`](proof-store.md#req-proofstore-1-v5keyp)

**Setup and stimulus:**

Store records for one fork and then another; read each fork.

**Expected result:**

One record exists; another fork reads nothing.

**Required permutations:**

<a id="req-proofstore-1-v5keyp.t1.p1"></a>`REQ-PROOFSTORE-1-V5KEYP.T1.P1` — Storing a record for another fork drops the previous fork's record.

<a id="req-proofstore-1-v5keyp.t1.p2"></a>`REQ-PROOFSTORE-1-V5KEYP.T1.P2` — A read for a fork other than the stored one returns nothing.

#### <a id="inv-proofstore-1-0n80s6.t1"></a>`INV-PROOFSTORE-1-0N80S6.T1`

**Requirements / invariants:**

[`INV-PROOFSTORE-1-0N80S6`](proof-store.md#inv-proofstore-1-0n80s6)

**Setup and stimulus:**

Synchronize a node and interrupt the install between preparing the stored proof and making the
install visible: with a write to the stored proof, or with an own block whose advance moves the
stored proof's final point below the received one; then synchronize again.
Merge a received proof after its verdict while the node executes its own block at the received final
height, or while its stored proof moves past the received final point.

**Expected result:**

An aborted install publishes neither the state nor the stored proof; a stale abort does not reject
the responder, and the next synchronization installs. An own block executed after the verdict that conflicts with a checked block aborts
the merge; a record moved past the received final point is kept and the merge goes on.

**Required permutations:**

<a id="inv-proofstore-1-0n80s6.t1.p2"></a>`INV-PROOFSTORE-1-0N80S6.T1.P2` — The stored proof changes after the synchronization prepared its own: the install aborts, the state is not published and the prepared proof is not written.

<a id="inv-proofstore-1-0n80s6.t1.p3"></a>`INV-PROOFSTORE-1-0N80S6.T1.P3` — An install aborted because the stored proof changed meanwhile rejects nobody: the responder is not blacklisted.

<a id="inv-proofstore-1-0n80s6.t1.p4"></a>`INV-PROOFSTORE-1-0N80S6.T1.P4` — An own block executed after the verdict at the height of the received final block: the merge aborts and the own block stays.

<a id="inv-proofstore-1-0n80s6.t1.p5"></a>`INV-PROOFSTORE-1-0N80S6.T1.P5` — The stored proof moves past the received final point while the merge stages its own: the merge goes on and the later record stays.

<a id="inv-proofstore-1-0n80s6.t1.p6"></a>`INV-PROOFSTORE-1-0N80S6.T1.P6` — An own block executed after the synchronization prepared its stored proof, whose advance moves the final point below the received one: the install aborts as stale with no verdict, the responder is not blacklisted, and the next synchronization installs the received final point.

#### <a id="inv-proofstore-2-4k6815.t1"></a>`INV-PROOFSTORE-2-4K6815.T1`

**Requirements / invariants:**

[`INV-PROOFSTORE-2-4K6815`](proof-store.md#inv-proofstore-2-4k6815)

**Setup and stimulus:**

Queue an advance for a fork after the active fork changed; hold a re-root of the record across a
successor fork's genesis install; admit a late signature on a hop block while a compaction or an
advance of the same record waits at its walk.

**Expected result:**

A write for a fork that is no longer active is dropped; a write computed from a record that changed
since its read is dropped; no writer outside the node's own history moves the final point. A
compaction or advance whose record a late signature replaced at the same points is computed again
from the new record, so the signature is kept.

**Required permutations:**

<a id="inv-proofstore-2-4k6815.t1.p1"></a>`INV-PROOFSTORE-2-4K6815.T1.P1` — An advance of the old fork after a fork change writes nothing, and the new fork's record stays.

<a id="inv-proofstore-2-4k6815.t1.p3"></a>`INV-PROOFSTORE-2-4K6815.T1.P3` — A re-root of the old fork's record, held while the successor fork's genesis install writes the successor's record, writes nothing when released, and the successor's record stays.

<a id="inv-proofstore-2-4k6815.t1.p4"></a>`INV-PROOFSTORE-2-4K6815.T1.P4` — A late signature on the final block admitted while the compaction an earlier signature queued waits at its walk: the compaction is computed again from the record with both signatures, the signature is kept and the exit hop it covers is dropped.

<a id="inv-proofstore-2-4k6815.t1.p5"></a>`INV-PROOFSTORE-2-4K6815.T1.P5` — A late signature on the hop block of an earlier hop admitted while an advance waits at its walk: the advance is computed again from the record with the signature, the signature is kept and the exit hop it covers is dropped.

#### <a id="inv-proofstore-3-vtd51g.t1"></a>`INV-PROOFSTORE-3-VTD51G.T1`

**Requirements / invariants:**

[`INV-PROOFSTORE-3-VTD51G`](proof-store.md#inv-proofstore-3-vtd51g)

**Setup and stimulus:**

A member applies a served proof that ends below its final point, and one whose final point is at its own final height but differs from its final block.

**Expected result:**

Neither is installed; the final point before and after is the same point.

**Required permutations:**

<a id="inv-proofstore-3-vtd51g.t1.p1"></a>`INV-PROOFSTORE-3-VTD51G.T1.P1` — A proof that ends below the final point: the final point stays.

<a id="inv-proofstore-3-vtd51g.t1.p2"></a>`INV-PROOFSTORE-3-VTD51G.T1.P2` — A final point at the own final height that differs from the own final block: not installed, the final point stays.

#### <a id="inv-proofstore-4-h3swxy.t1"></a>`INV-PROOFSTORE-4-H3SWXY.T1`

**Requirements / invariants:**

[`INV-PROOFSTORE-4-H3SWXY`](proof-store.md#inv-proofstore-4-h3swxy)

**Setup and stimulus:**

Cut one member off after the anchor so the others hold tail blocks above it that they signed; serve one of them a final point at the first tail height, signed by all members, that commits another snapshot than its tail block there.

**Expected result:**

Nothing is installed; the node's own tail block at that height and its final point are the same before and after.

**Required permutations:**

<a id="inv-proofstore-4-h3swxy.t1.p1"></a>`INV-PROOFSTORE-4-H3SWXY.T1.P1` — A final point at the height of a tail block the node signed, committing another snapshot: not installed, the own tail block and final point stay.

#### <a id="req-proofstore-2-dbn7sy.t1"></a>`REQ-PROOFSTORE-2-DBN7SY.T1`

**Requirements / invariants:**

[`REQ-PROOFSTORE-2-DBN7SY`](proof-store.md#req-proofstore-2-dbn7sy)

**Setup and stimulus:**

Finalize blocks with and without membership changes, including joins, exits, a join and an exit in
one hop, and a leaver that signs above its exit; hide the JOINs a hop consumes; give a hop whose
minimal form does not verify; advance with no later final point; finalize a later block above a
re-rooted anchor.

**Expected result:**

A covered hop is dropped and every other hop stays; each run carries only its hop's signers; every
advance verifies from the anchor and ends at the new final point; nothing is written without a later
final point.

**Required permutations:**

<a id="req-proofstore-2-dbn7sy.t1.p1"></a>`REQ-PROOFSTORE-2-DBN7SY.T1.P1` — A join hop that is the last hop is the final point of the stored proof, and its exact final proof is the stored hops up to it.

<a id="req-proofstore-2-dbn7sy.t1.p2"></a>`REQ-PROOFSTORE-2-DBN7SY.T1.P2` — An exit hop is kept as its own final point of the stored proof, and its exact final proof is the stored hops up to it.

<a id="req-proofstore-2-dbn7sy.t1.p3"></a>`REQ-PROOFSTORE-2-DBN7SY.T1.P3` — With no membership change, each later final point replaces the last hop, so the record holds one hop.

<a id="req-proofstore-2-dbn7sy.t1.p4"></a>`REQ-PROOFSTORE-2-DBN7SY.T1.P4` — A final block after a re-root advances the record above the new anchor.

<a id="req-proofstore-2-dbn7sy.t1.p5"></a>`REQ-PROOFSTORE-2-DBN7SY.T1.P5` — A join hop followed by a final point above it is dropped: the one hop left carries the joiner's signature.

<a id="req-proofstore-2-dbn7sy.t1.p6"></a>`REQ-PROOFSTORE-2-DBN7SY.T1.P6` — An exit hop followed by final points above it stays; the last hop is replaced by each later final point.

<a id="req-proofstore-2-dbn7sy.t1.p7"></a>`REQ-PROOFSTORE-2-DBN7SY.T1.P7` — A member that joins and exits inside one hop: that hop stays when a later final point follows.

<a id="req-proofstore-2-dbn7sy.t1.p8"></a>`REQ-PROOFSTORE-2-DBN7SY.T1.P8` — Two join hops in a row, proven in one advance: both are dropped.

<a id="req-proofstore-2-dbn7sy.t1.p9"></a>`REQ-PROOFSTORE-2-DBN7SY.T1.P9` — The leaver signed a block above its exit: the exit hop is dropped and the kept run carries that signature.

<a id="req-proofstore-2-dbn7sy.t1.p10"></a>`REQ-PROOFSTORE-2-DBN7SY.T1.P10` — A run that holds a signature of no signer of the direct hop after a drop loses that signature.

<a id="req-proofstore-2-dbn7sy.t1.p11"></a>`REQ-PROOFSTORE-2-DBN7SY.T1.P11` — A drop that makes an earlier hop covered: the pass runs again and drops that hop too.

<a id="req-proofstore-2-dbn7sy.t1.p12"></a>`REQ-PROOFSTORE-2-DBN7SY.T1.P12` — The JOINs a hop consumes are not held: the hop the next one would cover stays, and is dropped at the first advance after they are held.

<a id="req-proofstore-2-dbn7sy.t1.p13"></a>`REQ-PROOFSTORE-2-DBN7SY.T1.P13` — The minimal form does not verify from the anchor: the record advances to the new final point with the hops as appended.

<a id="req-proofstore-2-dbn7sy.t1.p14"></a>`REQ-PROOFSTORE-2-DBN7SY.T1.P14` — An advance with no later final point writes nothing, so the record stays as it was.

<a id="req-proofstore-2-dbn7sy.t1.p15"></a>`REQ-PROOFSTORE-2-DBN7SY.T1.P15` — Joins and two exits above one anchor: the record has one hop per exit and the last hop.

<a id="req-proofstore-2-dbn7sy.t1.p16"></a>`REQ-PROOFSTORE-2-DBN7SY.T1.P16` — A random history of joins, exits and plain blocks (first seed): the record walks from the anchor to the last final block and holds at most one hop per exit plus one.

<a id="req-proofstore-2-dbn7sy.t1.p17"></a>`REQ-PROOFSTORE-2-DBN7SY.T1.P17` — The same for a second seed.

<a id="req-proofstore-2-dbn7sy.t1.p18"></a>`REQ-PROOFSTORE-2-DBN7SY.T1.P18` — The same for a third seed.

<a id="req-proofstore-2-dbn7sy.t1.p19"></a>`REQ-PROOFSTORE-2-DBN7SY.T1.P19` — A final block appended with no other trigger: the record advances to it.

<a id="req-proofstore-2-dbn7sy.t1.p20"></a>`REQ-PROOFSTORE-2-DBN7SY.T1.P20` — A late signature that makes a tail block final, with no other trigger: the record advances to it.

<a id="req-proofstore-2-dbn7sy.t1.p21"></a>`REQ-PROOFSTORE-2-DBN7SY.T1.P21` — A block that makes the head below it final appended: a read right after the append sees the new final point; the advance needs no replay.

#### <a id="req-proofstore-3-fdnjyn.t1"></a>`REQ-PROOFSTORE-3-FDNJYN.T1`

**Requirements / invariants:**

[`REQ-PROOFSTORE-3-FDNJYN`](proof-store.md#req-proofstore-3-fdnjyn)

**Setup and stimulus:**

Synchronize a node to a later final point than its own, and to the final point it already holds;
synchronize from the own final point with a last hop that the served final point covers; apply the
compaction of a proof that ends below the own final point, directly and through the real sync
request; let a dispute audit accept a proof that ends at a later final point than the auditor's own,
its state posted, directly and from the chain's dispute event; let a dispute audit accept such a
proof only from the chain's anchor; let a dispute audit accept a proof that ends below the auditor's
final point and proves one of its hops with fewer blocks.

**Expected result:**

A later final point is written with its state; the same final point changes nothing; a last hop that
the received final point covers is dropped; a compaction below the own final point replaces the
record's hops up to the received final point and keeps the record's points, with no penalty for the
responder; an accepted audit changes nothing of the auditor's own: its stored proof and its view are
the same bytes after the audit as before, and the dispute's latest point is kept only as its audit
result.

**Required permutations:**

<a id="req-proofstore-3-fdnjyn.t1.p1"></a>`REQ-PROOFSTORE-3-FDNJYN.T1.P1` — A synchronization to a later final point than the stored one stores the served final point with its state.

<a id="req-proofstore-3-fdnjyn.t1.p2"></a>`REQ-PROOFSTORE-3-FDNJYN.T1.P2` — A synchronization to the final point already stored leaves the stored proof unchanged.

<a id="req-proofstore-3-fdnjyn.t1.p3"></a>`REQ-PROOFSTORE-3-FDNJYN.T1.P3` — A synchronization from the own final point whose last hop changes no membership drops that hop, which the served final point covers: the stored proof holds one hop.

<a id="req-proofstore-3-fdnjyn.t1.p4"></a>`REQ-PROOFSTORE-3-FDNJYN.T1.P4` — The compaction of a proof that ends below the own final point is applied: the record keeps its final point and holds the received hop and its own hop above it.

<a id="req-proofstore-3-fdnjyn.t1.p5"></a>`REQ-PROOFSTORE-3-FDNJYN.T1.P5` — Through the real sync request, a responder whose proof ends below the member's final point and holds the signature its exit hop lacks: the stored proof takes the smaller exit hop and keeps its final point, and the responder is not penalized.

<a id="req-proofstore-3-fdnjyn.t1.p6"></a>`REQ-PROOFSTORE-3-FDNJYN.T1.P6` — A dispute audit accepts a proof that ends at a later final point than the auditor's own, its state posted: the auditor's stored proof and view stay byte for byte, and the dispute's head is kept only as the audit result.

<a id="req-proofstore-3-fdnjyn.t1.p7"></a>`REQ-PROOFSTORE-3-FDNJYN.T1.P7` — Through the chain's dispute event, a pending participant below the head audits an honest dispute whose auditing data is posted: once the audit ends, its stored proof and view stay byte for byte, and the head's state is kept only as the audit result.

<a id="req-proofstore-3-fdnjyn.t1.p8"></a>`REQ-PROOFSTORE-3-FDNJYN.T1.P8` — A dispute audit accepts an honest proof, its state posted, that ends above the auditor's final point, but no local tier proves it (the auditor holds no final point of its own and its local mirror misses the inbound run a hop consumes) and only the chain's walk accepts it: the stored proof keeps its final point.

<a id="req-proofstore-3-fdnjyn.t1.p9"></a>`REQ-PROOFSTORE-3-FDNJYN.T1.P9` — A dispute audit accepts a proof that ends below the auditor's final point and proves the auditor's two-block exit hop with its first block alone: the stored proof stays byte for byte, so the exit hop keeps both blocks, and the final point, its state and the latest height stay.

#### <a id="req-proofstore-4-xb8z9w.t1"></a>`REQ-PROOFSTORE-4-XB8Z9W.T1`

**Requirements / invariants:**

[`REQ-PROOFSTORE-4-XB8Z9W`](proof-store.md#req-proofstore-4-xb8z9w)

**Setup and stimulus:**

Re-root a record directly at a held snapshot below its final point; post a snapshot update in a
live channel.

**Expected result:**

The anchor moves to the new anchor; hops above it, in the minimal form from there, and the final
point with its state are kept; every peer re-roots on the chain update.

**Required permutations:**

<a id="req-proofstore-4-xb8z9w.t1.p2"></a>`REQ-PROOFSTORE-4-XB8Z9W.T1.P2` — A snapshot update posted on chain re-roots every peer's stored proof at the posted snapshot, with the state there.

<a id="req-proofstore-4-xb8z9w.t1.p3"></a>`REQ-PROOFSTORE-4-XB8Z9W.T1.P3` — A re-root at the snapshot below the final point, where the state at the new anchor and the blocks below the final point are pruned, passes from the record's own hop: the anchor moves there, the hop and the final point with its state are kept.

<a id="req-proofstore-4-xb8z9w.t1.p4"></a>`REQ-PROOFSTORE-4-XB8Z9W.T1.P4` — A re-root at a snapshot no kept hop verifies from (the stored final point) whose state is not in the state store: the record restarts there from the final state it keeps, with no hop; the final point with its state, the tail and the head stay.

<a id="req-proofstore-4-xb8z9w.t1.p5"></a>`REQ-PROOFSTORE-4-XB8Z9W.T1.P5` — A re-root at a snapshot inside a hop: the hop stays, its run cut to the signers from the new anchor.

<a id="req-proofstore-4-xb8z9w.t1.p6"></a>`REQ-PROOFSTORE-4-XB8Z9W.T1.P6` — A re-root below a join hop that was kept although the next hop covers it: the join hop is dropped, the last hop and the final point are kept.

#### <a id="req-proofstore-4-xb8z9w.t2"></a>`REQ-PROOFSTORE-4-XB8Z9W.T2`

**Requirements / invariants:**

[`REQ-PROOFSTORE-4-XB8Z9W`](proof-store.md#req-proofstore-4-xb8z9w)

**Setup and stimulus:**

Post a new chain anchor while the re-root of a participant or a spectator reports each verdict: conflict, undecided and behind.

**Expected result:**

A conflict at a participant ends in the node's fatal error and abort, never as an unhandled rejection; a conflict at a spectator of its own fork aborts the channel; one of another fork, or a stale verdict, does nothing; a conflict for the snapshot that removed a participant, which turned synced after the snapshot arrived, before or during the re-root, ends through the removal; an undecided re-root does nothing until the next chain event; a behind re-root starts a synchronization that walks from the anchor and installs.

**Required permutations:**

<a id="req-proofstore-4-xb8z9w.t2.p1"></a>`REQ-PROOFSTORE-4-XB8Z9W.T2.P1` — A conflict at a participant: the fatal error aborts the runtime, with no unhandled rejection.

<a id="req-proofstore-4-xb8z9w.t2.p2"></a>`REQ-PROOFSTORE-4-XB8Z9W.T2.P2` — A conflict at a spectator: the spectator aborts the channel, its status drops from synced to opened and its runtime closes.

<a id="req-proofstore-4-xb8z9w.t2.p3"></a>`REQ-PROOFSTORE-4-XB8Z9W.T2.P3` — An undecided re-root at a participant: no action, no abort, the status stays.

<a id="req-proofstore-4-xb8z9w.t2.p4"></a>`REQ-PROOFSTORE-4-XB8Z9W.T2.P4` — A behind re-root at an observer that cannot check a continuation from its final point: it synchronizes, the walk starts at the anchor, and the served head is installed.

<a id="req-proofstore-4-xb8z9w.t2.p5"></a>`REQ-PROOFSTORE-4-XB8Z9W.T2.P5` — A conflict at a spectator for a snapshot of another fork than the one it followed when the snapshot arrived, after it reduced to the snapshot's fork during the re-root: no abort, the spectator stays synced.

<a id="req-proofstore-4-xb8z9w.t2.p6"></a>`REQ-PROOFSTORE-4-XB8Z9W.T2.P6` — A conflict at a spectator for a snapshot of its own fork, after it moved to the next fork during the re-root: no abort, the spectator stays synced.

<a id="req-proofstore-4-xb8z9w.t2.p7"></a>`REQ-PROOFSTORE-4-XB8Z9W.T2.P7` — A conflict for the snapshot that removes a leaving participant, which turned synced during the re-root: handled as the participant it was when the snapshot arrived, its removal ends the handling, no abort.

<a id="req-proofstore-4-xb8z9w.t2.p8"></a>`REQ-PROOFSTORE-4-XB8Z9W.T2.P8` — A conflict for the snapshot that removes a leaving participant, which turned synced after the snapshot arrived and before its re-root started: handled as the participant it was when the snapshot arrived, its removal ends the handling, no abort.

#### <a id="req-proofstore-5-zh56d4.t1"></a>`REQ-PROOFSTORE-5-ZH56D4.T1`

**Requirements / invariants:**

[`REQ-PROOFSTORE-5-ZH56D4`](proof-store.md#req-proofstore-5-zh56d4)

**Setup and stimulus:**

Reset the stored proof at a reduced fork's genesis; resolve a dispute in a live channel so it moves
to a reduced fork.

**Expected result:**

The new fork's record is its genesis alone with its state; the old fork has no record; a final
block on the new fork advances it.

**Required permutations:**

<a id="req-proofstore-5-zh56d4.t1.p1"></a>`REQ-PROOFSTORE-5-ZH56D4.T1.P1` — A reset at the genesis of a reduced fork makes that genesis, with its state and no hop, the stored proof, and the old fork's record is gone.

<a id="req-proofstore-5-zh56d4.t1.p2"></a>`REQ-PROOFSTORE-5-ZH56D4.T1.P2` — A dispute moves a live channel to a reduced fork: each honest peer's stored proof is on the new fork with its state, none on the old fork, and a final block advances it.

#### <a id="req-proofstore-6-x7ft2k.t1"></a>`REQ-PROOFSTORE-6-X7FT2K.T1`

**Requirements / invariants:**

[`REQ-PROOFSTORE-6-X7FT2K`](proof-store.md#req-proofstore-6-x7ft2k)

**Setup and stimulus:**

Build proofs after a tail block above the final point is dropped.

**Expected result:**

A missing tail block makes construction fail.

**Required permutations:**

<a id="req-proofstore-6-x7ft2k.t1.p1"></a>`REQ-PROOFSTORE-6-X7FT2K.T1.P1` — A dropped tail block above the stored final point makes construction throw with the missing-block error.

#### <a id="req-proofstore-6-x7ft2k.t2"></a>`REQ-PROOFSTORE-6-X7FT2K.T2`

**Requirements / invariants:**

[`REQ-PROOFSTORE-6-X7FT2K`](proof-store.md#req-proofstore-6-x7ft2k)

**Setup and stimulus:**

Read the final points of a record with hops below and above the local mirror's anchor and of a record
without hops, and prove exactly one final point with the record's point at that height present,
unprovable or absent.

**Expected result:**

Only points above the anchor are provable, none without a hop. Only the record's own point at that
height is proved; no other proof is read.

**Required permutations:**

<a id="req-proofstore-6-x7ft2k.t2.p1"></a>`REQ-PROOFSTORE-6-X7FT2K.T2.P1` — A record with hop points at, below and above the local mirror's anchor: only the points above it are provable, in hop order.

<a id="req-proofstore-6-x7ft2k.t2.p2"></a>`REQ-PROOFSTORE-6-X7FT2K.T2.P2` — A record without hops: there is no local final point.

<a id="req-proofstore-6-x7ft2k.t2.p3"></a>`REQ-PROOFSTORE-6-X7FT2K.T2.P3` — The record has a point at the height: its hops up to that point prove exactly it.

<a id="req-proofstore-6-x7ft2k.t2.p4"></a>`REQ-PROOFSTORE-6-X7FT2K.T2.P4` — The record has a point at the height that its hops do not prove from the anchor: there is no proof.

<a id="req-proofstore-6-x7ft2k.t2.p5"></a>`REQ-PROOFSTORE-6-X7FT2K.T2.P5` — The record has no point at the height: there is no proof.

<a id="req-proofstore-6-x7ft2k.t2.p6"></a>`REQ-PROOFSTORE-6-X7FT2K.T2.P6` — The height is the local mirror's anchor: there is no proof.

#### <a id="req-proofstore-8-r38ky5.t1"></a>`REQ-PROOFSTORE-8-R38KY5.T1`

**Requirements / invariants:**

[`REQ-PROOFSTORE-8-R38KY5`](proof-store.md#req-proofstore-8-r38ky5)

**Setup and stimulus:**

Run a channel: finalize several blocks, let the chain adopt a
snapshot, re-root and advance with a dispute mirrored on the fork, reduce to another
fork and later adopt a snapshot of it, also while the node still executes the left fork and holds a
reduced head of it only as an audit result, then synchronize a new peer and a pruned participant that fell behind, audit an honest dispute, a
side-chain dispute and a dispute whose final point the auditor pruned; send a pruned peer old blocks
and a late signature on its final block and on an exit hop's block below it; time out a silent writer; let the author decide
whether to post its final-point block, fully signed or one signature short. Write stored proofs over
listed histories and read every held point by hash.

**Expected result:**

After each write exactly the record and the listed points are held;
synchronization, audits, kills, timeouts and reductions still work, and an auditor without the pruned base
does not judge that proof but still lands its own dispute. An author posts no calldata for a
final-point block whose block below is deleted and fails no operation.

**Required permutations:**

<a id="req-proofstore-8-r38ky5.t1.p2"></a>`REQ-PROOFSTORE-8-R38KY5.T1.P2` — Final points advance: the blocks, snapshots and states below the final point are gone; the final-point block with its snapshot and state, the tail blocks and snapshots, the head state and the fork genesis snapshot stay; no other tail state stays; the genesis state stays while the genesis is the anchor.

<a id="req-proofstore-8-r38ky5.t1.p3"></a>`REQ-PROOFSTORE-8-R38KY5.T1.P3` — A snapshot adoption moves the chain anchor: below it the blocks, snapshots and states are gone; the anchor block with its snapshot and state and the fork genesis snapshot stay; the genesis state is gone.

<a id="req-proofstore-8-r38ky5.t1.p5"></a>`REQ-PROOFSTORE-8-R38KY5.T1.P5` — A re-root while the local mirror holds a dispute on the fork: the old anchor's snapshot is deleted all the same.

<a id="req-proofstore-8-r38ky5.t1.p7"></a>`REQ-PROOFSTORE-8-R38KY5.T1.P7` — Past several final points and an anchor advance: every participant keeps no block below its final point, and a new peer synchronizes from the pruned peers and follows the channel.

<a id="req-proofstore-8-r38ky5.t1.p8"></a>`REQ-PROOFSTORE-8-R38KY5.T1.P8` — Past several final points and an anchor advance, honest peers dispute an invalid transition: no auditor stores a counter, and the reduction moves every honest peer to the next fork.

<a id="req-proofstore-8-r38ky5.t1.p9"></a>`REQ-PROOFSTORE-8-R38KY5.T1.P9` — A side-chain dispute that hops above a seated joiner's final point without the joiner's JOIN is still killed by the joiner's final-point regression counter.

<a id="req-proofstore-8-r38ky5.t1.p10"></a>`REQ-PROOFSTORE-8-R38KY5.T1.P10` — An auditor that pruned the state at the disputer's final point (its own final point and latest state are later) stores no counter for that proof and sends no kill, and its own dispute lands on chain.

<a id="req-proofstore-8-r38ky5.t1.p11"></a>`REQ-PROOFSTORE-8-R38KY5.T1.P11` — A dispute reduces the fork: every honest peer holds no block of the left fork once it follows the reduced fork, and after the next chain anchor of the reduced fork the left fork's genesis is gone too.

<a id="req-proofstore-8-r38ky5.t1.p12"></a>`REQ-PROOFSTORE-8-R38KY5.T1.P12` — The author's fully signed final-point block, the block below it deleted: the posting decision completes without a failure and posts nothing on chain.

<a id="req-proofstore-8-r38ky5.t1.p13"></a>`REQ-PROOFSTORE-8-R38KY5.T1.P13` — The author's final-point block one participant signature short, the block below it deleted: the posting decision completes without a failure and posts nothing on chain.

<a id="req-proofstore-8-r38ky5.t1.p15"></a>`REQ-PROOFSTORE-8-R38KY5.T1.P15` — A participant that deleted the history its final hop skips falls behind and synchronizes from a peer whose proof hops over those heights: the served head is installed, the missing history is no conflict, the responder is neither rejected nor blacklisted, and the deleted heights stay deleted.

<a id="req-proofstore-8-r38ky5.t1.p16"></a>`REQ-PROOFSTORE-8-R38KY5.T1.P16` — A late signature advances the final point while the local mirror holds a dispute on the active fork: the blocks and states the new final hop skips are still deleted.

<a id="req-proofstore-8-r38ky5.t1.p17"></a>`REQ-PROOFSTORE-8-R38KY5.T1.P17` — Blocks appended above a final point that does not move: only the final point and the head keep a full state; the blocks between keep their block and snapshot.

<a id="req-proofstore-8-r38ky5.t1.p18"></a>`REQ-PROOFSTORE-8-R38KY5.T1.P18` — An advance from the genesis anchor: below the final point only the genesis is held, with its state, since it is the anchor.

<a id="req-proofstore-8-r38ky5.t1.p19"></a>`REQ-PROOFSTORE-8-R38KY5.T1.P19` — An exit hop that stays below the final point: its block and snapshot are held, its state is not.

<a id="req-proofstore-8-r38ky5.t1.p20"></a>`REQ-PROOFSTORE-8-R38KY5.T1.P20` — A re-root at a tail block: nothing between the genesis and the anchor is held, and the genesis state is gone.

<a id="req-proofstore-8-r38ky5.t1.p23"></a>`REQ-PROOFSTORE-8-R38KY5.T1.P23` — A synchronization install ahead of the own head: the installed final point, its hop and the blocks above it are held without a gap, and nothing below.

<a id="req-proofstore-8-r38ky5.t1.p24"></a>`REQ-PROOFSTORE-8-R38KY5.T1.P24` — A peer sends again every block below and at a pruned participant's final point: nothing is stored, no counter is kept, the sender stays connected and the channel goes on.

<a id="req-proofstore-8-r38ky5.t1.p25"></a>`REQ-PROOFSTORE-8-R38KY5.T1.P25` — The signature missing on a participant's final block reaches it late: the record takes it into its last hop's run, which then ends at the final block, and the sender stays connected.

<a id="req-proofstore-8-r38ky5.t1.p26"></a>`REQ-PROOFSTORE-8-R38KY5.T1.P26` — The next writer of a channel pruned past a chain anchor stays silent: the others time it out with no counter stored, and the reduced fork leaves it out and goes on.

<a id="req-proofstore-8-r38ky5.t1.p27"></a>`REQ-PROOFSTORE-8-R38KY5.T1.P27` — A pruned participant's own dispute that omits its auditing data: its record holds the snapshot the first block of every milestone commits.

<a id="req-proofstore-8-r38ky5.t1.p28"></a>`REQ-PROOFSTORE-8-R38KY5.T1.P28` — A pruned participant without a final point above its anchor: its own proof starts at the anchor block, whose snapshot is its record's anchor.

<a id="req-proofstore-8-r38ky5.t1.p29"></a>`REQ-PROOFSTORE-8-R38KY5.T1.P29` — A dispute audit runs while its fork is reduced and the chain anchor moves on: the fork is held, the audit ends without an error, and the fork is released when it ends.

<a id="req-proofstore-8-r38ky5.t1.p30"></a>`REQ-PROOFSTORE-8-R38KY5.T1.P30` — The chain anchor leaves a fork the node still executes: the fork is not released, and a reduced head held only as its audit result still gives reduce data.

<a id="req-proofstore-8-r38ky5.t1.p31"></a>`REQ-PROOFSTORE-8-R38KY5.T1.P31` — A fork the anchor left while the node was on it keeps its data until the node follows another fork; the next anchor event then deletes it.

<a id="req-proofstore-8-r38ky5.t1.p32"></a>`REQ-PROOFSTORE-8-R38KY5.T1.P32` — The final point stalls while a participant drops every block and the others author an unfinalized tail: a live peer holds the full state only at its final point and its head, and every tail block and snapshot.

<a id="req-proofstore-8-r38ky5.t1.p33"></a>`REQ-PROOFSTORE-8-R38KY5.T1.P33` — An advance moves an auditor's final point and prunes the old final point's state between its audit's walk start and replay: the replay starts from the state read with the walk start and its latest state is the audit result; the advance took the auditor past the dispute's latest block, so the audit counters with `DisputeNotLatestState`.

<a id="req-proofstore-8-r38ky5.t1.p34"></a>`REQ-PROOFSTORE-8-R38KY5.T1.P34` — The signature missing on an exit hop's block below a participant's final point reaches it late: the record takes it into that hop's run, which then ends at the hop block, and the sender stays connected.

#### <a id="req-proofstore-9-h50z18.t1"></a>`REQ-PROOFSTORE-9-H50Z18.T1`

**Requirements / invariants:**

[`REQ-PROOFSTORE-9-H50Z18`](proof-store.md#req-proofstore-9-h50z18)

**Setup and stimulus:**

Append executed blocks, in order, twice, out of order, unlinked and with a point they do not commit,
and a block 0 whose snapshot keeps the genesis data; advance, also while a block is appended; add signatures to tail blocks, to the final block, to an
earlier hop's block and to other blocks below the final point; re-root below the final point and at a tail block; install states above and below the
head, the same genesis opened later and another fork's genesis; let a signature reach only a dispute
audit; read every derived value. Make the record
refuse a block that a commit executed.

**Expected result:**

The tail is the linked blocks above the final point and the head is the state after the last of them;
a refused block or signature leaves the record as it was; no appended block is lost.

**Required permutations:**

<a id="req-proofstore-9-h50z18.t1.p1"></a>`REQ-PROOFSTORE-9-H50Z18.T1.P1` — Executed blocks are appended: they are the tail, and the head is the state after the last one.

<a id="req-proofstore-9-h50z18.t1.p2"></a>`REQ-PROOFSTORE-9-H50Z18.T1.P2` — An advance: the tail starts above the new final point, and the head stays.

<a id="req-proofstore-9-h50z18.t1.p3"></a>`REQ-PROOFSTORE-9-H50Z18.T1.P3` — The run of the final point goes on into the tail: its blocks are stored in the tail only, and the hop proves with them.

<a id="req-proofstore-9-h50z18.t1.p4"></a>`REQ-PROOFSTORE-9-H50Z18.T1.P4` — A late signature on a tail block: the next advance moves the final point.

<a id="req-proofstore-9-h50z18.t1.p5"></a>`REQ-PROOFSTORE-9-H50Z18.T1.P5` — A signature on a block below the final block that is no hop block: the record does not change.

<a id="req-proofstore-9-h50z18.t1.p6"></a>`REQ-PROOFSTORE-9-H50Z18.T1.P6` — A block above the next height that names the head as the block below it is refused.

<a id="req-proofstore-9-h50z18.t1.p7"></a>`REQ-PROOFSTORE-9-H50Z18.T1.P7` — A block at the next height that does not link to the head is refused.

<a id="req-proofstore-9-h50z18.t1.p8"></a>`REQ-PROOFSTORE-9-H50Z18.T1.P8` — A first block that does not link to the genesis is refused.

<a id="req-proofstore-9-h50z18.t1.p9"></a>`REQ-PROOFSTORE-9-H50Z18.T1.P9` — The same block appended again is refused.

<a id="req-proofstore-9-h50z18.t1.p10"></a>`REQ-PROOFSTORE-9-H50Z18.T1.P10` — A block appended while an advance runs stays above the new final point.

<a id="req-proofstore-9-h50z18.t1.p11"></a>`REQ-PROOFSTORE-9-H50Z18.T1.P11` — A re-root below the final point keeps the tail and the head.

<a id="req-proofstore-9-h50z18.t1.p12"></a>`REQ-PROOFSTORE-9-H50Z18.T1.P12` — A re-root at a tail block restarts the proof there and keeps the tail above it and the head.

<a id="req-proofstore-9-h50z18.t1.p14"></a>`REQ-PROOFSTORE-9-H50Z18.T1.P14` — The state of a block of the fork is installed, below, at or above the head: the record does not change.

<a id="req-proofstore-9-h50z18.t1.p15"></a>`REQ-PROOFSTORE-9-H50Z18.T1.P15` — The genesis of another fork is installed: the old tail is gone, and the head is that genesis.

<a id="req-proofstore-9-h50z18.t1.p16"></a>`REQ-PROOFSTORE-9-H50Z18.T1.P16` — A signature that a dispute audit merged: it is not kept, and the final point moves only with the first live copy.

<a id="req-proofstore-9-h50z18.t1.p17"></a>`REQ-PROOFSTORE-9-H50Z18.T1.P17` — A block appended with a snapshot it does not commit, or with a state that snapshot does not commit, is refused.

<a id="req-proofstore-9-h50z18.t1.p18"></a>`REQ-PROOFSTORE-9-H50Z18.T1.P18` — The genesis is installed again as opened later, before any block: the record restarts there.

<a id="req-proofstore-9-h50z18.t1.p19"></a>`REQ-PROOFSTORE-9-H50Z18.T1.P19` — The genesis is installed again as opened later, above a block: the record does not change.

<a id="req-proofstore-9-h50z18.t1.p21"></a>`REQ-PROOFSTORE-9-H50Z18.T1.P21` — A proof through the head is requested while an advance runs, and a block is appended before it is built: the proof ends at that block.

<a id="req-proofstore-9-h50z18.t1.p22"></a>`REQ-PROOFSTORE-9-H50Z18.T1.P22` — The record refuses an executed block: the commit throws, nothing is sent, the record does not change and the node stops.

<a id="req-proofstore-9-h50z18.t1.p24"></a>`REQ-PROOFSTORE-9-H50Z18.T1.P24` — The snapshot at a height: that of the genesis, the final point, a tail block or the head; none below the final point or above the head.

<a id="req-proofstore-9-h50z18.t1.p25"></a>`REQ-PROOFSTORE-9-H50Z18.T1.P25` — The block below a height: the genesis below height 0, the held block, else nothing.

<a id="req-proofstore-9-h50z18.t1.p26"></a>`REQ-PROOFSTORE-9-H50Z18.T1.P26` — The participants before and after a tail block: the members of both snapshots.

<a id="req-proofstore-9-h50z18.t1.p27"></a>`REQ-PROOFSTORE-9-H50Z18.T1.P27` — The participants before and after the final block, the block below it gone: the signers of the hop that proves it stand in.

<a id="req-proofstore-9-h50z18.t1.p28"></a>`REQ-PROOFSTORE-9-H50Z18.T1.P28` — The executed blocks: the tail and the hop runs from the head down.

<a id="req-proofstore-9-h50z18.t1.p29"></a>`REQ-PROOFSTORE-9-H50Z18.T1.P29` — A point is known when held or below the final point; not above the head, at a held block that commits another, or on an unknown fork.

<a id="req-proofstore-9-h50z18.t1.p30"></a>`REQ-PROOFSTORE-9-H50Z18.T1.P30` — A late signature on the final block: it joins the last hop's run, and the exit hop it now covers is dropped.

<a id="req-proofstore-9-h50z18.t1.p31"></a>`REQ-PROOFSTORE-9-H50Z18.T1.P31` — A late signature on the final block of a one-hop proof: the last hop's run is cut to the final block when the final block alone now proves the hop.

<a id="req-proofstore-9-h50z18.t1.p32"></a>`REQ-PROOFSTORE-9-H50Z18.T1.P32` — A late signature on the hop block of an earlier hop: it joins that hop's run, and the exit hop it now covers is dropped.

<a id="req-proofstore-9-h50z18.t1.p33"></a>`REQ-PROOFSTORE-9-H50Z18.T1.P33` — Block 0's snapshot keeps the genesis data: the next height is 1, and the next block is appended above block 0.

<a id="req-proofstore-9-h50z18.t1.p34"></a>`REQ-PROOFSTORE-9-H50Z18.T1.P34` — Block 0's snapshot keeps the genesis data and is the final point: the first height above the final point is 1, the next blocks are appended above it, and an advance and the final proof move past it.

#### <a id="req-proofstore-10-0ta996.t1"></a>`REQ-PROOFSTORE-10-0TA996.T1`

**Requirements / invariants:**

[`REQ-PROOFSTORE-10-0TA996`](proof-store.md#req-proofstore-10-0ta996)

**Setup and stimulus:**

Give a member, a spectator and a pending joiner received proofs for each verdict: its own proof, one without milestone snapshots, one proving the own final point with fewer and with more hops, one that ends below the own final point with fewer hops up to that point than the record and one with the same hops, one with a block above the final point that the node signed or did not sign and does not hold, one with a final block that differs from an executed tail block, one that ends below the final point, one at the own final height that conflicts in both directions or kills only the own history, a later final point, an earlier one after the later is installed, a continuation that passes only from the chain's start below the own final point, a history relinked with every block signed again, and the own final block as the last run without the node's own signature. Read the verdict the node's one entry point for a received proof returns, with the install declined.

**Expected result:**

Each proof gets the verdict its case names, with its basis, loser, trusted start, replay heights and compaction; with the install declined nothing is written.

**Required permutations:**

<a id="req-proofstore-10-0ta996.t1.p1"></a>`REQ-PROOFSTORE-10-0TA996.T1.P1` — A member's own proof: known at its final point, nothing to replay.

<a id="req-proofstore-10-0ta996.t1.p2"></a>`REQ-PROOFSTORE-10-0TA996.T1.P2` — A proof without its milestone snapshots: invalid.

<a id="req-proofstore-10-0ta996.t1.p3"></a>`REQ-PROOFSTORE-10-0TA996.T1.P3` — The own final point proven with fewer hops: compacted, the record stays until the merge.

<a id="req-proofstore-10-0ta996.t1.p4"></a>`REQ-PROOFSTORE-10-0TA996.T1.P4` — The own final point proven with more hops than the record: known, not compacted.

<a id="req-proofstore-10-0ta996.t1.p5"></a>`REQ-PROOFSTORE-10-0TA996.T1.P5` — A block above the final point that the member signed and does not hold: lost own block at that height.

<a id="req-proofstore-10-0ta996.t1.p6"></a>`REQ-PROOFSTORE-10-0TA996.T1.P6` — A block above the final point that the member did not sign and does not hold: known at the final point, that block to replay.

<a id="req-proofstore-10-0ta996.t1.p7"></a>`REQ-PROOFSTORE-10-0TA996.T1.P7` — A received final block at the height of an executed tail block with another hash: a same-height conflict from the final point, the own history loses.

<a id="req-proofstore-10-0ta996.t1.p8"></a>`REQ-PROOFSTORE-10-0TA996.T1.P8` — A proof that ends below the member's final point: known below the final point.

<a id="req-proofstore-10-0ta996.t1.p9"></a>`REQ-PROOFSTORE-10-0TA996.T1.P9` — A block at the own final height that conflicts with the own final block and is killed in both directions: a same-height conflict below the final point, both histories lose.

<a id="req-proofstore-10-0ta996.t1.p10"></a>`REQ-PROOFSTORE-10-0TA996.T1.P10` — A final point at the own final height that consumed one JOIN more and kills only the own history: a conflict below the final point, the own history loses.

<a id="req-proofstore-10-0ta996.t1.p11"></a>`REQ-PROOFSTORE-10-0TA996.T1.P11` — A spectator below both served final points: the later one is extended, walked from its own final point.

<a id="req-proofstore-10-0ta996.t1.p12"></a>`REQ-PROOFSTORE-10-0TA996.T1.P12` — A spectator that installed the later final point is served the earlier one: known.

<a id="req-proofstore-10-0ta996.t1.p13"></a>`REQ-PROOFSTORE-10-0TA996.T1.P13` — A spectator served a continuation it cannot check from its final point, which passes only from the chain's start below it with no kill: undecided.

<a id="req-proofstore-10-0ta996.t1.p14"></a>`REQ-PROOFSTORE-10-0TA996.T1.P14` — A spectator served its history relinked with every block signed again, with no kill in either direction: a same-height conflict with no loser.

<a id="req-proofstore-10-0ta996.t1.p15"></a>`REQ-PROOFSTORE-10-0TA996.T1.P15` — A pending joiner below both served final points: the later one is extended, walked from its own final point.

<a id="req-proofstore-10-0ta996.t1.p16"></a>`REQ-PROOFSTORE-10-0TA996.T1.P16` — A pending joiner that installed the later final point is served the earlier one: known.

<a id="req-proofstore-10-0ta996.t1.p17"></a>`REQ-PROOFSTORE-10-0TA996.T1.P17` — A member whose final block is served as the last run without the member's own signature (a proof built before that signature arrived): known at its final point, not compacted, and the verdict is given without an error.

<a id="req-proofstore-10-0ta996.t1.p18"></a>`REQ-PROOFSTORE-10-0TA996.T1.P18` — A proof that ends below the member's final point and proves an earlier exit hop with a signature the record lacks: known below the final point, with a compaction one hop smaller; the record stays.

<a id="req-proofstore-10-0ta996.t1.p19"></a>`REQ-PROOFSTORE-10-0TA996.T1.P19` — A proof that ends below the member's final point with the record's own hops up to that point: known below the final point, no compaction.

#### <a id="req-proofstore-10-0ta996.t2"></a>`REQ-PROOFSTORE-10-0TA996.T2`

**Requirements / invariants:**

[`REQ-PROOFSTORE-10-0TA996`](proof-store.md#req-proofstore-10-0ta996)

**Setup and stimulus:**

Append a random history block by block, storing the record after each final block; take the node's own proof at the end and read its verdict, with the install declined, with each earlier record restored.

**Expected result:**

From every earlier final point the proof is extended or lost own block, walked from that final point: never undecided and never a conflict.

**Required permutations:**

<a id="req-proofstore-10-0ta996.t2.p1"></a>`REQ-PROOFSTORE-10-0TA996.T2.P1` — A random history, first seed.

<a id="req-proofstore-10-0ta996.t2.p2"></a>`REQ-PROOFSTORE-10-0TA996.T2.P2` — The same for a second seed.

<a id="req-proofstore-10-0ta996.t2.p3"></a>`REQ-PROOFSTORE-10-0TA996.T2.P3` — The same for a third seed.

#### <a id="req-proofstore-11-jkk01y.t1"></a>`REQ-PROOFSTORE-11-JKK01Y.T1`

**Requirements / invariants:**

[`REQ-PROOFSTORE-11-JKK01Y`](proof-store.md#req-proofstore-11-jkk01y)

**Setup and stimulus:**

A channel with a small dispute upload cap. A leaver whose own exit post never lands keeps its exit
hop; the remaining members author a final point above it, so the record holds two hops. Let every
member post at once, and ask one with an unconsumed inbound block on chain and on a fork with a
dispute window; in a three-peer channel ask a member whose record holds one hop above the bound;
let the trigger run on its own in a live channel.

**Expected result:**

Only a due record makes a post, whatever its hop count; of members posting at once one post lands
and the others are refused with no other effect; nothing is sent with pending inbound or on a
disputed fork; a live post moves the chain anchor and every peer's stored proof to the posted
snapshot, and the exit lands.

**Required permutations:**

<a id="req-proofstore-11-jkk01y.t1.p1"></a>`REQ-PROOFSTORE-11-JKK01Y.T1.P1` — One hop above half the cap: due; the member posts, and the chain anchor is its final point.

<a id="req-proofstore-11-jkk01y.t1.p2"></a>`REQ-PROOFSTORE-11-JKK01Y.T1.P2` — Two hops encoding to exactly half the cap: not due.

<a id="req-proofstore-11-jkk01y.t1.p3"></a>`REQ-PROOFSTORE-11-JKK01Y.T1.P3` — Every remaining member, its record due at the same final point, posts at once: one post lands, the others end refused, and the chain anchor is that final point.

<a id="req-proofstore-11-jkk01y.t1.p4"></a>`REQ-PROOFSTORE-11-JKK01Y.T1.P4` — A due record with an inbound block on chain that the final point has not consumed: nothing is sent.

<a id="req-proofstore-11-jkk01y.t1.p5"></a>`REQ-PROOFSTORE-11-JKK01Y.T1.P5` — A due record on a fork with a dispute window: nothing is sent.

<a id="req-proofstore-11-jkk01y.t1.p6"></a>`REQ-PROOFSTORE-11-JKK01Y.T1.P6` — A live channel whose record passes the bound after a leave: the remaining members' posts land the final point, every remaining peer's stored proof is anchored at the posted snapshot, and the leaver is out of the chain snapshot.

<a id="req-proofstore-11-jkk01y.t1.p7"></a>`REQ-PROOFSTORE-11-JKK01Y.T1.P7` — One hop encoding to exactly half the cap: not due.

## Future Work

_Non-normative._ A disk medium for the stored proof and the audit results, which then follows the durability contract of
[durability.md](./durability.md).
