# DisputeManager.ts

> **Source:** [src/disputeManager/DisputeManager.ts](../../../../../../src/disputeManager/DisputeManager.ts)

## Requirements

- [`REQ-DIS-1-XAJ1VA` (A dispute MUST state at least one of the five valid inputs)](../../../../specification/disputes/disputes.md#req-dis-1-xaj1va)
- [`REQ-DIS-2-PKVZ7E` (Upload is limited to eligible disputers)](../../../../specification/disputes/disputes.md#req-dis-2-pkvz7e)
- [`REQ-DIS-3-C4KYSF` (An uploaded dispute records its commitment immediately)](../../../../specification/disputes/disputes.md#req-dis-3-c4kysf)
- [`REQ-DIS-6-Y92H1M` (Every initiated dispute window MUST end in a canonical successor fork, genesis…)](../../../../specification/disputes/disputes.md#req-dis-6-y92h1m)
- [`REQ-DIS-10-SAHJBN` (Timeout claims MUST satisfy the deadline, linkage, schedule, and existence…)](../../../../specification/disputes/disputes.md#req-dis-10-sahjbn)
- [`REQ-DISPUTE-PIPE-1-HRBFP7` (Bound intake)](../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-1-hrbfp7)
- [`REQ-DISPUTE-PIPE-5-RZZB48` (Mirrored canonical audit)](../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-5-rzzb48)
- [`REQ-DISPUTE-PIPE-6-6FZB9M` (Minimal intervention and convergence)](../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-6-6fzb9m)
- [`INV-MIRROR-1-VAF778` (Single implementation)](../../../../specification/enforcement/local-mirror.md#inv-mirror-1-vaf778)
- [`REQ-MIRROR-1-XCY9CB` (Constrained equivalence)](../../../../specification/enforcement/local-mirror.md#req-mirror-1-xcy9cb)
- [`REQ-SP-1-9YABY1` (A milestone normally proves its first block final, directly or through…)](../../../../specification/disputes/state-proofs.md#req-sp-1-9yaby1)
- [`REQ-SP-2-ST4JJ4` (Proofs connect the trusted start through required final membership hops to the…)](../../../../specification/disputes/state-proofs.md#req-sp-2-st4jj4)
- [`REQ-DISPUTE-PIPE-10-BT8YAR` (Recheck an early timeout submission)](../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-10-bt8yar)
- [`REQ-DISPUTE-PIPE-11-HRGJ43` (Release a timeout refused for posted calldata)](../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-11-hrgj43)
- [`REQ-DISPUTE-PIPE-9-TDWQPV` (Existing-window state contributions)](../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-9-tdwqpv)
- [`REQ-MIRROR-4-H9C4YS` (Local-first evaluation, adverse answer confirmed)](../../../../specification/enforcement/local-mirror.md#req-mirror-4-h9c4ys)
- [`REQ-ENFSM-1-DKJCY2` (Injected context, bounded gas)](../../../../specification/enforcement/execution-and-consumer.md#req-enfsm-1-dkjcy2)
  Partial: `fraudProofGasLimit` funds one replay per transaction within `MAX_TRANSACTION_GAS`, but `dispute` bundles every fraud proof into one multicall, so a dispute carrying several replays can need more than the cap; it is then sent at the cap and fails on-chain ([`FIND-GASEST-2-94YFZ6`](../../../../audit/open-findings.md#find-gasest-2-94yfz6)).
- [`REQ-DISPUTE-PIPE-8-BVR8XV` (Dispute admission orders block signatures)](../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-8-bvr8xv)
- [`REQ-IX-5-6XHJJB` (On-chain adjudication)](../../../../specification/interactions.md#req-ix-5-6xhjjb)
- [`REQ-ID-3-KR0BE3` (Confined signing authority)](../../../../specification/protocol-model/identity.md#req-id-3-kr0be3)
- [`REQ-DIS-11-WQK8P2` (A dispute MUST list on-chain slashes only of participants of its latest state…)](../../../../specification/disputes/disputes.md#req-dis-11-wqk8p2)
- [`REQ-LIF-10-QR8NQ9` (Terminal runtime departure)](../../../../specification/settlement/lifecycle.md#req-lif-10-qr8nq9)
- [`REQ-DISPUTE-PIPE-13-R2QJZN` (Time out only the next height)](../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-13-r2qjzn)
- [`REQ-FP-7-4DD0D7` (A valid dispute fraud proof applied within the kill period kills the committed…)](../../../../specification/disputes/fraud-proofs.md#req-fp-7-4dd0d7)
- [`REQ-FP-10-2FZ8GT` (Two conflicting final histories)](../../../../specification/disputes/fraud-proofs.md#req-fp-10-2fz8gt)
- [`REQ-FP-5-ZXW0J5` (A dispute may list any subset of recorded slashes)](../../../../specification/disputes/fraud-proofs.md#req-fp-5-zxw0j5)

## UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD

Escalation guard: once per fork, rollback on failure, serialized

- Setup: `dispute(forkId)` against a stubbed contract and populated storage
- Oracle: Exactly one upload per fork while the flag holds; failed submission rolls the flag back and a retry submits; no double upload under concurrent calls

- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P1` — first call submits, second skips
- [ ] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P2` — failure rolls back, retry succeeds
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P3` — concurrent calls serialize to one upload
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P4` — ErrorCantParticipateInDispute revert warns
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P5` — RaceConditionDisputeTimeoutWindowCreatedTooEarly revert no-op
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P7` — after that rollback a retry submits, and its marker closes the fork to this node's block work
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P8` — a dispute in flight: the node's own turn produces no block
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P9` — a dispute parked in construction: a delivered block gets no signature and is dropped
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P11` — admitted authoring signs and stores before dispute capture
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P12` — admitted commit completes before dispute capture
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P13` — pending signer call and storage complete before dispute capture
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P14` — rollback permits a real own-turn block before retry
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P15` — rollback permits a real counter-signature before retry
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P16` — unchanged empty slash observation stops after one refused submission
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P17` — repeated unchanged refusals do not spin
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P18` — concurrent attempts release the dispute mutex before recovery
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P19` — authoritative read failure is visible after rollback
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P20` — unrelated error bypasses slash recovery
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P22` — a removed signer in the historical slash set supplies no reason
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P23` — a live fork change prevents obsolete recovery and retry
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P24` — background fraud-triggered recovery read failure reaches inline top-level handling while the diagnostic drain observes the original promise without reporting its result
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P25` — background fraud-triggered recovery read failure reaches SDK-worker top-level handling while the diagnostic drain observes the original promise without reporting its result
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P27` — dispute admission refuses a changed fork before construction
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P28` — a non-timeout dispute refused as early does not schedule a timeout retry
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P55` — a dispute built on a view behind the chain's anchor (its latest block below the mirrored anchor) is a no-op, like an `ErrorCantParticipateInDispute` refusal: it resolves with no upload and the marker rolls back
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P31` — RaceConditionDisputeTimeoutCalldataPosted: the stored candidate is dropped and the withheld posted block reaches the pipeline once, with no check re-armed
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P32` — RaceConditionDisputeTimeoutCalldataPosted over a posted block that fails its state transition: the following fraud-proof dispute carries no timeout
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P33` — a refusal for another reason while a posted block was withheld: the re-armed check still ends with that block judged
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P34` — A refused upload loads the advanced inbound head, rebuilds and succeeds on its next upload
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P35` — A refused upload whose inbound run cannot be loaded fails fatally and rolls back the local dispute marker
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P36` — A second refusal naming the same inbound head fails fatally, rolls back and sends no third upload
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P37` — A refusal naming the construction anchor as the chain head fails fatally without retry
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P38` — A refused kill-carrying upload lands its kill separately and retries the replacement without resending that kill
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P39` — A peer immediately submits its higher frozen-state evidence above an opening dispute; a later lower false-timeout dispute triggers its own counter without duplicate higher-state upload, and actual reduction retains the higher state and slashes both offenders
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P40` — When the opening dispute already represents a peer evidence, a later lower self-removal dispute causes no duplicate upload; both commitments survive, and actual reduction retains the higher state and both declared self removals
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P41` — On first observation of a valid empty-genesis self-removal dispute, a peer with newer evidence completes a valid audit and commits its own nonempty-proof dispute
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P42` — After one valid first dispute causes a negative evidence comparison, a later valid lower-state dispute is audited without repeating the comparison or submitting a redundant own dispute
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P43` — An invalid reasonless first dispute causes one successful multicall with fraud-proof application first and replacement upload last; the replacement includes the expected spammer slash and lands in chain commitments with that slash
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P44` — A held kill-and-replacement multicall carries the expected slash; before it lands another peer rejects the replacement slash subset, then successful execution establishes the slash and a fresh auditor accepts the same replacement without a counter
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P45` — a non-timeout dispute refused as a predecessor mismatch queues no mismatch retry
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P46` — send-time RaceConditionDisputeEvidencePeriodExpired is a no-op: `dispute` resolves and the marker rolls back
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P47` — receipt-time RaceConditionDisputeEvidencePeriodExpired is a no-op: `dispute` resolves and the marker rolls back
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P48` — a slow auditor's kill-and-dispute lands after another auditor's kill and replacement closed the evidence period: the best-effort multicall lands its kill, the upload refusal is read from the receipt and is a no-op, no kill is sent alone, the marker rolls back, no contract-event block fails, and the runtime is not aborted
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P49` — a kill lands alone while a slow auditor's kill-and-dispute is in construction: after the evidence period closed with a replacement in the window, both the multicall's upload and the queued lone replacement are refused with RaceConditionDisputeEvidencePeriodExpired, both are no-ops, and the node stays live
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P50` — a slow auditor past the evidence period whose best-effort multicall estimate is the least gas at which the multicall succeeds (a searching estimator): the all-or-nothing estimate is refused with RaceConditionDisputeEvidencePeriodExpired, the mined upload still reaches its evidence check and is refused with that race, which is a no-op; the kill landed in the multicall and none is sent alone
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P51` — a slow auditor past the evidence period whose mined upload refusal carries no revert data (`0x`): the decoded refusal of the failed all-or-nothing estimate classifies it as the lost evidence race, a no-op; the kill landed in the multicall, none is sent alone and the event pipeline stays live
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P52` — the same with the upload facet reverting without data, which the proxy reports as its "Delegatecall failed" `Error(string)`: classified by the estimate refusal as the lost evidence race, a no-op
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P53` — the upload of a mined kill-and-dispute multicall is refused with a custom error no dispute handler takes (`ErrorDisputerNotMsgSender`): the kill landed once in the multicall, the marker rolls back, `dispute` rejects with that refusal and no kill is sent alone
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P54` — the upload of a mined kill-and-dispute multicall is refused without revert data while its all-or-nothing estimate succeeded: nothing classifies the refusal, so `dispute` rejects, the marker rolls back, the kill landed once in the multicall and none is sent alone
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P56` — a snapshot that passes a stored forged-inbound proof's height between construction and mining reverts the multicall with `RaceConditionBlockHeightTooOld`: no rejection, and the dispute is rebuilt once and sent again
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P57` — a kill-and-dispute multicall mined and reverted as a whole by its moot kill (its error carries no revert data; re-executing it, with no resend, names the refusal): the upload is sent again without the kill and lands, the kill then goes alone, and the dispute's initiation is reported once
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P58` — a kill-and-dispute multicall refused as a whole by a kill the chain also refuses alone for a reason that is not moot (a stored kill proof read undecodable, refused with the proxy's "Delegatecall failed" `Error(string)` at the estimate): the upload is sent again without the kill and lands, the kill is not sent again, and `dispute()` then rejects with the kill's refusal
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P59` — the same, with the resent upload refused with `RaceConditionBlockHeightTooOld`: the dispute is retried and its upload lands first, then `dispute()` rejects with the kill's refusal
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P60` — a kill-and-dispute multicall refused for a reason that is not moot, whose kill the check alone refuses as moot: the upload is sent again without the kill and lands, the kill goes alone in the finally of `dispute()` and lands, and `dispute()` does not reject
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P61` — a kill-and-dispute multicall refused for a reason that is not moot, whose check of the kill alone fails without a refusal (a transport failure): the upload is sent again without the kill and lands, and the kill goes alone in the finally of `dispute()` and lands
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P62` — a mined kill-and-dispute multicall that fails with a refusal that is not moot, whose kill the check alone refuses for a reason that is not moot: the upload is sent again without the kill and lands, the initiation is reported once across the resend, no kill is sent alone, and `dispute()` then rejects with the kill's refusal
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P63` — a kill-and-dispute multicall refused for a reason that is not moot, whose kill the chain takes alone: the refusal is the upload's, with no resend; `dispute()` rejects with it after the kill went alone and landed
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P64` — a mined kill-and-dispute multicall that fails with `RaceConditionDisputeKillPeriodExpired`: `dispute()` rejects with it, the kill alone is not checked (only the lone kill in the finally of `dispute()` is estimated), and the upload is not sent again
- [x] `UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P65` — a kill sent alone ahead of the upload whose send fails, and an upload refused with `RaceConditionBlockHeightTooOld`: the dispute is retried and its upload lands, then `dispute()` rejects with the kill's failure

## UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T

Submission composition

- Setup: `dispute(forkId)` observing populated transactions, also with a per-transaction calldata limit set from the measured bytes of the fraud proofs alone and with the upload, and a lone `applyFraudProofs` that lands, fails, is mined and fails (its replay failing or passing), or is refused as stale, a snapshot post between the lone proofs and the upload, a dispute with a timeout of its own, and a kill that also goes alone; `encodeUpload` for the arguments of a real upload mined alone, with auditing data posted and omitted
- Oracle: Proofs present → single batched call ordering proofs before upload, or the proofs alone first and mined when the batch is over the calldata limit (on both sides of the limit for the batch and for the proofs alone), then a plain upload listing their slashes only when they landed and the chain still holds them; absent → plain upload; calldata variant iff decided; no gas limit passed on the plain and calldata uploads (the replay-gas limit of the batched call is [`UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9`](DisputeManager.ts.md#unit-test-dispute-manager-6-yrbgq9)); `encodeUpload` equals the calldata of the mined upload transaction

- [x] `UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T.P1` — batched ordering
- [x] `UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T.P2` — plain upload without proofs
- [x] `UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T.P3` — calldata upload variant when auditing decided
- [ ] `UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T.P4` — hook fires with the dispute identity
- [x] `UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T.P5` — plain upload variant when auditing not decided
- [x] `UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T.P6` — `encodeUpload` of a dispute that omits its auditing data is exactly the calldata of its mined `uploadDispute` transaction
- [x] `UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T.P7` — `encodeUpload` of a dispute that posts its auditing data is exactly the calldata of its mined `uploadDisputeWithCalldata` transaction
- [x] `UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T.P8` — fraud proofs whose multicall with the upload is exactly at the calldata limit: one multicall of `applyFraudProofs` and the upload, nothing sent alone
- [x] `UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T.P9` — fraud proofs whose multicall with the upload is one byte over the limit: `applyFraudProofs` alone is mined first, with the replay gas limit, then the upload alone lists their slashes
- [x] `UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T.P10` — fraud proofs whose `applyFraudProofs` alone is exactly at the limit: sent alone first, then the upload lists their slashes
- [x] `UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T.P11` — fraud proofs whose `applyFraudProofs` alone is one byte over the limit and that are the dispute's only reason: not sent; the dispute is built again without them, its upload lists none of their slashes and asks for an open window, the chain refuses it with `RaceConditionDisputeWindowNotOpen`, and `dispute` resolves
- [x] `UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T.P12` — the lone `applyFraudProofs` of the dispute's only reason fails to send: the upload without their slashes asks for an open window and the chain refuses it with `RaceConditionDisputeWindowNotOpen`, then `dispute` rejects with the lone failure
- [x] `UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T.P13` — the lone `applyFraudProofs` is refused with `RaceConditionBlockHeightTooOld`: no upload is sent with it, the dispute is retried, its proofs go alone again and land, and the upload lists their slashes
- [x] `UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T.P14` — the lone `applyFraudProofs` lands and a same-fork snapshot post clears its slashes before the upload: the chain's slash set is read again, the dispute is built again from it without the fraud proofs, and its upload lists none of the cleared slashes
- [x] `UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T.P15` — fraud proofs whose `applyFraudProofs` alone is one byte over the limit, with a timeout of its own in the dispute: not sent; the upload without their slashes keeps the timeout, needs no open window and lands, and `dispute` resolves
- [x] `UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T.P16` — the lone `applyFraudProofs` fails to send, with a timeout of its own in the dispute: the upload without their slashes lands, then `dispute` rejects with the lone failure
- [x] `UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T.P17` — the lone `applyFraudProofs` is mined and fails without revert data, and its replay fails: it is not sent again, the upload without their slashes is refused with `RaceConditionDisputeWindowNotOpen`, then `dispute` rejects with the lone failure
- [x] `UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T.P18` — the lone `applyFraudProofs` is mined and fails without revert data, and its replay passes: it is sent again and lands, the upload lists their slashes, and `dispute` resolves
- [x] `UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T.P19` — a kill, fraud proofs and an upload that each fit alone but no two together: three transactions in order, the kill, the proofs, then the upload listing their slashes
- [x] `UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T.P20` — as P19, with the lone kill and the lone fraud proofs both failing to send: the upload lands without their slashes and `dispute` rejects with the kill's failure, not the proofs'
- [x] `UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T.P21` — the lone `applyFraudProofs` is refused with `RaceConditionAnchorSnapshotMoved` after a snapshot post moved the chain anchor: no upload is sent with it, the dispute is retried, the proofs built on the new anchor go alone and land, and the upload lists their slashes

## UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB

Kill preconditions and races

- Setup: `killDispute(dispute)` with/without a stored proof; window states open/expired/absent
- Oracle: Submits only with a stored proof and an open window; expired/absent window is a logged no-op; three named race reverts are benign and a late kill (`RaceConditionDisputeKillPeriodExpired`) is fatal; missing proof is an error, never a bare submission

- [x] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P1` — valid kill
- [ ] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P2` — missing stored proof
- [x] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P3` — window absent no-op
- [ ] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P4` — RaceConditionDisputeKillPeriodExpired revert is fatal: logged and rethrown
- [x] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P5` — window expired no-op
- [ ] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P6` — RaceConditionOnChainSlashes revert tolerated
- [ ] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P7` — RaceConditionGenesisTimestampNotAvailable revert tolerated
- [ ] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P8` — RaceConditionUnexpectedBlockCalldataPosted revert tolerated
- [x] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P9` — A kill held past the real kill deadline makes exactly one apply attempt, propagates the kill-period-expired contract error without a successful receipt, and leaves the submitter unslashed
- [x] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P10` — An unrecognized upload send failure rejects with the original error and clears the local disputed marker
- [x] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P11` — An unrecognized upload receipt failure rejects with the original error and clears the local disputed marker
- [x] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P12` — An unrecognized kill send failure rejects with the original error after one apply attempt, without retry or slashing the submitter
- [x] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P13` — An unrecognized kill receipt failure rejects with the original error after one apply attempt, without retry or slashing the submitter
- [x] `UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P14` — a nested forged-inbound proof whose inbound block is at or below the snapshot's inbound head reverts `RaceConditionBlockHeightTooOld`: `killDispute` handles it as a no-op

## UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9

Replay sends funded upfront

- Setup: `dispute(forkId)` with a held fraud proof and `killDispute(dispute)` with a stored proof and an open window on a running peer; a replaying kill refutes a timeout with posted calldata (`TimeoutCalldataPosted`), a non-replaying kill answers a spam dispute (`InvalidDisputeReason`), each also sent as the kill of a kill-and-dispute `multicall`; a replaying kill challenges a self-removal dispute whose state proof ends in an invalid transition (`DisputeInvalidBlockInStateProofApplyFraudProof`); record-only stubs record each send's overrides, scale the chain's `estimateGas` answer (no signer headroom), all of them or only the first `times`, to a fraction or a multiple of the real estimate or leave it real (`stubScaleReplayGasEstimates`), answer the retry's preflight at the caller's limit as passed once (`stubPassReplayPreflight`), record or fail the `getStateTransitionReplayGas` reads, and answer or fail the latest-block read (or answer the replay gas alone, a limit below what the replay needs); the gas usage table counts each mined send, resends included; a dispute whose only fraud proof is a `BlockDoubleSign` proof; a kill-and-dispute `multicall` whose non-replaying kill bundles an invalid-transition fraud proof (four peers); one kill runs on a 6.5M (poker-sized) transition budget
- Oracle: A send whose proof replays a transition carries `gasLimit` = min(estimate + replay gas, `MAX_TRANSACTION_GAS`, latest block gas limit), without the block term when the block read fails, and lands (the disputer or spammer is slashed on a kill); a send whose proofs replay nothing carries the estimate plus the signer's headroom; the plain and calldata uploads carry no `gasLimit`; one read serves every later replaying send; a failed read sends nothing and the next send reads again; a replaying send capped below its need is mined and reverts, is not resent, and rejects: a kill leaves the dispute committed and nobody slashed, a kill-and-dispute `multicall` is followed by the kill sent alone; a retry of a replaying send keeps its capped limit, a non-replaying send's retry takes a fresh estimate; a send whose proofs replay nothing reads neither the replay gas nor the latest block and lands even when the replay-gas read would fail; one replaying proof anywhere in a `multicall` makes the whole send replaying

- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P3` — an upload without fraud proofs (plain or calldata) carries no gas limit and reads no replay gas
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P14` — a dispute whose `multicall` estimate is a fraction of the real one is sent at that estimate plus the replay gas
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P15` — a replaying kill whose `applyDisputeFraudProofs` estimate is a fraction of the real one is sent at that estimate plus the replay gas, is mined, and slashes the disputer
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P10` — a dispute and a later kill share one replay-gas read
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P11` — concurrent replay sends share the one in-flight replay-gas read
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P12` — a rejected replay-gas read on the dispute path sends no dispute, is not kept, and the next dispute reads again and sends
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P13` — a rejected replay-gas read on the kill path sends no kill, is not kept, and the next kill reads again, lands, and slashes the disputer
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P18` — a replaying kill whose estimate plus replay gas exceeds the latest block's gas limit (below `MAX_TRANSACTION_GAS`) is sent with that block's gas limit
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P19` — a replaying kill whose latest-block read fails is sent at its estimate plus the replay gas (below `MAX_TRANSACTION_GAS`), is mined, and slashes the disputer
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P17` — a kill whose stored proof is a `TimeoutCalldataPosted` refutation (a dispute fraud proof that replays the posted block) is sent at its `applyDisputeFraudProofs` estimate plus the replay gas, is mined, slashes the disputer, and removes the timeout dispute's commitment
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P20` — a kill whose stored proof replays no transition (`InvalidDisputeReason`) is sent at its estimate plus the signer's headroom, without the replay gas, reads neither the replay gas nor the latest block, is mined, and slashes the spammer
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P23` — a dispute that kills a spam dispute (`InvalidDisputeReason`, no replay) sends its kill-and-dispute `multicall` at its estimate plus the signer's headroom, without the replay gas, reading neither the replay gas nor the latest block, and the kill lands
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P21` — a replaying kill whose estimate plus replay gas exceeds `MAX_TRANSACTION_GAS` is sent at `MAX_TRANSACTION_GAS`, is mined, and slashes the disputer
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P22` — a replaying kill on a 6.5M transition budget is sent at its estimate plus the replay gas, within `MAX_TRANSACTION_GAS`, is mined, slashes the disputer, and removes the timeout dispute's commitment
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P24` — a dispute that kills a timeout dispute by refuting it with posted calldata (`TimeoutCalldataPosted`, the only replaying proof) sends its kill-and-dispute `multicall` at its estimate plus the replay gas, the kill lands, slashes the disputer, and removes the timeout dispute's commitment
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P25` — a kill whose stored proof is a `DisputeInvalidBlockInStateProofApplyFraudProof` (a state-proof block with an invalid transition) is sent at its estimate plus the replay gas, is mined, and slashes the submitter
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P26` — a dispute whose `multicall` estimate plus replay gas exceeds `MAX_TRANSACTION_GAS` sends the `multicall` at `MAX_TRANSACTION_GAS`
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P27` — a dispute whose `multicall` estimate plus replay gas exceeds the latest block's gas limit (below `MAX_TRANSACTION_GAS`) sends the `multicall` at that block's gas limit
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P28` — a replaying kill capped at the replay gas alone (below its need) is mined once and reverts, is not resent, rejects, leaves the timeout dispute committed, and slashes nobody
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P29` — a replaying kill-and-dispute `multicall` capped at the replay gas alone is mined once and reverts, is not resent, and `dispute` rejects; the kill sent alone reads the block again, lands, slashes the disputer, and removes the timeout dispute's commitment
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P30` — a replaying kill capped at the replay gas alone whose retry preflight passes is resent at the replay gas, not a fresh estimate: both sends revert and the kill rejects
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P31` — a non-replaying kill whose estimate plus headroom runs out of gas is resent at a fresh estimate plus headroom, lands, and slashes the spammer
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P32` — a non-replaying kill lands at its estimate plus the signer's headroom while the replay-gas read would fail, because it never reads it
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P33` — a dispute whose only fraud proof replays nothing (`BlockDoubleSign`) sends its `multicall` at its estimate plus the signer's headroom and reads neither the replay gas nor the latest block
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P34` — a dispute that kills a spam dispute (no replay) and bundles an invalid-transition fraud proof (replays) sends its `multicall` at its estimate plus the replay gas, and the kill lands
- [x] `UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P35` — a replaying kill whose latest-block read fails and whose estimate plus replay gas exceeds `MAX_TRANSACTION_GAS` is sent at `MAX_TRANSACTION_GAS`, is mined, and slashes the disputer

## UNIT-TEST-DISPUTE-MANAGER-7-Q63JZM

Once-per-fork evidence comparison

- Setup: Real committed disputes audited by a running peer whose own dispute initiation is suppressed (so it only audits), with a record-only probe on `shouldAddOwnEvidence` (the audits) and on the builder's evidence comparison inside it (`DisputeBuilder.hasMoreEvidence`, the comparisons) that can fail, partially fail, or hold the next comparison before or after its construction, and that counts the builder `build` runs outside an audit (the builds of `dispute`; a construction that returns the cached result runs none); disputers and non-disputers of one fork; a dispute killed between or during comparisons; an upload that fails once; a reduced result committed; a `dispute` with a kill after a kept comparison; an exiting node (force-exit flag set) that audits
- Oracle: The number and outcome of comparisons and audits per peer, the audits that complete (`onDisputeCommitted`), the auditor's uploads, detached errors, and the peer's own `DisputeCommitted`: zero comparisons for a disputer; one for two audits by a non-disputer; a rejected or partial-data comparison is followed by a new one; a held comparison is shared; after a kill or a reduced result the next request compares again; a dropped comparison settling late does not erase its replacement; no upload without an outcome-changing comparison; `dispute` uploads the compared dispute with no second build while the fork's latest block and the self-removal flag are unchanged, and builds once more for changed dispute inputs or on a kill; extra signatures on the unchanged latest block alone require no rebuild; an exiting node answers yes with no comparison and uploads its self-removal dispute

- [x] `UNIT-TEST-DISPUTE-MANAGER-7-Q63JZM.P1` — a node that already disputed the fork audits another peer's dispute of it and never runs the comparison
- [x] `UNIT-TEST-DISPUTE-MANAGER-7-Q63JZM.P2` — a node that has not disputed the fork audits two disputes of it and runs the comparison once
- [x] `UNIT-TEST-DISPUTE-MANAGER-7-Q63JZM.P3` — a rejected comparison is not kept: that audit fails with the rejection, and the next audit of the fork compares again
- [x] `UNIT-TEST-DISPUTE-MANAGER-7-Q63JZM.P4` — a positive comparison stays positive: after its upload failed, the next audit uploads again without a new comparison
- [ ] `UNIT-TEST-DISPUTE-MANAGER-7-Q63JZM.P5` — a comparison that fails (own construction or the local reduction comparison throws) is not kept: that audit fails with the error, and the next audit of the fork compares again
- [x] `UNIT-TEST-DISPUTE-MANAGER-7-Q63JZM.P6` — a dispute of the fork is killed after a negative comparison: the next audit compares again and, when its own evidence now changes the outcome, uploads its dispute
- [x] `UNIT-TEST-DISPUTE-MANAGER-7-Q63JZM.P7` — the fork's reduced result is committed: the kept comparison is dropped and the next request for the fork compares again
- [x] `UNIT-TEST-DISPUTE-MANAGER-7-Q63JZM.P8` — concurrent audits of one fork share one in-flight comparison: while the first is held the second starts no construction, and both get its answer
- [x] `UNIT-TEST-DISPUTE-MANAGER-7-Q63JZM.P9` — a comparison dropped by a kill while it was held settles later without erasing the replacement comparison's kept answer
- [x] `UNIT-TEST-DISPUTE-MANAGER-7-Q63JZM.P10` — a positive comparison followed by the counter-dispute with the fork's latest block and the self-removal flag unchanged: `dispute` uploads the dispute the comparison built: its `constructDispute` call returns the cached result and runs no second builder `build`
- [x] `UNIT-TEST-DISPUTE-MANAGER-7-Q63JZM.P12` — `dispute` with a kill after a kept positive comparison: the kill does not change the construction inputs, so it runs no builder `build` and uploads, in the kill's multicall, the compared dispute, which lists no kill slash
- [x] `UNIT-TEST-DISPUTE-MANAGER-7-Q63JZM.P13` — an exiting node (force-exit flag set) audits a valid dispute: `shouldAddOwnEvidence` answers yes with no comparison, and the node uploads its self-removal dispute with one build
