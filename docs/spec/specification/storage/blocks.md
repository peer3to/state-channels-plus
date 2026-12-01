# Block Store

> **Agent status:** Maintained reverse-engineered draft.
> **Engineer verification:** Pending.
> **Status:** Draft.
> **Scope:** The module holding the blocks that dispute replays executed. Shared storage rules:
> [durability.md](./durability.md).

## Contents

- [Purpose and data model](#purpose-and-data-model)
- [Requirements and invariants](#requirements-and-invariants)
- [Assumptions and constraints](#assumptions-and-constraints)
- [Security considerations](#security-considerations)
- [Verification and test plan](#verification-and-test-plan)
- [Future Work](#future-work)

## Purpose and data model

The block store holds every block that a dispute replay of this node executed, addressable two ways that MUST
stay consistent: by block hash, and by coordinates (fork id, height), with each block's growing
confirmation-signature set and optional
on-chain publication timestamp. The blocks the node executed itself are not here: the stored proof
holds them ([`REQ-PROOFSTORE-9-H50Z18` (The tail and the head)](proof-store.md#req-proofstore-9-h50z18)). Nothing in this store is
the node's own history or says what its next block is.

## Requirements and invariants

**<a id="inv-blkstore-1-mk4w8d"></a>`INV-BLKSTORE-1-MK4W8D` — Index consistency.** The hash index and the coordinate index refer to the
same block object where both hold the block: a store, signature merge, timestamp update, or delete through either key is
observable through both, and a delete removes the entry from both.

**<a id="req-blkstore-1-kyhtwt"></a>`REQ-BLKSTORE-1-KYHTWT` — Same-coordinate conflict is not resolved here.** Storing a block whose
coordinates are occupied by a _different_ block MUST keep the first block at the coordinates and make
the new one readable by its hash only; resolving
which block is canonical belongs to the validation and evidence rules of
[block-processing.md](../block-progression/block-processing.md) ([`REQ-BLOCK-PIPE-6-XQ0RTT` (Total-order application)](../block-progression/block-processing.md#req-block-pipe-6-xq0rtt)). Storing the
_same_ block again merges its signature set and, when present, its on-chain posting timestamp.

**<a id="req-blkstore-2-vwxp2c"></a>`REQ-BLKSTORE-2-VWXP2C` — Monotone signature merge.** A merge of the same block only grows the signature set, is
idempotent, and never alters block identity. A known on-chain posting timestamp is never
discarded; no preference rule between conflicting values is needed, because such values cannot
legitimately coexist — the on-chain calldata commitment is author-bound, first-post-wins, and
non-overwritable ([data-availability.md](../security/data-availability.md)), and the annotation is
populated only from chain observation, never from gossiped payloads.

## Assumptions and constraints

- Callers store only blocks that passed their pipeline stage; the store checks keys and identity,
  not protocol validity.
- Deletion follows the release of a left fork ([`REQ-PROOFSTORE-8-R38KY5` (History pruning)](proof-store.md#req-proofstore-8-r38ky5)); the store only guarantees consistency.
- Shared durability, retention, and integrity rules: [durability.md](./durability.md).

## Security considerations

The store defends identity, not validity: refusal of same-coordinate substitution prevents a
late duplicate from silently replacing a stored block; monotone merge prevents signature loss.
Equivocation evidence handling lives with block processing, not here.

## Verification and test plan

### Requirement test matrix

| Plan item                                                       | Requirements / invariants                                  | Setup and stimulus                                                                        | Expected result                                                                               | Required permutations                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| <a id="inv-blkstore-1-mk4w8d.t1"></a>`INV-BLKSTORE-1-MK4W8D.T1` | [`INV-BLKSTORE-1-MK4W8D`](blocks.md#inv-blkstore-1-mk4w8d) | Store, merge, update, and delete blocks through both key forms.                           | Both indexes agree after every operation.                                                     | <a id="inv-blkstore-1-mk4w8d.t1.p1"></a>`INV-BLKSTORE-1-MK4W8D.T1.P1` — store/read via both keys; <a id="inv-blkstore-1-mk4w8d.t1.p2"></a>`INV-BLKSTORE-1-MK4W8D.T1.P2` — delete via hash key removes both; <a id="inv-blkstore-1-mk4w8d.t1.p3"></a>`INV-BLKSTORE-1-MK4W8D.T1.P3` — update via one key visible via the other; <a id="inv-blkstore-1-mk4w8d.t1.p4"></a>`INV-BLKSTORE-1-MK4W8D.T1.P4` — delete via coordinate key removes both. |
| <a id="req-blkstore-1-kyhtwt.t1"></a>`REQ-BLKSTORE-1-KYHTWT.T1` | [`REQ-BLKSTORE-1-KYHTWT`](blocks.md#req-blkstore-1-kyhtwt) | Store a block, then a different block at the same coordinates, then the same block again. | The first block keeps the coordinates; the duplicate merges.                                  | <a id="req-blkstore-1-kyhtwt.t1.p1"></a>`REQ-BLKSTORE-1-KYHTWT.T1.P1` — the second block is found by its hash, the first one keeps the coordinates; <a id="req-blkstore-1-kyhtwt.t1.p2"></a>`REQ-BLKSTORE-1-KYHTWT.T1.P2` — duplicate merges signatures; <a id="req-blkstore-1-kyhtwt.t1.p3"></a>`REQ-BLKSTORE-1-KYHTWT.T1.P3` — the second block is deleted: the first one is still found by its hash and at the coordinates.                |
| <a id="req-blkstore-2-vwxp2c.t1"></a>`REQ-BLKSTORE-2-VWXP2C.T1` | [`REQ-BLKSTORE-2-VWXP2C`](blocks.md#req-blkstore-2-vwxp2c) | Merge overlapping, duplicate, and new signature sets and competing on-chain timestamps.   | Sets only grow; duplicates are no-ops; a known on-chain posting timestamp is never discarded. | <a id="req-blkstore-2-vwxp2c.t1.p1"></a>`REQ-BLKSTORE-2-VWXP2C.T1.P1` — growth/idempotence; <a id="req-blkstore-2-vwxp2c.t1.p2"></a>`REQ-BLKSTORE-2-VWXP2C.T1.P2` — merge of a copy without an annotation preserves the known posting timestamp; <a id="req-blkstore-2-vwxp2c.t1.p3"></a>`REQ-BLKSTORE-2-VWXP2C.T1.P3` — merge order permutations converge.                                                                                   |

## Future Work

_Non-normative._ None currently.
