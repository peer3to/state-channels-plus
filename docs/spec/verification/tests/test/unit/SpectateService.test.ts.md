# SpectateService.test.ts

Test file: [test/unit/SpectateService.test.ts](../../../../../../test/unit/SpectateService.test.ts)
Exercises: [SpectateService.ts](../../../../implementation/source/src/rpc/network/services/spectate/SpectateService.ts.md), [SyncPayloadVerifier.ts](../../../../implementation/source/src/rpc/network/services/spectate/SyncPayloadVerifier.ts.md), [SyncPayloadGenerator.ts](../../../../implementation/source/src/rpc/network/services/spectate/SyncPayloadGenerator.ts.md), [SyncWindowLineage.ts](../../../../implementation/source/src/rpc/network/services/spectate/SyncWindowLineage.ts.md), [EventSyncService.ts](../../../../implementation/source/src/stateManager/eventSync/EventSyncService.ts.md)

## Overview

The declarations drive the real sync through real peers and a real chain. A payload is captured, changed where the case needs it, and applied while the chain moves between the reads.

- Request cases: targets, requests at once, refusals, lost connections and still-syncing answers.
- Responder cases: windows that turn final, are cleared or are fully killed during the computation, and proofs above the admission limits.
- Window cases: kill period open, unreduced, reduced between the reads, killed disputes, uncommitted disputes, fabricated inbound blocks and wrong reduce inputs.
- Genesis cases: changed timestamps and data, before and after the chain leaves the genesis.
- Conflict cases: one served proof holds two different blocks at one height, in one milestone, in two, or below the chain anchor, with different common signers.
- Provider cases: the requester's or the responder's chain view is held back.
- Install cases: a failed read after the VM write, and a queue timeout during a held install.

The oracles are the sync verdict, the recorded rejection reason, strikes, the blacklist, the stored data and the status.

The reduce-data failure uses a spectator that is cut off before the window's reduced head. `UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P10`, the same failure for a missing inbound block, has no test.

## Tests

