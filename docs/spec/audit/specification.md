# Specification Assessment

> **Agent assessment:** In progress.
> **Engineer disposition:** Pending.

The migrated protocol documents retain the reconstructed requirements, but their neutral templates and
interoperability cases are not yet complete. The generated specification index is the current queue.

The peer-communication layer now separates the handshake contract from post-authentication
engagement. The handshake specification ends at an authenticated identity-bound session and states
the objective boundary explicitly: mutual key proof, bidirectional inclusive clock compatibility
with an independent exchange-freshness bound, objective-facts-only separation, and the current
uniform-continued-interaction baseline; a future subjective engagement policy is an open question,
not interim behavior. The local-lifecycle engagement and catch-up contract is owned by the
synchronization specification. Fallback policy now covers both the SDK ban handle and final
authenticated admission: a healthy current direct transport and explicit exclusion refuse late bootstrap
connections, while explicit policy release checks the full live set before unbanning. Authenticated-RPC guard work is
scoped to its transport and owner lifetime, and a late frame after local transport close is dropped
without peer punishment. Bounded relay retry cancellation and byte-exact
discovery topic leave semantics are unchanged. Each behavior has an
explicit black-box plan and permutation set; the newly added clock-boundary, separation, baseline,
and opened-non-participant permutations are planned but not yet covered by executable evidence;
engineer disposition remains pending.

## 2026-12-30 — An early post does not shorten the next author's time

