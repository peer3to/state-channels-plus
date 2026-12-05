# DisputeManagerFacet.sol

> **Source:** [contracts/V1/StateChannelDiamondProxy/DisputeManagerFacet.sol](../../../../../../../contracts/V1/StateChannelDiamondProxy/DisputeManagerFacet.sol)

## Requirements

- [`REQ-ENFDIS-1-8CSA6B` (Window bookkeeping integrity)](../../../../../specification/enforcement/dispute-window.md#req-enfdis-1-8csa6b)
- [`REQ-ENFDIS-2-VV9FPR` (Bounded participation)](../../../../../specification/enforcement/dispute-window.md#req-enfdis-2-vv9fpr)
- [`REQ-DISPUTE-PIPE-9-TDWQPV` (Existing-window state contributions)](../../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-9-tdwqpv)
- [`REQ-DIS-2-PKVZ7E` (Upload is limited to eligible disputers)](../../../../../specification/disputes/disputes.md#req-dis-2-pkvz7e)
- [`REQ-DIS-3-C4KYSF` (An uploaded dispute records its commitment immediately)](../../../../../specification/disputes/disputes.md#req-dis-3-c4kysf)
- [`REQ-DIS-10-SAHJBN` (Timeout claims MUST satisfy the deadline, linkage, schedule, and existence…)](../../../../../specification/disputes/disputes.md#req-dis-10-sahjbn)
- [`REQ-DIS-13-SNWKMF` (A dispute confirmed by the full on-chain threshold set MUST finalize at upload…)](../../../../../specification/disputes/disputes.md#req-dis-13-snwkmf)
- [`REQ-LIF-4-SW8GVY` (Every initiated dispute runs through the dispute game and produces a canonical…)](../../../../../specification/settlement/lifecycle.md#req-lif-4-sw8gvy)
- [`INV-TRUST-1-6TYWDH` (Every safety-relevant disagreement MUST be resolvable by the chain from…)](../../../../../specification/security/trust-model.md#inv-trust-1-6tywdh)
- [`REQ-TRUST-1-K5PS99` (Version one uses only objective, deterministic, mathematically verifiable…)](../../../../../specification/security/trust-model.md#req-trust-1-k5ps99)
- [`REQ-DATA-1-1KNRQS` (Decoders reject malformed, truncated, trailing, out-of-range, wrong-tag, and…)](../../../../../specification/protocol-model/data-types.md#req-data-1-1knrqs)
- [`REQ-DA-1-NVV85Z` (Block data whose calldata commitment is posted MUST be recoverable from the…)](../../../../../specification/security/data-availability.md#req-da-1-nvv85z)

## UNIT-TEST-DISPUTE-WINDOW-ADMISSION-1-B7XWZB

Conditional admission

- Setup: Call real upload methods with signed inputs; fuzz mode and populated/empty window, holding exact component time boundaries.
- Oracle: Specific rejection leaves creation, last evidence, throttle, hasPosted and commitments unchanged.

- [x] `UNIT-TEST-DISPUTE-WINDOW-ADMISSION-1-B7XWZB.P1` — true rejects an absent window in both upload modes without mutation
- [x] `UNIT-TEST-DISPUTE-WINDOW-ADMISSION-1-B7XWZB.P2` — true rejects a window on another fork
- [x] `UNIT-TEST-DISPUTE-WINDOW-ADMISSION-1-B7XWZB.P3` — true rejects a window on another channel
- [x] `UNIT-TEST-DISPUTE-WINDOW-ADMISSION-1-B7XWZB.P4` — true accepts before deadline in populated and empty-live windows through either upload
- [x] `UNIT-TEST-DISPUTE-WINDOW-ADMISSION-1-B7XWZB.P5` — true rejects at deadline without mutation
- [x] `UNIT-TEST-DISPUTE-WINDOW-ADMISSION-1-B7XWZB.P6` — true rejects after deadline including empty-expired windows
- [x] `UNIT-TEST-DISPUTE-WINDOW-ADMISSION-1-B7XWZB.P7` — true rejects a finalized window
- [x] `UNIT-TEST-DISPUTE-WINDOW-ADMISSION-1-B7XWZB.P8` — false preserves new-window admission
- [x] `UNIT-TEST-DISPUTE-WINDOW-ADMISSION-1-B7XWZB.P9` — false preserves fully-killed expired-window admission

## UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2

Upload bookkeeping

- Setup: Upload through every gate, boundary, reopen, and threshold-shortcut case
- Oracle: Transitions exactly per lifecycle; bounds hold; shortcut force-expires and commits the claimed output

- [ ] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P1` — auditing-flag mismatch revert
- [ ] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P2` — evidence accepted at period edge
- [ ] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P3` — kill refresh
- [ ] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P4` — fully-killed reopen
- [ ] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P5` — threshold shortcut
- [ ] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P6` — throttle boundary
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P7` — auditing-hash mismatch revert
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P8` — disputer-not-sender revert
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P9` — cannot-participate revert
- [ ] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P10` — already-posted revert
- [ ] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P11` — timeout calldata-posted race revert
- [ ] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P12` — previous-producer calldata mismatch race revert
- [ ] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P13` — timeout before min-timestamp race revert
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P14` — window-created-too-early race revert
- [ ] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P15` — evidence rejected past period edge
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P16` — the past-deadline rejection on a populated window reverts `RaceConditionDisputeEvidencePeriodExpired` carrying the window's computed evidence-period end and the strictly later current timestamp as two distinct values
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P18` — anchor hash one block below the inbound head reverts RaceConditionDisputeInboundNotLatest(head, anchor) without mutation, in both upload modes
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P19` — anchor at the inbound head is accepted, in both upload modes
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P20` — a noncanonical encoded dispute reverts with `ErrorNonCanonicalEncoding` on the plain upload, without mutation
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P21` — a noncanonical encoded dispute reverts with `ErrorNonCanonicalEncoding` on the upload with calldata, without mutation
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P22` — an offset-gap encoded dispute reverts with `ErrorNonCanonicalEncoding` on the plain upload, without mutation
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P23` — routed through the deployed diamond, a noncanonical encoded dispute reverts with `ErrorNonCanonicalEncoding` and creates no window
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P24` — an encoded dispute above `maxDisputeUploadBytes` reverts with `ErrorDisputeUploadTooLarge` in both upload modes
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P25` — an encoded dispute at `maxDisputeUploadBytes` uploads in both upload modes
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P26` — a threshold-confirmed dispute that lists every chain-slashed member finalizes at upload: its output is the reduced result and both periods are back-dated
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P27` — a threshold-confirmed dispute that omits one chain-slashed member opens a normal window with no reduced result; `reduce` over it at window end lists every chain-slashed member
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P28` — an unlisted chain slash of a non-member does not keep a threshold-confirmed dispute from finalizing at upload
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P29` — a threshold-confirmed dispute that omits a chain-slashed pending joiner opens a normal window
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P30` — an omitted-data upload with two milestones reverts with `ErrorOmittedAuditingDataMilestoneCount` carrying the fork, the count and the bound of one, without mutation
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P31` — an omitted-data upload with one milestone is accepted
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P32` — an omitted-data upload with an empty proof is accepted
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P33` — a posted-data upload with two milestones is accepted
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P34` — routed through the deployed diamond, an omitted-data upload whose earlier milestone is an inserted hop above the chain anchor without the required signatures reverts with `ErrorOmittedAuditingDataMilestoneCount`; no commitment, nobody slashed
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P35` — routed through the deployed diamond, an omitted-data upload whose earlier milestone repeats an auditor's final block reverts with `ErrorOmittedAuditingDataMilestoneCount`; no commitment, nobody slashed
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P36` — routed through the deployed diamond, an omitted-data upload whose earlier milestone is malformed and wholly below the chain anchor reverts with `ErrorOmittedAuditingDataMilestoneCount`; no commitment, nobody slashed
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P37` — routed through the deployed diamond, an omitted-data upload whose earlier milestone has an undecodable middle block reverts with `ErrorOmittedAuditingDataMilestoneCount`; no commitment, nobody slashed
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P38` — routed through the deployed diamond, an omitted-data upload of an older state with a malformed earlier milestone below the chain anchor reverts with `ErrorOmittedAuditingDataMilestoneCount`; no commitment, nobody slashed
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P39` — routed through the deployed diamond, an omitted-data upload whose earlier milestone is a forged final point signed by two colluders reverts with `ErrorOmittedAuditingDataMilestoneCount`; no commitment, nobody slashed
