# DisputeBuilder.ts

> **Source:** [src/disputeManager/DisputeBuilder.ts](../../../../../../src/disputeManager/DisputeBuilder.ts)
>
> **Design views:** [views/architecture/sdk/dispute-pipeline.md](../../../views/architecture/sdk/dispute-pipeline.md)

## Requirements

- [`REQ-DIS-1-XAJ1VA` (A dispute MUST state at least one of the five valid inputs)](../../../../specification/disputes/disputes.md#req-dis-1-xaj1va)
- [`REQ-DIS-10-SAHJBN` (Timeout claims MUST satisfy the deadline, linkage, schedule, and existence…)](../../../../specification/disputes/disputes.md#req-dis-10-sahjbn)
- [`REQ-SP-1-9YABY1` (Every milestone starts with a final block)](../../../../specification/disputes/state-proofs.md#req-sp-1-9yaby1)
- [`REQ-SP-2-ST4JJ4` (Proofs connect the trusted start through required final membership hops to the…)](../../../../specification/disputes/state-proofs.md#req-sp-2-st4jj4)
- [`REQ-LIF-10-QR8NQ9` (Terminal runtime departure)](../../../../specification/settlement/lifecycle.md#req-lif-10-qr8nq9)
- [`REQ-DISPUTE-PIPE-6-6FZB9M` (Minimal intervention and convergence)](../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-6-6fzb9m)
- [`REQ-DIS-11-WQK8P2` (A dispute MUST list on-chain slashes only of participants of its latest state…)](../../../../specification/disputes/disputes.md#req-dis-11-wqk8p2)
- [`REQ-DISPUTE-PIPE-13-R2QJZN` (Time out only the next height)](../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-13-r2qjzn)
- [`REQ-DA-1-NVV85Z` (Block data whose calldata commitment is posted MUST be recoverable from the…)](../../../../specification/security/data-availability.md#req-da-1-nvv85z)
- [`REQ-MSGSTORE-1-6ME9D7` (Content-addressed store with tip tracking)](../../../../specification/storage/message-blocks.md#req-msgstore-1-6me9d7)
- [`REQ-MIRROR-6-0WSB4V` (Replicated channel state is read from the chain, proven when the light client…)](../../../../specification/enforcement/local-mirror.md#req-mirror-6-0wsb4v)
- [`REQ-SP-12-ZS12X3` (A valid new signature of a required signer merges into its retained block, also…)](../../../../specification/disputes/state-proofs.md#req-sp-12-zs12x3)
- [`REQ-DIS-17-YXP422` (An upload is refused when its encoded dispute is larger than 50,016 bytes,…)](../../../../specification/disputes/disputes.md#req-dis-17-yxp422) (- Timeout race-condition checks run before acceptance (§6.3))](../../../../specification/disputes/disputes.md#req-dis-17-yxp422)
- [`REQ-DISPUTE-PIPE-17-F8JXF8` (Independent submission results and retries)](../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-17-f8jxf8)
- [`REQ-DISPUTE-AGREE-2-3QNJ30` (One merge rule)](../../../../specification/disputes/dispute-processing.md#req-dispute-agree-2-3qnj30)

## UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN

The dispute built for a comparison is reused only while its inputs are unchanged, and each dispute proves the state it read

- Setup: Compare and construct disputes on a running peer (`canAddEvidence`, `constructDispute`) with unchanged inputs, or with one input changed through its owner: a newer committed block, a merged signature, a started exit, an eligible participant timeout, stored fraud evidence, a chain that no longer allows the omission of auditing data, or a committed reduced result; hold a construction after its read of the maintained proof while a newer block commits
- Oracle: Unchanged inputs reuse the built dispute; a changed input gives a dispute that differs in that input and that the chain accepts; the proof, the inputs and the auditing data of one dispute come from one read of the maintained proof; a dispute that omits its auditing data is reused only while the chain allows the omission. The optional optimization is tracked by [`OQ-IMPL-DISPUTE-CALLDATA-1-S2XEBS` (Optional auditing calldata on a reused dispute)](../../../open-questions.md#oq-impl-dispute-calldata-1-s2xebs)

- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P1` — a valid signature merged into the unchanged latest block: the next comparison builds again at the same height, the signature adds no evidence, and the chain accepts the rebuilt dispute
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P2` — a newer block committed while a construction is held after its read: that dispute proves the block it read throughout, and the next one proves the newer block
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P3` — unchanged inputs: a second comparison reuses the dispute built for the first
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P4` — a newer latest block after a construction: the next dispute proves that block, and the chain accepts it
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P5` — an exit started after a construction: the next dispute carries the self-removal
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P6` — a participant timeout that becomes eligible after a construction: the next dispute claims it, and an honest auditor accepts the dispute
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P7` — fraud evidence stored after a construction: the next dispute applies that proof and lists the offender's slash
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P8` — fraud evidence stored while a construction is held: the returned dispute applies that proof and lists the offender's slash
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P10` — a dispute built for a comparison omits its auditing data and the chain no longer allows the omission: the next comparison builds again and posts the data
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P11` — the fork's reduced result committed after a comparison: the built dispute is dropped
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P27` — a construction reads the maintained proof once, and the chain accepts the dispute
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P28` — an unfinalized tail authored by every other required signer: the last milestone carries no confirmation signature, the stored blocks keep theirs, and the chain accepts the proof and the latest state
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P29` — a one-block tail: a confirmation whose signer authors the tail block is left out and the other required one is kept, the stored blocks keep theirs, and the chain accepts the proof and the latest state
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P30` — no final point above genesis: the single run carries no confirmation signature, the stored blocks keep theirs, and the chain accepts the proof and the latest state
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P31` — a final latest block: the last milestone is that block with its required signatures alone, and the dispute lands without auditing data

## UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R

Construction correctness

- Setup: `constructDispute(forkId)` with storage fixtures varying slashes, proofs, timeout, force-exit, inbound tip
- Oracle: Dispute fields equal fixture-derived expectations; claimed slashes ⊆ participants; held proofs for unslashed members enter `fraudProofsToApply` and the claimed set; output hash equals the mirrored staticCall result

- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P1` — slash subset and proof folding
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P2` — empty timeout struct
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P3` — self-removal flag
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P4` — no block produced: the proof is genesis block zero alone and the dispute pins the genesis snapshot and its inbound head
- [ ] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P5` — snapshot/state hash mismatch throws
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P6` — finality probe not-final posts auditing data
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P7` — held timeout struct
- [ ] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P8` — empty-stream tip defaults
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P9` — finality probe final skips auditing data
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P10` — chain probe "not final" (a late joiner's signature is missing): one chain read, no local read, and the auditing data is posted
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P13` — chain probe "final": exactly one chain read, no local read, and the auditing data is left out
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P15` — chain probe fails with a transport error: construction throws it, no local read, no dispute is built
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P17` — a stored forged-inbound proof whose inbound block is the snapshot's inbound head at S is left out of `fraudProofsToApply` and its target is not added to `onChainSlashes`
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P18` — a stored forged-inbound proof over a fabricated inbound block above the snapshot's inbound head is bundled into `fraudProofsToApply` and its target added to `onChainSlashes`
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P19` — a stale forged-inbound proof stored before a valid proof against the same participant: the valid proof is applied and the participant is added to `onChainSlashes`
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P20` — a stored forged-inbound proof citing a genuine inbound block still stored above the snapshot's inbound head is left out and its target is not added
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P21` — a stored WrongGenesis proof while the chain holds its fork past genesis is left out and dropped, and its target is not added
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P22` — a stored WrongGenesis proof while the chain still holds the fork's genesis is bundled and its target is added
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P23` — a stored WrongGenesis proof that was the dispute's only reason, with the chain past genesis before `dispute()`: the proof is left out, no reason is left, nothing is sent and nobody is slashed
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P25` — the on-chain slashed participants are read from the chain
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P27` — no reason of its own and no known dispute window: nothing is sent and the fork stays undisputed
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P28` — no reason of its own in a window this node knows of: the dispute is sent as a contribution that requires the existing window
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P29` — a stored WrongGenesis proof whose block one the named author did not sign: the chain's simulation slashes the sender, so the proof is left out and dropped and nobody is slashed

## UNIT-TEST-DISPUTE-MANAGER-5-M4E8PZ

Auditing-data assembly; missing local data throws

- Setup: `constructDispute(forkId)` (its `buildAuditingData`) with each element present and absent
- Oracle: Complete fixtures yield exact ranges and snapshots; each locally missing element makes construction throw; no partial dispute is submitted

- [ ] `UNIT-TEST-DISPUTE-MANAGER-5-M4E8PZ.P1` — complete assembly
- [ ] `UNIT-TEST-DISPUTE-MANAGER-5-M4E8PZ.P2` — missing milestone snapshot: construction throws and no dispute is built
- [ ] `UNIT-TEST-DISPUTE-MANAGER-5-M4E8PZ.P3` — inbound range bounds incl. pinned upper hash
- [ ] `UNIT-TEST-DISPUTE-MANAGER-5-M4E8PZ.P4` — genesis-anchored fork (no milestones)
- [ ] `UNIT-TEST-DISPUTE-MANAGER-5-M4E8PZ.P5` — missing latest-state snapshot: construction throws and no dispute is built
- [ ] `UNIT-TEST-DISPUTE-MANAGER-5-M4E8PZ.P6` — missing finalized state-machine state: construction throws and no dispute is built
- [x] `UNIT-TEST-DISPUTE-MANAGER-5-M4E8PZ.P8` — the outbound range holds only the blocks above the on-chain snapshot's outbound head, up to the latest state's, and the chain accepts the dispute.
- [x] `UNIT-TEST-DISPUTE-MANAGER-5-M4E8PZ.P18` — a successor fork while the chain anchor is still on the parent fork (no successor snapshot posted): the dispute built on the successor carries auditing data cut at that parent-fork anchor, the chain accepts its proof and an honest auditor accepts it without a counter.
- [x] `UNIT-TEST-DISPUTE-MANAGER-5-M4E8PZ.P19` — the node's inbound head lags behind its latest snapshot on a reduced fork: the auditing data still matches what an auditor recomputes

## UNIT-TEST-DISPUTE-BUILDER-MERGE-1-FDAWA3

Every member builds the same merged dispute from the same views

- Setup: Collect the real views of three or four members; change their order, slashes, leaves and timeouts; merge them on different members
- Oracle: The merged bytes follow the merge rule and do not depend on the order or on the member that merges

- [x] `UNIT-TEST-DISPUTE-BUILDER-MERGE-1-FDAWA3.P1` — the same views in another order give identical bytes on two members
