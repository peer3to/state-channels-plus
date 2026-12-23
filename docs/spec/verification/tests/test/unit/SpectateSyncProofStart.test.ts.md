# SpectateSyncProofStart.test.ts

Test file: [test/unit/SpectateSyncProofStart.test.ts](../../../../../../test/unit/SpectateSyncProofStart.test.ts)

## Overview

Peers with different own final points and chain anchors receive one proof. The cases check which start the walk uses, the outbound run, the installed state, and that a proof the chain tier cannot start installs nothing.

## Tests

- `RR1: sync persists only the checked region when the chain anchor advances across malformed skipped history`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P92
- `U26: a participant requester whose local finalized state verifies the proof → accepted at that tier, the chain walk never runs`: REQ-SP-9-V7XH7J.T3.P10, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P44, REQ-MIRROR-6-0WSB4V.T1.P26
- `U26: the local finalized tier accepts a proof that ends at the requester's own final point → the served outbound run is neither needed nor kept: accepted, its forged block not stored`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P145
- `U26: the local finalized tier accepts a proof that passes the requester's own final point above the chain anchor, served with a forged latest-fork outbound block → the served run is checked up to the new final point: rejected, latest-fork outbound blocks invalid, responder blacklisted, nothing stored`: REQ-SP-9-V7XH7J.T3.P11, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P45
- `U27: a fresh requester with no local finalized state → the tier is skipped, the chain walk accepts, the local diamond is never read`: REQ-SP-9-V7XH7J.T3.P12, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P46
- `U27: a fresh requester whose chain anchor holds the fork's first outbound block and a later exit sits above it → served and stored is only the block above the anchor; its dispute carries that block and the chain accepts it`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P104
- `U27: a participant requester whose local finalized walk returns false (an authentic block conflicting with its local final point) → the chain walk accepts the proof; its final point below the requester's own then rejects the sync`: REQ-SP-9-V7XH7J.T3.P14, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P48
- `U28: a requester whose own finalized state is below a newer chain anchor (the anchor follows a top-up it consumed) → the chain's anchor walk accepts, the sync completes`: REQ-SP-9-V7XH7J.T3.P15, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P49
- `a requester below the served final point whose inbound store never takes the top-up the proof consumes → the chain walk accepts, but the consumed inbound run is not available: no install, no verdict, responder not blacklisted`: UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P1
- `a spectator past an unposted leave is served the last milestone alone, provable from its own final point but not from the chain anchor → the local tier accepts, the chain tier does not reach that final point: no install, no verdict, responder not blacklisted`: UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P2
- `a fresh requester is served a valid proof with another full state than its final point commits to → rejected before any install, the responder blacklisted`: INV-SYNC-1-XCQZ28.T1.P6, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P9
- `U29: the local finalized and chain tiers walk a proof whose last block does not decode as false → rejected, milestones invalid, responder blacklisted`: REQ-SP-9-V7XH7J.T3.P17, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P51
- `U30: the local finalized tier's chain walk meets a refused RPC connection → the sync throws it, no later tier walks, nobody is rejected or blacklisted`: REQ-SP-9-V7XH7J.T3.P18, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P52, REQ-MIRROR-6-0WSB4V.T2.P9
- `U30: the chain tier's walk meets a refused RPC connection → the sync throws it, nothing is installed, nobody is rejected or blacklisted`: REQ-SP-9-V7XH7J.T3.P20, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P54
- `U96: a checked block whose author signature is another participant's real signature over it → rejected, milestones invalid, responder blacklisted, nothing of the proof stored`: REQ-SP-7-70EMAT.T3.P1, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P55
- `U96: a checked block's confirmation signature that recovers no signer → rejected, milestones invalid, the sync does not throw, nothing of the proof stored`: REQ-SP-7-70EMAT.T3.P2, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P56
- `U96/U116: a milestone wholly below the anchor with an undecodable inner block → skipped unchecked, accepted, none of its material stored`: REQ-SP-4-NCSEX4.T3.P5, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P57
- `a spectator whose compact sync installs above a gossiped block still in its queue → that block is dropped: no abort, the honest sender is not blacklisted, it keeps following`: REQ-SP-10-JMVHTB.T3.P1, UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P35
- `U120: a served proof with excess milestone snapshot entries → rejected, milestones invalid, responder blacklisted, nothing of the proof or the excess entries stored`: REQ-SP-7-70EMAT.T3.P3, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P58
- `U120: a served proof missing a milestone snapshot entry → rejected, milestones invalid, responder blacklisted, nothing of the proof stored`: REQ-SP-7-70EMAT.T3.P4, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P59
- `U120: a served proof with exactly one snapshot entry per milestone → accepted, its blocks stored, the rebuilt proof verifies`: REQ-SP-7-70EMAT.T3.P5, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P60
- `U120: the genesis proof (block zero alone, the genesis snapshot its one entry) → accepted, the genesis state installed, the head at block zero`: REQ-SP-4-NCSEX4.T3.P6, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P61
