# DisputeManager.ts

> **Source:** [src/disputeManager/DisputeManager.ts](../../../../../../src/disputeManager/DisputeManager.ts)

## Requirements

- [`REQ-DIS-1-XAJ1VA` (A dispute MUST state at least one of the five valid inputs)](../../../../specification/disputes/disputes.md#req-dis-1-xaj1va)
- [`REQ-DIS-2-PKVZ7E` (Upload is limited to dispute-eligible senders)](../../../../specification/disputes/disputes.md#req-dis-2-pkvz7e)
- [`REQ-DIS-3-C4KYSF` (An uploaded dispute records its commitment immediately)](../../../../specification/disputes/disputes.md#req-dis-3-c4kysf)
- [`REQ-DIS-6-Y92H1M` (Every initiated dispute window MUST end in a canonical successor fork, genesis…)](../../../../specification/disputes/disputes.md#req-dis-6-y92h1m)
- [`REQ-DIS-10-SAHJBN` (Timeout claims MUST satisfy the deadline, linkage, schedule, and existence…)](../../../../specification/disputes/disputes.md#req-dis-10-sahjbn)
- [`REQ-DISPUTE-PIPE-1-HRBFP7` (Bound intake)](../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-1-hrbfp7)
- [`REQ-DISPUTE-PIPE-5-RZZB48` (Mirrored canonical audit)](../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-5-rzzb48)
- [`REQ-DISPUTE-PIPE-6-6FZB9M` (Minimal intervention and convergence)](../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-6-6fzb9m)
- [`INV-MIRROR-1-VAF778` (Single implementation)](../../../../specification/enforcement/local-mirror.md#inv-mirror-1-vaf778)
- [`REQ-MIRROR-1-XCY9CB` (Constrained equivalence)](../../../../specification/enforcement/local-mirror.md#req-mirror-1-xcy9cb)
- [`REQ-SP-1-9YABY1` (Every milestone starts with a final block)](../../../../specification/disputes/state-proofs.md#req-sp-1-9yaby1)
- [`REQ-SP-2-ST4JJ4` (Proofs connect the trusted start through required final membership hops to the…)](../../../../specification/disputes/state-proofs.md#req-sp-2-st4jj4)
- [`REQ-DISPUTE-PIPE-10-BT8YAR` (Resubmit an early or outdated timeout)](../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-10-bt8yar)
- [`REQ-DISPUTE-PIPE-11-HRGJ43` (Force a timeout refused for posted calldata)](../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-11-hrgj43)
- [`REQ-DISPUTE-PIPE-9-TDWQPV` (Existing-window state contributions)](../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-9-tdwqpv)
- [`REQ-DISPUTE-PIPE-8-BVR8XV` (Dispute admission orders block signatures)](../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-8-bvr8xv)
- [`REQ-IX-5-6XHJJB` (On-chain adjudication)](../../../../specification/interactions.md#req-ix-5-6xhjjb)
- [`REQ-ID-3-KR0BE3` (Confined signing authority)](../../../../specification/protocol-model/identity.md#req-id-3-kr0be3)
- [`REQ-DIS-11-WQK8P2` (A dispute MUST list on-chain slashes only of participants of its latest state…)](../../../../specification/disputes/disputes.md#req-dis-11-wqk8p2)
- [`REQ-LIF-10-QR8NQ9` (Terminal runtime departure)](../../../../specification/settlement/lifecycle.md#req-lif-10-qr8nq9)
- [`REQ-DISPUTE-PIPE-13-R2QJZN` (Time out only the next height)](../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-13-r2qjzn)
- [`REQ-DISPUTE-PIPE-17-F8JXF8` (Independent submission results and retries)](../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-17-f8jxf8)
- [`REQ-DIS-17-YXP422` (An upload is refused when its encoded dispute is larger than 50,016 bytes,…)](../../../../specification/disputes/disputes.md#req-dis-17-yxp422) (- Timeout race-condition checks run before acceptance (§6.3))](../../../../specification/disputes/disputes.md#req-dis-17-yxp422)
- [`REQ-FP-7-4DD0D7` (A valid dispute fraud proof applied before the kill-period end marks the…)](../../../../specification/disputes/fraud-proofs.md#req-fp-7-4dd0d7)
- [`REQ-DISPUTE-AGREE-3-W2G7HF` (Commit to one outcome)](../../../../specification/disputes/dispute-processing.md#req-dispute-agree-3-w2g7hf)
- [`REQ-DISPUTE-AGREE-4-VCDWEK` (Upload the final dispute)](../../../../specification/disputes/dispute-processing.md#req-dispute-agree-4-vcdwek)
- [`REQ-DISPUTE-AGREE-5-B0A2G6` (The negotiation never delays the chain process)](../../../../specification/disputes/dispute-processing.md#req-dispute-agree-5-b0a2g6)

## UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD

Own upload: once per fork, retry or end after a refusal, fatal on an unknown failure

- Setup: `dispute(forkId)` and `dispute(forkId, { kill })` on running peers, with real refusals of the chain or decoded refusals injected at the send or the receipt
- Oracle: One accepted upload per fork while the marker holds; a refusal with a meaning keeps the marker and rebuilds or ends quietly; a repeated refused call, a required dispute that cannot be sent and an unknown failure are fatal and send nothing more; no double upload under concurrent calls

- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P1` — first call submits, second skips
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P2` — a refused upload keeps the marker, and its retry succeeds
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P3` — concurrent calls serialize to one upload
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P4` — `ErrorCantParticipateInDispute` while the chain still lists this participant is fatal after one upload
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P5` — `RaceConditionDisputeTimeoutWindowCreatedTooEarly`: the refused timeout is dropped with no recheck; with no other reason nothing more is sent and the fork stays frozen
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P7` — a retry after the refusal submits, and the marker keeps the fork closed to this node's block work
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P8` — a dispute in flight: the node's own turn produces no block
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P9` — a dispute parked in construction: a delivered block gets no signature of this node and is not stored while the marker holds
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P11` — admitted authoring signs and stores before dispute capture
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P12` — admitted commit completes before dispute capture
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P13` — pending signer call and storage complete before dispute capture
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P14` — a dispute without a reason: our own turn writes a real block again
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P15` — a dispute without a reason: a real counter-signature again
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P16` — unchanged empty slash observation stops after one refused submission
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P17` — repeated unchanged refusals do not spin
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P18` — concurrent attempts release the dispute mutex before recovery
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P19` — an authoritative read failure is visible to the caller
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P20` — unrelated error bypasses slash recovery
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P22` — a removed signer in the historical slash set supplies no reason
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P23` — a live fork change prevents obsolete recovery and retry
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P24` — background fraud-triggered recovery read failure reaches inline top-level handling while the diagnostic drain observes the original promise without reporting its result
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P25` — background fraud-triggered recovery read failure reaches SDK-worker top-level handling while the diagnostic drain observes the original promise without reporting its result
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P27` — dispute admission refuses a changed fork before construction
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P28` — a non-timeout dispute refused as early schedules no timeout retry
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P55` — a dispute built on a view behind the chain's anchor resolves with no upload, and the fork stays undisputed
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P31` — `RaceConditionDisputeTimeoutCalldataPosted`: the refused timeout becomes a forced one, and the posted block stays queued on the frozen fork
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P32` — RaceConditionDisputeTimeoutCalldataPosted over a posted block that fails its state transition: the retry carries the forced timeout and no fraud proof
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P33` — `RaceConditionDisputeTimeoutNotMinTimestamp` while a posted block is queued: the whole dispute waits for the timeout, and the block stays queued
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P34` — A refused upload loads the advanced inbound head, rebuilds and succeeds on its next upload
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P35` — A refused upload whose inbound run cannot be loaded fails fatally with the marker kept; the fraud proof before it in the bundle stays landed
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P36` — A second refusal naming the same inbound head is fatal with the proof still frozen and sends no third upload
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P37` — A refusal naming the construction anchor as the chain head is fatal without a retry
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P38` — A bundle whose upload is refused for the inbound head lands its kill, and the retry uploads the dispute alone
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P39` — A peer immediately submits its higher frozen-state evidence above an opening dispute; a later lower false-timeout dispute triggers its own counter without duplicate higher-state upload, and actual reduction retains the higher state and slashes both offenders
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P40` — When the opening dispute already represents a peer evidence, a later lower self-removal dispute causes no duplicate upload; both commitments survive, and actual reduction retains the higher state and both declared self removals
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P41` — On first observation of a valid self-removal dispute at genesis block zero, a peer with newer evidence completes a valid audit and commits its own dispute with the newer view
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P42` — After a first dispute that equals the peer's view, a later valid lower-state dispute is compared on its own and the peer submits its own view once
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P43` — An invalid reasonless first dispute causes one bundle with the kill first and the upload last; the upload lists the killed submitter's slash and lands
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P44` — A held kill-and-dispute bundle lists the expected slash; before it lands that slash is not on chain, then the landed bundle establishes the slash and a fresh auditor accepts the same dispute
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P45` — a non-timeout dispute refused as a predecessor mismatch is fatal: one upload, no rebuilt dispute, no mismatch recheck, and the proof stays frozen
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P46` — send-time `RaceConditionDisputeEvidencePeriodExpired` is a no-op: `dispute` resolves and the fork stays frozen
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P47` — receipt-time `RaceConditionDisputeEvidencePeriodExpired` is a no-op: `dispute` resolves and the fork stays frozen
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P48` — a slow auditor's kill-and-dispute lands after another auditor's kill and dispute closed the evidence period: the already satisfied kill is accepted, the upload refusal ends the attempt quietly, no kill is sent alone and the marker stays
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P49` — a kill lands while a slow auditor's kill-and-dispute is in construction: its upload and the queued one after it are refused as the lost evidence race, both end quietly and the node stays live
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P53` — the upload of a kill-and-dispute bundle is refused with a custom error no handler takes (`ErrorDisputerNotMsgSender`): `dispute` rejects fatally with the proof frozen, the kill landed and none goes alone
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P54` — the upload of a kill-and-dispute bundle reverts without revert data: the whole bundle reverts, `dispute` rejects fatally, nothing landed and no kill goes alone
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P56` — the chain passes genesis while a wrong-genesis proof and the dispute that lists its slash are in flight: both are refused, and one rebuilt dispute without the proof lands
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P66` — a too-early timeout refusal of a dispute without another reason keeps the timeout and the freeze; the same dispute waits for the time the chain names
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P67` — a too-early timeout refusal of a dispute with another reason: the whole dispute waits, its timeout included
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P68` — the upload of a kill-and-dispute bundle reverts with a reason string (`Error(string)`): `dispute` rejects fatally with the proof frozen, the kill landed and none goes alone
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P69` — a kill inside the evidence period while this node keeps no provable proof of the fork: the required dispute cannot be built, `dispute` rejects fatally and nothing is sent
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P70` — the leaver's upload is refused with `ErrorCantParticipateInDispute` before it received its exit snapshot event: the membership read proves the exit, the attempt ends quietly and the leave completes once
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P71` — an upload refused for a missing listed slash whose rebuilt dispute is the same is fatal before the second send, with the proof frozen
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P72` — an upload refused for a moved inbound head after a synchronization left the fork: no inbound run is loaded, no retry and no fatal error
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P73` — the writer's timeout becomes due after this node's dispute was accepted for another reason: the frozen node starts no timeout and uploads nothing more
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P74` — the writer's timeout becomes due while an upload is in flight that the chain then refuses: the frozen node starts no timeout, the rebuilt dispute is accepted without one, and nothing more is uploaded
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P75` — a top-up is pending on chain when the writer times out: the dispute names the chain's inbound head, its timeout follows the latest block at that block's inbound height, and an auditor accepts it
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P76` — the latest block consumed the top-up: the timeout of the next writer follows it at the new inbound height, and an auditor accepts it
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P77` — an upload is refused and this node holds neither participant role at its retry: no second upload and no fatal error
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P78` — an own dispute whose state proof has a milestone above the chain's block bound is fatal before any send
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P79` — an own encoded dispute one word above the size cap is fatal before any send
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P80` — an own encoded dispute exactly at the size cap is uploaded and lands
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P81` — an upload the evidence period closed on while a posted block is queued ends quietly, and the block stays queued on the frozen fork
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P82` — a dispute under construction while the runtime is disposed, which then fails because the executor ended: the attempt rejects and no runtime error is reported
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P83` — a refused dispute keeps the fork closed to our authoring
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P84` — a refused dispute keeps the fork closed to our counter-signing
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P85` — a participant the chain does not list yet sends its fraud proof alone, signs nothing and releases the marker
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P86` — a timeout refused because the window was created before it became valid, in a dispute that also carries our leave: the retry goes out at once without the timeout
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P87` — a throttle refusal: the same dispute goes out again when the throttle ends

## UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T

Submission composition

- Setup: `dispute(forkId)` observing populated transactions
- Oracle: Proofs present → one bundle of independent calls with the proofs before the upload; absent → plain upload; calldata variant iff decided; the gas limit of each send is [`UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9`](DisputeBundleSender.ts.md#unit-test-dispute-manager-6-yrbgq9)

- [x] `UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T.P1` — fraud proofs on a settled fork: one bundle of independent calls with the proofs before the upload
- [x] `UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T.P2` — plain upload without proofs
- [x] `UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T.P3` — calldata upload variant when auditing decided
- [ ] `UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T.P4` — hook fires with the dispute identity
- [x] `UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T.P5` — plain upload variant when auditing not decided
- [x] `UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T.P22` — fraud proofs on an unfinalized fork: one bundle of independent calls with the proofs before the upload that posts auditing data

## UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB

Kills and fraud proofs sent without our upload

- Setup: `dispute(forkId, { kill })` when the own dispute is already accepted or cannot land any more, with and without a stored proof, in an open, expired and absent window, with real and injected refusals; block fraud proofs stored after the own dispute was accepted
- Oracle: The kill is sent only with a stored proof while the kill period is open; the chain ignores a kill that lands later; a chain-state race has the killed dispute audited again and the fresh verdict acts; a repeated refused call and an unknown failure are fatal; a block fraud proof goes alone while it can still slash

- [x] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P1` — valid kill
- [x] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P2` — the counter is no longer stored: nothing is sent and `dispute` resolves
- [x] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P3` — the window was cleared by a later same-fork snapshot: nothing is sent
- [x] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P5` — expired kill period: no dispute fraud proof is sent, alone or with an upload
- [x] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P6` — `RaceConditionOnChainSlashes` on a lone kill: the dispute is audited again; the same kill again is fatal before a second send
- [x] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P7` — `RaceConditionGenesisTimestampNotAvailable` on a lone kill: its wrong-genesis proof is dropped, with no second audit and no retry
- [x] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P9` — a kill sent inside the kill period that lands after it: the chain ignores it, nobody is slashed, one send, and `dispute` resolves
- [x] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P10` — an unrecognized upload send failure rejects with the original error as fatal, with the proof still frozen
- [x] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P11` — an unrecognized upload receipt failure rejects with the original error as fatal, with the proof still frozen
- [x] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P12` — an unrecognized kill send failure rejects with the original error as fatal after one send, without a retry or a slash
- [x] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P13` — an unrecognized kill receipt failure rejects with the original error as fatal after one send, without a retry or a slash
- [x] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P14` — `RaceConditionBlockHeightTooOld` on a lone kill: the dispute is audited again; the same kill again is fatal before a second send
- [x] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P16` — a peer that already disputed audits an invalid dispute: its kill goes alone and lands
- [x] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P17` — the listed slash lands before the kill: the chain refuses the kill, the fresh audit finds the dispute valid, no second kill is sent and its submitter stays unslashed
- [x] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P18` — a refused lone kill whose fresh audit finds another reason: the new kill is sent and lands
- [x] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P19` — one bundle meets a kill race and the end of the evidence period: the upload is not retried, and the fresh audit's kill goes alone and lands inside the kill period
- [x] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P20` — a signer of two histories found after this node's dispute was accepted: the block fraud proof goes alone and slashes it, with no second dispute
- [x] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P21` — a signer of two histories found after the kill period ended: the block fraud proof still goes alone and slashes it
- [x] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P22` — the signer of two histories is already slashed on chain: nothing is sent
- [x] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P23` — a proof the chain can no longer judge stored next to a good one: the good one goes alone and slashes its offender, the other slashes nobody
- [x] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P24` — the dispute is killed and its slash is on chain: nothing is sent
- [x] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P25` — the dispute is killed and its proof names a slash the chain misses: the proof goes alone once
- [x] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P26` — two lone kills inside one open kill period: one slash, and the later one lands without an effect or an error

## UNIT-TEST-DISPUTE-MANAGER-7-Q63JZM

Evidence comparison per audited dispute

- Setup: Real committed disputes audited by a running peer whose own upload is suppressed or observed, with a record-only probe on the comparison and on the builds of its own dispute; the next comparison can fail or be held; a dispute of the fork killed between or during comparisons; a reduced result committed; an exiting node
- Oracle: A disputer compares nothing; a non-disputer compares each audited dispute on its own; no answer is kept for the next audit; `dispute` builds the dispute it uploads from current storage; an exiting node answers yes with no comparison and uploads its self-removal dispute

- [x] `UNIT-TEST-DISPUTE-MANAGER-7-Q63JZM.P1` — a node that already disputed the fork audits another peer's dispute of it and never runs the comparison
- [x] `UNIT-TEST-DISPUTE-MANAGER-7-Q63JZM.P2` — a node that has not disputed the fork compares each of two audited disputes on its own
- [x] `UNIT-TEST-DISPUTE-MANAGER-7-Q63JZM.P3` — a rejected comparison is not kept: that audit fails with the rejection, and the next audit of the fork compares again
- [ ] `UNIT-TEST-DISPUTE-MANAGER-7-Q63JZM.P5` — a comparison that fails (own construction or the local reduction comparison throws) is not kept: that audit fails with the error, and the next audit of the fork compares again
- [x] `UNIT-TEST-DISPUTE-MANAGER-7-Q63JZM.P6` — a dispute of the fork is killed after a negative comparison: the next audit compares again and, when its own evidence now changes the outcome, uploads its dispute
- [x] `UNIT-TEST-DISPUTE-MANAGER-7-Q63JZM.P7` — no comparison is kept: asked again before and after the fork's reduced result is committed, the fork compares again
- [x] `UNIT-TEST-DISPUTE-MANAGER-7-Q63JZM.P9` — a held comparison that fails after a kill does not affect the comparison that replaced it; asked again, the audit compares again
- [x] `UNIT-TEST-DISPUTE-MANAGER-7-Q63JZM.P10` — a positive comparison followed by the upload with unchanged inputs: `dispute` builds once more from current storage, and the uploaded dispute equals the compared one
- [x] `UNIT-TEST-DISPUTE-MANAGER-7-Q63JZM.P12` — `dispute` with a kill after a positive comparison uploads a dispute that lists the killed submitter's slash, not the compared one
- [x] `UNIT-TEST-DISPUTE-MANAGER-7-Q63JZM.P13` — an exiting node (force-exit flag set) audits a valid dispute: `shouldAddOwnEvidence` answers yes with no comparison, and the node uploads its self-removal dispute with one build

## UNIT-TEST-DISPUTE-COMMIT-1-8J1SX9

A member signs a merged dispute only when it could settle the fork alone, and uploads a final dispute once

- Setup: Three members; the first one leaves, so its view has a reason; offer them the merged dispute, unchanged or with one field changed, and a complete or incomplete set of signatures
- Oracle: A refusal stores no outcome; an acceptance stores the freeze and the outcome; a final dispute is sent at most once and only when no other final dispute is on chain

- [x] `UNIT-TEST-DISPUTE-COMMIT-1-8J1SX9.P1` — the member whose own reason is in the dispute commits, and its proof is frozen for good
- [x] `UNIT-TEST-DISPUTE-COMMIT-1-8J1SX9.P2` — a refusal over a block the member signed carries its newer view, built with that block
