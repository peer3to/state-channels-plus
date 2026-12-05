# E2E-JoinChannelRaceConditions.test.ts

Test file: [test/e2e/E2E-JoinChannelRaceConditions.test.ts](../../../../../../test/e2e/E2E-JoinChannelRaceConditions.test.ts)

## Overview

The suite races the on-chain join/top-up admission gates of `JoinChannelFacet` against snapshot
advances and disputes, driven end to end through the `MathTestSession` harness. A spectator syncs
and collects a real unanimous join confirmation (`syncSpectatorAndPrepareJoin`), then the chain
state moves before submission. The snapshot cases assert the exact custom reverts
(`RaceConditionJoinChannelSnapshotMismatch`, `RaceConditionPendingInboundNotConsumed`) — the mismatch case also
decodes the revert's two hash operands and matches them against the stale pin the joiner submitted and the newly
posted on-chain snapshot, both derived in the test rather than read back out of the payload, and the
spectator then aborts on the forged snapshot of its own fork: its last status change is SYNCED to
OPENED and its runtime closes — the SDK
stand-down with no on-chain mutation while a JOIN remains unconsumed, and successful same-fork
advancement after the JOIN is consumed. The dispute cases assert the disputed-fork join gate, a
pending join carried into the reduced participant set, one dispute replaying a pending join before
self-removal, top-ups by existing and pending members refused during the window (`topUpBalance` returns
`false`, `totalDeposits` unchanged after reduction, both still `PARTICIPATING`), and stale-pin recovery
without disposing the participant. The omitted-newest-join case builds the pending joiner's own
self-removal dispute with its real builder (premise: it replays the JOIN the chain names as its
inbound head), drops that JOIN from the posted inbound run, anchors the dispute at the JOIN's
predecessor, re-signs it and uploads it with calldata from the joiner: the chain refuses it with
`RaceConditionDisputeInboundNotLatest(JOIN, predecessor)` and opens no window, so no commitment
exists for an auditor to kill. Oracles combine
decoded revert names, host-side status/storage reads, and on-chain snapshot, participant, pending,
and deposit queries. The removed `forceInboundJoin` disputed-fork case was duplicate evidence: the
named harness helper submits the same `joinChannel` contract entry. Countersignature collection is
owned by `test/rpc/joinChannel/JoinChannelSignatureRequest.test.ts`.

## Tests

- `U115: new on-chain snapshot causes join confirmation to revert with RaceConditionJoinChannelSnapshotMismatch, and the joiner, still a spectator, aborts the channel on that forged snapshot of its own fork: its status drops from SYNCED to OPENED`: REQ-PROOFSTORE-4-XB8Z9W.T2.P2
- `pending inbound unconsumed → postStateSnapshot stands down; on-chain snapshot unchanged`: UNIT-TEST-SNAPSHOT-UPDATE-SERVICE-1-A4B38N.P8
- `consumed pending join lets the same-fork snapshot advance`: REQ-ENFSNAP-3-VD9T8A.T1.P1
- `pending inbound lands after preparation → raw same-fork calldata reverts with RaceConditionPendingInboundNotConsumed`: REQ-ENFSNAP-3-VD9T8A.T1.P2, REQ-ENFSNAP-3-VD9T8A.T1.P3, UNIT-TEST-STATE-SNAPSHOT-FACET-1-VJARBB.P7
- `join on disputed fork reverts`: REQ-ENFADM-2-K6K9SP.T1.P3, UNIT-TEST-JOIN-CHANNEL-FACET-1-VBJY1A.P5
- `pending joiner participates after dispute reduction`: REQ-MSG-11-VS3ZGC.T2.P1
- `one dispute replays a pending join before self-removing that joiner`: REQ-DISPUTE-PIPE-7-76N72X.T1.P1
- `omitting the newest pending join from a self-removal dispute is refused at upload`: REQ-DISPUTE-PIPE-7-76N72X.T1.P4
- `refuses existing and pending participants' top-ups during a dispute and converges after reduction`: REQ-ENFADM-2-K6K9SP.T1.P7, UNIT-TEST-JOIN-CHANNEL-FACET-1-VBJY1A.P25
- `a top-up guarded by a snapshot the chain never had: the chain refuses that guard, the top-up lands once with a fresh confirmation, and no peer is punished`: UNIT-TEST-JOIN-CHANNEL-FACET-1-VBJY1A.P16
