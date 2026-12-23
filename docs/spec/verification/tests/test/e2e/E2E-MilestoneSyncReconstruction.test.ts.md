# E2E-MilestoneSyncReconstruction.test.ts

Test file: [test/e2e/E2E-MilestoneSyncReconstruction.test.ts](../../../../../../test/e2e/E2E-MilestoneSyncReconstruction.test.ts)

## Overview

Real peers synchronize from compact and overlapping milestone proofs. The cases check the merged final state, the validity of the rebuilt proof, replay progress, the request target, and that an honest source is kept.

The pruned cases keep the participants authoring while history below the chain anchor is pruned. They then check the served payload, a snapshot post and a constructed dispute.

## Tests

- `E01: a participant that missed the unfinalized run of block 1 on the genesis block zero syncs it, replays block 1 from genesis and authors the next block`: REQ-SP-10-JMVHTB.T4.P1, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P62
- `E03: a later joiner that synced past a finalized join reconstructs the join hop and constructs a dispute the chain verifies`: REQ-SP-10-JMVHTB.T4.P2, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P46
- `E03 (posted data): a later joiner that synced past a finalized join disputes while a pending participant never signed its last milestone → its dispute posts the auditing data, carries every milestone from genesis with the join hop, and the chain verifies it`: none
- `E04: a peer synced across a departure and a join serves its reconstructed proof to a participant and posts a snapshot through the union hops`: REQ-SP-10-JMVHTB.T4.P3, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P47
- `E05: participant changes inside an unfinalized tail stay in the last milestone and a sync-only observer replays them`: REQ-SP-10-JMVHTB.T4.P4, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P63
- `E06: a builder whose own finalized state is below a newer chain anchor still builds the same proof as a current builder, starting at the chain anchor, that the chain and a peer accept`: REQ-SP-8-FBJVPV.T3.P1, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P48
- `E07: a lagging spectator accepts a proof that starts below its final point, keeps its own state and replays the newer tail without blacklisting`: REQ-SP-9-V7XH7J.T4.P1, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P64
- `E08 (missed request target): a spectator that asks for its finalized height blacklists a participant whose valid proof ends below that target, takes nothing of it and aborts`: REQ-SP-9-V7XH7J.T4.P2, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P65
- `E08 (honest lagging responder): an honest isolated spectator serves its own valid proof ending below the requester's finalized point for the height it was asked → no fault: the requester keeps its newer view and state, nobody blacklisted`: REQ-SP-9-V7XH7J.T4.P3, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P66
- `E08 (honest restarted responder): an honest spectator that restarted and came back older than the requester's finalized point serves its own valid proof for the height it was asked → no fault: the requester keeps its newer view and state, nobody blacklisted`: REQ-SP-9-V7XH7J.T4.P4, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P67
- `E09: the chain anchor moves into a received proof's range before the receiver verifies it; the sync-only observer persists from that anchor (the anchor block included) and a fresh spectator syncs from its reconstructed proof`: REQ-SP-10-JMVHTB.T4.P5, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P68
- `E30: a spectator synced after an unposted leave keeps the departure hop and reconstructs chain-valid proofs before and after progress and after adopting the exit snapshot`: REQ-SP-10-JMVHTB.T4.P6, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P49
- `E30 (pruned): after adopting the exit snapshot the synced spectator has pruned history below it and still reconstructs, serves, posts a snapshot and constructs a dispute the chain verifies`: REQ-SP-10-JMVHTB.T4.P7, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P50
- `E31: a sync-only observer stores only the separated milestone runs whose virtual-voting evidence spans several blocks, and constructs a dispute the chain verifies without the gap history`: REQ-SP-10-JMVHTB.T4.P8, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P51
- `E31 (overlapping proof): the chain verifies an overlapping compact proof; a sync-only observer persists each shared block once with its evidence, stores no gap history, and reconstructs a proof and dispute the chain verifies`: REQ-SP-10-JMVHTB.T4.P9, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P52
- `a spectator first served an older valid answer, then a future gossip block: the queue-timeout probe installs a compact proof above that block, keeps every honest source, and the spectator follows later blocks`: REQ-BLOCK-PIPE-4-CF52J6.T2.P1, UNIT-TEST-BLOCK-QUEUE-MANAGER-1-YWS2D2.P41
- `E34 (valid repeated tail): a tail block that also supports the earlier change hop is still replayed and its state reaches the observer`: REQ-SP-10-JMVHTB.T4.P10, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P69
- `E34 (invalid repeated tail): a forged transition in a tail block that also supports the change hop passes the walk, fails the dry run of the sync, reaches no canonical storage and stops a fresh spectator before SYNCED`: REQ-SP-10-JMVHTB.T4.P11, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P70
- `E37: a spectator reconstructs chain-valid proofs when synced, pending, participating, after progress and after the anchor moves`: REQ-SP-10-JMVHTB.T4.P12, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P53
- `E37 (pruned): after the anchor moves the participant has pruned history below it and still reconstructs, serves, posts a snapshot and constructs a dispute the chain verifies`: REQ-SP-10-JMVHTB.T4.P13, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P54
- `E39: before the chain adopts the successor the proof starts at the successor genesis, a fresh spectator syncs and rebuilds it, and after adoption reconstruction starts at the successor anchor`: REQ-SP-8-FBJVPV.T3.P2, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P55
