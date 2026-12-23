# UtilityFacet.sol

> **Source:** [contracts/V1/StateChannelDiamondProxy/UtilityFacet.sol](../../../../../../../contracts/V1/StateChannelDiamondProxy/UtilityFacet.sol)

## Requirements

- [`REQ-ENFPROOF-2-YZDCXM` (Deduplicated threshold counting)](../../../../../specification/enforcement/proof-verification.md#req-enfproof-2-yzdcxm)
- [`INV-ENFPROOF-1-DR1N9B` (Side-effect-free verification)](../../../../../specification/enforcement/proof-verification.md#inv-enfproof-1-dr1n9b)
- [`REQ-CONTRACT-ARCH-1-9W5390` (Stable external boundary)](../../../../../specification/enforcement/contracts.md#req-contract-arch-1-9w5390)
- [`REQ-LIF-8-2HDG3A` (Enumerable open-channel lifecycle)](../../../../../specification/settlement/lifecycle.md#req-lif-8-2hdg3a)
- [`REQ-CONTRACT-ARCH-4-FZ3CJE` (Upgrade and deployment integrity)](../../../../../specification/enforcement/contracts.md#req-contract-arch-4-fz3cje)
- [`REQ-ENFSM-1-DKJCY2` (Injected context, bounded gas)](../../../../../specification/enforcement/execution-and-consumer.md#req-enfsm-1-dkjcy2)
- [`REQ-DIS-12-AXY60R` (Posted auditing data MUST carry an outbound run that, cut at the current…)](../../../../../specification/disputes/disputes.md#req-dis-12-axy60r)
- [`INV-MIRROR-1-VAF778` (Single implementation)](../../../../../specification/enforcement/local-mirror.md#inv-mirror-1-vaf778)
- [`REQ-SP-7-70EMAT` (In the retained region, verification checks consecutive heights, hash links,…)](../../../../../specification/disputes/state-proofs.md#req-sp-7-70emat)
- [`REQ-DATA-1-1KNRQS` (Decoders reject malformed, truncated, trailing, out-of-range, wrong-tag, and…)](../../../../../specification/protocol-model/data-types.md#req-data-1-1knrqs)
- [`REQ-DIS-17-YXP422` (An upload is refused when its encoded dispute is larger than 50,016 bytes,…)](../../../../../specification/disputes/disputes.md#req-dis-17-yxp422)

## UNIT-TEST-UTILITY-FACET-1-ER4P0V

Threshold and shape predicates

- Setup: Verify thresholds with dup/malleated/missing signers; decode valid/invalid blocks, including alias-offset and huge-length inputs, under a gas-limit sweep; shape predicates at boundaries
- Oracle: Dedup counting exact; malleability never double-counts; decode failures classified; an under-funded decode reverts `ErrorBlockDecodeOutOfGas`, never a verdict; canonical shapes fit the budget

- [x] `UNIT-TEST-UTILITY-FACET-1-ER4P0V.P1` — dup signer once
- [ ] `UNIT-TEST-UTILITY-FACET-1-ER4P0V.P2` — malleated signature
- [x] `UNIT-TEST-UTILITY-FACET-1-ER4P0V.P3` — missing member
- [x] `UNIT-TEST-UTILITY-FACET-1-ER4P0V.P4` — tryDecode valid block
- [ ] `UNIT-TEST-UTILITY-FACET-1-ER4P0V.P5` — genesis-shape predicate
- [x] `UNIT-TEST-UTILITY-FACET-1-ER4P0V.P6` — extra member
- [x] `UNIT-TEST-UTILITY-FACET-1-ER4P0V.P7` — tryDecode invalid block
- [ ] `UNIT-TEST-UTILITY-FACET-1-ER4P0V.P8` — snapshot-ordering predicate
- [x] `UNIT-TEST-UTILITY-FACET-1-ER4P0V.P9` — `retrieveSignerAddresses` maps a signature that fails to recover to `address(0)` in its own slot and keeps the other signers in submission order
- [x] `UNIT-TEST-UTILITY-FACET-1-ER4P0V.P10` — `retrieveSignerAddresses` on an empty signature list returns an empty signer set
- [x] `UNIT-TEST-UTILITY-FACET-1-ER4P0V.P12` — `verifyOutboundRunAboveAnchor` returns invalid, without a revert, for a linked run whose forged message balance overflows the withdrawal sum, and valid for the same run with the genuine block
- [x] `UNIT-TEST-UTILITY-FACET-1-ER4P0V.P13` — `verifyOutboundRunAboveAnchor` returns invalid, without a revert, when the upper snapshot's outbound head points to an overflowing block right above the anchor, and returns that block as the part above the anchor
- [x] `UNIT-TEST-UTILITY-FACET-1-ER4P0V.P14` — `decodeBlock` accepts canonical block bytes with exact fields and re-encodes them byte-identically
- [x] `UNIT-TEST-UTILITY-FACET-1-ER4P0V.P15` — `decodeBlock` rejects decodable noncanonical encodings with `ErrorNonCanonicalEncoding` and malformed bytes with an ordinary revert
- [x] `UNIT-TEST-UTILITY-FACET-1-ER4P0V.P16` — `tryDecodeBlock` reports canonical bytes true with exact fields and every noncanonical or malformed input false with the default block
- [x] `UNIT-TEST-UTILITY-FACET-1-ER4P0V.P17` — `tryDecodeBlock` reverts `ErrorBlockDecodeOutOfGas` when its failed decode leaves the caller at most 1/64 of its gas, decodes the same block with full gas, and decodes a block that completes inside less than its budget
- [x] `UNIT-TEST-UTILITY-FACET-1-ER4P0V.P18` — `tryDecodeBlock` returns false for a malformed block whose length field runs past its bytes, within bounded gas
- [x] `UNIT-TEST-UTILITY-FACET-1-ER4P0V.P19` — `tryDecodeBlock` returns false for an alias-offset block within its budget
- [x] `UNIT-TEST-UTILITY-FACET-1-ER4P0V.P20` — every calibrated canonical worst-case shape decodes within its budget with 25% to spare

## UNIT-TEST-UTILITY-FACET-3-VYANPT

Replay gas estimate

- Setup: Send a funded timeout refutation through the deepest path that replays a state transition, the upload multicall, on a budget large enough that a missing frame's 1/64 exceeds the estimate's slack
- Oracle: The refutation attached with the transition cost plus `getStateTransitionReplayGas` kills the dispute

- [x] `UNIT-TEST-UTILITY-FACET-3-VYANPT.P1` — the refutation inside the upload multicall on a 32M budget is funded

## UNIT-TEST-UTILITY-FACET-4-FQS5FG

Local pure checks

- Setup: Call `hasDisputeReason`, `isDisputeInboundAnchorBehindLatestState` and `isBlockAuthorParticipant` on the UtilityFacet the runtime deploys into its local VM, over factory-built disputes, snapshots and blocks
- Oracle: Each entry answers as the free function it forwards to, for one case that holds and one that does not; every name the runtime's binding offers is `pure` in the generated ABI

- [x] `UNIT-TEST-UTILITY-FACET-4-FQS5FG.P1` — `hasDisputeReason` holds for a self-removal dispute
- [x] `UNIT-TEST-UTILITY-FACET-4-FQS5FG.P2` — `hasDisputeReason` does not hold for a dispute with no timeout, slash, self-removal, forced inbound or window requirement
- [x] `UNIT-TEST-UTILITY-FACET-4-FQS5FG.P3` — `isDisputeInboundAnchorBehindLatestState` holds when the dispute's inbound height is below the snapshot's
- [x] `UNIT-TEST-UTILITY-FACET-4-FQS5FG.P4` — `isDisputeInboundAnchorBehindLatestState` does not hold for the snapshot's own inbound height and hash
- [x] `UNIT-TEST-UTILITY-FACET-4-FQS5FG.P5` — `isBlockAuthorParticipant` holds for a block authored by a participant of the previous snapshot
- [x] `UNIT-TEST-UTILITY-FACET-4-FQS5FG.P6` — `isBlockAuthorParticipant` does not hold for an author in neither snapshot
- [x] `UNIT-TEST-UTILITY-FACET-4-FQS5FG.P7` — every check the runtime's binding offers is a `pure` function of the UtilityFacet ABI, so the binding offers nothing that reads storage

## UNIT-TEST-UTILITY-FACET-2-89EC3Q

Delegatecalled proxy-storage views

- Setup: Read each view through the deployed manager address on a channel with known participants, deposits, slashes, dispute windows and posted calldata; also read the same selectors directly on the facet deployment
- Oracle: Values read through the manager equal the manager's stored state and match what the equivalent internal produces; reading directly on the facet address observes the facet's own empty storage rather than the manager's; no view mutates state

- [ ] `UNIT-TEST-UTILITY-FACET-2-89EC3Q.P1` — participant sets (snapshot, pending, union) through the manager
- [ ] `UNIT-TEST-UTILITY-FACET-2-89EC3Q.P2` — slashed set, `isParticipantSlashedOnChain` and the up-to-timestamp variant
- [ ] `UNIT-TEST-UTILITY-FACET-2-89EC3Q.P3` — snapshot, channel balance and `isChannelOpen` before and after opening
- [ ] `UNIT-TEST-UTILITY-FACET-2-89EC3Q.P4` — the five timing values and `getAllTimes` against the constructor's sentinels
- [ ] `UNIT-TEST-UTILITY-FACET-2-89EC3Q.P5` — calldata commitment and `hasInboundMessageBlock` for present and absent entries
- [ ] `UNIT-TEST-UTILITY-FACET-2-89EC3Q.P6` — dispute-window commitments, creation timestamp, reduced result and `isForkDisputed` for a disputed and an undisputed fork
- [ ] `UNIT-TEST-UTILITY-FACET-2-89EC3Q.P7` — `isKillPeriodExpired`/`isReduceChallengePeriodExpired` on both sides of their deadlines
- [ ] `UNIT-TEST-UTILITY-FACET-2-89EC3Q.P8` — `verifyOutboundMessageBlocks`/`pruneOutboundMessageBlocks` on a linked and a broken chain
- [ ] `UNIT-TEST-UTILITY-FACET-2-89EC3Q.P9` — the same selector read directly on the facet deployment returns the facet's empty storage, not the manager's
- [x] `UNIT-TEST-UTILITY-FACET-2-89EC3Q.P10` — `isUncommittedInboundMessageBlock` through the manager after a same-fork prune: false for a pruned block below the snapshot's inbound head, for the kept head itself and for a stored block above it; true for a fabricated block above it
- [x] `UNIT-TEST-UTILITY-FACET-2-89EC3Q.P11` — `getMaxMilestoneBlocks` returns 32
- [x] `UNIT-TEST-UTILITY-FACET-2-89EC3Q.P12` — `getMaxEncodedDisputeBytes` returns 50,016
- [x] `UNIT-TEST-UTILITY-FACET-2-89EC3Q.P13` — `getBlockTimestamp` in one `multicall` with a status read returns the chain time of that status
- [x] `UNIT-TEST-UTILITY-FACET-2-89EC3Q.P14` — `isUncommittedInboundMessageBlock` is false for a closed channel
- [x] `UNIT-TEST-UTILITY-FACET-2-89EC3Q.P15` — `getStateSnapshotAndForkDispute` returns the snapshot and false for an undisputed snapshot fork
- [x] `UNIT-TEST-UTILITY-FACET-2-89EC3Q.P16` — `getStateSnapshotAndForkDispute` returns true for a disputed snapshot fork
- [x] `UNIT-TEST-UTILITY-FACET-2-89EC3Q.P17` — `getStateSnapshotAndForkDispute` returns false when only another fork is disputed
- [x] `UNIT-TEST-UTILITY-FACET-2-89EC3Q.P18` — `getStateSnapshotAndForkDispute` returns false when only another channel has a dispute on the same fork
- [x] `UNIT-TEST-UTILITY-FACET-2-89EC3Q.P19` — `getStateSnapshotAndForkDispute` returns an empty snapshot and false for an unopened channel