The invalid-timestamp proof measured a block from its predecessor's posting time alone. A predecessor
signed more than `p2pTime` after its own post then left no valid timestamp, so every next block was fraud
and an honest author could be slashed. The reference is now the later of the signed and the posting time,
which the timeout deadline and the participant's own checks already used
([`REQ-TIME-4-83V27Z` (Timeouts/fraud proofs/slashing use only objectively validated timestamps)](../specification/protocol-model/time.md#req-time-4-83v27z), case
[`REQ-TIME-4-83V27Z.T1.P18`](../specification/protocol-model/time.md#req-time-4-83v27z.t1.p18)). Engineer review
of the reworded rule is pending.

## 2026-12-29 — Light client: one verified block, fatal failures, whole contracts

A read is answered at the newest verified block, never below the highest block an endpoint showed, and waits for it without a limit
([`REQ-LC-1-JT5PKT` (Reads at the latest block, or at the number of the block they would read, are…)](../specification/runtime/light-client.md#req-lc-1-jt5pkt)). A failure is fatal and has no unproven answer
([`REQ-LC-3-W7RRHM` (A failure of the light client is fatal, and no unproven answer takes its place)](../specification/runtime/light-client.md#req-lc-3-w7rrhm), [`REQ-LC-15-X13XBD` (A root that ends, does not start, reports an error or does not answer a ping in…)](../specification/runtime/light-client.md#req-lc-15-x13xbd)); a push out of order syncs again
([`REQ-LC-7-W8WDN3` (A push out of order or an ended subscription syncs again)](../specification/runtime/light-client.md#req-lc-7-w8wdn3)). A call makes at most two requests for storage slots
([`REQ-LC-9-KWXV43` (A read takes from the pushed partitions what they prove at its block, and asks…)](../specification/runtime/light-client.md#req-lc-9-kwxv43)), and one that runs modexp goes to the endpoint
([`REQ-LC-19-40H4CC` (A simulated gas estimate runs with the chain's own prices)](../specification/runtime/light-client.md#req-lc-19-40h4cc)). The fixed slots of the
state channel manager (outside its mappings, and the route of each function), and the keys kept so far, come with the first message of its subscription
([`REQ-LC-8-BBYC51` (A participant follows the channel it has selected and its state machine contract)](../specification/runtime/light-client.md#req-lc-8-bbyc51), [`REQ-LC-12-VPAAP0` (Named slots and keys a read had proven are kept current on the subscription of…)](../specification/runtime/light-client.md#req-lc-12-vpaap0)), and an error nothing in the root handled is fatal
([`REQ-LC-15-X13XBD` (A root that ends, does not start, reports an error or does not answer a ping in…)](../specification/runtime/light-client.md#req-lc-15-x13xbd)): before, it was only logged. New: the whole storage of the state machine contract is pushed
([`REQ-LC-24-FWD539` (The whole storage of the state machine contract comes with the pushes)](../specification/runtime/light-client.md#req-lc-24-fwd539)), and an event waits for its block
([`REQ-LC-25-4X9H5A` (An event is handed on only after its block is pushed and verified)](../specification/runtime/light-client.md#req-lc-25-4x9h5a)). [`REQ-STPROOF-5-HRDXEG` (A read from a node yields only what its proof decides, at one block)](../specification/runtime/storage-proofs.md#req-stproof-5-hrdxeg) and
[`REQ-STPROOF-6-CASBQP` (The block values a call reads are accepted only as the block commits to them)](../specification/runtime/storage-proofs.md#req-stproof-6-casbqp) read only at pushed blocks.
[`OQ-SPEC-LC-1-VKHDPN` (Light client choices of the implementing agent)](../specification/open-questions.md#oq-spec-lc-1-vkhdpn) is resolved. No requirement was deleted.

## 2026-12-24 — Join countersignatures cover the snapshot

First merged as PR #642 (2026-12-09), reverted by #649, and taken over again after #651 with a simpler request.
[`REQ-JOINSIG-1-D5P6WP` (Pinned-state authorization)](../specification/peer-communication/join-authorization.md#req-joinsig-1-d5p6wp)
now has every countersignature cover the encoded join together with a snapshot hash, and enforcement counts it
only for that snapshot ([`REQ-ENFADM-1-V926CA` (Self-submission with pinned state)](../specification/enforcement/admission-and-funds.md#req-enfadm-1-v926ca)).
The gap it closes: a member had its own join countersigned while seated, was removed (by a dispute, or by its own
exit on the same fork), and could be admitted again by the old countersignatures after the members had blacklisted
it. The decision of 2026-10-10 below stays in one part: a countersigner still does not refuse because its chain view
differs from the joiner's. It signs for the snapshot it reads and returns that hash, and the collector collects again
one block later when the two differ. PR #642 instead sent the joiner's hash and had the member refuse another one; a
member one block behind then ended a valid join. Rejected: a countersigner that caps the join's deadline, because a
dispute signed by the whole threshold set is final at once; countersignatures that cover the fork only, because a
member's own exit keeps the fork.
[`REQ-JOINSIG-1-D5P6WP.T1.P2`](../specification/peer-communication/join-authorization.md#req-joinsig-1-d5p6wp.t1.p2) is reworded, and `.P35`, `.P36`, `.P39` and `.P40` are
added. Not covered: a join and a top-up still share the signed bytes inside one snapshot, and the joiner's own
signature has no domain tag ([`OQ-29-EFY4NF` (Signature domain separation)](../specification/open-questions.md#oq-29-efy4nf)). Mixed versions are not supported: the
signed bytes differ. Engineer review of the reworded requirement is pending.

## 2026-11-25 — Watched keys

[`REQ-LC-12-VPAAP0` (Named slots and keys a read had proven are kept current on the subscription of…)](../specification/runtime/light-client.md#req-lc-12-vpaap0) is new, on the engineer's decisions of 2026-11-24 and 2026-11-25 (W-1 to W-4, D-W3-1 to
D-W3-3): the chain access follows its state channel manager for itself from the participant's start,
the proof a read needs from the endpoint is a watch on that contract's subscription where the endpoint
lists it and the subscription has had its first message, and every new subscription of the contract is
asked to watch the kept keys again. [`REQ-LC-5-MM0BM9` (A followed channel is subscribed on the connection of the serving endpoint)](../specification/runtime/light-client.md#req-lc-5-mm0bm9) keeps a
contract followed for itself subscribed without channels, [`REQ-LC-8-BBYC51` (A participant follows the channel it has selected and its state machine contract)](../specification/runtime/light-client.md#req-lc-8-bbyc51)
adds the follow at start, [`REQ-LC-9-KWXV43` (A read takes from the pushed partitions what they prove at its block, and asks…)](../specification/runtime/light-client.md#req-lc-9-kwxv43) names the watch
as its request, and [`REQ-STPROOF-5-HRDXEG` (A read from a node yields only what its proof decides, at one block)](../specification/runtime/storage-proofs.md#req-stproof-5-hrdxeg) checks a
watch's proof as a read proof. The watch goes beyond the card:
[`OQ-SPEC-LC-2-XQ3PR7` (Where the light client departs from card 399)](../specification/open-questions.md#oq-spec-lc-2-xq3pr7) item 9. No requirement was deleted.

## 2026-11-22 — Departures from the light client card

[`OQ-SPEC-LC-2-XQ3PR7` (Where the light client departs from card 399)](../specification/open-questions.md#oq-spec-lc-2-xq3pr7) lists where the light client departs from the card it was built to: six departures
the engineer decided, which the card's owner has not accepted, and two that stay open until the
benchmark and channel-flow runs. Item 6, strategy 3 without a second node, was decided later the same
day: the dev node takes no peers, and the per-path runs measure the remote simulation apart. It also records that the earlier slot-collection departures no longer
apply. [`OQ-SPEC-LC-1-VKHDPN` (Light client choices of the implementing agent)](../specification/open-questions.md#oq-spec-lc-1-vkhdpn) gains one choice: the node proves every subscribed key at each
block and keeps no branch between blocks. No requirement changed.

## 2026-11-18 — Contract storage proven against a state root

New subject [storage-proofs.md](../specification/runtime/storage-proofs.md), the first part of the light
client card (Trello 399, Luka). [`REQ-STPROOF-1-J20P5Y` (A slot value is accepted only when the proof decides it)](../specification/runtime/storage-proofs.md#req-stproof-1-j20p5y) states the rule every verifier keeps: a slot value
is accepted only when the proof decides it, a slot the root commits to hold nothing reads as zero, and an
undecided slot never reads as empty. [`REQ-STPROOF-2-ABCQR7` (One verifier per proof representation)](../specification/runtime/storage-proofs.md#req-stproof-2-abcqr7) puts verifiers behind one interface (Luka,
2026-11-18: "each node has a different proof representation", one implementation per representation)
and names the first one, the Substrate read proof of a Frontier chain. The document covers the check
alone. Where the state root comes from, how a participant learns that a slot changed, and what it does
after a failed check are named as separate subjects and are not specified yet. Residual risk recorded in
the document: a root taken from the same endpoint as the proof catches that endpoint's faults and
omissions, not a consistent lie.

[`REQ-STPROOF-3-NVJGR0` (A pushed partition is accepted only as its proof decides it under its own header)](../specification/runtime/storage-proofs.md#req-stproof-3-nvjgr0) was added the same day for a block an endpoint pushes: the writes are accepted
only under the state root of the header pushed with them, the block is identified by the header hash and
by the Ethereum block hash the chain wrote into the header, and a rejected block yields no write. The
shape of the pushed block (header, written slots, proof, matching logs) follows the engineer's decisions of
2026-11-18 and 2026-11-19; Luka reviews it in the pull requests. Which blocks an endpoint must push, and how
a participant notices a write an endpoint left out, are specified with the subscription.

Added on 2026-11-19 on the engineer's decisions of that day: pushed logs are hints whose content is not
proven and that never change what a participant holds; only the header hash binds a pushed block to a
block the participant trusts; a pushed block of the wrong shape is rejected. They are stated as
assumptions of [storage-proofs.md](../specification/runtime/storage-proofs.md). Which blocks an endpoint
pushes, and which writes, is decided too and specified with the subscription.

[`REQ-STPROOF-4-XK5S64` (An account's nonce, balance and code are accepted only when the proof decides…)](../specification/runtime/storage-proofs.md#req-stproof-4-xk5s64) and [`REQ-STPROOF-5-HRDXEG` (A read from a node yields only what its proof decides, at one block)](../specification/runtime/storage-proofs.md#req-stproof-5-hrdxeg) were added on 2026-11-19 for the read a participant makes itself.
[`REQ-STPROOF-4-XK5S64` (An account's nonce, balance and code are accepted only when the proof decides…)](../specification/runtime/storage-proofs.md#req-stproof-4-xk5s64) extends the rule of [`REQ-STPROOF-1-J20P5Y` (A slot value is accepted only when the proof decides it)](../specification/runtime/storage-proofs.md#req-stproof-1-j20p5y) to an account's nonce, balance and code, which a
local EVM needs next to storage and which a pushed block does not carry (user decision of 2026-11-19: prove
them through the same read, no unverified answers). The Frontier balance is not a stored value: it is the free
balance less what the chain keeps back, with the existential deposit supplied by the caller because it is a
runtime constant the state does not hold; the document records that a wrong deposit gives a wrong balance
only. [`REQ-STPROOF-5-HRDXEG` (A read from a node yields only what its proof decides, at one block)](../specification/runtime/storage-proofs.md#req-stproof-5-hrdxeg) states the read: the node's best block, one proof for everything asked at that block's
hash, and only proven values returned. The best block is taken on the node's word, like a pushed header;
binding a block to the chain stays future work. On 2026-11-20 the user decided how a node's own error
fails a read, and [`REQ-STPROOF-5-HRDXEG` (A read from a node yields only what its proof decides, at one block)](../specification/runtime/storage-proofs.md#req-stproof-5-hrdxeg) was amended: a JSON-RPC error from the node fails the read with that error, not with
the failure of a proof, because a node that could not answer has not been shown to lie; a read at a block
obtained earlier holds only while the node still keeps that block's state. Not specified yet: when a
participant reads, what it keeps, and which node it turns to after a failed read.

New subject [light-client.md](../specification/runtime/light-client.md), added on 2026-11-19: chain reads at
the latest block answered from proven state. [`REQ-LC-1-JT5PKT` (Reads at the latest block, or at the number of the block they would read, are…)](../specification/runtime/light-client.md#req-lc-1-jt5pkt) states the answer a caller gets, equal to the
endpoint's own for the block, with a call run in a local EVM. [`REQ-LC-23-SBA62Q` (What the chain access answers from proven state and what goes to the endpoint…)](../specification/runtime/light-client.md#req-lc-23-sba62q) lists what stays with the
endpoint by design. [`REQ-LC-3-W7RRHM` (A failure of the light client is fatal, and no unproven answer takes its place)](../specification/runtime/light-client.md#req-lc-3-w7rrhm) and [`REQ-LC-4-E29Y46` (The light client is on when the endpoint serves it)](../specification/runtime/light-client.md#req-lc-4-e29y46) follow Luka's rule of 2026-11-18: the light client is an optional
black box, the SDK keeps working over plain RPC when the endpoint lacks the light client endpoints or the
light client fails, and a failure must be known. The document turns "known" into an error log per failed
read and a counter. Choices of the implementing agent that the engineer has not confirmed: the light client
is switched on by a configuration key and then checked against the endpoint's method list, instead of
being on wherever an endpoint lists the methods; proven state is kept for one block only until pushed
blocks are used; calls with a gas limit, fee fields, an earlier block's hash or a chain precompile go to
the endpoint. [`REQ-STPROOF-6-CASBQP` (The block values a call reads are accepted only as the block commits to them)](../specification/runtime/storage-proofs.md#req-stproof-6-casbqp) in [storage-proofs.md](../specification/runtime/storage-proofs.md) adds the block
values a call reads, taken from the Ethereum block header in the chain's state. The base fee is not in that
header and is a supplied constant, like the existential deposit.

Reworked on 2026-11-20 to the card's design (Trello 399) and Luka's chat of that day, after the
engineer's decisions on the review of #603: the light client is on when the endpoint lists the light
client endpoints, with no configuration key; reads of a followed channel come from the partition the
endpoint pushes at every block, every state key the channel's transactions touched, reads included, and
what the partition does not hold is proven at the same block. [`REQ-LC-4-E29Y46` (The light client is on when the endpoint serves it)](../specification/runtime/light-client.md#req-lc-4-e29y46), [`REQ-LC-5-MM0BM9` (A followed channel is subscribed on the connection of the serving endpoint)](../specification/runtime/light-client.md#req-lc-5-mm0bm9) and
[`REQ-LC-7-W8WDN3` (A push out of order or an ended subscription syncs again)](../specification/runtime/light-client.md#req-lc-7-w8wdn3) were rewritten, the re-proof interval's requirement was deleted, and
[`REQ-LC-9-KWXV43` (A read takes from the pushed partitions what they prove at its block, and asks…)](../specification/runtime/light-client.md#req-lc-9-kwxv43) (reads take what the partitions prove) and [`REQ-LC-10-YCP80W` (The stages of each accepted pushed block are kept)](../specification/runtime/light-client.md#req-lc-10-ycp80w) (the stages of each
pushed block) were added. [`REQ-STPROOF-3-NVJGR0` (A pushed partition is accepted only as its proof decides it under its own header)](../specification/runtime/storage-proofs.md#req-stproof-3-nvjgr0) now checks a pushed partition: the held keys under the
header's state root with the held and new trie nodes, and the Ethereum header against the hash in the
header's digest; its permutations of the earlier pushed block were deleted and the header permutations
stay. The decisions of 2026-11-20 are in the requirements. The agent's own choices the engineer has not
confirmed are [`OQ-SPEC-LC-1-VKHDPN` (Light client choices of the implementing agent)](../specification/open-questions.md#oq-spec-lc-1-vkhdpn).

## 2026-11-21 — Compared reads and proven chain reads (S4)

Two requirements, on the engineer's decisions of 2026-11-21. [`REQ-LC-11-MTCBF9` (With the reads compared, each answer is checked against the endpoint's at its…)](../specification/runtime/light-client.md#req-lc-11-mtcbf9) adds a compare mode for tests: each
answer the light client gives is asked of the endpoint at the same block and the two are compared.
The requirement of that day (retired 2026-11-27, see the revision below) said that while the chain access answers contract reads from proven state, the chain answers
local-first predicates alone, the mirror's state-proof tier is skipped and reads of replicated chain
state go to the chain. The decisions: replace only the reads of replicated state; the mirror keeps
replicating; one owner decides whether reads are proven, at each read, and an endpoint that has not
said whether it serves the light client counts as not proven; the replicated reads that go to the
chain are the dispute window's creation time, the block calldata commitment, the slashed participants
for a dispute, the anchor a built proof starts from, the snapshot a spectator's sync starts from, and
whether the chain's pending set lists the signer. Two exceptions, decided the same day: a join
countersigner's threshold-membership check keeps the local-view-first rule of
[`REQ-JOINSIG-1-D5P6WP` (Pinned-state authorization)](../specification/peer-communication/join-authorization.md#req-joinsig-1-d5p6wp)
(liveness while chain reads are held, and the bound on what a peer's probe costs), and the per-block
ingest gate "is this fork disputed" keeps reading the node's own dispute record or the mirror (it runs
for every block inside the state mutex, and a chain read there could wait a block time or fail and
lose the block). Revised 2026-11-22: the engineer removed both exceptions, so while proven the
threshold-membership check and the ingest gate (after the node's own dispute record) read the chain
alone, at the availability cost the local-mirror specification states. [`REQ-SP-8-FBJVPV` (Each peer maintains one minimal proof per fork while the fork progresses)](../specification/disputes/state-proofs.md#req-sp-8-fbjvpv) and
[`REQ-SP-9-V7XH7J` (Both synchronization and dispute audit try the peer's latest finalized state,…)](../specification/disputes/state-proofs.md#req-sp-9-v7xh7j) now state the chain
anchor and the skipped mirror tier for proven reads. After the second review of the same day,
[`REQ-LC-1-JT5PKT` (Reads at the latest block, or at the number of the block they would read, are…)](../specification/runtime/light-client.md#req-lc-1-jt5pkt) raises the serving endpoint's block floor from the logs it delivers
and its log-search and block answers, and excepts a pending block, which is not mined.

Revised 2026-11-27, on the engineer's decision to replace the event-built mirror with chain reads: the proven-reads requirement, and the local-first requirement it modified, are retired. [`REQ-MIRROR-6-0WSB4V` (Replicated channel state is read from the chain, proven when the light client…)](../specification/enforcement/local-mirror.md#req-mirror-6-0wsb4v) now says that the reads of replicated channel state (the dispute window's creation time, the block calldata commitment, the slashed participants, the proof anchor, the spectator snapshot, the pending and threshold sets, the disputed flag and the dispute-audit predicates) are made on the chain whether or not the light client serves, proven when it does. The state-proof tiers lose the mirror tier whether reads are proven or not ([`REQ-SP-9-V7XH7J` (Both synchronization and dispute audit try the peer's latest finalized state,…)](../specification/disputes/state-proofs.md#req-sp-9-v7xh7j)), and a join countersigner reads its threshold membership on the chain ([`REQ-JOINSIG-1-D5P6WP` (Pinned-state authorization)](../specification/peer-communication/join-authorization.md#req-joinsig-1-d5p6wp)). The local-evaluation rules that stay, the loud failure and the bounded gas, remain in [`REQ-MIRROR-4-YFM94G` (Local evaluation is funded and fails loudly)](../specification/enforcement/local-mirror.md#req-mirror-4-yfm94g). Reads that stay on the mirror (the event-order checks, slash recovery, the leave probe, the local pending lookup, the window commitments and timestamp check of the event hooks, and local reduction) wait for later steps; their specification is unchanged.

Revised 2026-11-27, step 3: the reads left on the mirror in that note now go to the chain. [`REQ-MIRROR-6-0WSB4V` (Replicated channel state is read from the chain, proven when the light client…)](../specification/enforcement/local-mirror.md#req-mirror-6-0wsb4v) adds the walk of a proof from a given start, reduction, the window commitments, the objective timestamp check and the leave probe; [`REQ-TIME-4-83V27Z` (Timeouts/fraud proofs/slashing use only objectively validated timestamps)](../specification/protocol-model/time.md#req-time-4-83v27z) states that the calldata recovery runs before the chain is asked; [`REQ-GOSSIP-4-J5Z4DF` (Eligible transport contribution)](../specification/peer-communication/block-gossip.md#req-gossip-4-j5z4df) (snapshot publication compares with the chain at its head, closing snapshots excepted), [`REQ-DISPUTE-PIPE-9-TDWQPV` (Existing-window state contributions)](../specification/disputes/dispute-processing.md#req-dispute-pipe-9-tdwqpv) (slash recovery against the handled slashes) and [`INV-MEMBERSHIP-PENDING-1-2H1T75` (Submitted joins are locally pending before acknowledgement)](../specification/peer-communication/join-authorization.md#inv-membership-pending-1-2h1t75) (the pending set pinned at the last handled pending-set event) state the three behaviour changes the engineer approved. Only the mirror writes and the spectator's local reduce-and-finalize remain.

## 2026-10-26 — Application chain access, local join-signature answers, closed-transport frames

Luka decided these in the shared poker client manager plan (poker-contracts
`9-shared-poker-client-manager`, "Implementation-review decisions").
[`REQ-CHAINOBS-4-JA3YF8` (Application chain access over the same endpoint set)](../specification/runtime/chain-observation.md#req-chainobs-4-ja3yf8) is new: the
application uses the SDK's provider over the same endpoints, and a contract-log subscription on it
comes from every node socket, each log once. Its limits (no re-read, no removal report, no throw during a
full outage) are stated in the chain-observation assumptions and tracked as findings.
[`REQ-JOINSIG-1-D5P6WP` (Pinned-state authorization)](../specification/peer-communication/join-authorization.md#req-joinsig-1-d5p6wp) and the responder algorithm now say that a
countersigner answers from local reads, with a chain read only when its local view does not list it.
Superseded: a countersigner now reads its threshold membership and the snapshot it signs for from the chain;
only the deadline check stays local.
The RPC ingress algorithm now drops a frame on a closed transport before step 1. Each change has new
planned permutations; the application startup failure through the exported entry
([`REQ-CHAINOBS-4-JA3YF8.T1.P7`](../specification/runtime/chain-observation.md#req-chainobs-4-ja3yf8.t1.p7)), the reconnected endpoint
([`REQ-CHAINOBS-4-JA3YF8.T1.P5`](../specification/runtime/chain-observation.md#req-chainobs-4-ja3yf8.t1.p5)) and the 128-block bound
([`REQ-CHAINOBS-4-JA3YF8.T1.P6`](../specification/runtime/chain-observation.md#req-chainobs-4-ja3yf8.t1.p6)) are covered by tests in
[RpcNodes.test.ts](../verification/tests/test/evm/RpcNodes.test.ts.md). The bound text now matches the code: a log
128 or more blocks below the highest delivered log is not delivered. The overview now limits the no-gap
rule to the runtime's own observation; an application log subscription can leave a gap
([`FIND-RPC-4-7H2R11`](open-findings.md#find-rpc-4-7h2r11)). The rejoin-after-eviction question moved
from the audit register to
[`OQ-SPEC-JOIN-REJOIN-1-D506RT` (Rejoin after eviction collects against the disputed snapshot)](../specification/open-questions.md#oq-spec-join-rejoin-1-d506rt), and the duplicate probe
sync question to [`OQ-IMPL-SYNC-PROBE-1-1288ZV` (Duplicate probe sync during a runtime's initial sync)](../implementation/open-questions.md#oq-impl-sync-probe-1-1288zv).

## 2026-10-13 — Message-block tip stays height-based

Ljuba reversed the earlier decision on [`FIND-STORAGE-2-NK2XBF`](open-findings.md#find-storage-2-nk2xbf): the
specification was wrong, not the code. [`REQ-MSGSTORE-1-6ME9D7` (Content-addressed store with tip tracking)](../specification/storage/message-blocks.md#req-msgstore-1-6me9d7)
now describes the height tip: a direct store moves it by height and it may sit above a gap, while a
verified run moves it only on exact extension. Exact extension broke block production above a missed
inbound log and late-auditor dispute construction. Safety stays at the read layer through
[`REQ-MSGSTORE-2-8RDXPZ` (Linked backward range reads)](../specification/storage/message-blocks.md#req-msgstore-2-8rdxpz). The strongest
rejected alternative was strict extension with forward catch-up and a snapshot-anchor seed. The tip
decision changed no production code. Blocks recovered from base-layer logs take the tip-moving
store and follow the height rule; only proof material and non-extending verified runs opt out. The
consumer rules have their own plan,
[`REQ-MSGSTORE-1-6ME9D7.T2`](../specification/storage/message-blocks.md#req-msgstore-1-6me9d7.t2). On 2026-10-14 Ljuba decided to remove
`getLatestMessageBlocks`, which truncated a walk from the tip without reporting the gap and had no
production caller ([`FIND-STORAGE-7-GK913E`](open-findings.md#find-storage-7-gk913e)); every range read now reports the missing
hash. Engineer review remains pending.

## 2026-08-31 — Targeted pre-open channel join

The maintained specification now gives one owner to each phase: caller-topic matching, mode-bound
negotiation, exact-channel synchronization, and receipt-gated membership. RO2 keeps `timeoutMs` and targeted
cancellation inside unmatched rendezvous. RO3 authorizes a pending RPC response by authenticated peer across
a live transport upgrade. RO4 permits one bounded re-entry into the locked target after authoritative open,
never a general-lobby or target-selection retry. RO5 separates terminal full-flow tests from bounded probes.
PY1 gives initial load two independent local windows and exact recovery one. RY3 makes fixed-target open win
after local signing but before submission. [`OQ-10-04YNC4` (Spectate/join failure-point details)](../specification/open-questions.md#oq-10-04ync4)
is partially resolved; [`DEF-5-E8TP9N`](open-findings.md#def-5-e8tp9n),
[`DEF-6-B4ZN7S`](open-findings.md#def-6-b4zn7s), and
[`DEF-10-199C7F`](open-findings.md#def-10-199c7f) have dated dispositions. Engineer review remains pending.

## 2026-09-01 — Discovery replacement and pre-submission membership protection

[`REQ-LOBBY-9-N894C0` (Bounded inactive ingress and cleanup)](../specification/peer-communication/lobby-matching.md#req-lobby-9-n894c0)
now requires replacement discovery for an eligible closed peer while the caller still observes the exact
topic, plus a hard stop after leave and under the existing blacklist policy. The membership invariants now
place `PENDING_PARTICIPANT` before contract invocation, preserve it when submission outcome is uncertain, and
gate force-join escalation on authoritative on-chain membership and a usable dispute window.

## 2026-09-01 — Attributable peer-fault consequences

RPC ingress, handshake, and lobby matching now use one consequence rule. A malformed or forbidden
protocol action blacklists only when an authenticated peer identity makes the fault attributable.
Transport loss, response timeout, cleanup, send failure, and an unclassified local handler error
remain disconnect-only.

## 2026-10-11 — One logical join through snapshot-race retry

Luka resolved review six XO1: the automatic retry is encapsulated as a deep module inside
`ChannelJoinService`, and the public promise stays pending until the overall operation reaches its
final specified outcome. No intermediate `SYNCED`, `onLeftChannel`, public resolution or rejection is
exposed during fresh collection/retry. The refused attempt's old deadline and stale checks must be
retired so they cannot terminate that operation. The one-retry limit and final success/failure rules
remain; this neither hides final errors nor introduces theoretical RPC-outage recovery.

The join authorization, targeted join and SDK ownership specifications now agree, and so does the
implementation: `runJoin` marks the refused attempt's record retrying (checks skip it, its timer is
cancelled) and, after the fresh collection, submits nothing when the runtime is disposed or the record
is no longer current ([`FIND-JOIN-RETRY-LIFETIME-1-447RDE`](open-findings.md#find-join-retry-lifetime-1-447rde)). The requirement and owner cases map tests
that hold the fresh collection across the old deadline and dispose during it; they passed in the recorded
full SDK gate.

Review 8 RO1 (2026-10-11): those tests covered checks that start after the record became retrying, not a
check already past its entry guard. The implementation now retires both: the refused record is marked
retrying before the retry-eligibility read, and every check re-reads that its record is current and not
retrying after its awaited reads, before it drops the membership, records an observation or arms a timer.
Implemented; the interleaving case is added in this pass and its verification is pending the next gate.

## 2026-10-11 — Live blocks wait for the initial sync (review 7 FO1)

Luka decided review 7 FO1: a live block received during the initial sync is retained until the runtime is
`SYNCED`, `PENDING_PARTICIPANT` or `PARTICIPATING`, then processed through normal validation and fork handling
without redelivery; it neither advances state early nor starts a second sync. The earlier drop-and-redeliver
behavior is rejected. The implementation is a new `WaitForSyncStatusGuard` in the `StateTransitionService`
RPC guard chain; the block queue's initial-sync drop branch is removed. The specification sentence and owner
cases are added in this pass; verification is pending the next gate.

## 2026-10-11 — Threshold-set refusal is the same one-retry race; post-dispute join settlement

Luka decided that a join or top-up refused with `ErrorJoinChannelConfirmationNotThresholdSigned` (a join
that landed first widened the threshold set with its pending participant) gets the same single retry with a
fresh collection as a snapshot move to a stored snapshot. Two synced spectators joining one table at once
therefore both land: the second costs one more collection, which the first (now pending) joiner
countersigns, and one more submission. [`REQ-JOINSIG-1-D5P6WP` (Pinned-state authorization)](../specification/peer-communication/join-authorization.md#req-joinsig-1-d5p6wp) and [`REQ-TJOIN-5-Q795M7` (Phase-specific failure)](../specification/peer-communication/targeted-channel-join.md#req-tjoin-5-q795m7) state the rule; the one-retry
limit is unchanged and a refused retry stays final (it still aborts, as every final race refusal does).
The bound on funded submissions per call is still two, so the retry adds no unbounded cost; the
countersigner admission rules are unchanged.

Review six FR1 is implemented: after its own force-join dispute starts, the join check still settles the
join, and an observed join that both the installed local state and the chain omit drops to `SYNCED` and
emits `onLeftChannel`, so a leave requested before that dispute (whose self-removal the reduction applies
after consuming the JOIN) no longer leaves the runtime pending. The force-join path's chain-absence branch
covers the same drop before any dispute. Both are now owner cases of the join service with mapped tests.

## 2026-10-11 — CY1 membership-read ownership decision

Luka accepted consolidation into `MembershipService`, preserving three distinct read policies:
local-only pending-join observation starts force-join counters at local observation; local-first pending
membership with chain confirmation on absence protects departure (revised 2026-11-27: it now reads the chain's pending set only); direct-chain seated-plus-pending
membership prevents premature join expiry or dropping. These are not identical duplicate operations,
and the review establishes no correctness bug. Ownership is specified under
[`REQ-SDK-ARCH-1-RB8R22` (Explicit ownership)](../specification/runtime/sdk.md#req-sdk-arch-1-rb8r22).
No new cache, outage fallback, or API shape is authorized by this decision.

The consolidation is implemented: `MembershipService` owns the three reads as `isSignerPendingInHandledInbound` (the chain's pending set, once this node handled every inbound batch up to the chain's head), `isSignerPendingOnChain` (reads the chain's pending set only; a failed read rejects the caller) and `isSignerOnChain` (chain seated plus pending), and `ChannelJoinService` and `EventHandler` call them. [`FIND-MEMBERSHIP-READ-OWNER-1-8826AS`](open-findings.md#find-membership-read-owner-1-8826as) is resolved for implementation. The callers' existing cases passed in the recorded full SDK gate. The caller-boundary cases `.P70`–`.P77` had no assigned evidence there; their mappings to existing tests and new cases for the rest are being added in this pass. No engineer fingerprint approval is recorded.

## 2026-10-11 — FY2 optional calldata disposition

Luka retained current behavior: omitting auditing data that becomes optional after dispute construction
is a low-priority optimization, out of scope for this change. Required data availability remains mandatory;
posting valid optional data is still valid and costs extra calldata. The scope is recorded in
[`REQ-DA-1-NVV85Z` (Block data whose calldata commitment is posted MUST be recoverable from the…)](../specification/security/data-availability.md#req-da-1-nvv85z), the dispute construction
specification and the builder report. The future optimization is
[`OQ-IMPL-DISPUTE-CALLDATA-1-S2XEBS` (Optional auditing calldata on a reused dispute)](../implementation/open-questions.md#oq-impl-dispute-calldata-1-s2xebs); it is not a current approval or design blocker.
The generic generated unresolved-question count includes future questions too; that count does not
reclassify this explicitly non-blocking optimization as a required change.

Reviewer correction, separate from Luka's cost-priority decision: `UtilityFacet.hasDisputeReason` (formerly `LocalDiamond.hasDisputeReason`) is pure
and delegates to `_hasDisputeReason`. The helper checks timeout, eligible slashes, self-removal, forced
inbound and the flag, not a live window. The builder starts with a false flag and sets
`requireExistingDisputeWindow` from absence of an independent reason. Merely opening a window changes
neither those inputs nor the result; a false flag does not prohibit an open window. FY2's proposed
independent window-opening invalidation has no basis in this code. This assessment accepts only the
stated extra-calldata case, not every caching scenario. No source, test, evidence mapping or engineer
fingerprint approval is changed by this disposition.

## 2026-10-11 — Evidence signatures and exit-post errors

Luka rejected review 5 XO3/TY5's proposed requirement that an extra signature on the unchanged latest
block force recomputation or inclusion in the uploaded dispute. Signatures prove authenticity, finality,
and validity of a reachable latest state; they are not an independent evidence-comparison dimension.
A newer block changing the latest state remains a distinct case. This is recorded in
[`REQ-DISPUTE-PIPE-6-6FZB9M` (Minimal intervention and convergence)](../specification/disputes/dispute-processing.md#req-dispute-pipe-6-6fzb9m).
All signature validation and other outcome-changing evidence remain required.

The current working-tree `DisputeBuilder` has no signatures in `DisputeInputs`; it rebuilds the proof
when the latest block height changes during construction. The earlier review's signature fingerprint
claim is stale. This documentation task makes no source fix and claims no new test evidence. The false
late-confirmation test description is removed. The newer-block case ([`UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P2`](../implementation/source/src/disputeManager/DisputeBuilder.ts.md#unit-test-dispute-builder-1-hzmqmn))
is mapped to its test, which passed in the recorded full SDK gate; the unchanged-block case (`.P1`) keeps the
decided cache behavior and remains untested. The unused fixture helpers were removed (KY1).

XO2/DY3's stale membership-refresh oracle is corrected in the specification, file report and both audit
entries: a chain search with no needed log returns no answer; failed reads or local application reject.
FO1's accepted behavior is specified by [`REQ-LIF-10-QR8NQ9` (Terminal runtime departure)](../specification/settlement/lifecycle.md#req-lif-10-qr8nq9),
and is now implemented: `LeaveChannelService` logs the listed exit-post chain refusals through the internal logger
and lets any other error reach fatal runtime handling. Missing evidence is tracked by
[`FIND-EXIT-POST-1-AQZZVF`](open-findings.md#find-exit-post-1-aqzzvf). These decisions do not grant fingerprint approval.

## 2026-10-11 — SDK-wide RPC availability decision

Luka resolved staged SDK review 5 XO1 and OO1: SDK feature logic assumes a stable, always-available RPC
connection. Planned redundancy will provide availability; no redundancy mechanism or implementation status
is claimed here. RPC outage handling is one SDK-level concern, not feature-by-feature recovery logic.
The [SDK assumptions](../specification/runtime/sdk.md#assumptions-and-constraints) now state this scope.
The join retry's failed snapshot read keeps its throw, without refusal cleanup, fallback, or a dedicated
failure-injection test for that theoretical outage. Both join specifications now distinguish an infrastructure
error from a normal no-retry outcome under
[`REQ-JOINSIG-1-D5P6WP` (Pinned-state authorization)](../specification/peer-communication/join-authorization.md#req-joinsig-1-d5p6wp).
No implementation case or test mapping changes follow from this clarification.

Legitimate chain refusals retain their specified handling; unexpected errors must not be swallowed.
Luka also accepted review 5 FO1's separation of expected exit refusals and unexpected errors in voice
discussion. This disposition records no fingerprint approval.

## 2026-10-10 — Log recovery keeps no RPC-failure paths

Engineer decision (Luka): the SDK carries no code whose only job is to survive a failing RPC node; redundancy is
planned. Log recovery now rejects on a failed chain read and on a local failure while applying a recovered log,
for every caller (membership refresh, reduction, audit, dispute construction, block calldata recovery). The
attempt loop with a widening span stays: it bounds the search when the first span estimate is too small and
ends when the chain does not return the log, which is a protocol outcome, not a failure.
[`REQ-GOSSIP-4-J5Z4DF` (Eligible transport contribution)](../specification/peer-communication/block-gossip.md#req-gossip-4-j5z4df) now says a
chain search that does not return a needed log leaves the refresh unanswered; a failed chain read or local application rejects; `.T1.P45` and `.T1.P46` are new.
[`REQ-CHAINOBS-3-N137ZP.T1.P23`](../specification/runtime/chain-observation.md#req-chainobs-3-n137zp.t1.p23) is
reworded from "survives a failed middle window" to "rejects the recovery". Review six XY9 split it: [`REQ-CHAINOBS-3-N137ZP.T1.P23`](../specification/runtime/chain-observation.md#req-chainobs-3-n137zp.t1.p23), [`REQ-CHAINOBS-3-N137ZP.T1.P50`](../specification/runtime/chain-observation.md#req-chainobs-3-n137zp.t1.p50) and [`REQ-CHAINOBS-3-N137ZP.T1.P51`](../specification/runtime/chain-observation.md#req-chainobs-3-n137zp.t1.p51) cover a local failure while applying a recovered log, and
[`REQ-CHAINOBS-3-N137ZP.T1.P33`](../specification/runtime/chain-observation.md#req-chainobs-3-n137zp.t1.p33) covers a failed authoritative chain read in a slash recovery. A failed log
query inside the search has no test; under the SDK-wide RPC availability assumption none is added. Tests that only exercised surviving
a failed read are deleted. The recovery search is a generator of logs; it takes no predicate callbacks or
dispatch flag. Engineer review remains pending.

[`REQ-CHAINOBS-2-2NCSQ3` (One endpoint per request, with failover)](../specification/runtime/chain-observation.md#req-chainobs-2-2ncsq3) is reworded (2026-12-03): the endpoint's answer to a read is
classified as cannot answer now, the chain's answer, or other; a read no endpoint can answer is made again in three passes one
block time apart and then fails with a typed chain-read failure. Its `.T1.P14`, `.P17`, `.P20` and `.P21` changed their oracle
and are deleted; `.T1.P22` to `.P32` replace them and add the new behaviors. Its text was edited in place, not retired,
because its subject (one endpoint per request, with failover) is unchanged; the engineer decides whether the reworded
root needs reapproval under a new ID. [`REQ-CHAINOBS-5-CKK3ZN` (A read pinned to a block number goes to an endpoint whose head reached it)](../specification/runtime/chain-observation.md#req-chainobs-5-ckk3zn) (head-aware routing and
the bounded wait) and [`REQ-CHAINOBS-6-ZFK0BR` (A log window's answer counts only when its first block's state is readable)](../specification/runtime/chain-observation.md#req-chainobs-6-zfk0br) (the log window state check) are new, and the
archive-state operating condition is an assumption of the same document, not a requirement, because no component of the SDK
can enforce what an operator runs. [`REQ-MIRROR-7-W4ADP7` (Only an answer decides a chain read)](../specification/enforcement/local-mirror.md#req-mirror-7-w4adp7)
gains `.T1.P51` to `.P53` (channel selection, removal check, open negotiation), and
[`INV-MEMBERSHIP-PENDING-1-2H1T75` (Submitted joins are locally pending before acknowledgement)](../specification/peer-communication/join-authorization.md#inv-membership-pending-1-2h1t75)
gains `.T1.P21` to `.P26` (a join whose inbound event is lost, and its time bound). Engineer review remains pending.

Reused-ID audit (2026-12-03, decided by the engineer). Requirement texts that had changed their asserted behavior since the
mirror removal and the pinned pending-set reads were given new roots, and every permutation under them was re-identified under
the new root with its number kept: [`REQ-JOINSIG-1-D5P6WP` (Pinned-state authorization)](../specification/peer-communication/join-authorization.md#req-joinsig-1-d5p6wp),
[`REQ-MIRROR-4-YFM94G` (Local evaluation is funded and fails loudly)](../specification/enforcement/local-mirror.md#req-mirror-4-yfm94g),
[`REQ-SP-8-FBJVPV` (Each peer maintains one minimal proof per fork while the fork progresses)](../specification/disputes/state-proofs.md#req-sp-8-fbjvpv),
[`REQ-SP-9-V7XH7J` (Both synchronization and dispute audit try the peer's latest finalized state,…)](../specification/disputes/state-proofs.md#req-sp-9-v7xh7j) and
[`REQ-SDK-ARCH-1-RB8R22` (Explicit ownership)](../specification/runtime/sdk.md#req-sdk-arch-1-rb8r22). Two permutations whose oracle changed under roots that stay were deleted and re-added at the end of their plan:
[`REQ-BLOCK-PIPE-4-CF52J6.T1.P12`](../specification/block-progression/block-processing.md#req-block-pipe-4-cf52j6.t1.p12) and [`REQ-SYNC-4-AWHFPA.T1.P23`](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa.t1.p23). The retired IDs had no approval records.

## 2026-10-10 — One membership-end signal: `onLeftChannel`

Engineer decision (Luka): `leaveChannel` returns at once, and the `onLeftChannel` event reports the end of the
runtime's membership whatever ended it (its leave, an exit it authored alone, a slash, an eviction or another
participant's block); applications subscribe to it instead of awaiting the leave. The end is observed when the
signer is in neither the local state nor the chain's membership; a removal by a snapshot the runtime never produced
emits the event instead of aborting. A join the chain has not shown still aborts on such a snapshot: it never
seated the signer. The outer instance disposes itself after the event when a leave was requested. A failure that
stops a leave is fatal for the runtime instead of rejecting a leave promise, and a self-removal dispute that loses
the evidence race waits for the window's reduction in every case.
[`REQ-TJOIN-7-NNGTAY` (Terminal channel leave)](../specification/peer-communication/targeted-channel-join.md#req-tjoin-7-nngtay),
[`REQ-LIF-10-QR8NQ9` (Terminal runtime departure)](../specification/settlement/lifecycle.md#req-lif-10-qr8nq9) and
[sdk.md](../specification/runtime/sdk.md) state it; [`REQ-LIF-10-QR8NQ9.T1.P20`](../specification/settlement/lifecycle.md#req-lif-10-qr8nq9.t1.p20) and `.T1.P21` are new and the
leave permutations that named a promise or a rejection are reworded. Engineer review remains pending.

## 2026-10-11 — One owner for the own join; every drop to `SYNCED` is `onLeftChannel`

The SDK moves the own join and top-up out of the membership service into one join owner, and deletes the
public own-join state query (`getOwnJoinState` and its `OwnJoinState` type). A pending join ends when the
status leaves `PENDING_PARTICIPANT`; a join that the chain has not shown when its authorization expires on
chain, and that the chain does not list, ends `SYNCED`. `onLeftChannel` fires on every drop of a participant
or pending joiner to `SYNCED`, whatever caused it, a finally refused or an expired join included; a join
failure that aborts fires it before `onAbort`. A pending join at the leave watchdog's expiry waits again
instead of disputing. A failed chain read in the force-join path is an internal failure, not a deferral.
The force-join height bound in [`INV-MEMBERSHIP-PENDING-1-2H1T75` (Submitted joins are locally pending before acknowledgement)](../specification/peer-communication/join-authorization.md#inv-membership-pending-1-2h1t75) now counts from the observation of the own JOIN,
as [`INV-TJOIN-2-H7JSQM` (Local pending protection for submitted joins)](../specification/peer-communication/targeted-channel-join.md#inv-tjoin-2-h7jsqm) already stated, not from the submission height.
A snapshot the runtime never produced no longer aborts an unobserved join: the join service ends a join
that does not land. An observed join that the chain no longer lists ends when its force-join dispute is due,
instead of deferring. The leave watchdog waits for any join in progress.
Blocks finalized while an exit post runs queue one more post after it, unless that post landed the exit: the
block that finalizes the exit can arrive during a post, and a leaver commits no later block.
[`REQ-LIF-10-QR8NQ9` (Terminal runtime departure)](../specification/settlement/lifecycle.md#req-lif-10-qr8nq9),
[`REQ-TJOIN-7-NNGTAY` (Terminal channel leave)](../specification/peer-communication/targeted-channel-join.md#req-tjoin-7-nngtay),
[`INV-TJOIN-2-H7JSQM` (Local pending protection for submitted joins)](../specification/peer-communication/targeted-channel-join.md#inv-tjoin-2-h7jsqm),
[`INV-MEMBERSHIP-PENDING-1-2H1T75` (Submitted joins are locally pending before acknowledgement)](../specification/peer-communication/join-authorization.md#inv-membership-pending-1-2h1t75)
and [sdk.md](../specification/runtime/sdk.md) state it. [`REQ-LIF-10-QR8NQ9.T1.P22`](../specification/settlement/lifecycle.md#req-lif-10-qr8nq9.t1.p22), `.T1.P23`,
[`REQ-TJOIN-7-NNGTAY.T1.P12`](../specification/peer-communication/targeted-channel-join.md#req-tjoin-7-nngtay.t1.p12) and [`INV-TJOIN-2-H7JSQM.T2.P11`](../specification/peer-communication/targeted-channel-join.md#inv-tjoin-2-h7jsqm.t2.p11) are new; the permutations for the
missing-dispute-marker throw (TJOIN-7 `.T1.P9`) and the own-join state read (TJOIN-2 `.T2.P5`) are deleted. The old stored
force-join marker was replaced by an ID-bound join record (`ForceJoinStorage` `JoinRecord`, keyed by submission id), so [`REQ-RMSTORE-2-Y2T1PG` (Explicit intent lifecycle)](../specification/storage/progress-markers.md#req-rmstore-2-y2t1pg) covers the force-exit flag and that record. The record keeps four storage permutations in the [ForceJoinStorage report](../implementation/source/src/storage/ForceJoinStorage.ts.md): read before start, start/read/update/clear, repeated clear, and an update for an earlier submission id that changes nothing. All four are mapped to their tests, which passed in the recorded full SDK gate. Engineer review remains pending.

## 2026-10-10 — Any dispute during a leave gets the leaver's self-removal at once

Engineer decision (Luka, restated; it was not written down before): while a leave is pending, from the leave
call and, for an authored exit, from its block, any dispute observed on the fork makes the leaver submit its own
dispute with self-removal at once; it does not wait for a watchdog. An exit post with nothing to send because a
dispute is open ends the exit post wait. The leave completes only when the leaver observes the on-chain snapshot
that removes it, after the window's reduction and snapshot update.
[`REQ-LIF-10-QR8NQ9` (Terminal runtime departure)](../specification/settlement/lifecycle.md#req-lif-10-qr8nq9) and
[`REQ-TJOIN-7-NNGTAY` (Terminal channel leave)](../specification/peer-communication/targeted-channel-join.md#req-tjoin-7-nngtay) state it;
[`REQ-LIF-10-QR8NQ9.T1.P18`](../specification/settlement/lifecycle.md#req-lif-10-qr8nq9.t1.p18) and
[`.T1.P19`](../specification/settlement/lifecycle.md#req-lif-10-qr8nq9.t1.p19) are new. An earlier sentence that
made a nothing-to-post exit wait for the watchdog while the signer was still on chain contradicted the rule and is
replaced. Engineer review remains pending.

## 2026-10-10 — Idempotent inbound mirror and a pinned membership refresh

Engineer decision (Luka): applying an inbound message block to the local mirror is idempotent whatever its
source, the mirror's inbound head only moves forward, the membership refresh applies the whole pending run at
the chain position of its pinned read, and the refresh's apply step makes no chain read its pinned read already
answers ("query the RPC node the fewest times possible").
The mirror's replication requirement (retired 2026-11-27, see below) and
[`REQ-GOSSIP-4-J5Z4DF` (Eligible transport contribution)](../specification/peer-communication/block-gossip.md#req-gossip-4-j5z4df) state it, with
new permutations (the replication ones and GOSSIP-4 P41 and P42 retired 2026-11-27) and [`REQ-GOSSIP-4-J5Z4DF.T1.P43`](../specification/peer-communication/block-gossip.md#req-gossip-4-j5z4df.t1.p43)–`.P44`; each has a test that
fails on the old code. The local diamond's inbound family no longer has an event-coordinate gate (a recovered
older log must still be stored); the chain contract's duplicate revert is unchanged. A pending joiner's refresh now makes one multicall and no separate pending-set read: the pending check reads the local diamond, which the refresh filled with its pinned inbound run before it applies the snapshot; the same local-first check spares the chain read on a live snapshot log when the local diamond lists the signer. Residuals: when the local diamond's pending set does not list the signer, the apply step still reads the chain, because a JOIN that landed after the local diamond's inbound head may already be observed; a snapshot the mirror drops as older no longer reaches membership (the
handler compares the mirrored snapshot after applying, a local read, no chain call); Luka decided the spectate
path's apply of a current on-chain read at the trusted coordinate stays, because that read is the latest chain
state when it is made; a late or recovered log for
a block the chain already pruned is stored again below the snapshot head; and an equal-height block with another
hash does not move the mirror head, where the TypeScript store accepts it. Engineer review remains pending.
Revised 2026-11-27, on the engineer's decision to remove the mirror ([`REQ-MIRROR-6-0WSB4V` (Replicated channel state is read from the chain, proven when the light client…)](../specification/enforcement/local-mirror.md#req-mirror-6-0wsb4v)): the replication and cache requirements and the mirror-only permutations are retired.

## 2026-10-10 — Countersigners do not check the join pins; membership refresh applies each inbound block once

Engineer decision (Luka): a countersigner no longer refuses a join request because its chain view differs
from the joiner's snapshot or fork pin. [`REQ-JOINSIG-1-D5P6WP` (Pinned-state authorization)](../specification/peer-communication/join-authorization.md#req-joinsig-1-d5p6wp)
now says the collector pins its collection and carries the pins to submission, where enforcement checks
them, and that the countersignature covers only the encoded join. The signer-side check gave no consent it
could enforce, because the pins are separate contract arguments, and it failed live joins that raced another
player's exit snapshot. The request no longer carries the pins. [`REQ-JOINSIG-1-D5P6WP.T1.P2`](../specification/peer-communication/join-authorization.md#req-joinsig-1-d5p6wp.t1.p2) is reworded to
the race that now succeeds, and its former third permutation and the third requirement's pin-mismatch permutation are retired with the refusal they
described. Authority is unchanged: enforcement still checks the pins, unanimity of the current threshold set
and the deadline at submission, and a moved snapshot meets the existing one retry. Mixed versions are not
supported: an old countersigner still refuses a new collector's request.

[`REQ-GOSSIP-4-J5Z4DF` (Eligible transport contribution)](../specification/peer-communication/block-gossip.md#req-gossip-4-j5z4df)
now states that the eligibility refresh applies each missing inbound message block to the local mirror once
and that a failed chain read or local state application is fatal; only a chain search that does not return a needed log leaves it unanswered. Before, the
refresh applied the recovered pending run a second time through the trusted local path, the local diamond
reverted, and the warning hid it, so a snapshot participant whose spectate sync also failed could be
blacklisted. New permutations `.T1.P38`–`.T1.P40` have tests that fail on the old code. The two mirror residuals first found here (a later live log for a block the refresh applied, and a gap below
the mirror's inbound head) are fixed by the idempotent inbound mirror entry above. Engineer decision (Luka,
2026-10-10): the one chain read the apply step can still make (a pending signer missing from the local diamond's pending set) stays and may end the refresh with an error; RPC redundancy is planned, so no failure handling is added for
it. Engineer review remains pending.

## 2026-10-10 — Leave fallback without a block bound; exit post waits for the inbound

Engineer decision (Luka): a terminal leave no longer falls back after `N + 1` committed blocks. An application
may let one writer author several blocks in a row, so the count could run out before the leaver's turn, while
the leaver authors its exit on its own turn anyway. [`REQ-TJOIN-7-NNGTAY` (Terminal channel leave)](../specification/peer-communication/targeted-channel-join.md#req-tjoin-7-nngtay)
now bounds the wait only by the leave watchdog, and
[`REQ-TJOIN-7-NNGTAY.T1.P5`](../specification/peer-communication/targeted-channel-join.md#req-tjoin-7-nngtay.t1.p5)
is reworded in place. A writer set that never gives the leaver a turn still meets the watchdog. Engineer decision
(Luka), the same day: a fully signed exit whose snapshot post is blocked by an inbound message that the exit
snapshot has not consumed waits for a finalized block that consumes it and posts once more, within the leave
watchdog; [`REQ-LIF-10-QR8NQ9` (Terminal runtime departure)](../specification/settlement/lifecycle.md#req-lif-10-qr8nq9) states the rule,
[`REQ-LIF-10-QR8NQ9.T1.P12`](../specification/settlement/lifecycle.md#req-lif-10-qr8nq9.t1.p12) and
[`REQ-LIF-10-QR8NQ9.T1.P13`](../specification/settlement/lifecycle.md#req-lif-10-qr8nq9.t1.p13) are new, and
[`REQ-ENFSNAP-3-VD9T8A.T2.P2`](../specification/enforcement/snapshot-adoption.md#req-enfsnap-3-vd9t8a.t2.p2) is
reworded. The wait adds no authority and no peer consequence: a check that is still blocked sends nothing, and
the chain's inbound-consumption gate is unchanged. Its cost is at most one more snapshot post and one proof
build per finalized block during the watchdog. Engineer review remains pending.

## 2026-10-10 — One join or top-up retry after a snapshot move

Engineer decision (Luka): when a join's or top-up's snapshot pin goes stale because the channel snapshot moved,
and the new snapshot is in the runtime's storage, the submission is collected again and retried once on every
route; otherwise the behavior is unchanged. A first decision limited the retry to the connect route; Luka then
made it general, since the race can happen on any route. [`REQ-TJOIN-5-Q795M7` (Phase-specific failure)](../specification/peer-communication/targeted-channel-join.md#req-tjoin-5-q795m7)
now allows exactly that one retry for a first join on the public prepared-join route and on a connect, and
[`REQ-JOINSIG-1-D5P6WP` (Pinned-state authorization)](../specification/peer-communication/join-authorization.md#req-joinsig-1-d5p6wp)
states the rule for joins and top-ups and that a retry is a fresh collection, never a resubmission of the
stale one. The public-route permutation that kept the abort is replaced by
[`REQ-TJOIN-5-Q795M7.T1.P21`](../specification/peer-communication/targeted-channel-join.md#req-tjoin-5-q795m7.t1.p21),
and [`REQ-MSG-10-7JS45Q.T2.P3`](../specification/settlement/cross-layer-messages.md#req-msg-10-7js45q.t2.p3)
replaces the old E42 abort oracle. The retry adds no authority: every threshold member countersigns again,
and enforcement checks the new pins and the current threshold set. Its cost is bounded to one more
countersignature round and one more funded submission per join or top-up. Residual: the rule keys on the snapshot move, not on the revert reason, so any proven failure that coincides with a move to a stored
snapshot gets the one retry; a pin the runtime never stored gets none. A
snapshot observation omitting an unseated joiner does not itself abort it; when the new snapshot is
unstored, no retry is available and the final submission-refusal path determines the outcome. A collection failure of the fresh collection itself (a threshold member unreachable,
with no answer, with a wrong-signer answer, or with a countersignature for another snapshot after the last round) ends the call `false` with no second
submission: a first join becomes `SYNCED`, a top-up keeps participating; any other error of the fresh collection
rejects the call (Luka, 2026-10-10, narrowed 2026-10-26;
[`UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P60`](../implementation/source/src/stateManager/membership/ChannelJoinService.ts.md#unit-test-channel-join-service-1-bjkheb), `.P64`). The older contradiction in targeted-channel-join.md between "proven
first-join failure aborts" and a proven failure that restores `SYNCED` is resolved by Luka (2026-10-10): the
specification now states the implemented behavior, where only a race or authorization revert of the join aborts
and disposes, and any other proven failure restores `SYNCED`. Engineer review remains pending.

## 2026-10-09 — Open-connection observation

[`REQ-SDK-ARCH-7-H64K87` (Open connections are observable)](../specification/runtime/sdk.md#req-sdk-arch-7-h64k87)
adds a public snapshot of the active peer connections, each with the peer's identity and transport kind,
and an event that emits the new set once after each real change, expected and unexpected closes alike.
It is a local observation surface only: it changes no peer-visible behavior, no penalty, and no
admission decision. Every permutation has a test. Engineer review remains pending.

## 2026-10-09 — Worker configuration bootstrap

[`REQ-CONFIG-4-WW7BRX` (Isolated contexts start with their creator's configuration)](../specification/runtime/configuration.md#req-config-4-ww7brx)
requires every isolated context to hold its creator's effective configuration before it builds any
component, so a consumer's worker that never restores configuration itself still logs, stores, and
uploads logs as its creator does. The configuration is copied only across the participant's own context
boundary and never reaches peers. The browser-worker permutation
[`REQ-CONFIG-4-WW7BRX.T1.P2`](../specification/runtime/configuration.md#req-config-4-ww7brx.t1.p2) and the
no-own-configuration permutation
[`REQ-CONFIG-4-WW7BRX.T1.P3`](../specification/runtime/configuration.md#req-config-4-ww7brx.t1.p3) are tested
since 2026-10-10: a browser gate starts a parentless browser worker root with the page's config, and a Node
worker root with no config of its own uploads its logs with the creator's config. The bootstrap is now the
only config owner; no SDK root installs a config itself. Engineer review remains pending.

## 2026-10-09 — Lobby leave result

[`REQ-LOBBY-9-N894C0` (Bounded inactive ingress and cleanup)](../specification/peer-communication/lobby-matching.md#req-lobby-9-n894c0)
now gives the public lobby leave one meaning per result. The leave ends every ordinary join on its topic,
cancels active matching, and waits until those joins have settled. True means the runtime is out of the
lobby with no channel; false means the leave changed nothing, because no ordinary join was on the topic or
a join's negotiation opened a channel first. The leave still cannot cancel a negotiation after the matching
handoff, so it adds no new abort path and no new peer consequence. A leave never ends a targeted attempt;
the derived-topic case [`REQ-LOBBY-9-N894C0.T1.P31`](../specification/peer-communication/lobby-matching.md#req-lobby-9-n894c0.t1.p31) is covered by the DiscoveryRuntimePort case for a leave of a targeted connect's derived topic. Engineer review remains pending.

## 2026-10-09 — Lobby dial suppression ends with its topic observation

[`REQ-LOBBY-9-N894C0` (Bounded inactive ingress and cleanup)](../specification/peer-communication/lobby-matching.md#req-lobby-9-n894c0)
still lets the discovery adapter skip a second dial to a peer that already has a dial in flight, across
topics too, but now requires that ending a topic observation releases the suppression it holds. A dial
whose close arrives after the leave can no longer stop a later observation, such as a fresh match after an
unsigned failure, from reconnecting the peer. Admission, penalties and the live-connection check are
unchanged. [`REQ-LOBBY-9-N894C0.T1.P32`](../specification/peer-communication/lobby-matching.md#req-lobby-9-n894c0.t1.p32)
has a component test. On 2026-10-10 the same rule gained
[`REQ-LOBBY-9-N894C0.T1.P33`](../specification/peer-communication/lobby-matching.md#req-lobby-9-n894c0.t1.p33):
a left dial's late close must not remove the mark of a newer dial to the same peer, so each mark is owned by
its dial attempt. Engineer review remains pending.

## Milestone-only proof update — current assessment

The proof format now contains milestones only. Same-fork anchor clipping and explicit genesis
semantics replace the old separate signed-tail model. Historical membership hops include all
consumed JOINs and never subtract later slashes. Shared verification/replay tiers distinguish false
proof results from fatal execution or RPC failures. Per-step invalidity, below-anchor,
timeout-superseded and same-height final-conflict counters use the common predicates.

The finality owner also includes consumed JOIN participants absent from both endpoint sets after
an atomic join and exit. Sequential and concurrent audits retain one conflicting final block;
a later conflicting audit is countered, including when a separate balance fault killed the first
dispute. Unhandled upload and kill contract errors are logged and fatal.

Sync selects an authenticated replay state; a held matching state can replace earlier served bytes.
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
