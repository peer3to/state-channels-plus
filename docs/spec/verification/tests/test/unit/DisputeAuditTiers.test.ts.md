# DisputeAuditTiers.test.ts

Test file: [test/unit/DisputeAuditTiers.test.ts](../../../../../../test/unit/DisputeAuditTiers.test.ts)

## Overview

The suite audits real disputes from different trusted starts: the auditor's own latest finalized state first, then the chain's walk from its anchor. Cases check which start accepts or rejects a proof, that a failed chain read or a missing local snapshot throws instead of accusing, that history below the verified start is skipped, and the exact proof type and position of each counter. Undecodable blocks and signatures that recover no signer produce a counter and never a crash.

Posted final-state bytes are checked against the final snapshot before the replay starts. Correct bytes start the replay on an auditor that never held that state. Bytes of another state give `DisputeInvalidFinalizedState`, whether or not the auditor holds the real state, and the chain accepts that proof.

Snapshot state-hash tampering uses the shared byzantine harness action.

## Tests

- `U26: the latest locally finalized state verifies the proof -> accepted there, no chain walk, true`: REQ-SP-9-V7XH7J.T7.P1, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P104
- `U27: no locally finalized state -> the chain's walk accepts, true`: REQ-SP-9-V7XH7J.T1.P1, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P24
- `U28 (audit entry): an auditor whose own finalized state is below the chain anchor -> the chain's anchor walk accepts, true`: REQ-SP-9-V7XH7J.T1.P3, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P26
- `U29: every walked tier rejects the proof (the posted snapshot of the last milestone's first block, the base above the auditor's final point, is the genesis) -> invalid at the chain, false + DisputeInvalidStateProof`: REQ-SP-9-V7XH7J.T7.P2, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P105
- `U30: the chain's walk cannot reach the RPC node -> the audit throws it, no proof`: REQ-SP-9-V7XH7J.T7.P4, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P107
- `U31: an unproven earlier hop below the auditor's final point -> the auditor walks from its final point, never reads it, true`: REQ-SP-9-V7XH7J.T7.P5, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P108
- `U32: an unproven prefix above the pending joiner auditor's own final point (chain anchor still the genesis) -> false + DisputeInvalidStateProof whose evidence the chain accepts`: REQ-SP-9-V7XH7J.T7.P6, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P109
- `U42: a hop whose committed snapshot no tier can supply, at a height the auditor holds no block for, with omitted data -> the audit throws, no unsupported counter`: REQ-SP-9-V7XH7J.T7.P7, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P110
- `a valid dispute with omitted data starts its last milestone at a final block the auditors pruned: they hold a later final point and never held that hop's proof -> accepted, no throw, no counter`: REQ-SP-9-V7XH7J.T7.P15, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P181
- `U42 ext: the same hop without its snapshot, followed by a block that does not link to it, with omitted data -> false + DisputeInvalidStateProof pointed at the unlinked block, which the chain accepts`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P182
- `U33/U90: the proof verifies at the first tier, but the dispute names an earlier real state as its latest -> false + DisputeInvalidStateProof`: REQ-DISPUTE-PIPE-2-MJRJV1.T2.P1, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P112
- `U33: the proof verifies at the first tier, but the auditing data is omitted without the omission rule -> false + DisputeLastMilestoneNotFinalAndNoAuditingData`: REQ-DISPUTE-PIPE-2-MJRJV1.T2.P2, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P113
- `U33: the first tier accepts the proof, but the dispute's slash list names an unslashed address -> false + DisputeOnChainSlashesNotSubset`: REQ-DISPUTE-PIPE-2-MJRJV1.T2.P3, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P114
- `U90: posted auditing data names an earlier real snapshot as the latest state -> false + DisputeInvalidStateProof`: REQ-FP-7-4DD0D7.T9.P2, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P115
- `U90: a genesis proof (block zero alone) names a later real snapshot as the latest state -> false + DisputeInvalidStateProof`: REQ-FP-7-4DD0D7.T9.P3, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P116
- `U90: posted auditing data names the real latest snapshot with another state's application-state bytes -> false + DisputeInvalidStateProof`: REQ-FP-7-4DD0D7.T9.P4, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P117
- `U90: a genesis proof (block zero alone) names the genesis snapshot with another state's application-state bytes -> false + DisputeInvalidStateProof`: REQ-FP-7-4DD0D7.T9.P5, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P118
- `U124: posted finalized-state bytes of the state the walk proves, which the auditor never held -> the replay starts from those verified bytes, no accusation, true`: REQ-SP-9-V7XH7J.T7.P8, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P119
- `U124: posted finalized-state bytes of another state at that height, whose real state the auditor never held -> false + DisputeInvalidFinalizedState, which the chain accepts`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P120
- `U124: posted finalized-state bytes of another state at that height, whose real state the auditor holds -> false + DisputeInvalidFinalizedState, which the chain accepts`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P183
- `a genesis proof whose block zero commits the genesis with an earlier timestamp, omitted data -> the chain's walk rejects it, false + DisputeInvalidStateProof at the first step, which the chain accepts`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P184
- `U96/U116: an undecodable block after the last milestone's head, posted auditing data -> false + DisputeInvalidStateProof, no crash`: REQ-SP-9-V7XH7J.T1.P6, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P29
- `U96/U116: an undecodable block after the anchor of an anchored last milestone, omitted auditing data -> false + DisputeInvalidStateProof, no crash`: REQ-SP-9-V7XH7J.T1.P7, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P30
- `U96: a tail block whose author signature is another participant's real signature over it, audited by a participant that missed the tail -> false + DisputeInvalidBlockStructure at that block, no crash, nothing of the tail stored`: REQ-SP-9-V7XH7J.T7.P10, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P121
- `U96: the last milestone's first block carries a confirmation signature that recovers no signer, audited by a participant that missed the tail -> false + DisputeInvalidStateProof, no crash, nothing of the tail stored`: REQ-SP-9-V7XH7J.T7.P11, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P122
- `U96: an undecodable inner block of a milestone wholly below the chain anchor -> skipped history, true`: REQ-SP-9-V7XH7J.T1.P8, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P31
- `U88: a fault right after the chain anchor, audited by an auditor on its own finalized state and by one on the chain tier, after pruning below the anchor -> both challenge last-milestone position 1`: REQ-SP-9-V7XH7J.T7.P12, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P123
- `U88: an invalid block below the chain anchor inside one genesis-linked last milestone -> the chain tier replays from the anchor; neither auditor challenges, true`: REQ-SP-9-V7XH7J.T7.P13, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P124
- `U88: the chain anchor in the middle of the last milestone, an invalid block before it and a fault after it -> both auditors challenge the fault's position, never the protected block`: REQ-SP-9-V7XH7J.T7.P14, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P125
- `an invalid block below the chain anchor, audited by an auditor whose own finalized state is below it -> the chain tier replays from the anchor's verified state, no accusation, true`: REQ-SP-9-V7XH7J.T1.P9, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P32
- `the same run with a fault after the chain anchor, audited on the chain tier -> the chain tier's replay accuses, at the fault's position`: REQ-SP-9-V7XH7J.T1.P10, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P33
