# DisputeReplayPersistence.test.ts

Test file: [test/unit/DisputeReplayPersistence.test.ts](../../../../../../test/unit/DisputeReplayPersistence.test.ts)

## Overview

Replays dispute evidence with explicit predecessor state. Checks that a replay stores no block, snapshot or state, that its latest point is the dispute's audit result, and that live membership, force-join scheduling and view remain unchanged. The audit cases check that unexecuted support is never stored, that a side dispute's replay leaves nothing for the honest tail to conflict with, and that each reader of an audited head (the final-dispute latest snapshot and state, and reduce data) finds it in that dispute's audit result; those readers are staged on a lagging participant, whose audited head lies above the dispute's final point, so the proof's merge installs nothing. A blind pending auditor that audits a threshold-final head above its own final point, its state posted, holds the audit result and, through the merge of the accepted proof, the head's state. The lagging-auditor cases stage a participant that dropped the tail, audit the window's dispute with omitted and with posted auditing data, and audit a second dispute of the same head in the same window. Expected blocks and snapshots come from the disputer's own history or the forged dispute, not from the auditor's store.

One pending-auditor case audits a dispute cut to the chain anchor block alone, its auditing data
omitted, at an auditor that lacks the anchor state: the audit result holds the anchor snapshot and
no state.

## Tests

- `U40: a participant auditor that missed the unfinalized tail replays it from its finalized state -> true; no replayed block or state is stored, the latest state is the audit result`: REQ-SP-10-JMVHTB.T2.P1, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P35
- `U40: a pending-participant auditor that missed the unfinalized tail replays it from its finalized state -> true; no replayed block, snapshot or state is stored, the latest snapshot and state are the audit result`: REQ-SP-10-JMVHTB.T2.P2, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P36
- `U64: the replay reaches a state newer than the auditor's view -> the view stays where it was and no replayed block is stored`: REQ-SP-10-JMVHTB.T2.P3, UNIT-TEST-BLOCK-COMMIT-SERVICE-1-V6TP9S.P7
- `U119: after the replay the auditor's own dispute still ends at its view and the replayed latest state is the audit result, no replayed block is stored; a live peer's own dispute ends at its latest state`: REQ-SP-10-JMVHTB.T2.P4, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P10
- `U119 control: the same cut-off peer, reconnected, progresses live instead of replaying -> its own dispute ends at its latest active state, and it signs the new block`: REQ-SP-10-JMVHTB.T2.P5, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P11
- `U62: a tail block fails its replay -> it is not stored as replayed, and auditing again replays and rejects it again`: REQ-SP-9-RNXP56.T2.P1, UNIT-TEST-BLOCK-INGEST-1-JV64AS.P10
- `U63: the failing tail block also appears in an earlier milestone of the proof -> its replay still runs and fails at its last-milestone position, nothing of it is stored`: REQ-SP-9-RNXP56.T2.P2, UNIT-TEST-BLOCK-INGEST-1-JV64AS.P11
- `U91: dispute replay fails internally at the second tail block after the first replayed -> the audit throws, no counter; neither the failed block nor the first replayed one is stored`: REQ-SP-9-RNXP56.T2.P3, UNIT-TEST-BLOCK-INGEST-1-JV64AS.P12
- `U91: sync replay fails internally at the second tail block after the first replayed -> the sync throws, the responder is not blacklisted, the failed block is not stored`: REQ-SP-9-RNXP56.T2.P4, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P41
- `U87: the replayed tail consumes the pending auditor's JOIN and seats it -> the replay stores no block, its latest state is the audit result, the auditor stays PENDING_PARTICIPANT with its view and force-join state unchanged`: REQ-SP-10-JMVHTB.T2.P6, UNIT-TEST-BLOCK-COMMIT-SERVICE-1-V6TP9S.P8
- `U87: the dispute's blocks leave the pending auditor's JOIN unconsumed -> the latest state is the audit result, the auditor stays PENDING_PARTICIPANT with its force-join state unchanged and its view moved to the proof's final point`: REQ-SP-10-JMVHTB.T2.P7, UNIT-TEST-BLOCK-COMMIT-SERVICE-1-V6TP9S.P9
- `U135: a dispute carrying a forged block above its tail is audited, then the honest dispute whose tail replays the real block there → the honest dispute is valid with no counter, and neither the real nor the forged block is stored`: REQ-SP-10-JMVHTB.T2.P8
- `U135: the honest dispute is audited first, then the dispute carrying a forged block at its tail height → no block is stored at that height, a second audit of the honest dispute stays valid with no counter`: REQ-SP-10-JMVHTB.T2.P17
- `U143: a dispute carrying a block forged by the honest tail block's own author is audited, then the honest dispute → the honest dispute is valid with no dispute counter and no replayed block is stored`: REQ-SP-10-JMVHTB.T2.P9
- `a side dispute replays a re-signed copy of the honest tail block at a free height, then the honest dispute replays the real block there → the side replay leaves no block there, the honest dispute is valid with no dispute counter and no proof against the real block's author, and the honest latest state is the audit result`: REQ-SP-10-JMVHTB.T2.P10
- `a lagging participant audits the window's dispute with omitted auditing data → true; no replayed block, snapshot or state is stored, the head's snapshot and state are the audit result, and the window's reduce data is found`: REQ-SP-10-JMVHTB.T2.P19
- `a lagging participant audits the window's dispute with posted auditing data → true; no replayed block, snapshot or state is stored, the head's snapshot and state are the audit result, and the window's reduce data is found`: REQ-SP-10-JMVHTB.T2.P20
- `two audits in one window: the lagging participant audits the window's dispute, then a second dispute of the same head → both true with no counter; nothing replayed is stored, the head's state is an audit result, and the window's reduce data is found`: REQ-SP-10-JMVHTB.T2.P21
- `control: another author's block as the auditor's executed block, at the height the honest dispute's tail replays → that block is agreed history: the linked conflict stores a dispute counter, false`: REQ-BLOCK-PIPE-2-PCXNT6.T2.P15
- `a threshold-final head an audit verified above the auditor's final point, its state posted → the audit result holds the snapshot and the state, and the merge of the proof installs the head's state`: REQ-SP-10-JMVHTB.T2.P11
- `a head an audit kept only as its audit result → that dispute's latest snapshot and state for a final dispute are the head's`: REQ-SP-10-JMVHTB.T2.P13
- `the window reduces to a head the auditor kept only as its audit result → its reduce data is found`: REQ-SP-10-JMVHTB.T2.P15
- `a dispute whose last milestone is only the chain anchor block, its auditing data omitted, audited by a pending auditor that lacks the anchor state -> nothing is replayed; the audit result holds the anchor snapshot and no state`: REQ-SP-10-JMVHTB.T2.P22
