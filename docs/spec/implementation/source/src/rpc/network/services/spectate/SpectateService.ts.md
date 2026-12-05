# SpectateService.ts

> **Source:** [src/rpc/network/services/spectate/SpectateService.ts](../../../../../../../../../src/rpc/network/services/spectate/SpectateService.ts)

## Requirements

- [`INV-SYNC-1-XCQZ28` (Nothing trusted on receipt)](../../../../../../../specification/peer-communication/synchronization.md#inv-sync-1-xcqz28)
  Contradicts: the genesis timestamp is bound to chain values read in the sync (step-1 chain genesis on the same fork, the origin window's chain-expired kill-period end for a successor), and a self-reduced genesis-case window's snapshot to its disputes' signed `latestStateSnapshotHash` once the chain's kill period ended ([`FIND-SECURITY-6-884TAJ`](../../../../../../../audit/open-findings.md#find-security-6-884taj)); past genesis on chain the payload's timestamp is accepted unverified unless a genesis is held, and the chain no longer judges that fork's block 0 ([`FIND-FRAUD-1-TRWDPS`](../../../../../../../audit/open-findings.md#find-fraud-1-trwdps)). The former chain-final reduction-input persistence path is removed; its broader regression assessment remains pending.
- [`INV-SYNC-2-AT3RXE` (Requester-anchored validation)](../../../../../../../specification/peer-communication/synchronization.md#inv-sync-2-at3rxe)
  Contradicts: Responder step 4 puts the on-chain-tip-to-genesis outbound range in every payload; `generateSyncPayload` sends it only across forks and `applySyncResponse` requires it empty on the same fork, decided by no requirement. See [`OQ-IMPL-SYNC-BOUNDARY-1-4AFPKM` (Same-fork outbound range in the sync payload)](../../../../../../open-questions.md#oq-impl-sync-boundary-1-4afpkm).
- [`INV-SYNC-3-A7A2ED` (Fail-closed with caller-owned consequence)](../../../../../../../specification/peer-communication/synchronization.md#inv-sync-3-a7a2ed)
  Contradicts: a local reduction out-of-gas in `requestSync` on a window the chain has reduced is classified as invalid served evidence and blacklists the responder (on an unreduced window it is no verdict); reduction gas sufficiency is unverified ([`FIND-SYNC-REDUCTION-GAS-1-AJE985`](../../../../../../../audit/open-findings.md#find-sync-reduction-gas-1-aje985)).
- [`INV-SYNC-4-Z6HER7` (Read-only trust establishment)](../../../../../../../specification/peer-communication/synchronization.md#inv-sync-4-z6her7)
- [`REQ-SYNC-1-T2589H` (Minimum-target proving)](../../../../../../../specification/peer-communication/synchronization.md#req-sync-1-t2589h)
- [`REQ-SYNC-2-TNT4F4` (Economic soundness before adoption)](../../../../../../../specification/peer-communication/synchronization.md#req-sync-2-tnt4f4)
- [`REQ-SYNC-3-1P5ZHT` (Suffix through the standard pipeline)](../../../../../../../specification/peer-communication/synchronization.md#req-sync-3-1p5zht)
- [`REQ-SYNC-4-AWHFPA` (No verdict for a dispute window the chain has not reduced)](../../../../../../../specification/peer-communication/synchronization.md#req-sync-4-awhfpa)
- [`REQ-SYNC-5-M7W6JX` (Install only from where the requester stands)](../../../../../../../specification/peer-communication/synchronization.md#req-sync-5-m7w6jx)
- [`REQ-SPC-3-AZBKR1` (No permanent exclusion for can't-prove-yet)](../../../../../../../specification/peer-communication/synchronization.md#req-spc-3-azbkr1)
- [`REQ-GOSSIP-4-J5Z4DF` (Eligible transport contribution)](../../../../../../../specification/peer-communication/block-gossip.md#req-gossip-4-j5z4df)
- [`REQ-MSG-9-BFN9P5` (Spectating MUST be fail-closed)](../../../../../../../specification/settlement/cross-layer-messages.md#req-msg-9-bfn9p5)
- [`REQ-MIRROR-1-XCY9CB` (Constrained equivalence)](../../../../../../../specification/enforcement/local-mirror.md#req-mirror-1-xcy9cb)
- [`REQ-SP-10-JMVHTB` (After successful synchronization, persist the verified start and retained…)](../../../../../../../specification/disputes/state-proofs.md#req-sp-10-jmvhtb)
  Contradicts: retained, unexecuted proof support can contaminate installed history ([`FIND-PROOF-PERSISTENCE-1-HYC9DS`](../../../../../../../audit/open-findings.md#find-proof-persistence-1-hyc9ds)).
- [`REQ-MSGSTORE-1-6ME9D7` (Content-addressed store with tip tracking)](../../../../../../../specification/storage/message-blocks.md#req-msgstore-1-6me9d7)
- [`INV-PROOFSTORE-1-0N80S6` (The proof write and the state install are one step)](../../../../../../../specification/storage/proof-store.md#inv-proofstore-1-0n80s6)
- [`REQ-PROOFSTORE-3-FDNJYN` (Seeding from a verified synchronization)](../../../../../../../specification/storage/proof-store.md#req-proofstore-3-fdnjyn)
- [`REQ-PROOFSTORE-10-0TA996` (The verdict on a received proof)](../../../../../../../specification/storage/proof-store.md#req-proofstore-10-0ta996)
- [`REQ-FP-10-2FZ8GT` (Two conflicting final histories)](../../../../../../../specification/disputes/fraud-proofs.md#req-fp-10-2fz8gt)

## UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT

Requester verification chain

- Setup: Serve payloads with each element individually forged; alter echoes; force each abort step and snapshot race; both requester roles; a responder that answers it is still in its own initial sync, alone or to a `requestSync` caller and `syncBlockSource` callers sharing one request; a requester chain view behind the responder's that catches up, never catches up, or whose sync service stops during the wait
- Oracle: Every forgery aborts at its step with role-correct consequences; echoes ignored; no transaction ever sent; valid payload adopts and replays; a still-syncing answer is `SyncResult.ResponderSyncing` from `requestSync` with no close, strike or blacklist, and `false` from `syncBlockSource` with one counted close (allow-retry, no blacklist) per answer however many block-source callers share it; a chain view behind the payload's chain block is waited for up to one agreement window, then the sync fails with no verdict

- [ ] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P1` — forged dispute window
- [ ] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P2` — altered echo ignored
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P3` — spectator full abort
- [ ] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P4` — no-transaction property
- [ ] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P5` — valid adoption + suffix replay
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P6` — one-in-flight per peer
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P7` — forged genesis snapshot
- [ ] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P8` — forged state proof
- [ ] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P9` — forged latest finalized state
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P10` — forged pre-genesis outbound blocks
- [ ] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P11` — forged latest-fork outbound blocks
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P12` — participant served a real proof behind the on-chain snapshot: nothing installed, its head kept, the responder neither rejected nor blacklisted
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P13` — same-fork proof remains adoptable when its exact target snapshot lands before validation
- [ ] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P15` — height-too-old simulation with a different on-chain snapshot fails
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P19` — ordinary pinned sync adopts a verified successor without an optional flag
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P20` — ordinary pinned sync refuses an unknown fork and preserves local fork identity
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P21` — concurrent proof verification does not treat a local simulated reduction as chain finality
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P22` — a chain reduction landing after window persistence cannot reject an honest proof
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P23` — an already-final chain window contributes no local reduction input
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P24` — two source syncs share one local EVM; a second persist after the first reduction cannot reject either proof or blacklist either responder
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P25` — two identical supplied windows cause one finality multicall and reject with dispute window not linked
- [ ] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P27` — an unfinalized block whose bytes do not decode is refused by the pipeline: the sync rejects with "block confirmation rejected", never "block confirmation threw"
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P28` — a pinned proof whose fork is disputed after it was served is accepted, and the responder is neither rejected nor blacklisted
- [ ] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P29` — a same-fork proof ending at the on-chain height with a different snapshot is rejected because it regresses the on-chain snapshot
- [ ] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P30` — a milestone snapshot above the on-chain anchor that was altered is rejected as invalid milestones
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P31` — a forged outbound block above the on-chain anchor is rejected as invalid latest-fork outbound blocks
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P33` — a proof whose milestones all start below the on-chain anchor behind a forged newer snapshot is rejected as invalid milestones and nothing is installed
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P34` — a same-fork proof whose threshold is the on-chain snapshot ahead of the fork genesis verifies with only the milestones above it; the latest-fork outbound run is checked from that on-chain snapshot
- [ ] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P35` — a same-fork proof ending below the on-chain height is rejected because it regresses the on-chain snapshot
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P36` — a first dispute window on a real fork of the channel other than the on-chain fork is rejected as dispute window not linked
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P37` — a second dispute window that does not start at the first window's reduced fork is rejected as dispute window not linked
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P38` — a single dispute window starting at the on-chain fork is accepted with no rejection
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P39` — a payload served while the chain was still on the window's fork and applied after the chain adopted the window's reduced fork: the adopted prefix is skipped, the sync is accepted with no rejection, and the responder is not blacklisted
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P40` — the same late payload with its chain-final window claiming a reduced fork the chain did not record: nothing is skipped and the sync is rejected as dispute window not linked
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P41` — An injected internal failure on the second sync-replay tail block throws, preserves the first replayed full state, stores no failed block, and does not blacklist the responder
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P42` — An unpinned latest request with missing local fork installation uses the chain-derived target, refuses without blacklisting the requester
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P43` — An unpinned request to a responder on an old local fork installs the verified chain-derived successor without blacklisting either peer
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P44` — A participant sync accepts its local finalized tier without mirror or chain walks or responder penalty
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P45` — After local-final proof verification succeeds, a forged latest-fork outbound block still fails the independent sync check
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P46` — A fresh requester skips absent private finality, accepts the mirror proof walk and does not query the chain
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P47` — A fresh requester missing a consumed top-up accepts canonical proof verification after the mirror returns false, with no penalty
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P48` — A conflicting proof fails the private-final walk but passes the mirror walk without chain query; the sync does not install it and replays none of its blocks; its author, a signer of both blocks, gets a double-sign proof, the participant disputes the fork at once, and the relaying responder is not rejected or blacklisted
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P49` — A requester whose mirror lacks the newer anchor accepts sync through chain-anchor fallback after genesis-start verification fails
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P50` — A requester whose mirror has the anchor but lacks later consumed inbound evidence accepts chain fallback without penalty
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P51` — Undecodable retained last-block bytes return false at all three proof tiers; sync rejects as invalid milestones and blacklists the responder without throwing
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P52` — Local-final executor failure during sync throws with no later walk, proof-rejection reason or blacklist
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P53` — Mirror executor failure during fresh sync throws with no chain walk, installed head, proof rejection or blacklist
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P54` — Node RPC failure after mirror false during fresh sync throws without installing a head or penalizing the responder
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P55` — A checked block signed by a real participant other than its author makes sync reject/blacklist without storing proof blocks
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P56` — An unrecoverable required confirmation makes sync reject/blacklist as invalid proof, without throwing or storing proof blocks
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P57` — Undecodable material inside a wholly skipped pre-anchor milestone does not prevent sync; planted historical block and snapshot are not stored
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P58` — Excess milestone snapshots make sync reject/blacklist and store neither proof blocks nor excess snapshots/states
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P59` — Missing milestone snapshot makes sync reject/blacklist without storing proof blocks
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P60` — Exact one-snapshot-per-milestone payload syncs successfully, stores the checked head, and reconstructs a chain-valid proof
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P61` — An empty genesis proof with zero snapshot entries syncs successfully and installs the genesis state with head remaining -1
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P62` — A participant missing unfinalized genesis-linked block zero syncs and replays it from genesis, reaches the same block and state, then authors onward; the progressed proof verifies on chain
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P63` — Two unfinalized participant changes remain inside the final milestone tail rather than starting milestones; a sync-only observer replays them, obtains the same state and participants, and reconstructs a verified proof
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P64` — A spectator with its own later finalized point accepts an earlier-start proof containing a newer unfinalized tail, preserves its finalized block, reaches the same latest state, and does not blacklist the responder
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P65` — A responder serving a valid historical proof ending below the spectator's finalized point costs nothing: the spectator installs nothing, keeps its current height and application-state hash, and neither rejects nor blacklists it
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P66` — An honest isolated spectator whose own proof ends below the requester's final point costs nothing: not installed, not rejected, not blacklisted; the requester head remains unchanged
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P67` — An honest same-key restarted responder whose resynced but later isolated proof is older costs nothing: not rejected, not blacklisted; the requester preserves its final block and application-state hash
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P68` — When the chain anchor advances into an in-flight proof range, sync succeeds without blacklisting, persists the anchor block and newer state while omitting below-anchor history, and rebuilds an anchor-start proof that synchronizes a fresh spectator
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P69` — A tail block also used as earlier-change support is replayed during real observer sync; every tail block hash and latest application-state hash match the responder
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P70` — A forged transition in a repeated tail block passes proof persistence but is executed during tail replay; a fresh spectator reaches SYNCED then returns to OPENED and closes, while the honest responder proof remains valid
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P71` — Applying the same anchor-rooted proof twice while its head is locally final accepts both, performs no second state install or replay, and preserves exact stored block hashes/signers and state hash
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P72` — Applying an older proof then a newer final proof accepts both and installs the new state while preserving older-only block hashes/signers and storing newer proof block hashes
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P73` — After installing the anchor state, receiving a valid run with earlier genuine supplied state still accepts and replays using held state to reach the responder tip without blacklist
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P74` — Receiving a proof rooted before a newly adopted anchor retains the observed anchor and suffix, and reconstructs a chain-valid proof whose material starts no earlier than that anchor
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P75` — Syncing past an unposted finalized departure stores its hop and reconstructs a valid multi-milestone proof including the departure hop
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P76` — After a first sync, a newer proof verifies from private finality without another mirror-anchor or chain walk, while reconstruction still starts at the original mirrored anchor
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P77` — Applying known proof data twice then new data produces state-install counts 1/0/1, zero replay on repetition, preserves earlier block hashes, and yields the new state and a chain-valid reconstruction
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P78` — A synced unfinalized tail persists both replayed blocks and their snapshots, keeps the full state of the head only (not of the tail block below it), and advances the active head through the tail
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P79` — A wholly pre-anchor milestone with forged participant snapshot is skipped without storing its block/snapshot; retained proof syncs and reconstructs from the anchor
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P80` — A forged participant-change prefix inside an anchor-containing run is clipped; its block/snapshot is absent while retained suffix syncs and reconstructs from the anchor
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P81` — A later support block retains the signature needed for virtual finality, gap history is absent, and reconstruction ending at that support block uses the two-block run and verifies
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P82` — Verified support evidence outside replay is stored as a block with its signatures but does not cause its resulting snapshot or full state to be stored
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P84` — A threshold hop above the anchor syncs without contiguous gap history; those gap heights remain absent and reconstruction verifies from the anchor
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P85` — After compact sync, two later final blocks advance the spectator reconstruction to the new head while stored original support evidence remains unchanged
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P86` — After compact sync and progress, a new chain anchor becomes the reconstruction start; rebuilt proof needs no earlier evidence although previously stored support blocks remain
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P87` — After installing a newer finalized proof, an older valid payload ending below local finality is not installed and costs the responder nothing: no rejection, no blacklist, and the active head unchanged
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P88` — An overlapping occurrence with different authenticated contents at the same height/author is rejected as invalid milestones, blacklists its responder and stores none of the inspected proof blocks
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P89` — When requester latest height equals the served finalized replay base, sync reuses its state without unsafeSetLatestState, reaches the tip and matches responder state without blacklist
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P90` — When requester latest height is one below the served finalized replay base, sync installs the base, reaches the tip and matches responder state without blacklist
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P91` — An unpinned latest-state sync served while responder successor installation is held moves the requester off the source fork and blacklists neither side
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P92` — sync persists only the checked region when the chain anchor advances across malformed skipped history
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P93` — a chain-final window the chain has not adopted, whose inbound list carries an extra fabricated successor: the sync is accepted, none of the listed inbound blocks is stored, and the requester's inbound head is unchanged
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P94` — a window the requester reduces locally during the sync: the sync is accepted and exactly the served inbound blocks are stored, with the inbound head on the last one
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P95` — the P93 payload while the reduction lands on chain after the requester's finality read and before its window fetch, so its local reduction returns early: the sync is accepted, none of the listed inbound blocks is stored, and the inbound head is unchanged
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P96` — the P93 payload while a concurrent sync of the genuine payload reduces the window in the requester's local diamond after this sync persisted the window and before it reduces: both syncs are accepted, only the genuine inbound blocks are stored, and the inbound head is on the last genuine block
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P97` — a window the requester reduces locally during the sync whose inbound list carries an extra fabricated successor: while the chain has not reduced the window: the local reduction reverts, the sync fails with no verdict naming the window and no blacklist, no listed inbound block is stored, the inbound head is unchanged, and the local window stays unreduced
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P98` — an unreduced window at the on-chain fork whose disputes name a fork without a dispute window, claiming a fabricated reduced fork with a self-consistent genesis: the sync is rejected as a dispute window mismatch, the responder is blacklisted, the requester stays on its fork, the local window stays unreduced, and no inbound block is stored
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P99` — the P98 payload when its disputes name the window's fork under a channel without a dispute window: the sync is rejected as a dispute window mismatch, the responder is blacklisted, the requester stays on its fork, the local window stays unreduced, and no inbound block is stored
- [ ] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P100` — a chain-final window the chain has not adopted, followed by a window the requester reduces during the sync: the sync is accepted, none of the first window's listed inbound blocks is stored, the second window's served inbound blocks are stored, and the inbound head is on the second window's last block. Owed: no test yet, blocked on harness staging of two linked dispute windows
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P101` — The runtime is disposed while the sync install is held: the install released after the cut-off sends nothing to the responder or any other peer, the disposal is not held by it, and a fresh runtime for the same signer engages.
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P102` — A successor sync whose install read fails after the VM write throws; the VM is restored, the successor genesis is not stored, the fork stays and the responder is not blacklisted.
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P103` — With the successor sync held at its install entry, a queued successor block's queue timeout sees an unknown fork, not a known stale one, and probes its source; after the install the block is stored on the successor and neither reduced peer is blacklisted.
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P104` — With the fork's first outbound block at the chain anchor and a later exit above it, the responder serves and a fresh requester stores only the block above the anchor; the requester's dispute carries that block and the chain accepts the dispute proof.
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P106` — With the sync install held after staging, the held install commits, and the sync reaches the tip without blacklisting the responder.
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P107` — A requester that already holds the base, with an executed block at the base height that conflicts with the served history: the conflict is found when the proof is judged, nothing is installed, no one is blamed, the local state is kept and the spectator aborts.
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P108` — A spectator that installed a later point from one source, without the state at an earlier point, applies another source's payload based at that earlier point: `persistSyncPayload` keeps the local state (`unsafeSetLatestState` not called), the VM state equals the source's at the same height, and the next live blocks execute with no fraud proof or cut source
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P109` — The P108 case for a pending participant: it stays pending through the sync, disputes nothing, and the next live block seats it
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P110` — a window the requester reduces locally during the sync, served with an extra signature on each dispute confirmation: the sync is accepted and no extra signature is stored
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P111` — a chain-final window the chain has not adopted, served with an extra signature on each dispute confirmation, a confirmation of an uncommitted dispute and a latest snapshot with another timestamp: the sync is accepted and none of them is stored
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P112` — the P111 payload while the reduction lands on chain after the requester's finality read and before its window fetch, so its local reduction returns early: the sync is accepted and none of the forged inputs is stored
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P113` — the P111 payload while a concurrent sync of the genuine payload reduces the window in the requester's local diamond first: the sync is accepted and none of the forged inputs is stored
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P114` — a sync call with no explicit timeout gets a request deadline of two agreement windows: a responder that does not answer in time fails it only after two windows
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P115` — a responder that answers it is still in its own initial sync: `requestSync` returns `SyncResult.ResponderSyncing` at once, the requester keeps the connection with no strike, and neither side blacklists the other
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P116` — one still-syncing answer shared by a `requestSync` caller and three `syncBlockSource` callers: one request, `requestSync` returns `SyncResult.ResponderSyncing`, every `syncBlockSource` returns false, and the requester counts one strike with no blacklist
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P117` — a requester whose provider lags a snapshot post the responder has seen: the sync waits until its chain head reaches the payload's chain block, verifies from the moved anchor and accepts, with the responder kept
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P118` — the requester's provider never reaches the payload's chain block: after one agreement window the sync fails with no verdict, no rejection, and the responder neither blacklisted nor disconnected
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P119` — the requester's sync service stops while the sync waits for its chain head: the sync fails at once with no verdict
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P120` — the responder's own provider lags logs another node streamed into its local diamond: the payload names the streamed block, the lagging requester waits for it and accepts, with the responder kept
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P121` — genesis-only payload before block zero, chain snapshot still genesis, only the genesis timestamp changed: rejected as genesis timestamp mismatch, responder blacklisted, the stored genesis stays the on-chain one
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P122` — the same genesis-only payload unaltered: accepted, responder not blacklisted, the stored genesis is the on-chain one
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P123` — successor-fork genesis with only its timestamp changed from the origin window's kill-period end: rejected as genesis timestamp mismatch and the altered genesis is not stored
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P124` — successor-fork genesis applied while the requester's local mirror already sees the origin window expired but the chain does not: not synced with no verdict, the origin window named unsettled, no rejection, the responder not blacklisted and the successor genesis not stored
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P125` — lagging requester holding the genesis, on-chain snapshot past genesis on the same fork, genesis altered only in its timestamp: accepted with no rejection and the held genesis is kept
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P127` — genesis-case window snapshot with only its timestamp changed: rejected as window genesis timestamp mismatch, responder blacklisted, the held genesis kept
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P128` — the same genesis-case window unaltered: accepted, responder not blacklisted, the genesis stays the genuine one
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P129` — genesis-case window applied while the chain's kill period is still open and the requester's clock runs ahead: not synced with no verdict, the window named unsettled, responder not blacklisted, the held genesis kept
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P126` — block 0's snapshot on chain, height 0 but not a genesis, unaltered payload: accepted with no rejection and the responder not blacklisted
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P130` — a fresh requester whose RPC node lags one block behind the newer exit snapshot its local diamond already applied from the chain's log: the sync waits for the responder's `chainBlock` and ends with no verdict, no rejection, the responder not blacklisted, and the local diamond keeps the newer anchor
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P131` — the same lagging node under the opened-status refresh (`StateManager.refreshOpenedStatusFromChain`): its pinned `isChannelOpen` read at the lagged head loses the event ordering and the local anchor keeps the newer exit snapshot
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P132` — Repeated occurrences of the same block contribute distinct signatures that merge in storage; the tail applies and reconstruction through the tail keeps the received hops as verified and proves the merged block final
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P133` — An install that aborts because the stored proof changed after the staging returns not synced with no rejection, and the responder is not blacklisted
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P135` — a synced proof whose hops consume an inbound top-up: the stored-proof staging loads those inbound runs before the state mutex, none is loaded while the mutex is held for the payload, and the payload is accepted
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P136` — an answer whose bytes do not decode as a sync payload (the first half of a real one): rejected as payload undecodable, the responder blacklisted
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P137` — an unreduced served window with a dispute whose bytes do not decode: rejected as dispute undecodable before any local reduction, the responder blacklisted, nothing of the window persisted
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P138` — a chain-final window the chain has not adopted, served with a reduced fork other than the chain's result: rejected as reduced fork mismatch, the responder blacklisted, the requester stays on the source fork
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P139` — an honest payload applied to a pinned request for a fork it neither ends on nor passes through: rejected as requested fork is not the latest, the responder blacklisted
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P140` — a genesis-only payload applied to a pinned request for height 0 of its fork: rejected as state proof has no block, the responder blacklisted
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P141` — a blind spectator served a final snapshot every participant signed whose total deposits are above the chain's: rejected as balance invariant failed, the responder blacklisted, the height kept and the snapshot not stored
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P142` — a blind spectator served a tail whose second block's author is not a participant: rejected as block confirmation rejected, the responder blacklisted, the first tail block executed and kept
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P143` — a payload whose final block conflicts with the one another sync installed while this payload's persistence was held: rejected as payload persistence aborted, its responder blacklisted, the other responder not, the installed block kept
- [x] `UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P144` — an honest payload whose walk holds two linked windows the chain has neither reduced nor finalized: rejected as more than one unreduced window, the responder blacklisted, the requester's fork, next height and inbound head kept

## UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD

Responder proving

- Setup: Request latest/pinned/height-0/above-latest/unknown-fork targets from varied local states
- Oracle: Pinned forks or verified successors proven; unrelated targets refused; a responder whose own view lags a disputed window fails the request without a verdict on the requester; malformed height rejected pre-walk; same-fork payload omits cross-fork evidence; refusal consequence documents [`DEF-10-199C7F`](../../../../../../../audit/open-findings.md#def-10-199c7f)

- [x] `UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P1` — latest-target success
- [x] `UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P2` — height-0 pin
- [x] `UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P3` — above-latest refused
- [ ] `UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P4` — unknown fork refused
- [ ] `UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P5` — malformed height cheap-rejected
- [x] `UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P6` — a responder whose disputed window is not yet locally readable: the request fails with an error reply and neither side blacklists the other
- [x] `UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P7` — pinned-target success
- [x] `UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P8` — same-fork payload emits an empty pre-genesis outbound segment while preserving the latest-fork outbound proof
- [x] `UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P9` — a recovered dispute window identifies a successor whose genesis is not installed; proof serving uses the computed genesis before installation
- [ ] `UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P10` — a disputed window whose disputes the responder holds but whose reduce consumed an inbound block its local diamond applied and its inbound storage lacks: the request fails with an error reply and the requester is not blacklisted
- [x] `UNIT-TEST-SPECTATE-SERVICE-2-CHK2PD.P11` — a disputed window the responder reads from chain events but whose reduced head it never received (a spectator cut off before that block): the request fails with an error reply and the responder stores no fraud proof

## UNIT-TEST-SPECTATE-SERVICE-3-DR93SK

The served inbound run of a fork links by hash from the fork genesis's inbound head up to the final point's inbound head.

- Setup: Factory-built linked message blocks from a random lower head; `getLinkedInboundRun` with equal heads, an upper head inside the run, a run that starts from another block, one that never reaches the upper head, one with a block that does not link to the block before it, and no run
- Oracle: The returned run equals the hand-picked prefix, empty for equal heads, and undefined for every unlinked or missing run

- [x] `UNIT-TEST-SPECTATE-SERVICE-3-DR93SK.P1` — both inbound heads equal: an empty run, whatever was served
- [x] `UNIT-TEST-SPECTATE-SERVICE-3-DR93SK.P2` — a linked run that passes the upper head: only the blocks up to it
- [x] `UNIT-TEST-SPECTATE-SERVICE-3-DR93SK.P3` — a run whose first block names another block below it: unlinked at the lower end, undefined
- [x] `UNIT-TEST-SPECTATE-SERVICE-3-DR93SK.P4` — a linked run that never reaches the upper head: unlinked at the upper end, undefined
- [x] `UNIT-TEST-SPECTATE-SERVICE-3-DR93SK.P5` — a block that does not link to the one before it, below the upper head: undefined
- [x] `UNIT-TEST-SPECTATE-SERVICE-3-DR93SK.P6` — no run while the heads differ: missing, undefined
