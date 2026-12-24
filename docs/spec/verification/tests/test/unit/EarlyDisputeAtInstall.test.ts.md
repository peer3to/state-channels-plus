# EarlyDisputeAtInstall.test.ts

Test file: [test/unit/EarlyDisputeAtInstall.test.ts](../../../../../../test/unit/EarlyDisputeAtInstall.test.ts)

## Overview

An invalid dispute of the successor fork lands on chain while the observing peer is still on the previous fork. The cases install the successor through a reduction, a threshold-final dispute and a sync, and check that the install audits the dispute and kills it inside the kill period with no further dispute event. Other cases run two competing completions of one install, drop the early delivery record before the install, and store the dispute through a window recovery before the install. A record of audited disputers, the `DisputeKilled` events by killer and the peer's transaction count show one audit, one kill and no accusation of a valid dispute of the same window.

## Tests

- `a node that installs a reduced fork whose invalid dispute landed while it was on the previous fork audits it at install and kills it inside the kill period`: REQ-DISPUTE-PIPE-15-ZS77M3.T1.P1, REQ-DISPUTE-PIPE-15-ZS77M3.T1.P4
- `a node that installs the successor of a threshold-final dispute whose invalid dispute landed while it was on the previous fork audits it at install and kills it inside the kill period`: REQ-DISPUTE-PIPE-15-ZS77M3.T1.P2
- `a node whose sync verified a successor before its invalid dispute landed, and merges it after → the install by that sync audits the dispute and kills it inside the kill period`: REQ-DISPUTE-PIPE-15-ZS77M3.T1.P3
- `competing completions of the install — the replayed reduced-result event and the held reduction timer — install once, audit the dispute once and send one kill`: REQ-DISPUTE-PIPE-15-ZS77M3.T1.P5
- `the early dispute's delivery record was already dropped when the node installs the fork → the install still audits it and kills it once, and leaves a valid dispute of that window alone`: none
- `the early dispute was stored by a window recovery, not audited, before the node installs the fork → the install audits it and kills it; a repeated recovery and delivery send no second kill`: none
