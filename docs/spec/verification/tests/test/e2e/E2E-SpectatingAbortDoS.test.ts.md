# E2E-SpectatingAbortDoS.test.ts

Test file: [test/e2e/E2E-SpectatingAbortDoS.test.ts](../../../../../../test/e2e/E2E-SpectatingAbortDoS.test.ts)

## Overview

A non-participant feeds a block to a spectator, a pending participant or a participant that must refuse it. The victim must keep its status.

- Unauthenticated junk blacklists its sender.
- A sender that refuses to prove its own block gets one counted close and no blacklist.
- A sender that answers it is still syncing is blacklisted.
- An outsider's block relayed by a participant blacklists both, and the spectator aborts, because the relayer is a participant.

The participant case also checks that no dispute starts and that the honest peers stay in sync. Spectators join through `addSpectatorAuthoring`, so the participants keep authoring during the spawn. The pending-participant case spawns its attacker on an idle fork, because a new block would promote the victim.

## Tests

- `cuts the sender of an unauthenticated junk block and keeps a SYNCED spectator running`: UNIT-TEST-SPECTATINGVALIDATION-STRATEGY-1-CTD8AH.P1
- `cuts the sender of an unauthenticated junk block and keeps a PENDING_PARTICIPANT running`: none
- `cuts the sender of an authenticated outsider-authored block it cannot prove with a counted close and keeps a SYNCED spectator running`: REQ-GOSSIP-4-J5Z4DF.T1.P61
- `blacklists the sender of an authenticated outsider-authored block that answers it is still in its own initial sync, and keeps the SYNCED spectator running: the sender is no participant`: REQ-GOSSIP-4-J5Z4DF.T1.P49
- `cuts both an eligible relayer and the outsider author, and the victim aborts: the relayer is a participant`: REQ-BLOCK-PIPE-3-WW2SB7.T1.P20, UNIT-TEST-SPECTATINGVALIDATION-STRATEGY-1-CTD8AH.P9, INTEGRATION-TEST-INGEST-ADMISSION-1-EA0C8H.P21
- `cuts an ex-member that authors a linked block naming a stale membership snapshot, keeping the spectator SYNCED`: REQ-GOSSIP-4-J5Z4DF.T1.P50
- `cuts an ex-member's stale-membership block, stays PARTICIPATING, starts no dispute`: REQ-GOSSIP-4-J5Z4DF.T1.P51
