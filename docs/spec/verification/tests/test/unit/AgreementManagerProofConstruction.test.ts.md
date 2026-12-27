# AgreementManagerProofConstruction.test.ts

Test file: [test/unit/AgreementManagerProofConstruction.test.ts](../../../../../../test/unit/AgreementManagerProofConstruction.test.ts)

## Overview

The suite checks the milestone proof that AgreementManager maintains from real blocks, membership changes and confirmation sets. Cases check the final point, the unfinalized tail, join and exit hops, overlapping signature support, the start at the chain anchor, a successor fork whose anchor is still on the ancestor, and pruning below the observed anchor. Spectator cases check the proof and the replay state after a sync. The snapshot-post case checks that the chain adopts the first block of the last milestone.

Blind pending-auditor staging disconnects the auditor before the participants finalize the withheld head, so neither gossip nor sync delivers it. The chain join and the real audit still run, the tests assert that the auditor never finalized that head, and the returned handle reconnects it.

## Tests

- `U22: backward construction finds the latest final point and appends the unfinalized tail to its milestone`: REQ-SP-8-FBJVPV.T2.P2, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P13
- `U23: a later final starting block whose run overlaps the join milestone stays a separate last milestone`: REQ-SP-8-FBJVPV.T2.P3, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P14
- `D6: a hop whose JOIN is consumed after the chain anchor and whose joiner exits within it, to a block after the exit → without the joiner's signature the chain walk does not prove it final; the SDK's maintained hop ends at the joiner's last signed block and keeps that signature`: UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P31
- `D6 control: an ordinary join hop → the SDK's set is the previous and resulting participants (the joiner is resulting), and the proof is unchanged`: REQ-SP-3-SP1JG4.T3.P2, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P32
- `U104: two joins → each join milestone is the minimum forward run proving its hop, the last milestone is found backward from the latest block`: REQ-SP-8-FBJVPV.T2.P4, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P15, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P1
- `U105: no later final point above the join milestone → the join milestone extends to the latest block, no second milestone at its start`: REQ-SP-8-FBJVPV.T2.P5, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P16
- `U103: block n+1 supplies the finality evidence of n → the proof ends at n+1 and its final point is n`: REQ-SP-8-FBJVPV.T2.P6, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P17
- `U24: a builder whose own finalized state reaches the chain's anchor → construction starts at that anchor, the chain anchor`: REQ-SP-8-FBJVPV.T2.P7, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P18
- `U24: a builder whose own finalized state is below a newer chain anchor → construction starts at the chain's anchor, which the chain walk accepts`: UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P19
- `U25: a local finalized state ahead of the chain anchor → verification starts there, construction still starts at the anchor`: REQ-SP-8-FBJVPV.T2.P9, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P20
- `U93: verifying from local finalized height 3 while the chain holds anchor 1 → neither moves; construction still starts at anchor 1 and the chain accepts it`: REQ-SP-8-FBJVPV.T1.P2, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P21
- `U101: successor fork while the chain anchor is on its ancestor → the genesis proof (block zero alone) starts at the successor genesis; the chain tier walks from that genesis`: REQ-SP-4-NCSEX4.T3.P1, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P33
- `U101: successor fork while the chain anchor is on its ancestor → a proof of block zero and an unfinalized block 1 starts at the successor genesis; the chain tier walks from that genesis`: REQ-SP-4-NCSEX4.T3.P2, REQ-SP-8-FBJVPV.T6.P1, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P34
- `U102: the ancestor fork's genesis data supplied for the successor fork → no tier establishes the successor genesis`: REQ-SP-4-NCSEX4.T3.P3, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P35
- `U102: the successor genesis data with a substituted origin fork → no tier establishes the successor genesis`: REQ-SP-4-NCSEX4.T3.P4, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P36
- `U117: history pruned below the observed anchor, a join hop and virtual-voting evidence above it → the latest proof and its replay state remain`: UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P7
- `U117: a spectator synced at the anchor as its latest finalized state → the anchor block, snapshot and full state are stored and its anchor proof verifies`: REQ-SP-10-JMVHTB.T1.P2, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P8
- `U117: a spectator synced from a proof with a join hop and virtual-voting evidence above the anchor holds no history below the join → its latest proof rebuilds from the anchor, verifies, and its replay state is held`: REQ-SP-10-JMVHTB.T1.P3, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P9
- `U98: snapshot posting takes the maintained proof → the update is sent and the chain adopts the last milestone's first block`: REQ-SP-8-FBJVPV.T2.P17, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P29
