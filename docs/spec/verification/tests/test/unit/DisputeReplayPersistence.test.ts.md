# DisputeReplayPersistence.test.ts

Test file: [test/unit/DisputeReplayPersistence.test.ts](../../../../../../test/unit/DisputeReplayPersistence.test.ts)

## Overview

The suite audits disputes whose blocks the auditor missed. The replay runs on a detached state from an explicit predecessor. Only an accepted latest snapshot and state are kept for the reduction. The auditor neither stores nor signs the replayed blocks, and its view, membership and force-join state stay unchanged. Other cases check a block that fails its replay, a repeated milestone start, and an internal failure during an audit and during a sync. One case checks that more consumed inbound decides before block height when two final points are compared.

## Tests

- `U40: a participant auditor that missed the unfinalized tail replays it from its finalized state -> it holds the latest snapshot and state, not the replayed blocks, true`: REQ-SP-10-JMVHTB.T2.P1, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P35
- `U40: a pending-participant auditor that missed the unfinalized tail replays it from its finalized state -> it holds the latest snapshot and state, not the replayed blocks, true`: REQ-SP-10-JMVHTB.T2.P2, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P36
- `U64: the replay reaches a state newer than the auditor's view -> the latest state is kept for reduction, the view stays where it was, and the auditor neither stores nor signs any replayed block`: REQ-SP-10-JMVHTB.T2.P3, UNIT-TEST-BLOCK-COMMIT-SERVICE-1-V6TP9S.P7
- `U119: after the persistence-only replay the auditor's own dispute still ends at its view and the replayed state stays available; a live peer's own dispute ends at its latest state`: REQ-SP-10-JMVHTB.T2.P4, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P10
- `U119 control: the same cut-off peer, reconnected, progresses live instead of replaying -> its own dispute ends at its latest active state, and it signs the new block`: REQ-SP-10-JMVHTB.T2.P5, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P11
- `U62: a tail block fails its replay -> it is not stored as replayed, and auditing again replays and rejects it again`: REQ-SP-9-V7XH7J.T2.P1, UNIT-TEST-BLOCK-INGEST-1-JV64AS.P10
- `U63: the failing tail block also appears in an earlier milestone of the proof -> the walk rejects the repeated milestone start before any replay (DisputeInvalidStateProof), nothing of it is stored`: REQ-SP-9-V7XH7J.T2.P2, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P185
- `U91: dispute replay fails internally at the second tail block after the first replayed -> the audit throws, no counter; no replayed block is stored and no state is kept`: REQ-SP-9-V7XH7J.T2.P3, UNIT-TEST-BLOCK-INGEST-1-JV64AS.P12
- `U91: sync replay fails internally at the second tail block after the first replayed -> the sync throws, the responder is not blacklisted, the failed block is not stored`: REQ-SP-9-V7XH7J.T2.P4, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P41
- `more consumed inbound decides before block height: a higher final block with less inbound cannot win, a lower one with more inbound still can`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P186
- `U87: the replayed tail consumes the pending auditor's JOIN and seats it -> the latest state is kept, the auditor stays PENDING_PARTICIPANT with its view and force-join state unchanged, and stores and signs no replayed block`: REQ-SP-10-JMVHTB.T2.P6, UNIT-TEST-BLOCK-COMMIT-SERVICE-1-V6TP9S.P8
- `U87: the dispute's blocks leave the pending auditor's JOIN unconsumed -> the audit keeps their latest state for the reduction, the auditor stays PENDING_PARTICIPANT with its view and force-join state unchanged`: REQ-SP-10-JMVHTB.T2.P7, UNIT-TEST-BLOCK-COMMIT-SERVICE-1-V6TP9S.P9
