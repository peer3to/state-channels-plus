# Fork State-Proof Store

> **Agent status:** Maintained reverse-engineered draft.
> **Engineer verification:** Pending.
> **Status:** Draft.
> **Scope:** The module holding each fork's one maintained state proof and its blocks. Proof
> structure and verification: [state-proofs.md](../disputes/state-proofs.md). Shared storage rules:
> [durability.md](./durability.md).

## Contents

- [Purpose and data model](#purpose-and-data-model)
- [Requirements and invariants](#requirements-and-invariants)
- [Assumptions and constraints](#assumptions-and-constraints)
- [Security considerations](#security-considerations)
- [Verification and test plan](#verification-and-test-plan)
- [Future Work](#future-work)

## Purpose and data model

The store holds one minimal state proof per fork. A fork's proof consists of its starting snapshot, its
milestones, and the unfinalized tail after the final point. The proof's blocks are the only committed
blocks the node keeps. They are addressable two ways that MUST stay consistent: by block hash, and by
coordinates (fork id, height). Each block carries its confirmation-signature set and an optional
on-chain publication timestamp.

Two positions follow from the proof itself. The **final point** is the first block of the last
milestone. The **local tip** is the last block of the last milestone.

One owner maintains the proof as the fork progresses. Block processing, synchronization, disputes, and
settlement read this same proof; none of them rebuilds it from a block history. The state-proof rules decide
its content: what a minimal proof holds ([`REQ-SP-8-FBJVPV`](../disputes/state-proofs.md#req-sp-8-fbjvpv)), which signatures it keeps ([`REQ-SP-12-ZS12X3`](../disputes/state-proofs.md#req-sp-12-zs12x3)),
what is pruned and when a fork is deleted ([`REQ-SP-10-JMVHTB`](../disputes/state-proofs.md#req-sp-10-jmvhtb)), when it freezes ([`REQ-SP-14-AECZR6`](../disputes/state-proofs.md#req-sp-14-aeczr6)), and how a chain
anchor changes it ([`REQ-SP-15-MZCRY7`](../disputes/state-proofs.md#req-sp-15-mzcry7)).

## Requirements and invariants

**<a id="inv-blkstore-1-mk4w8d"></a>`INV-BLKSTORE-1-MK4W8D` — Index consistency.** The hash index and the coordinate index always refer to the
same block objects: a store, signature merge, or timestamp update through either key is observable
through both. A delete removes the entry from both.

**<a id="req-blkstore-1-kyhtwt"></a>`REQ-BLKSTORE-1-KYHTWT` — Same-coordinate conflict is not resolved here.** Storing a block whose
coordinates are occupied by a _different_ block MUST be refused, not silently replaced; resolving
which block is canonical belongs to the validation and evidence rules of
[block-processing.md](../block-progression/block-processing.md) ([`REQ-BLOCK-PIPE-6-XQ0RTT` (Total-order application)](../block-progression/block-processing.md#req-block-pipe-6-xq0rtt)). Storing the
_same_ block again merges its signature set and, when present, its on-chain posting timestamp.

**<a id="req-blkstore-2-vwxp2c"></a>`REQ-BLKSTORE-2-VWXP2C` — Monotone signature merge.** Signature insertion only grows the set, is
idempotent, and never alters block identity. A copy that adds no signature changes no signature; a posted copy still
records its posting time. A copy without a posting time never removes a known one. When two different values
are written, the later write wins; such values cannot legitimately coexist — the on-chain calldata commitment is author-bound, first-post-wins, and
non-overwritable ([data-availability.md](../security/data-availability.md)), and the annotation is
populated only from chain observation, never from gossiped payloads.

**<a id="req-blkstore-3-s9v2kc"></a>`REQ-BLKSTORE-3-S9V2KC` — The tip is the proof's last block.** Only a block that extends the tip is
appended, and the appended block becomes the tip. A fork the store does not hold has no tip and no
blocks. A read of a pruned block returns nothing. Reads never iterate over a caller-supplied height range, so an absurd remote-supplied height
costs one lookup.

## Assumptions and constraints

- Callers store only blocks that passed their pipeline stage; the store checks keys and identity,
  not protocol validity.
- Which milestones a minimal proof needs, and when a late signature removes one, belong to
  [state-proofs.md](../disputes/state-proofs.md).
- Evidence of old misconduct can be lost with a pruned block. The node keeps no second block history for it.
- Blocks waiting for their turn are not committed blocks; they stay in the [queue](./queue.md).
- Shared durability, retention, and integrity rules: [durability.md](./durability.md).

## Security considerations

The store defends read-path availability, not validity. A remote-supplied height cannot stall the node,
because no read iterates to it. Refusal of same-coordinate substitution prevents a late duplicate from
silently replacing accepted history. Monotone merge prevents signature loss. Equivocation evidence handling lives with block processing, not here.

## Verification and test plan

### Requirement test matrix

| Plan item                                                       | Requirements / invariants                                  | Setup and stimulus                                                                                                   | Expected result                                                                                                       | Required permutations                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------------------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| <a id="inv-blkstore-1-mk4w8d.t1"></a>`INV-BLKSTORE-1-MK4W8D.T1` | [`INV-BLKSTORE-1-MK4W8D`](blocks.md#inv-blkstore-1-mk4w8d) | Store, merge, update, and delete blocks through both key forms.                                                      | Both indexes agree after every operation.                                                                             | <a id="inv-blkstore-1-mk4w8d.t1.p1"></a>`INV-BLKSTORE-1-MK4W8D.T1.P1` — store/read via both keys; <a id="inv-blkstore-1-mk4w8d.t1.p2"></a>`INV-BLKSTORE-1-MK4W8D.T1.P2` — delete via hash key removes both; <a id="inv-blkstore-1-mk4w8d.t1.p3"></a>`INV-BLKSTORE-1-MK4W8D.T1.P3` — update via one key visible via the other.                                                                                                                                                                                                                                                                                  |
| <a id="req-blkstore-1-kyhtwt.t1"></a>`REQ-BLKSTORE-1-KYHTWT.T1` | [`REQ-BLKSTORE-1-KYHTWT`](blocks.md#req-blkstore-1-kyhtwt) | Store a block, then a different block at the same coordinates, then the same block again.                            | The conflicting block is refused; the duplicate merges.                                                               | <a id="req-blkstore-1-kyhtwt.t1.p1"></a>`REQ-BLKSTORE-1-KYHTWT.T1.P1` — conflicting store refused; <a id="req-blkstore-1-kyhtwt.t1.p2"></a>`REQ-BLKSTORE-1-KYHTWT.T1.P2` — duplicate merges signatures; <a id="req-blkstore-1-kyhtwt.t1.p3"></a>`REQ-BLKSTORE-1-KYHTWT.T1.P3` — refusal leaves original intact.                                                                                                                                                                                                                                                                                                |
| <a id="req-blkstore-2-vwxp2c.t1"></a>`REQ-BLKSTORE-2-VWXP2C.T1` | [`REQ-BLKSTORE-2-VWXP2C`](blocks.md#req-blkstore-2-vwxp2c) | Merge overlapping, duplicate, and new signature sets, from copies with and without an on-chain timestamp.            | Sets only grow; duplicate signatures are no-ops; a copy without a timestamp never removes a known one.                | <a id="req-blkstore-2-vwxp2c.t1.p1"></a>`REQ-BLKSTORE-2-VWXP2C.T1.P1` — growth/idempotence; <a id="req-blkstore-2-vwxp2c.t1.p2"></a>`REQ-BLKSTORE-2-VWXP2C.T1.P2` — merge of a copy without an annotation preserves the known posting timestamp; <a id="req-blkstore-2-vwxp2c.t1.p3"></a>`REQ-BLKSTORE-2-VWXP2C.T1.P3` — merge order permutations converge; <a id="req-blkstore-2-vwxp2c.t1.p4"></a>`REQ-BLKSTORE-2-VWXP2C.T1.P4` — a copy that adds no signature changes no signature                                                                                                                         |
| <a id="req-blkstore-3-s9v2kc.t1"></a>`REQ-BLKSTORE-3-S9V2KC.T1` | [`REQ-BLKSTORE-3-S9V2KC`](blocks.md#req-blkstore-3-s9v2kc) | Append extending and non-extending blocks; read the tip, pruned blocks, and absurd heights on held and unheld forks. | Only an extending block moves the tip; an unheld fork has no tip; a pruned block or an absurd height returns nothing. | <a id="req-blkstore-3-s9v2kc.t1.p1"></a>`REQ-BLKSTORE-3-S9V2KC.T1.P1` — tip advancement; <a id="req-blkstore-3-s9v2kc.t1.p4"></a>`REQ-BLKSTORE-3-S9V2KC.T1.P4` — a block that does not extend the tip is refused and the tip stays; <a id="req-blkstore-3-s9v2kc.t1.p5"></a>`REQ-BLKSTORE-3-S9V2KC.T1.P5` — a fork the store does not hold has no tip; <a id="req-blkstore-3-s9v2kc.t1.p6"></a>`REQ-BLKSTORE-3-S9V2KC.T1.P6` — a read at an absurd height returns nothing without iteration; <a id="req-blkstore-3-s9v2kc.t1.p7"></a>`REQ-BLKSTORE-3-S9V2KC.T1.P7` — a read of a pruned block returns nothing. |

## Future Work

_Non-normative._ None currently.
