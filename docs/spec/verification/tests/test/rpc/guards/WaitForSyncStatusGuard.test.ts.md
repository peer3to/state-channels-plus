# WaitForSyncStatusGuard.test.ts

Test file: [test/rpc/guards/WaitForSyncStatusGuard.test.ts](../../../../../../../test/rpc/guards/WaitForSyncStatusGuard.test.ts)
Exercises: [WaitForSyncStatusGuard.ts](../../../../../implementation/source/src/rpc/network/guards/WaitForSyncStatusGuard.ts.md)

## Overview

Each case opens a two-participant channel and spawns a fresh observer while the participants keep authoring
until the observer's initial sync is held, so its payload is fixed. A record-only probe on the observer counts
every `onBlockConfirmation` run (network arrival and guard re-run), the queue intake each run reaches, and the
guard's retained count; the participants count spectate requests. The first case holds the observer's state
install, authors the next block so it reaches the observer only as live gossip, checks that it is retained with
no intake and one spectate request, then releases the install and proves the block's first intake is the
guard's re-run after `SYNCED` and the observer reaches it with no further block authored and no second sync.
The second case sends a stale copy (the served head) and a wrong-fork block from a participant during the hold
and proves both reach intake only after `SYNCED` while the head and the adopted fork stay unchanged. The abort case holds the
responders' answer, releases it as a failure and holds the abort's disposal: read through the control RPC, the
observer has no retained RPC left and none ran again. The third
case sends the stale
copy as a request during the hold and proves the observer sent no response for it (no guard rejection) and the
sender still waits, then that after `SYNCED` the re-run sends exactly one `ok` response and the sender's request
settles with it. The fifth case opens a three-founder channel where founder 2 holds the install of its genesis
while founders 0 and 1 author the first block: the block is retained with no intake while founder 2 is not
engaged, and the install moves it straight to `PARTICIPATING`, which releases the block into intake and applies it.

The cases before the observed opening match two peers in a lobby. One peer sends a signed block of the unopened channel to the other. In
two cases the opening terms expire after a few seconds, the submission is parked, and the test runs the deadline observations after a
chain block past the deadline. In the targeted case two pairs connect to one named channel ID: the opening of the first pair never lands, the receiver's chain view is held
behind the opening of the second pair, and the receiver observes that opening only after its own attempt expired. In one case the block arrives before the receiver selected the channel, and the opening then lands. In one case the sender ends the attempt before a deadline exists. In the last case the opening lands, but
its event is held at the receiver. The oracles are the queue, the number of intakes, the retained count and the blacklist.

## Tests

- `a live block received during the initial sync is retained, starts no second sync, and is applied after SYNCED without a resend`: UNIT-TEST-WAIT-FOR-SYNC-GUARD-1-5ST9WK.P1, REQ-GOSSIP-5-2EQ7P6.T1.P1
- `a retained stale block and a retained wrong-fork block go through normal validation after SYNCED and are not applied`: UNIT-TEST-WAIT-FOR-SYNC-GUARD-1-5ST9WK.P2, REQ-GOSSIP-5-2EQ7P6.T1.P2
- `an abort during the initial sync drops the retained live blocks without running them`: UNIT-TEST-WAIT-FOR-SYNC-GUARD-1-5ST9WK.P3, REQ-GOSSIP-5-2EQ7P6.T1.P3
- `a retained block sent as a request gets no failure response while held and exactly one response after SYNCED`: UNIT-TEST-WAIT-FOR-SYNC-GUARD-1-5ST9WK.P4, REQ-GOSSIP-5-2EQ7P6.T1.P4
- `a live block retained while a founder's genesis install is held is released by the direct move to PARTICIPATING and applied`: UNIT-TEST-WAIT-FOR-SYNC-GUARD-1-5ST9WK.P5, REQ-GOSSIP-5-2EQ7P6.T1.P5
- `the opening never lands → the matched peer and an unmatched peer that sent blocks are both blacklisted and all their blocks are dropped`: REQ-BLOCK-PIPE-14-64VHKK.T1.P3
- `the opening never lands and the runtime then opens another channel → the block does not run there`: REQ-BLOCK-PIPE-14-64VHKK.T1.P6
- `a targeted channel is opened by another pair, and this node's own attempt expires on a chain view without that opening → the block stays queued and its sender gets no verdict; once this node observes the opening, it holds the block`: REQ-BLOCK-PIPE-14-64VHKK.T1.P9
- `the block arrives before this node selected the negotiated channel → it is dropped, never runs in the channel, and its sender gets no verdict`: REQ-BLOCK-PIPE-14-64VHKK.T1.P7
- `the attempt ends before a deadline exists → the block is dropped and its sender gets no verdict`: REQ-BLOCK-PIPE-14-64VHKK.T1.P5
- `the opening is observed late → the block runs then, and its sender keeps its connection`: REQ-BLOCK-PIPE-14-64VHKK.T1.P8
