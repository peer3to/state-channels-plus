# SpectateServiceReplayBase.test.ts

Test file: [test/unit/SpectateServiceReplayBase.test.ts](../../../../../../test/unit/SpectateServiceReplayBase.test.ts)

## Overview

The cases sync from a served replay base below, at or above the requester's own height. A second group rejects the tail in the dry run and checks that nothing of the proof reaches the canonical view, for each role and relayer. A third group holds a verified sync before its merge while a live block, an abort, signer calls, another peer's request, an audit or a reduction arrives.

The overlapping cases use two honest sources with different final points on one fork. The requester keeps its later state, installs nothing, and executes the next live blocks without a fraud proof.

The case with more consumed inbound uses a side block that the requester's key signs outside its runtime.

## Tests

- `requester's latest height equals the served base height → its own state is the replay base and it syncs to the tip`: REQ-SP-10-JMVHTB.T5.P17, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P89
- `requester's latest height one below the served base height → the served base is the replay base and it syncs to the tip`: REQ-SP-10-JMVHTB.T5.P18, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P90
- `the served base is below the requester's latest height but consumed more inbound → the served base is the replay base and the sync installs it`: REQ-SP-10-JMVHTB.T5.P19
- `requester jumped past the base through another source's sync, then a payload based there → local state kept, no install, the next live blocks execute with no fraud proof`: INV-SYNC-3-A7A2ED.T1.P31, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P108
- `pending joiner jumped past the base through another source's sync, then a payload based there → local state kept, stays pending, the next live blocks execute with no dispute`: INV-SYNC-3-A7A2ED.T1.P32, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P109
- `a spectator's sync whose last tail block, relayed by a participant, the dry run rejects → not synced, the relayer rejected and blacklisted, nothing of the payload kept or emitted, the spectator aborts`: REQ-SYNC-8-6GN10G.T1.P1, INV-SYNC-3-A7A2ED.T1.P25, REQ-SYNC-5-YRPESM.T1.P2
- `a spectator's sync whose last tail block, relayed by an unrelated peer, the dry run rejects → not synced, the relayer rejected, blacklisted and disconnected, the view and status unchanged, nothing emitted, no abort; a participant's honest sync reaches the tip`: REQ-SYNC-8-6GN10G.T1.P3, REQ-SYNC-8-6GN10G.T1.P6, REQ-SYNC-3-1P5ZHT.T1.P2
- `the same rejected tail from an unrelated peer with the chain's anchor on the active fork past genesis → the sync completes: not synced, the relayer rejected and blacklisted, nothing of the payload kept or emitted, no abort`: UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P4
- `provable fraud in a pending participant's dry-run tail → the fraud proof stored, the relayer of the invalid tail rejected and blacklisted, the view kept with nothing emitted, still pending; the requested dispute lands on that view with the fraud proof`: UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P5
- `a spectator whose tip is at the served base but whose final point is below the received one, relayed a tail the dry run rejects → not synced, the relayer rejected and blacklisted, neither the newer finality nor the accepted block kept, nothing emitted, no abort`: UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P6
- `a live block gossiped while a verified sync waits for its merge → the live pipeline executes it at once on the canonical view; the merge then reaches the tip`: REQ-SYNC-6-0SX5EG.T1.P1, UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P17
- `an abort while a verified sync waits for its merge → nothing merged, signed, broadcast, reported or announced, no verdict on the responder`: INV-SYNC-3-A7A2ED.T1.P3, UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P18
- `an abort while the effects of an installed sync's accepted blocks run → the committed install is kept and the sync reports the abort, no verdict on the responder`: UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P19
- `the application's signer calls while a verified sync waits for its merge (a view call, the channel status, a transaction) → each answers at once from the canonical view, the transaction stamped with the canonical next height`: UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P20
- `a peer's sync request while a verified sync waits for its merge → answered at once from the canonical view; after the merge the synced tip is served`: UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P18
- `a pending participant's dispute audit while a verified sync waits for its merge → its trusted start is the canonical final point, never the sync's newer one`: UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P21
- `a spectator's relayed unfinalized tail block naming another fork than the proof's → the walk rejects the proof before the dry run: milestones invalid, the relayer blacklisted, nothing kept, the spectator aborts`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P147
- `a lagging participant's sync onto a reduced successor whose last tail block the dry run rejects → not synced, the relayer rejected and blacklisted, the fork, view and status unchanged, nothing of the successor held, nothing signed (no signer call) or broadcast, no abort`: INV-SYNC-3-A7A2ED.T1.P26, REQ-SYNC-8-6GN10G.T1.P4, UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P7
- `a lagging participant asked for the latest state while its own sync of the reduced successor waits for its merge → the disputed fork stays its active fork, it serves the successor computed from the disputed fork's window, the asker syncs, neither side blacklists the other`: UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P19
- `the chain's final reduction event of a lagging participant's disputed fork arrives while its sync of the successor waits for its merge → the participant reduces the fork itself and installs the successor, the sync then merges into it and the disputed fork is deleted; no abort`: UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P22
- `a participant's own reduction finds no candidate after a sync installed the reduced successor → the reduction stands down on the left fork: no abort, no fatal error, the participant stays on the successor`: UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P23
- `an audit keeps the genesis of a successor a lagging participant does not hold, then its sync of that successor is rejected → the audited genesis stays with its full state, no proof of the successor is held and it is not taken for a fork the participant left`: UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P8
- `a spectator holding the served base receives a tail whose first block is accepted and second rejected → the whole proof rejected: the first block not kept, the view unchanged, the relayer blacklisted, no abort`: UNIT-TEST-SYNC-DRY-RUN-1-M3S0VQ.P3
- `a participant served a valid proof ending below its own final point, no request target → view unchanged, nothing replayed, the responder not blacklisted`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P136
- `a participant served a valid proof ending below its request target → proved height is below request, the responder blacklisted, view unchanged`: INV-SYNC-3-A7A2ED.T1.P28
- `a spectator served a valid proof ending below the chain's anchor, no request target → not synced, no verdict on the responder, view unchanged, nothing emitted, no abort`: REQ-SYNC-9-NGJ447.T1.P7, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P35
- `a spectator served a valid proof ending below the chain's anchor and below its explicit request target → proved height is below request, the responder blacklisted, nothing of the proof kept, the spectator aborts`: INV-SYNC-3-A7A2ED.T1.P27
- `the held install commits and the sync reaches the tip`: UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P24
- `runtime disposed while the install is held → nothing reaches the responder or another peer after the cut, the disposal is not held`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P101
- `a read of the install fails after its VM write → VM restored to the pre-install state, fork unchanged, the sync rejects with that error and no verdict on the responder`: UNIT-TEST-STATE-APPLICATION-SERVICE-1-B8V3DR.P18
