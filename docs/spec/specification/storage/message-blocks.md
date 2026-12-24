# Message-Block Stores

> **Agent status:** Maintained reverse-engineered draft.
> **Engineer verification:** Pending.
> **Status:** Draft.
> **Scope:** The two instances (inbound and outbound) of the module holding cross-layer
> message-block chains ([cross-layer-messages.md](../settlement/cross-layer-messages.md)). Shared
> storage rules: [durability.md](./durability.md).

## Contents

- [Purpose and data model](#purpose-and-data-model)
- [Requirements and invariants](#requirements-and-invariants)
- [Assumptions and constraints](#assumptions-and-constraints)
- [Security considerations](#security-considerations)
- [Verification and test plan](#verification-and-test-plan)
- [Future Work](#future-work)

## Purpose and data model

Each store holds one hash-linked message-block chain: blocks keyed by their canonical-encoding hash,
plus a latest-tip pointer (hash and height). One instance holds the inbound stream (base layer →
channel), one the outbound (channel → base layer); the module contract is identical for both.

## Requirements and invariants

**<a id="req-msgstore-1-6me9d7"></a>`REQ-MSGSTORE-1-6ME9D7` — Content-addressed store with tip tracking.** A block is stored under the hash of
its canonical encoding. A store that does not opt out of tip advancement moves the latest-tip
pointer when no tip is held or the block's height is at least the tip height: an equal-height block replaces the tip,
a lower block leaves it, and linkage to the current tip is not required, so the tip MAY sit above a
gap in held history. A store operation MAY explicitly opt out of tip advancement; blocks persisted
only as proof material use that opt-out and never move the tip. Blocks recovered later from base-layer logs, and the inbound list of a window
this node reduced itself, use the tip-moving store and follow the height rule above. A read
from a tip above a gap follows [`REQ-MSGSTORE-2-8RDXPZ`](message-blocks.md#req-msgstore-2-8rdxpz) and reports the first missing block. A tip read against a snapshot returns the snapshot's head while the
store holds no tip or a lower one, so a reader never starts below the snapshot it works against. A
consumer never treats a truncated range as complete: it recovers the missing blocks first, skips
the range, or fails the operation. A consumer MAY use the linked part of a truncated range for an
additive observation whose missing part is recovered on demand (membership JOIN eligibility).

An inbound block that is verified against the chain is canonical. It stays stored even when the state
proof or dispute replay that brought it fails. An inbound block that is not verified MUST NOT be stored from
such a proof or replay. When the chain already pruned the history needed to verify it, the node
rejects it locally and gives no verdict against its sender.

**<a id="req-msgstore-2-8rdxpz"></a>`REQ-MSGSTORE-2-8RDXPZ` — Linked backward range reads.** A range read walks the chain backward by
`previousBlockHash` from an upper bound (inclusive) to a lower bound (exclusive), returning the linked blocks in
between, oldest first, also for an incomplete range. A break in linkage or an absent block ends the walk with exactly the
blocks proven linked so far and an explicit incomplete result. A requested range with an upper bound, given or taken from the held tip, is complete only
when the walk reaches its lower bound. Reaching the zero hash first does not satisfy a nonzero
lower bound, and a zero upper bound is an empty complete range only when the lower bound is also
zero. The store never bridges gaps or substitutes blocks by height. An
implementation MAY additionally expose an all-or-nothing read that fails on any gap, for callers
whose precondition is a complete run; the truncating read remains the range-read contract.

## Assumptions and constraints

- Chain validity (height increments, cumulative totals) is verified by settlement and enforcement;
  the store keeps and returns what was committed.
- The inbound and outbound instances share no state; a block stored in one is invisible to the
  other.
- Inbound blocks reach a tip-moving store from two sources: the base-layer event feed (trusted;
  this includes logs re-read from the base layer to recover a missed delivery), and the inbound list of a window this node
  reduced itself during synchronization. That list is
  checked before it is stored; the event feed is stored without a check because the base-layer
  feed is a trust boundary. A wrong block from the feed is a base-layer reorg or a forged event; the
  store does not arbitrate it.
- The height tip is deliberate. A node that missed an inbound block still tracks the latest
  delivered inbound head. Block production carries no inbound blocks until the run is linked;
  dispute construction names that head and recovers the run from the base layer.
- Shared durability/retention rules: [durability.md](./durability.md).

## Security considerations

Range reads feed settlement proofs and sync payloads; returning a gap-bridged or height-substituted
range would turn a storage convenience into a forged linkage claim, which is why
[`REQ-MSGSTORE-2-8RDXPZ`](message-blocks.md#req-msgstore-2-8rdxpz) forbids it. The tip is a height pointer, not a linkage claim: it grants no validity to the chain
itself, and only a range read proves linkage. The store does not judge between two blocks at the
tip height; the later one becomes the tip.

## Verification and test plan

### Requirement test matrix

| Plan item                                                       | Requirements / invariants                                          | Setup and stimulus                                                                                                                                                                                                                          | Expected result                                                                                                                                                                                                                                                   | Required permutations                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| <a id="req-msgstore-1-6me9d7.t1"></a>`REQ-MSGSTORE-1-6ME9D7.T1` | [`REQ-MSGSTORE-1-6ME9D7`](message-blocks.md#req-msgstore-1-6me9d7) | Store tip-extending, gap-skipping, unlinked, equal-height, duplicate, and opt-out blocks in both instances, into empty and populated stores; read the tip against snapshots above, at, and below it, and with no tip held.                  | Content addressing holds; a direct store moves the tip by height (equal height replaces it); opt-out stores never move it; reads from a tip above a gap report the missing block; a tip read never returns a head below the snapshot; instances stay independent. | <a id="req-msgstore-1-6me9d7.t1.p1"></a>`REQ-MSGSTORE-1-6ME9D7.T1.P1` — tip advance on extension; <a id="req-msgstore-1-6me9d7.t1.p2"></a>`REQ-MSGSTORE-1-6ME9D7.T1.P2` — a lower block leaves the tip; <a id="req-msgstore-1-6me9d7.t1.p3"></a>`REQ-MSGSTORE-1-6ME9D7.T1.P3` — inbound/outbound isolation; <a id="req-msgstore-1-6me9d7.t1.p4"></a>`REQ-MSGSTORE-1-6ME9D7.T1.P4` — a duplicate store keeps the first stored content and is still a tip-moving store; <a id="req-msgstore-1-6me9d7.t1.p5"></a>`REQ-MSGSTORE-1-6ME9D7.T1.P5` — opt-out store leaves tip; <a id="req-msgstore-1-6me9d7.t1.p8"></a>`REQ-MSGSTORE-1-6ME9D7.T1.P8` — a higher block above an unheld gap moves the tip, and a read from that tip reports the first missing block; <a id="req-msgstore-1-6me9d7.t1.p9"></a>`REQ-MSGSTORE-1-6ME9D7.T1.P9` — an equal-height block replaces the tip; <a id="req-msgstore-1-6me9d7.t1.p16"></a>`REQ-MSGSTORE-1-6ME9D7.T1.P16` — a direct store into an empty store of a block whose predecessor is not held sets the tip, and a read from that tip reports the missing predecessor; <a id="req-msgstore-1-6me9d7.t1.p18"></a>`REQ-MSGSTORE-1-6ME9D7.T1.P18` — a tip read against a snapshot returns the snapshot's head when the store holds no tip; <a id="req-msgstore-1-6me9d7.t1.p19"></a>`REQ-MSGSTORE-1-6ME9D7.T1.P19` — a tip read against a snapshot returns the snapshot's head when the store's tip is lower; <a id="req-msgstore-1-6me9d7.t1.p20"></a>`REQ-MSGSTORE-1-6ME9D7.T1.P20` — a tip read against a snapshot returns the store's tip when it is at the snapshot's height, also with a different hash; <a id="req-msgstore-1-6me9d7.t1.p21"></a>`REQ-MSGSTORE-1-6ME9D7.T1.P21` — a tip read against a snapshot returns the store's tip when it is higher. |
| <a id="req-msgstore-1-6me9d7.t2"></a>`REQ-MSGSTORE-1-6ME9D7.T2` | [`REQ-MSGSTORE-1-6ME9D7`](message-blocks.md#req-msgstore-1-6me9d7) | Leave a node's inbound tip above a missed base-layer delivery, or its store empty, then drive the stores' sources and range-reading consumers: base-layer log recovery, block production, dispute construction, and membership eligibility. | Recovered logs move the tip by height; a consumer recovers the missing blocks before use, skips the range, or fails the operation, and never uses a truncated range as complete; membership uses only the linked part, additively.                                | <a id="req-msgstore-1-6me9d7.t2.p1"></a>`REQ-MSGSTORE-1-6ME9D7.T2.P1` — log recovery into an empty store sets the tip to the recovered head; <a id="req-msgstore-1-6me9d7.t2.p2"></a>`REQ-MSGSTORE-1-6ME9D7.T2.P2` — a synchronized run load recovers the missing blocks from base-layer logs and returns the complete run; <a id="req-msgstore-1-6me9d7.t2.p3"></a>`REQ-MSGSTORE-1-6ME9D7.T2.P3` — block production over a truncated range carries no inbound blocks, and the other nodes accept the block; <a id="req-msgstore-1-6me9d7.t2.p4"></a>`REQ-MSGSTORE-1-6ME9D7.T2.P4` — dispute construction whose head sits above an unrecoverable gap fails and names the missing run, with no partial result; <a id="req-msgstore-1-6me9d7.t2.p5"></a>`REQ-MSGSTORE-1-6ME9D7.T2.P5` — a JOIN in the linked part above a gap makes its participant eligible; <a id="req-msgstore-1-6me9d7.t2.p6"></a>`REQ-MSGSTORE-1-6ME9D7.T2.P6` — dispute construction whose head sits above a recoverable missed block names that head, recovers the missing block from base-layer logs, and the dispute lands on chain; <a id="req-msgstore-1-6me9d7.t2.p7"></a>`REQ-MSGSTORE-1-6ME9D7.T2.P7` — chain-verified inbound blocks stay stored after the proof that carried them fails; <a id="req-msgstore-1-6me9d7.t2.p8"></a>`REQ-MSGSTORE-1-6ME9D7.T2.P8` — an inbound block whose chain history is pruned is not stored and its sender gets no verdict.                                                                                                                                                                                                                                                                                                                                                       |
| <a id="req-msgstore-2-8rdxpz.t1"></a>`REQ-MSGSTORE-2-8RDXPZ.T1` | [`REQ-MSGSTORE-2-8RDXPZ`](message-blocks.md#req-msgstore-2-8rdxpz) | Read ranges over complete, gapped, and unlinked chains with varied bounds.                                                                                                                                                                  | Exactly the linked `[upper, lower)` blocks return; incomplete walks are explicit; no substitution.                                                                                                                                                                | <a id="req-msgstore-2-8rdxpz.t1.p1"></a>`REQ-MSGSTORE-2-8RDXPZ.T1.P1` — complete range; <a id="req-msgstore-2-8rdxpz.t1.p2"></a>`REQ-MSGSTORE-2-8RDXPZ.T1.P2` — missing middle block ends walk; <a id="req-msgstore-2-8rdxpz.t1.p3"></a>`REQ-MSGSTORE-2-8RDXPZ.T1.P3` — lower bound at genesis; <a id="req-msgstore-2-8rdxpz.t1.p4"></a>`REQ-MSGSTORE-2-8RDXPZ.T1.P4` — unknown upper bound returns nothing and reports the missing upper hash; <a id="req-msgstore-2-8rdxpz.t1.p5"></a>`REQ-MSGSTORE-2-8RDXPZ.T1.P5` — upper bound at tip; <a id="req-msgstore-2-8rdxpz.t1.p6"></a>`REQ-MSGSTORE-2-8RDXPZ.T1.P6` — equal upper and lower bounds; <a id="req-msgstore-2-8rdxpz.t1.p7"></a>`REQ-MSGSTORE-2-8RDXPZ.T1.P7` — the optional all-or-nothing read fails on any incomplete range; <a id="req-msgstore-2-8rdxpz.t1.p8"></a>`REQ-MSGSTORE-2-8RDXPZ.T1.P8` — zero upper with nonzero lower reports incomplete; <a id="req-msgstore-2-8rdxpz.t1.p9"></a>`REQ-MSGSTORE-2-8RDXPZ.T1.P9` — a linked walk reaching zero before a nonzero lower reports incomplete.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

## Future Work

_Non-normative._ Range pagination hints for very long streams once pruning fixes the retained
window.