- `two identical sync requests at once → each gets its own answer and both succeed`: REQ-SPC-4-Y33NQX.T1.P1, REQ-RPC-4-9VX0B9.T1.P3, REQ-RPC-4-9VX0B9.T1.P8, UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P1
- `a sync request at once with one for a lower height → each gets its own answer and both succeed`: UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P2
- `two sync requests at once that the responder refuses → both fail without a verdict on its proof, and their one connection is struck once`: REQ-SPC-4-Y33NQX.T1.P4, UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P3
- `two sync requests at once whose connection is lost before the answers → both fail without a verdict on a proof, and the one lost connection is struck once`: REQ-SPC-4-Y33NQX.T1.P5, UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P4
- `sync batches finality reads for two supplied windows before rejection`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P25
- `old-fork sync requested while the responder's successor installation is held → the answer computes the successor from the disputed fork's window without waiting: synced without either blacklist`: REQ-SYNC-1-T2589H.T1.P10
- `successor sync succeeds before its genesis is installed without either blacklist`: REQ-SYNC-1-T2589H.T1.P11
- `a successor sync whose install read fails after the VM write → throws, the VM is restored, nothing of the payload is stored, the fork, its proof and the status stay and the successor is not held`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P102
- `a successor block's queue timeout running while the sync install is held → no successor history is visible before the install; then the block is stored on the installed successor, no sender blacklisted`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P103
- `a source-fork block reaching the intake of an observer still on the source fork while its successor install is held, the install then committing the successor → the block arrived before the fork change: dropped with no verdict, the sender neither blacklisted nor struck, the block not queued`: UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P5
- `a successor block's queue timeout on an observer still on the source fork (the block's fork unknown to it at arrival) → each sender is asked once for that exact fork at the block's height and proves it: both syncs succeed; no blacklist or strike, the observer moves to the successor and stores the block`: UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P6
- `a served window turning final on chain between the answer's finality read and its window computation, its inputs deleted at the cleanup boundary → the answer follows the final result: synced onto the successor without either blacklist`: UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P12
- `a served window cleared on chain by a same-fork snapshot post on its successor between the answer's disputed read and its commitment read → the answer starts again from the chain's fresh snapshot and serves without a revert: synced onto the successor, no strike and neither blacklist`: UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P13
- `a served window the chain retains with every commitment killed → the answer reads the window once and fails as it cannot prove the tip: no restart`: UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P14
- `a verified answer for the active fork held before its merge while that fork is disputed, reduced final on chain and deleted at its cleanup boundary → not installed again: the sync abstains, the requester stays on the successor and holds nothing of the deleted fork, neither side blacklisted`: REQ-SYNC-6-0SX5EG.T1.P4, REQ-LIF-16-ZKTNG8.T1.P3, UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P7
- `pinned sync serves the exact current height`: REQ-SYNC-1-T2589H.T1.P12
- `pinned sync serves a newer proof than the requested height`: REQ-SYNC-1-T2589H.T1.P13
- `pinned sync refuses a height above the available proof`: REQ-SYNC-1-T2589H.T1.P14
- `pinned sync rejects a valid proof below the requested minimum`: REQ-SYNC-1-T2589H.T1.P15
- `plain pinned sync accepts a proved successor of the requested fork`: REQ-SYNC-1-T2589H.T1.P9, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P19
- `a sync pinned to a disputed fork at a height above its responder's successor tip (the successor restarted the numbering) → the responder serves the proven successor and the requester accepts it: synced onto the successor, the source not blacklisted`: UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P17
- `a spectator receives an unknown-fork block sent after its current fork was in place: the sender serves a valid latest-fork proof, not the block's fork, so it is blacklisted and the spectator aborts`: UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P8
- `a left fork whose window the successor's snapshot post cleared → the responder serves the verified successor and the requester accepts it: synced, neither side blacklists or strikes the other`: REQ-SYNC-1-T2589H.T1.P2, UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P16
- `right after the fork's start, a responder that cannot prove a block on the latest fork (still syncing) → rejected and blacklisted at once, no grace; it does not blacklist the requester`: UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P9
- `a still-syncing responder asked at once open-ended and for the requester's tip height → each request is judged by itself: the open-ended one has no consequence, the pinned one is rejected and blacklists the responder once with no strike; the participant requester does not abort`: REQ-SPC-4-Y33NQX.T1.P2, UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P10
- `a valid proof below the chain's anchor asked for at once at its own height and at the requester's higher tip → no verdict for the first request; the second is rejected and blacklists the responder once with no strike`: REQ-SPC-4-Y33NQX.T1.P3, UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P11
- `one sync request supports initial load and exact recovery`: none
- `a synced spectator that gets an undecodable payload from a participant → the participant blacklisted, the spectator aborts`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P144
- `a participant whose responder answers with an empty payload and no still-syncing note → rejected, answer without a payload, responder blacklisted, the requester's view unchanged`: UNIT-TEST-SPECTATE-SERVICE-4-KR2XHH.P12
- `a dispute opens on the pinned fork after the proof was served → a participant takes nothing, responder neither rejected nor blacklisted`: REQ-SYNC-9-NGJ447.T1.P4, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P28
- `the same-fork target snapshot lands before validation → accepts the proof`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P13, UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P8, INV-SYNC-2-AT3RXE.T1.P3
- `a last-milestone block whose bytes do not decode → milestones invalid, the sync does not throw`: none
- `a served last milestone of 33 blocks → rejected before the on-chain snapshot read and any state-proof walk (chain tier or trusted start), responder blacklisted`: REQ-SYNC-7-C4NHG9.T1.P3, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P142
- `a served last milestone of exactly 32 blocks → not refused by the block bound; the whole-proof byte admission judges it next (32 served blocks exceed 24,000 bytes)`: REQ-SYNC-7-C4NHG9.T1.P4, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P143
- `a served whole proof of exactly 24,000 encoded bytes → admitted: the sync goes on to its chain reads`: REQ-SYNC-7-C4NHG9.T1.P1, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P140
- `a served answer with 6 dispute windows → not refused for their count: the sync goes on to its chain reads`: REQ-SYNC-7-C4NHG9.T1.P9
- `a served answer with 7 dispute windows → rejected before the on-chain snapshot read and any state-proof walk, responder blacklisted`: REQ-SYNC-7-C4NHG9.T1.P10
- `a participant with more dispute windows above the chain's snapshot than the configured limit → answers still syncing and posts the latest fork's snapshot; then it serves its proof with no window`: REQ-SPC-3-AZBKR1.T1.P13
- `a synced spectator with more dispute windows above the chain's snapshot than its limit → answers still syncing and posts nothing: the chain's snapshot stays and the spectator stays SYNCED`: REQ-SPC-3-AZBKR1.T1.P14
- `a served answer with one milestone snapshot more than milestones → rejected before the on-chain snapshot read and any state-proof walk, responder blacklisted`: REQ-SYNC-7-C4NHG9.T1.P11
- `a served whole answer of exactly the configured maximum of 65,536 encoded bytes → not refused for its size: the sync goes on to its chain reads`: REQ-SYNC-7-C4NHG9.T1.P14
- `a served whole answer one word above 524,288 encoded bytes → rejected before the on-chain snapshot read and any state-proof walk, responder blacklisted`: REQ-SYNC-7-C4NHG9.T1.P15
- `a responder whose own encoded answer is one byte above the limit → answers still syncing; at exactly the limit it serves the answer`: REQ-SPC-3-AZBKR1.T1.P15
- `a served start snapshot of exactly 50,016 encoded bytes → not refused for its size`: REQ-SYNC-7-C4NHG9.T1.P6
- `a served start snapshot one word above 50,016 encoded bytes → rejected before the on-chain snapshot read and any state-proof walk, responder blacklisted`: REQ-SYNC-7-C4NHG9.T1.P7
- `a served block above 50,016 encoded bytes in a proof that a raised proof limit admits → rejected before the on-chain snapshot read and any state-proof walk, responder blacklisted`: REQ-SYNC-7-C4NHG9.T1.P8, UNIT-TEST-INCOMING-PROOFS-2-YEHPFZ.P4
- `a responder whose own proof is above the sync admission limits → answers still syncing with no proof; the requester gives it no verdict and keeps its view, and syncs from another responder; back within the limits the responder serves again`: REQ-SPC-3-AZBKR1.T1.P11, UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P15
- `a responder whose own proof is above the sync admission limits, asked for a pinned height → its still-syncing answer fails that height: the responder is rejected and blacklisted with no strike, the participant requester keeps its view and does not abort`: REQ-SPC-3-AZBKR1.T1.P12
- `a served whole proof one word above 24,000 encoded bytes → rejected before the on-chain snapshot read and any state-proof walk (chain tier or trusted start), responder blacklisted`: REQ-SYNC-7-C4NHG9.T1.P2, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P141
- `a milestone holds both, authored by one participant → rejected before anything is stored, the responder blacklisted; the author alone is slashed, by its double-sign proof, and the requester goes on`: REQ-SYNC-13-REKZQ3.T1.P1
- `two milestones hold one each, confirmed by one participant and authored by others → rejected before anything is stored, the responder blacklisted; the confirmer alone is slashed, by its double-sign proof`: REQ-SYNC-13-REKZQ3.T1.P2
- `no signer signed both → rejected and the responder blacklisted, nobody is slashed or disputed; then the requester syncs from an honest participant`: REQ-SYNC-13-REKZQ3.T1.P3
- `a milestone wholly below the chain's anchor holds both, signed by one key outside the channel → rejected and the responder blacklisted, that key is no double signer of the channel: no proof, no slash, no dispute`: REQ-SYNC-13-REKZQ3.T1.P4
- `a skipped milestone holds two blocks one participant signed at the heights 2^53 and 2^53 + 1 → different heights are no conflict: the sync is verified, the responder is not blacklisted, no proof, no slash, no dispute`: REQ-SYNC-13-REKZQ3.T1.P8
- `a spectator is served both by a peer outside the channel, signed by participants → the spectator aborts on the double signing, the responder is blacklisted, nothing of the proof is stored, no fraud proof, no slash, no dispute`: REQ-SYNC-13-REKZQ3.T1.P6
- `a spectator is served both by a peer outside the channel, the second one signed by a key outside the channel alone → the responder is blacklisted and nothing is stored; the spectator does not abort`: REQ-SYNC-13-REKZQ3.T1.P9
- `on-chain snapshot ahead of the payload genesis on the same fork → milestones and the latest-fork outbound run verified from it, accepted`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P34
- `a responder reads the on-chain snapshot from the chain, not its local diamond → the payload is accepted`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P133, REQ-MIRROR-6-0WSB4V.T1.P17
- `requester's provider behind the responder's after a snapshot post → the sync waits until its chain head reaches the payload's chain block, then verifies from the moved anchor and accepts; responder kept`: INV-SYNC-2-AT3RXE.T1.P4, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P117
- `requester's provider stays behind the payload's chain block for one agreement window → not synced, no verdict on the responder: no rejection, no strike, still connected, not blacklisted`: INV-SYNC-3-A7A2ED.T1.P34, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P118
- `responder's own provider lags the logs another node streamed into its storage → the payload names the streamed block, the lagging requester waits for it and accepts; responder kept`: INV-SYNC-2-AT3RXE.T1.P5, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P120
- `requester's sync service stops while it waits for its chain head → not synced at once with no verdict, before the agreement window ends`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P119
- `the joiner's next chain block reaches the block the answer names → the proof is verified and the joiner syncs from that answer: one request, no abort`: REQ-SYNC-10-J8A5X2.T1.P8
- `the joiner's next chain block is still below the block the answer names → nothing is taken and the joiner aborts at once: no further block is waited for and no other participant is asked`: REQ-SYNC-10-J8A5X2.T1.P9
- `a milestone prepended wholly below the on-chain anchor carrying a snapshot above it → sync accepted, neither its block nor the snapshot is stored`: none
- `milestone snapshot at the requester's own finalized point altered → accepted from that point, the altered snapshot is not stored`: none
- `every milestone below the on-chain anchor with a forged newer snapshot → rejected, milestones invalid`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P33
- `outbound block above the on-chain anchor forged → rejected, latest-fork outbound blocks invalid`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P31
- `served window still in its kill period → not accepted, no verdict, responder not blacklisted`: REQ-SYNC-4-AWHFPA.T1.P1
- `served window the chain does not hold → rejected, dispute window not on chain`: REQ-SYNC-4-AWHFPA.T1.P2
- `dispute opens on the latest fork after the payload was served → not accepted, no verdict, responder not blacklisted`: REQ-SYNC-4-AWHFPA.T1.P3
- `window past its kill period served with a dispute the chain killed next to the surviving ones → not rejected: only the survivors are reduced, the requester syncs and the responder is not blacklisted`: INV-SYNC-1-XCQZ28.T1.P25, UNIT-TEST-SYNC-WINDOW-LINEAGE-1-0VCHCF.P1
- `payload older than the latest fork's reduction, its reduced window missing → not accepted, no verdict, responder not blacklisted`: REQ-SYNC-4-AWHFPA.T1.P4
- `dispute opens on the latest fork after the payload was served, its kill period over but the chain has not reduced it → not accepted, no verdict, responder not blacklisted`: REQ-SYNC-4-AWHFPA.T1.P17
- `the chain reduces the served window after the sync read the window, the payload claiming another successor → the reduction call reverts on the reduced window: the responder is suspected (one strike), not rejected or blacklisted`: UNIT-TEST-SYNC-WINDOW-LINEAGE-1-0VCHCF.P7
- `the chain reduces the served window after the sync read the window, then the requester's node fails the reduction call internally → the sync throws, no verdict, responder not blacklisted`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P134
- `the chain reduces the served window after the sync read the window, then the requester's node runs the reduction call out of gas → the sync throws, no verdict, responder not blacklisted`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P135
- `first dispute window not on the on-chain fork → rejected, dispute window not linked`: INV-SYNC-1-XCQZ28.T1.P7, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P36
- `second dispute window not continuing from the first reduced fork → rejected, dispute window not linked`: INV-SYNC-1-XCQZ28.T1.P8, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P37
- `payload served before the chain adopted its window's reduced fork → prefix skipped, accepted, responder not blacklisted`: INV-SYNC-1-XCQZ28.T1.P9, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P39
- `adopted prefix window claiming a reduced fork the chain did not record → rejected, dispute window not linked`: INV-SYNC-1-XCQZ28.T1.P10, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P40
- `single dispute window starting at the on-chain fork → accepted`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P38
- `chain-final unadopted window with a fabricated inbound successor → accepted, no window inbound block stored, inbound head unchanged`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P93
- `window reduced locally during sync → accepted, its inbound blocks stored`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P94
- `window the chain has not reduced, its kill period over, served with a fabricated inbound successor → the reduction call reverts: the responder is suspected, not rejected; no window inbound block stored, inbound head unchanged`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P97
- `unreduced window whose disputes name a fork without a window, claiming a fabricated self-consistent reduced fork → rejected as disputes the chain does not commit, responder blacklisted, nothing persisted`: INV-SYNC-1-XCQZ28.T1.P15, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P98
- `unreduced window whose disputes name the window's fork under another channel, claiming a fabricated self-consistent reduced fork → rejected as disputes the chain does not commit, responder blacklisted, nothing persisted`: INV-SYNC-1-XCQZ28.T1.P16, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P99
- `reduction lands on chain after the sync read the window, with a fabricated inbound successor → accepted, no window inbound block stored, inbound head unchanged`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P95
- `window reduced locally during sync, with forged confirmation signatures → accepted, no forged signature stored`: INV-SYNC-1-XCQZ28.T1.P20, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P110
- `chain-final unadopted window with forged confirmation signatures, an uncommitted dispute and a forged window snapshot → rejected for the uncommitted dispute, none of them stored`: INV-SYNC-1-XCQZ28.T1.P18, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P111
- `reduction lands on chain after the sync read the window, with forged confirmation signatures, an uncommitted dispute and a forged window snapshot → rejected for the uncommitted dispute, none of them stored`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P112
- `chain-final unadopted window synced by a requester that handled none of its dispute logs → the sync stores no confirmation and deletes the left fork: a later read of the window keeps none of its disputes and audits nothing`: INV-SYNC-1-XCQZ28.T1.P19
- `unreduced window served with its reduce input twice → rejected, more than one reduce input in a window, responder blacklisted, the requester stays on the source fork without the successor genesis`: REQ-SYNC-7-C4NHG9.T1.P13
- `unreduced window whose reduce input lists its dispute twice → rejected, a dispute listed twice in a window, responder blacklisted, the requester stays on the source fork`: REQ-SYNC-7-C4NHG9.T1.P12
- `unreduced window served without a reduce input → rejected, unresolved window without its reduce input, responder blacklisted, the requester stays on the source fork without the successor genesis`: UNIT-TEST-SYNC-WINDOW-LINEAGE-1-0VCHCF.P4
- `unreduced window served with a reduce input that carries no dispute → rejected, reduce input without disputes, responder blacklisted, the requester stays on the source fork without the successor genesis`: UNIT-TEST-SYNC-WINDOW-LINEAGE-1-0VCHCF.P5
- `chain-final unadopted window served with another reduced fork than the chain recorded → rejected, reduced fork mismatch, responder blacklisted, nothing persisted`: INV-SYNC-1-XCQZ28.T1.P1, INV-SYNC-3-A7A2ED.T1.P10, UNIT-TEST-SYNC-WINDOW-LINEAGE-1-0VCHCF.P6
- `window past its kill period served with only the dispute the chain killed → nothing is left to reduce: the responder is suspected (one strike), not rejected or blacklisted, the requester stays on the fork`: UNIT-TEST-SYNC-WINDOW-LINEAGE-1-0VCHCF.P2
- `payload for the successor of a disputed fork served without the window that leads to it → the windows end at the on-chain fork: rejected, genesis snapshot invalid, responder blacklisted, the successor genesis not stored`: INV-SYNC-1-XCQZ28.T1.P27, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P139
- `genesis of the on-chain fork served with altered snapshot data under the same fork id → rejected, genesis snapshot invalid, responder blacklisted, the held genesis is kept`: INV-SYNC-1-XCQZ28.T1.P3, INV-SYNC-3-A7A2ED.T1.P12, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P7
- `same-fork payload with an outbound block before its genesis → rejected, pre-genesis outbound blocks invalid, responder blacklisted, the block not stored`: INV-SYNC-1-XCQZ28.T1.P4, INV-SYNC-3-A7A2ED.T1.P16, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P138
- `successor payload whose outbound run up to its genesis ends with a block that does not link → rejected, pre-genesis outbound blocks invalid, responder blacklisted, the requester stays on the source fork without the block`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P10
- `genesis-only payload (block zero alone) with only the timestamp changed → rejected, genesis timestamp mismatch, responder blacklisted, altered genesis not stored`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P121
- `genesis-only payload (block zero alone) matching the on-chain genesis → accepted, responder not blacklisted`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P122
- `the first produced block's snapshot on chain (block one, not a genesis), unaltered payload → accepted, no rejection, responder not blacklisted`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P126
- `reduced-fork genesis with only the timestamp changed → rejected, genesis timestamp mismatch, altered genesis not stored`: INV-SYNC-1-XCQZ28.T1.P13, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P123
- `chain past genesis on the same fork, lagging requester, genesis with only the timestamp changed → accepted, the held genesis is kept`: INV-SYNC-1-XCQZ28.T1.P22, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P125
- `successor genesis applied while the chain has not yet expired its origin window → not synced, no verdict, responder not blacklisted, not stored`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P124
- `genesis-case window snapshot with only the timestamp changed → rejected, window genesis timestamp mismatch, responder blacklisted, the held genesis is kept`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P127
- `genesis-case window snapshot unaltered → accepted, responder not blacklisted, the genesis stays the genuine one`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P128
- `genesis-case window applied while the chain has not yet expired its kill period → not synced, no verdict, responder not blacklisted, the held genesis is kept`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P129
- `served window in its kill period the requester has not applied → not accepted, no verdict, responder not blacklisted`: REQ-SYNC-4-AWHFPA.T1.P6
- `committed dispute missing locally → recovers before generating the payload`: UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P9
- `a disputed window's reduction for the payload is read from the chain, never the local diamond`: REQ-MIRROR-6-0WSB4V.T1.P28
- `all dispute events suppressed → recovers and proves the successor fork`: none
- `reduce data unavailable for a disputed window → the request fails, no fraud proof stored`: UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P11
- `dispute window unavailable → the request fails, the requester is not blacklisted`: UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P6, REQ-SPC-3-AZBKR1.T1.P7
