# Dispute-Evidence Stores

> **Agent status:** Maintained reverse-engineered draft.
> **Engineer verification:** Pending.
> **Status:** Draft.
> **Scope:** The modules holding dispute confirmations, fraud proofs, and dispute fraud proofs —
> the node's local evidence set for the disputes system. Shared storage rules:
> [durability.md](./durability.md).

## Contents

- [Purpose and data model](#purpose-and-data-model)
- [Requirements and invariants](#requirements-and-invariants)
- [Assumptions and constraints](#assumptions-and-constraints)
- [Security considerations](#security-considerations)
- [Verification and test plan](#verification-and-test-plan)
- [Future Work](#future-work)

## Purpose and data model

Three evidence stores and one result store:

- **Dispute store.** Dispute confirmations (a signed dispute plus co-signatures) keyed by the hash
  of the encoded dispute; a per-fork own-dispute guard recording this node's part in the fork's
  dispute: whether its proof is frozen, whether it signed a dispute, which merged outcome it signed,
  and whether the chain accepted its dispute. A stored dispute or the own-dispute guard shows
  that a fork is disputed; otherwise a chain read answers it
  ([`REQ-MIRROR-6-0WSB4V`](../enforcement/local-mirror.md#req-mirror-6-0wsb4v)).
- **Fraud-proof store.** Fraud proofs keyed by the hash of the encoded proof, with a secondary index
  from offending participant to their proofs.
- **Dispute-fraud-proof store.** Dispute fraud proofs keyed by the hash of the _disputed_ dispute's
  encoding — at most one retained per dispute.
- **Audit-result store.** Per fork, the latest states of audited disputes that a reduction may
  select. Reduction reads them and does not audit again.

## Requirements and invariants

**<a id="req-dstore-1-5aqyjx"></a>`REQ-DSTORE-1-5AQYJX` — Dispute confirmation merge.** Storing a dispute already known merges co-signatures
as a set (monotone, idempotent, order-independent) and never alters the signed dispute itself.
Storing a signed dispute without confirmations creates an entry with an empty co-signature set.

**<a id="req-dstore-2-h1dagx"></a>`REQ-DSTORE-2-H1DAGX` — Own-dispute guard.** The store keeps one per-fork guard: whether this node
froze its proof of the fork to dispute it. It is independent of the dispute entries, and an unset guard
reads as not-disputed rather than unknown. The guard MUST be set before the node builds its dispute.
It MAY be released only while the node signed no dispute of the fork, its own or a merged one; after a
signature it stays until the fork is deleted. The guard also keeps the outcome of the merged dispute the
node signed, and MUST refuse another outcome for that fork. A stored
dispute of a fork, or a set guard, is enough to treat the fork as disputed; without both, the chain is read.

**<a id="req-dstore-3-znxstm"></a>`REQ-DSTORE-3-ZNXSTM` — Content-addressed proofs with stable indexes.** Fraud proofs and dispute fraud
proofs are stored under their defined content hashes; re-storing an existing proof is a no-op
(first write wins), and the participant index always reflects exactly the stored proof set.

**<a id="req-dstore-4-s6f2m4"></a>`REQ-DSTORE-4-S6F2M4` — Audit results survive a proof replacement.** A stored audit result and the reduction state it references MUST
survive a replacement of the same fork's maintained proof, because replacing a proof is not fork cleanup. They are deleted
only when the fork is deleted ([`REQ-SP-10-JMVHTB`](../disputes/state-proofs.md#req-sp-10-jmvhtb)).

## Assumptions and constraints

- Evidence validity is established by the disputes system; the stores keep evidence available for
  the windows that need it (retention per [durability.md](./durability.md) [`REQ-STOR-4-MF6FT6` (Obligation-bounded retention)](durability.md#req-stor-4-mf6ft6) — evidence
  needed to contest an open window is unprunable).
- A fork's stored fraud proofs survive its cleanup until they are sent. No history is stored because a conflicting
  proof might appear later ([blocks.md](./blocks.md)).
- Loss of stored evidence converts an enforceable claim into an unenforceable one; that consequence,
  not confidentiality, drives the durability requirement.

## Security considerations

The evidence set is what lets the node act as its own (or a delegator's) watchtower. Merge rules
prevent a replayed confirmation from erasing co-signatures; first-write-wins prevents a later,
attacker-supplied variant from displacing stored proof content; explicit flags prevent an absent
record from being read as an affirmative "not disputed" _decision_ — consumers treat it as local
knowledge, not chain truth.

## Verification and test plan

### Requirement test matrix

| Plan item                                                   | Requirements / invariants                                        | Setup and stimulus                                                                                       | Expected result                                                                                                                                                               | Required permutations                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| <a id="req-dstore-1-5aqyjx.t1"></a>`REQ-DSTORE-1-5AQYJX.T1` | [`REQ-DSTORE-1-5AQYJX`](dispute-evidence.md#req-dstore-1-5aqyjx) | Store signed disputes and confirmations with overlapping co-signature sets in varied orders.             | Sets merge monotonically; the signed dispute never changes; empty-set creation works.                                                                                         | <a id="req-dstore-1-5aqyjx.t1.p1"></a>`REQ-DSTORE-1-5AQYJX.T1.P1` — create from signed dispute; <a id="req-dstore-1-5aqyjx.t1.p2"></a>`REQ-DSTORE-1-5AQYJX.T1.P2` — merge order permutations; <a id="req-dstore-1-5aqyjx.t1.p3"></a>`REQ-DSTORE-1-5AQYJX.T1.P3` — duplicate confirmation no-op.                                                                                                                                                                                                                                                                                                                                                                                                                        |
| <a id="req-dstore-2-h1dagx.t1"></a>`REQ-DSTORE-2-H1DAGX.T1` | [`REQ-DSTORE-2-H1DAGX`](dispute-evidence.md#req-dstore-2-h1dagx) | Set, release, and read the own-dispute guard across forks; query fork-disputed through the chain read.   | The guard is per fork; unset reads not-disputed; a signature makes it permanent; a stored dispute or a set guard shows a disputed fork, and otherwise the chain read decides. | <a id="req-dstore-2-h1dagx.t1.p1"></a>`REQ-DSTORE-2-H1DAGX.T1.P1` — set/read own-dispute guard; <a id="req-dstore-2-h1dagx.t1.p2"></a>`REQ-DSTORE-2-H1DAGX.T1.P2` — per-fork isolation; <a id="req-dstore-2-h1dagx.t1.p3"></a>`REQ-DSTORE-2-H1DAGX.T1.P3` — unset default; <a id="req-dstore-2-h1dagx.t1.p4"></a>`REQ-DSTORE-2-H1DAGX.T1.P4` — released while no dispute is signed, and permanent after a signature; <a id="req-dstore-2-h1dagx.t1.p5"></a>`REQ-DSTORE-2-H1DAGX.T1.P5` — with no stored dispute and no guard, fork-disputed is answered by the chain read; <a id="req-dstore-2-h1dagx.t1.p6"></a>`REQ-DSTORE-2-H1DAGX.T1.P6` — a signed outcome: the same one again is stored, another one is refused. |
| <a id="req-dstore-3-znxstm.t1"></a>`REQ-DSTORE-3-ZNXSTM.T1` | [`REQ-DSTORE-3-ZNXSTM`](dispute-evidence.md#req-dstore-3-znxstm) | Store proofs, re-store variants under the same key, and query the participant index.                     | First write wins; index matches stored set exactly; per-dispute proof unique.                                                                                                 | <a id="req-dstore-3-znxstm.t1.p1"></a>`REQ-DSTORE-3-ZNXSTM.T1.P1` — fraud proof store/read by content hash; <a id="req-dstore-3-znxstm.t1.p2"></a>`REQ-DSTORE-3-ZNXSTM.T1.P2` — fraud proof re-store no-op; <a id="req-dstore-3-znxstm.t1.p3"></a>`REQ-DSTORE-3-ZNXSTM.T1.P3` — participant index consistency; <a id="req-dstore-3-znxstm.t1.p4"></a>`REQ-DSTORE-3-ZNXSTM.T1.P4` — one dispute fraud proof per dispute; <a id="req-dstore-3-znxstm.t1.p5"></a>`REQ-DSTORE-3-ZNXSTM.T1.P5` — dispute fraud proof store/read by content hash; <a id="req-dstore-3-znxstm.t1.p6"></a>`REQ-DSTORE-3-ZNXSTM.T1.P6` — dispute fraud proof re-store no-op.                                                                    |
| <a id="req-dstore-4-s6f2m4.t1"></a>`REQ-DSTORE-4-S6F2M4.T1` | [`REQ-DSTORE-4-S6F2M4`](dispute-evidence.md#req-dstore-4-s6f2m4) | Store audit results, replace the same fork's proof, then clean the fork up after its reduction is final. | Results survive the replacement and are deleted by the cleanup.                                                                                                               | <a id="req-dstore-4-s6f2m4.t1.p1"></a>`REQ-DSTORE-4-S6F2M4.T1.P1` — a proof replacement on the same fork keeps the results; <a id="req-dstore-4-s6f2m4.t1.p2"></a>`REQ-DSTORE-4-S6F2M4.T1.P2` — fork cleanup deletes the results.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

## Future Work

_Non-normative._ Evidence export/import for delegated watchtowers once that delegation contract is
specified.
