# SyncReconstruction.test.ts

Test file: [test/unit/SyncReconstruction.test.ts](../../../../../../test/unit/SyncReconstruction.test.ts)

## Overview

Real sync payloads are applied to a receiver, then its blocks, snapshots, states and rebuilt proof are read. The cases cover compact history, overlapping milestones, merged signatures, pruned support and unfinalized tails.

The separated-evidence fixture uses a 10-second `p2pTime`, so the spectator is set up before live authoring resumes.

## Tests

- `U54/U56: a proof from the anchor reaching the receiver's own finalized head → accepted again without installing its state again or re-running a block, stored blocks, signers and state unchanged`: REQ-SP-10-JMVHTB.T5.P1, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P71
- `U54/U56: a proof from the anchor reaching past the receiver's finalized head → accepted, the newer state installed and its proof the receiver's`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P72
- `U56/E08: an honest responder's valid proof ending below the receiver's finalized state, open-ended request → no fault: the receiver keeps its newer view and state, nothing installed, responder not blacklisted`: INV-SYNC-2-AT3RXE.T2.P1, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P87
- `U55: a receiver holding the anchor state is served an earlier genuine state with the run through the tip → its own state replays the run, accepted, not blacklisted`: REQ-SP-10-JMVHTB.T5.P3, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P73
- `U57: a run served from an older anchor while the chain anchor moved into it → accepted, the material from the new anchor on is kept, the rebuilt proof starts at the new anchor and verifies on chain`: REQ-SP-10-JMVHTB.T5.P4, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P74
- `a run served from an older anchor while the chain anchor moved into it, a block between the served state and the new anchor carrying another signer's signature as its author's → rejected, tail block not signed by its author, responder blacklisted, nothing installed or stored`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P146
- `U58: a proof carrying a finalized participant change above the construction anchor → the change point is stored and the rebuilt proof proves that hop and verifies on chain`: REQ-SP-10-JMVHTB.T5.P5, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P75
- `U59: a second proof verified from the receiver's local finalized state, ahead of the chain anchor → the rebuilt proof still starts at the chain anchor and verifies on chain`: REQ-SP-10-JMVHTB.T5.P6, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P76
- `U60: already-known verified data applied again, then a proof adding later data → the view is kept without a state install or block re-run, then the newer state installs and the rebuilt proof verifies`: REQ-SP-10-JMVHTB.T5.P7, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P77
- `U61: a valid unfinal replay tail at the spectating entry → its blocks, snapshots and states persist and the view advances to the tail end`: REQ-SP-10-JMVHTB.T5.P8, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P78
- `U81: a milestone wholly below the anchor whose snapshot drops a participant → accepted, its block, snapshot and change point are not stored, the rebuilt proof verifies from the anchor`: REQ-SP-10-JMVHTB.T5.P9, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P79
- `U81: a forged block before the anchor inside the run holding the anchor, its snapshot dropping a participant → accepted from the anchor, its block, snapshot and change point are not stored, the rebuilt proof verifies`: REQ-SP-10-JMVHTB.T5.P10, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P80
- `U82: a milestone whose threshold needs a signature on its later linked block → accepted with that signature, the gap block is never stored, and the receiver's rebuilt proof verifies`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P81
- `one hop from the chain anchor to a block after a joiner joined and left, carrying that joiner's signature → accepted: the joiner is a required signer of the hop, the stored block keeps its signature and the receiver's rebuilt proof verifies on chain`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P148
- `U82: verified support blocks are not replayed → neither their resulting snapshot nor their state is stored`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P82
- `U83: two occurrences of one block carry different signatures the threshold needs → the stored block holds their union, accepted, the tail replays to the served tip and the receiver's rebuilt proof verifies`: REQ-SYNC-13-REKZQ3.T1.P7, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P83
- `U123: the second occurrence of the overlapping block carries other contents under the same height and author → two blocks at one height: the whole proof is rejected, the responder blacklisted, nothing of the proof stored`: REQ-SYNC-13-REKZQ3.T1.P5, REQ-SP-7-70EMAT.T4.P1, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P88
- `U84: a threshold hop above the anchor with no run back to it → accepted, the gap history is never stored, the rebuilt proof verifies from the anchor`: REQ-SP-10-JMVHTB.T5.P14, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P84
- `U85: a synced spectator follows two more final blocks → its rebuilt proof reaches the new head and verifies, the synced evidence below its new final point is pruned`: REQ-SP-10-JMVHTB.T5.P15, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P85
- `U85: the chain adopts a newer anchor after the sync and local progress → the rebuilt proof starts at it and the older evidence below it is pruned`: REQ-SP-10-JMVHTB.T5.P16, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P86
