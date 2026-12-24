# Snapshot and State-Machine-State Stores

> **Agent status:** Maintained reverse-engineered draft.
> **Engineer verification:** Pending.
> **Status:** Draft.
> **Scope:** The modules holding state snapshots and encoded state-machine states, and the derived
> read paths that join them with the [fork state-proof store](./blocks.md). Shared storage rules:
> [durability.md](./durability.md).

## Contents

- [Purpose and data model](#purpose-and-data-model)
- [Requirements and invariants](#requirements-and-invariants)
- [Assumptions and constraints](#assumptions-and-constraints)
- [Security considerations](#security-considerations)
- [Verification and test plan](#verification-and-test-plan)
- [Future Work](#future-work)

## Purpose and data model

Two content-addressed stores and the joins over them:

- **Snapshot store.** Snapshots keyed by snapshot hash, plus a genesis index: fork id → that fork's
  genesis snapshot (fork id being the hash of the genesis snapshot data,
  [history-and-commitments.md](../protocol-model/history-and-commitments.md)).
- **State-machine-state store.** Encoded application states keyed by their hash
  (`stateMachineStateHash`).
- **Derived reads.** Coordinate lookups resolve through the blocks the
  [fork state-proof store](./blocks.md) retains: the snapshot at (fork, height) is the snapshot whose
  hash the retained block commits to. A fork's genesis application state resolves through the genesis
  snapshot's state hash. The participant union at a coordinate is the union of the previous
  snapshot's and the resulting snapshot's participant sets.

## Requirements and invariants

**<a id="inv-snapstore-1-dphpje"></a>`INV-SNAPSTORE-1-DPHPJE` — Content addressing.** A snapshot or encoded state is stored and retrieved only
under its commitment hash; the store never reinterprets or substitutes content. A snapshot is keyed by its own hash.
The state store computes the hash of the encoded state it is given and fails on a mismatch with the supplied key.

**<a id="req-snapstore-1-ajw0hj"></a>`REQ-SNAPSTORE-1-AJW0HJ` — Genesis index consistency.** The genesis index maps a fork id to exactly the
genesis snapshot whose data hashes to that fork id; registering a fork's genesis is idempotent.
Because the fork id is the hash of the genesis data, two registrations of one fork can differ only in data outside
that hash, for example the timestamp. The index then names the snapshot registered last.

**<a id="req-snapstore-2-q7e6tq"></a>`REQ-SNAPSTORE-2-Q7E6TQ` — Derived reads fail explicitly.** Coordinate-based reads return nothing when any
link of the join is absent (no retained block, no committed snapshot, no stored state). A pruned link
is an absent link. The store never fabricates intermediate results to satisfy a join. The
participant-union read presumes that the block's own snapshot exists. Block processing maintains this for the final
point and the tail. At a final point whose predecessor is pruned, the read returns the participants of the block's own snapshot.

**<a id="req-snapstore-3-vr0vbm"></a>`REQ-SNAPSTORE-3-VR0VBM` — Genesis identity outlives genesis state.** A fork's genesis snapshot MUST stay until the
fork is deleted, because it identifies the fork. Its encoded state stays only while the maintained proof or another owner needs it. All other
snapshots and states follow the retention rule of the state proof ([`REQ-SP-10-JMVHTB`](../disputes/state-proofs.md#req-sp-10-jmvhtb)).

## Assumptions and constraints

- Commitment relationships (block → snapshot hash → state hash) are defined by the protocol model;
  this module stores each level and performs the joins, proving nothing about them.
- Encoded states can be large; which states a fork retains is defined by
  [`REQ-SP-10-JMVHTB`](../disputes/state-proofs.md#req-sp-10-jmvhtb).

## Security considerations

These stores back state proofs, sync serving, and dispute audit. Substituted content under a stale
key would break every downstream commitment check — exact content addressing is the defense. Derived
reads that silently bridged gaps would let an incomplete local view masquerade as a proven one;
explicit-failure joins prevent that.

## Verification and test plan

### Requirement test matrix

| Plan item                                                         | Requirements / invariants                                                  | Setup and stimulus                                                                                                  | Expected result                                                                                                                                                                                | Required permutations                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| <a id="inv-snapstore-1-dphpje.t1"></a>`INV-SNAPSTORE-1-DPHPJE.T1` | [`INV-SNAPSTORE-1-DPHPJE`](snapshots-and-states.md#inv-snapstore-1-dphpje) | Store and read snapshots and states by hash, including repeated stores.                                             | Exact round trips; repeated stores idempotent; absent keys return nothing.                                                                                                                     | <a id="inv-snapstore-1-dphpje.t1.p1"></a>`INV-SNAPSTORE-1-DPHPJE.T1.P1` — snapshot store round trip; <a id="inv-snapstore-1-dphpje.t1.p2"></a>`INV-SNAPSTORE-1-DPHPJE.T1.P2` — repeated store; <a id="inv-snapstore-1-dphpje.t1.p3"></a>`INV-SNAPSTORE-1-DPHPJE.T1.P3` — absent key; <a id="inv-snapstore-1-dphpje.t1.p4"></a>`INV-SNAPSTORE-1-DPHPJE.T1.P4` — state store round trip.                                                                                                                                                                                                                                                                                                |
| <a id="req-snapstore-1-ajw0hj.t1"></a>`REQ-SNAPSTORE-1-AJW0HJ.T1` | [`REQ-SNAPSTORE-1-AJW0HJ`](snapshots-and-states.md#req-snapstore-1-ajw0hj) | Register fork geneses, repeat, and register a genesis of a known fork id that differs only outside the hashed data. | Idempotent registration; the index names the last registration.                                                                                                                                | <a id="req-snapstore-1-ajw0hj.t1.p1"></a>`REQ-SNAPSTORE-1-AJW0HJ.T1.P1` — register/read; <a id="req-snapstore-1-ajw0hj.t1.p2"></a>`REQ-SNAPSTORE-1-AJW0HJ.T1.P2` — idempotent repeat; <a id="req-snapstore-1-ajw0hj.t1.p3"></a>`REQ-SNAPSTORE-1-AJW0HJ.T1.P3` — a second genesis with the same data and another timestamp: the index names it                                                                                                                                                                                                                                                                                                                                         |
| <a id="req-snapstore-2-q7e6tq.t1"></a>`REQ-SNAPSTORE-2-Q7E6TQ.T1` | [`REQ-SNAPSTORE-2-Q7E6TQ`](snapshots-and-states.md#req-snapstore-2-q7e6tq) | Perform coordinate reads with each join link present and absent, including pruned links and participant unions.     | Complete joins resolve; any missing link returns nothing, except in the participant-union read, whose own snapshot block processing maintains; unions are exact while the predecessor is held. | <a id="req-snapstore-2-q7e6tq.t1.p1"></a>`REQ-SNAPSTORE-2-Q7E6TQ.T1.P1` — full join; <a id="req-snapstore-2-q7e6tq.t1.p2"></a>`REQ-SNAPSTORE-2-Q7E6TQ.T1.P2` — absent block; <a id="req-snapstore-2-q7e6tq.t1.p4"></a>`REQ-SNAPSTORE-2-Q7E6TQ.T1.P4` — participant union across a membership change equals previous ∪ resulting (join links present by pipeline invariant); <a id="req-snapstore-2-q7e6tq.t1.p5"></a>`REQ-SNAPSTORE-2-Q7E6TQ.T1.P5` — absent snapshot; <a id="req-snapstore-2-q7e6tq.t1.p6"></a>`REQ-SNAPSTORE-2-Q7E6TQ.T1.P6` — absent encoded state; <a id="req-snapstore-2-q7e6tq.t1.p7"></a>`REQ-SNAPSTORE-2-Q7E6TQ.T1.P7` — a pruned coordinate returns nothing. |
| <a id="req-snapstore-3-vr0vbm.t1"></a>`REQ-SNAPSTORE-3-VR0VBM.T1` | [`REQ-SNAPSTORE-3-VR0VBM`](snapshots-and-states.md#req-snapstore-3-vr0vbm) | Move the start of a fork's proof past genesis, read the genesis snapshot and state, then delete the fork.           | The genesis snapshot resolves until the deletion; the genesis state does not outlive its last owner.                                                                                           | <a id="req-snapstore-3-vr0vbm.t1.p1"></a>`REQ-SNAPSTORE-3-VR0VBM.T1.P1` — the genesis snapshot resolves after the proof starts at a later anchor; <a id="req-snapstore-3-vr0vbm.t1.p2"></a>`REQ-SNAPSTORE-3-VR0VBM.T1.P2` — the genesis state is released when no owner needs it; <a id="req-snapstore-3-vr0vbm.t1.p3"></a>`REQ-SNAPSTORE-3-VR0VBM.T1.P3` — deletion of the fork removes the genesis snapshot.                                                                                                                                                                                                                                                                        |

## Future Work

_Non-normative._ Deduplicated large-state storage once the disk medium lands.
