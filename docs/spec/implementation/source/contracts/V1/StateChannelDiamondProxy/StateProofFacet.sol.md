# StateProofFacet.sol

> **Source:** [contracts/V1/StateChannelDiamondProxy/StateProofFacet.sol](../../../../../../../contracts/V1/StateChannelDiamondProxy/StateProofFacet.sol)

## Requirements

- [`INV-ENFPROOF-1-DR1N9B` (Side-effect-free verification)](../../../../../specification/enforcement/proof-verification.md#inv-enfproof-1-dr1n9b)
- [`REQ-ENFPROOF-1-RH4WEM` (Single verification authority)](../../../../../specification/enforcement/proof-verification.md#req-enfproof-1-rh4wem)
- [`REQ-ENFPROOF-3-EEDR2Y` (Falsifying detail on failure)](../../../../../specification/enforcement/proof-verification.md#req-enfproof-3-eedr2y)
- [`REQ-SP-3-SP1JG4` (A membership hop requires signatures from the union of the previous…)](../../../../../specification/disputes/state-proofs.md#req-sp-3-sp1jg4)
- [`REQ-SP-4-NCSEX4` (An empty milestone list represents fork genesis only)](../../../../../specification/disputes/state-proofs.md#req-sp-4-ncsex4)
- [`REQ-SP-5-MTE4RV` (The final block of the last milestone commits the latest claimed state)](../../../../../specification/disputes/state-proofs.md#req-sp-5-mte4rv)
- [`REQ-SP-7-70EMAT` (In the retained region, verification checks consecutive heights, hash links,…)](../../../../../specification/disputes/state-proofs.md#req-sp-7-70emat)
- [`REQ-FIN-3-9P9J4Q` (A signature on block B is also an indirect vote for every ancestor of B on the…)](../../../../../specification/protocol-model/finality.md#req-fin-3-9p9j4q)
- [`REQ-FIN-7-RTZWQZ` (The threshold is unanimous over the _relevant participant set_)](../../../../../specification/protocol-model/finality.md#req-fin-7-rtzwqz)
- [`REQ-FIN-4-ZFDDS6` (Consequently, in a channel with N participants, N consecutive blocks authored…)](../../../../../specification/protocol-model/finality.md#req-fin-4-zfdds6)
- [`REQ-DIS-12-AXY60R` (Posted auditing data MUST carry an outbound run that, cut at the current…)](../../../../../specification/disputes/disputes.md#req-dis-12-axy60r)
- [`REQ-FP-7-4DD0D7` (A valid dispute fraud proof applied within the kill period kills the committed…)](../../../../../specification/disputes/fraud-proofs.md#req-fp-7-4dd0d7)
  Partial: `isDisputeConflictingWithFinalState` refuses a conflict whose agreed block B the sender cannot name with a snapshot B commits, so a sender that holds no snapshot of any block of the dispute's last milestone cannot kill at its final point's height; it reads B's inbound, so a JOIN consumed after B and at or below the conflicting block does not refuse ([`FIND-PRUNE-MILESTONE-1-5E7X27`](../../../../../audit/open-findings.md#find-prune-milestone-1-5e7x27)).
- [`REQ-FP-10-2FZ8GT` (Two conflicting final histories)](../../../../../specification/disputes/fraud-proofs.md#req-fp-10-2fz8gt)

## UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR

Proof predicates

- Setup: Verify valid/manipulated proofs across anchors, hops and last-milestone tails
- Oracle: Valid proofs verify; each manipulation rejects with actionable detail; genesis and matching-anchor exceptions preserved

- [ ] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P1` — valid milestone chain
- [ ] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P2` — membership-hop threshold met
- [ ] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P3` — suffix linkage break
- [ ] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P4` — first-invalid at first block
- [ ] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P6` — below-snapshot skips
- [ ] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P7` — membership-hop threshold missed
- [ ] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P8` — suffix signature break
- [ ] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P9` — first-invalid mid-chain
- [ ] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P10` — first-invalid at last block
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P11` — every milestone below the threshold confirms only the threshold snapshot, never a newer one
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P12` — The first block of a last milestone that starts below the matching anchor is ineligible for a block-specific challenge
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P13` — The matching anchor position in the last milestone is ineligible for a block-specific challenge
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P14` — The first position after the matching anchor in the last milestone is eligible for a block-specific challenge
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P15` — A later position in the retained last-milestone tail is eligible for a block-specific challenge
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P16` — A position at the last milestone length is ineligible for a block-specific challenge
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P17` — Unfinalized genesis-linked block zero is eligible for a block-specific challenge
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P18` — Threshold-final genesis-linked block zero is still eligible for a block-specific challenge
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P19` — A block-zero resulting anchor protects position zero while position one remains eligible
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P20` — An anchor-only last milestone has no eligible position at its first block or immediately beyond it
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P21` — A one-block nonzero threshold-final last milestone has no eligible position at its first block or immediately beyond it
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P22` — A step challenge whose supplied auditing data differs from the committed hash returns false
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P23` — A step challenge identifies undecodable retained milestone bytes as invalid without reverting
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P24` — Latest-state verification returns false for an undecodable latest block without reverting
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P25` — A milestone walk over undecodable retained bytes returns invalid with snapshotMismatch false
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P26` — Standalone milestone finality returns false and a zero final hash for undecodable block bytes
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P27` — A step challenge against a decodable authentic genesis-linked block-zero control finds no fault
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P28` — Latest-state verification accepts a decodable authentic block committing the claimed latest snapshot
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P29` — A milestone walk accepts the decodable genesis-linked block-zero control with snapshotMismatch false
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P30` — Standalone milestone finality accepts the authentic block-zero control when its author is the entire supplied threshold set, returning the latest snapshot hash
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P84` — `isDisputeOutboundRunInvalid` judges a committed run whose block keeps its predecessor and height but carries a `MaxUint256` message balance invalid without reverting, so the counter kills the dispute.
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P85` — `isDisputeOutboundRunInvalid` judges a committed run invalid without reverting when the latest state (signed only by its author) has its outbound head at an overflowing block right above the anchor, so the counter kills the dispute.
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P86` — `isDisputeFinalPointRegression` rejects a supplied snapshot whose hash is not the agreed block's commitment
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P88` — `isDisputeConflictingWithFinalState` takes the fork's start state, not an unfinalized block zero, as the latest finalized point under a genesis start, and kills
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P89` — `isDisputeConflictingWithFinalState` compares a final block zero's inbound under a genesis start and rejects a final point that consumed fewer inbound blocks, whose extra blocks hold a JOIN outside the final point's participants
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P91` — `isDisputeConflictingWithFinalState` reads an agreed-block inbound hash that is neither stored nor the anchor's head as below the anchor's head: no extra inbound blocks refuse the kill
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P92` — `isDisputeFinalPointRegression` kills when the final point's extra inbound blocks hold only a top-up of a participant of the agreed block
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P93` — `isDisputeConflictingWithFinalState` is not refused by an agreed block whose extra inbound blocks hold only a top-up of a participant of the final point
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P96` — `isDisputeFinalPointRegression` answers false when the agreed block does not decode
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P97` — `isDisputeFinalPointRegression` answers false when the agreed block belongs to another fork
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P104` — a regression kill whose final proof walks an unstored inbound block reverts with `ErrorInboundMessageBlockNotStored`
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P105` — a conflict kill whose final proof walks an unstored inbound block reverts with `ErrorInboundMessageBlockNotStored`
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P106` — `isDisputeConflictingWithFinalState` with a final proof whose hop snapshot names another height than its block returns false
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P107` — `isDisputeFinalPointRegression` with a final proof whose last hop snapshot names a lower height than its block returns false
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P108` — `isStateProofStepInvalid` judges a hop whose snapshot names another height than its block invalid at that step
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P109` — `isDisputeFinalPointRegression` reads an agreed-block inbound head pruned below the anchor as below the anchor's head and kills
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P110` — `isDisputeFinalPointRegression` answers false for an agreed block after the first block that one member signed with no block linked after it
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P111` — `isDisputeFinalPointRegression` proves an agreed block after the first block final by the signatures on the next linked block, without the first block's snapshot
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P112` — `isDisputeFinalPointRegression` proves the agreed block's hop from `previousSnapshot` when the last milestone follows another milestone
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P113` — `isDisputeFinalPointRegression` answers false when `previousSnapshot` is not the one the previous milestone's first block commits
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P114` — `isDisputeFinalPointRegression` answers false for a tail block of the run holding the anchor that is not threshold-final
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P115` — `isDisputeFinalPointRegression` answers false when the agreed block's hop from the anchor consumes an inbound run the chain does not store
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P116` — `isDisputeConflictingWithFinalState` reads the anchor's inbound head, not the supplied agreed snapshot, when the last milestone holds the chain anchor, kills at a block of that run and counts S from that block
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P117` — `isDisputeConflictingWithFinalState` kills at a forged block of an omitted-data run whose first block, a hop below the final point, is named as the agreed block with its snapshot
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P118` — `isDisputeFinalPointRegression` answers false when the agreed block is the anchor block of the run holding the anchor
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P119` — `isDisputeConflictingWithFinalState` reads the anchor's inbound head, not a supplied agreed snapshot past a later JOIN, when the anchor block is the last milestone's first block, and kills
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P120` — `isDisputeConflictingWithFinalState` rejects a supplied agreed snapshot that the agreed block does not commit, also when it consumed fewer inbound blocks than the real one
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P121` — `isDisputeConflictingWithFinalState` answers false when the first block of the dispute's last milestone does not decode
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P122` — `isDisputeConflictingWithFinalState` answers false when the first block of the dispute's last milestone belongs to another fork
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P123` — `isDisputeConflictingWithFinalState` answers false under a genesis start when block zero of the last milestone does not walk from the genesis
- [x] `UNIT-TEST-STATE-PROOF-FACET-1-JSB4SR.P124` — `isDisputeConflictingWithFinalState` refuses a conflict that holds with the first block when the named agreed block above it consumed a JOIN outside the final point's participants
