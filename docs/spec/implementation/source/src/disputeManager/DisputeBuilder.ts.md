# DisputeBuilder.ts

> **Source:** [src/disputeManager/DisputeBuilder.ts](../../../../../../src/disputeManager/DisputeBuilder.ts)
>
> **Design views:** [views/architecture/sdk/dispute-pipeline.md](../../../views/architecture/sdk/dispute-pipeline.md)

## Requirements

- [`REQ-DIS-1-XAJ1VA` (A dispute MUST state at least one of the five valid inputs)](../../../../specification/disputes/disputes.md#req-dis-1-xaj1va)
- [`REQ-DIS-10-SAHJBN` (Timeout claims MUST satisfy the deadline, linkage, schedule, and existence…)](../../../../specification/disputes/disputes.md#req-dis-10-sahjbn)
- [`INV-DIS-8-1GY6Q5` (A fork applies at most one timeout, targeting the participant at the lowest…)](../../../../specification/disputes/disputes.md#inv-dis-8-1gy6q5)
- [`REQ-SP-1-9YABY1` (A milestone normally proves its first block final, directly or through…)](../../../../specification/disputes/state-proofs.md#req-sp-1-9yaby1)
- [`REQ-SP-2-ST4JJ4` (Proofs connect the trusted start through required final membership hops to the…)](../../../../specification/disputes/state-proofs.md#req-sp-2-st4jj4)
- [`REQ-LIF-10-QR8NQ9` (Terminal runtime departure)](../../../../specification/settlement/lifecycle.md#req-lif-10-qr8nq9)
- [`REQ-DISPUTE-PIPE-6-6FZB9M` (Minimal intervention and convergence)](../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-6-6fzb9m)
- [`REQ-DIS-11-WQK8P2` (A dispute MUST list on-chain slashes only of participants of its latest state…)](../../../../specification/disputes/disputes.md#req-dis-11-wqk8p2)
- [`REQ-DISPUTE-PIPE-13-R2QJZN` (Time out only the next height)](../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-13-r2qjzn)
- [`REQ-DA-1-NVV85Z` (Block data whose calldata commitment is posted MUST be recoverable from the…)](../../../../specification/security/data-availability.md#req-da-1-nvv85z)
- [`REQ-MSGSTORE-1-6ME9D7` (Content-addressed store with tip tracking)](../../../../specification/storage/message-blocks.md#req-msgstore-1-6me9d7)
- [`REQ-DIS-2-PKVZ7E` (Upload is limited to eligible disputers)](../../../../specification/disputes/disputes.md#req-dis-2-pkvz7e)
- [`REQ-FP-10-2FZ8GT` (Two conflicting final histories)](../../../../specification/disputes/fraud-proofs.md#req-fp-10-2fz8gt)

## UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN

Dispute construction reuses a built dispute only while its inputs are unchanged and proves the latest state it read.

- Setup: Use the public construction boundary (`DisputeManager.constructDispute`) and `reconstructAuditingData` on a running peer with a real valid state proof. Construct twice with no change; construct, then change one input through its owner (a newer committed block, a started exit, a real participant timeout past its deadline, fraud evidence stored by the validation pipeline) and construct again; hold construction at its state-proof build while a newer block commits or fraud evidence is stored; name a snapshot absent from storage in a dispute input; drop the final point's state from state storage while the stored proof holds it; run the upload-cap cut search into a height whose block is not held, and into a held height whose proof needs a lower block that is not held; build from an own proof of several milestones whose last one allows the omission (a stored proof kept with an earlier hop), and from one whose last one does not (two exits); supply a state proof built before construction at the latest height, one block below it, or a failed build. Additional valid signatures on the same latest block are not a changed input. With unchanged inputs, let the chain stop allowing a cached dispute's auditing-data omission (a join the head milestone waits on, missed by the mirror), or commit the fork's reduced result.
- Oracle: Unchanged inputs return the cached result object. A changed input yields a dispute that differs from the cached one in exactly that input: the later block's state and the chain-accepted proof of it, `selfRemoval` true, the eligible timeout an honest auditor accepts, the applied fraud proof and its slash. A newer block during construction makes the returned dispute prove the later block throughout (inputs, proof and auditing data agree and the chain accepts them), never the first proof with the second inputs. Extra signatures alone cause no evidence improvement or forced recomputation; all authenticity, finality and validity checks remain required. A supplied proof is used only at the latest height; a stale or failed one makes construction build its own, and the chain accepts the dispute either way. A missing stored snapshot rejects with that snapshot's hash and returns no auditing data. The final point's state comes from the stored proof first, then from state storage. The upload-cap cut search stops at a height whose block, or a lower block its proof needs, is not held and returns no dispute, never an error. A cached dispute that omits its auditing data is reused only after the chain still allows the omission, else rebuilt; a cached dispute that posts its data is reused with no chain read; a committed reduced result drops the fork's built dispute. A dispute that omits its auditing data uploads only its last milestone, its auditing data names only that milestone's snapshot, and the chain walks it; a dispute that posts its data uploads every milestone. Valid auditing data retained after omission becomes allowed remains acceptable; no calldata-minimization oracle is required for current work. The optional optimization is tracked by [`OQ-IMPL-DISPUTE-CALLDATA-1-S2XEBS` (Optional auditing calldata on a reused dispute)](../../../open-questions.md#oq-impl-dispute-calldata-1-s2xebs).

- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P1` — additional valid signatures on the unchanged latest block do not force recomputation or change the evidence-comparison result
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P2` — a newer block arriving during construction changes the latest state and the returned dispute proves that state
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P3` — unchanged inputs: a second construction returns the cached result without building again
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P4` — a newer latest block committed after a completed construction: the next construction proves that block with its own state proof, and the chain accepts it
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P5` — an exit started after a completed construction (the force-exit flag set): the next construction of the same latest state carries the self-removal and differs from the cached dispute
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P6` — a participant timeout that becomes eligible after a completed construction: the next construction claims it for the next height, and an honest auditor accepts the dispute
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P7` — fraud evidence stored by the validation pipeline after a completed construction: the next construction applies that proof and lists the offender's slash
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P8` — fraud evidence stored while the state proof is being built, with the latest block unchanged: the returned dispute applies that proof and lists the offender's slash
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P9` — `reconstructAuditingData` for a dispute naming a snapshot absent from storage rejects with that snapshot's hash and returns no auditing data
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P10` — a cached dispute that omits its auditing data, with inputs unchanged and the chain no longer allowing the omission: the next construction builds again and posts the data (the local mirror alone never confirms the omission); a cached dispute that posts its data is reused with no chain read
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P11` — the fork's reduced result committed after a cached construction: the fork's built dispute is dropped, so the next construction builds again
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P12` — a state proof built before construction at the latest height is used without building another, and the chain accepts the dispute
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P13` — a state proof built one block below the latest height is not used: construction builds its own, and the chain accepts the dispute
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P14` — a failed state proof build supplied to construction: construction builds its own, and the chain accepts the dispute
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P15` — the evidence comparison of our dispute with a timeout claim against a self-removal dispute without one on the same latest state: evidence added (the fold keeps the real timeout)
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P16` — the evidence comparison of our dispute without a timeout claim against a timeout dispute on the same latest state: no evidence added
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P17` — a dispute above the deployed upload cap at every height from the latest down to this peer's own latest signed block: construction returns no dispute
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P18` — the latest dispute above the cap while the one at this peer's latest signed height fits: construction returns that dispute and the chain accepts its proof
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P19` — the final point's state held only in the stored proof (gone from state storage, the latest state above it held): construction builds the dispute, and its auditing data carries that state
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P20` — the final point passes the cut height while its proof is built: construction returns no dispute and does not throw
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P21` — a dispute above the deployed upload cap whose cut height is held by its block alone (a hop-run block below the final point): construction returns no dispute and does not throw
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P22` — an own proof of two milestones whose last one every participant signed: the dispute omits its auditing data, uploads only the last milestone and names only its snapshot, and the chain walks it
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P23` — an own proof of two exit milestones and the latest block, which the departed participants did not sign: the dispute posts its auditing data and uploads every milestone, and the chain walks it
- [x] `UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P24` — an own proof past two exits whose last milestone holds the chain anchor: the dispute omits its auditing data, uploads only that milestone, and the chain walks it from the anchor

## UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R

Construction correctness

- Setup: `constructDispute(forkId)` with storage fixtures varying slashes, proofs, timeout, force-exit, inbound tip
- Oracle: Dispute fields equal fixture-derived expectations; claimed slashes ⊆ participants; held proofs for unslashed members enter `fraudProofsToApply` and the claimed set; output hash equals the mirrored staticCall result

- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P1` — slash subset and proof folding
- [ ] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P2` — empty timeout struct
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P3` — self-removal flag
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P4` — inbound tip fields from a populated stream
- [ ] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P5` — snapshot/state hash mismatch throws
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P6` — finality probe not-final posts auditing data
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P7` — held timeout struct
- [ ] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P8` — empty-stream tip defaults
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P9` — finality probe final skips auditing data
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P10` — local probe "not final" posts auditing data with no chain probe
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P11` — local probe "final", chain "not final": auditing data is posted
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P13` — local probe "final", chain "final": exactly one chain read and the auditing data is left out
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P14` — local probe fails outside the EVM (executor transport failure): construction throws it and the chain is never read
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P15` — local probe "final", chain read fails with a transport error: construction throws it, no dispute is built
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P16` — the auditing-data omission predicate reverts locally during dispute construction: construction fails without a chain read or a constructed dispute
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P17` — a stored forged-inbound proof whose inbound block is the snapshot's inbound head at S is left out of `fraudProofsToApply` and its target is not added to `onChainSlashes`
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P18` — a stored forged-inbound proof over a fabricated inbound block above the snapshot's inbound head is bundled into `fraudProofsToApply` and its target added to `onChainSlashes`
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P19` — a stale forged-inbound proof stored before a valid proof against the same participant: the valid proof is applied and the participant is added to `onChainSlashes`
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P20` — a stored forged-inbound proof citing a genuine inbound block still stored above the snapshot's inbound head is left out and its target is not added
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P21` — a stored WrongGenesis proof while the chain holds its fork past genesis is left out and its target is not added
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P22` — a stored WrongGenesis proof while the chain still holds the fork's genesis is bundled and its target is added
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P23` — a stored WrongGenesis proof that was the dispute's only reason, with the chain past genesis before `dispute()`: the proof is left out, the upload asks for an existing window, the chain refuses it `RaceConditionDisputeWindowNotOpen`, nobody is slashed and the fork is not left disputed
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P24` — a stored conflicting-final-histories proof built on an earlier chain anchor, whose new anchor is a block of the common prefix below the conflict: construction builds the proof again on the new anchor and bundles it, and the chain slashes the same set
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P25` — a stored conflicting-final-histories proof built on an earlier chain anchor, whose new anchor is at the conflict height: the chain does not accept the proof built again there, construction judges it once for that anchor (one warning across its builds), leaves it out with its slashes and bundles the other stored proofs
- [x] `UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P26` — a stored conflicting-final-histories proof built on an earlier chain anchor, whose new anchor is below the conflict, with the calldata limit below that proof alone: the chain accepts the proof built again, but it no longer fits one transaction, so construction leaves it out with its slashes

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
