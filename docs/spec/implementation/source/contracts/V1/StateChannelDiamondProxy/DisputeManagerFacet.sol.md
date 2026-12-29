# DisputeManagerFacet.sol

> **Source:** [contracts/V1/StateChannelDiamondProxy/DisputeManagerFacet.sol](../../../../../../../contracts/V1/StateChannelDiamondProxy/DisputeManagerFacet.sol)

## Requirements

- [`REQ-ENFDIS-3-04V0Y9` (Dispute-window deadline event)](../../../../../specification/enforcement/dispute-window.md#req-enfdis-3-04v0y9)
- [`REQ-ENFDIS-1-8CSA6B` (Window bookkeeping integrity)](../../../../../specification/enforcement/dispute-window.md#req-enfdis-1-8csa6b)
- [`REQ-ENFDIS-2-VV9FPR` (Bounded participation)](../../../../../specification/enforcement/dispute-window.md#req-enfdis-2-vv9fpr)
- [`REQ-DISPUTE-PIPE-9-TDWQPV` (Existing-window state contributions)](../../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-9-tdwqpv)
- [`REQ-DIS-2-PKVZ7E` (Upload is limited to dispute-eligible senders)](../../../../../specification/disputes/disputes.md#req-dis-2-pkvz7e)
- [`REQ-DIS-3-C4KYSF` (An uploaded dispute records its commitment immediately)](../../../../../specification/disputes/disputes.md#req-dis-3-c4kysf)
- [`REQ-DIS-10-SAHJBN` (Timeout claims MUST satisfy the deadline, linkage, schedule, and existence…)](../../../../../specification/disputes/disputes.md#req-dis-10-sahjbn)
- [`REQ-LIF-4-SW8GVY` (Every initiated dispute runs through the dispute game and produces a canonical…)](../../../../../specification/settlement/lifecycle.md#req-lif-4-sw8gvy)
- [`INV-TRUST-1-6TYWDH` (Every safety-relevant disagreement MUST be resolvable by the chain from…)](../../../../../specification/security/trust-model.md#inv-trust-1-6tywdh)
- [`REQ-TRUST-1-K5PS99` (Version one uses only objective, deterministic, mathematically verifiable…)](../../../../../specification/security/trust-model.md#req-trust-1-k5ps99)
- [`REQ-DATA-1-1KNRQS` (Decoders reject malformed, truncated, trailing, out-of-range, wrong-tag, and…)](../../../../../specification/protocol-model/data-types.md#req-data-1-1knrqs)
- [`REQ-DIS-17-YXP422` (An upload is refused when its encoded dispute is larger than 50,016 bytes,…)](../../../../../specification/disputes/disputes.md#req-dis-17-yxp422)
- [`REQ-FP-5-ZXW0J5` (A dispute may list any subset of recorded slashes)](../../../../../specification/disputes/fraud-proofs.md#req-fp-5-zxw0j5)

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

- Setup: Upload through every gate, size limit, boundary, reopen, and threshold-shortcut case
- Oracle: Transitions exactly per lifecycle; bounds hold; the shortcut force-expires the window, commits the claimed output and neither checks nor starts the throttle; a listed slash that is not on chain is refused

- [ ] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P1` — auditing-flag mismatch revert
- [ ] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P2` — evidence accepted at period edge
- [ ] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P3` — kill refresh
- [ ] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P4` — fully-killed reopen
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P5` — threshold shortcut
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
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P24` — a threshold-final upload keeps the earlier commitments and their markers until the cleanup
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P25` — a last milestone of exactly 32 blocks uploads
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P26` — a last milestone of 33 blocks reverts `ErrorMilestoneTooLong` in both upload modes
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P27` — an earlier milestone of 33 blocks reverts `ErrorMilestoneTooLong` naming its index
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P28` — a canonical encoded dispute of exactly 50,016 bytes uploads
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P29` — trailing bytes up to the size limit revert `ErrorNonCanonicalEncoding`
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P30` — an encoded dispute one byte above the size limit reverts `ErrorDisputeTooLarge`
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P31` — the next canonical size above the limit reverts `ErrorDisputeTooLarge` in both upload modes
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P32` — a threshold-final upload is accepted during the sender's active throttle
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P33` — a threshold-final upload does not start the throttle
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P34` — a non-final upload during the active throttle is refused
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P35` — a threshold-final upload keeps the throttle of an earlier non-final upload
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P36` — a listed slash with no slash on chain reverts `RaceConditionOnChainSlashes`
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P37` — one listed slash that the chain does not hold reverts `RaceConditionOnChainSlashes`
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P38` — listed slashes equal to the chain set are accepted
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P39` — listed slashes that are a strict subset of the chain set are accepted
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P40` — a dispute without listed slashes is accepted when the chain holds slashes
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P41` — a refused slash claim is accepted after the chain records the slash
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P42` — a forced upload that denies the predecessor's post is refused
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P43` — a forced upload that claims a missing predecessor post is refused
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P44` — a forced upload over the writer's post is refused before its minimum timestamp and accepted at it
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P45` — an upload with the honest minimum timestamp is refused in the deadline's second and valid in the next
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P46` — a forced upload into a window created at the deadline is refused
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P47` — a window opened at the timed-out writer's chain point: an honest timeout is refused, and one with a false minimum is accepted and killed
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P48` — a threshold-final upload overrides a contradicting ordinary dispute in the window
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P49` — a dispute that lacks one required signature is ordinary: its window runs
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P50` — a second threshold-final dispute with the same output is refused
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P51` — a fraud proof and a threshold-final dispute without the slashed signature finalize in one transaction
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P52` — a threshold-final dispute is refused for a moved inbound head
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P53` — a second copy of a threshold-final dispute is refused
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P54` — a threshold-final dispute is refused for an early timeout
- [x] `UNIT-TEST-DISPUTE-MANAGER-FACET-1-B4KKY2.P55` — a threshold-final dispute is refused for a listed slash that is not on chain
