# StateProofModule.ts

> **Source:** [src/stateProof/StateProofModule.ts](../../../../../../src/stateProof/StateProofModule.ts)

## Requirements

- [`REQ-FIN-3-9P9J4Q` (A signature on block B is also an indirect vote for every ancestor of B on the…)](../../../../specification/protocol-model/finality.md#req-fin-3-9p9j4q)
- [`REQ-SP-1-9YABY1` (A milestone normally proves its first block final, directly or through…)](../../../../specification/disputes/state-proofs.md#req-sp-1-9yaby1)
- [`REQ-SP-2-ST4JJ4` (Proofs connect the trusted start through required final membership hops to the…)](../../../../specification/disputes/state-proofs.md#req-sp-2-st4jj4)
- [`REQ-SP-3-SP1JG4` (A membership hop requires signatures from the union of the previous…)](../../../../specification/disputes/state-proofs.md#req-sp-3-sp1jg4)
- [`REQ-PSCSTORE-1-7BDTEV` (Change points from the tail snapshots)](../../../../specification/disputes/state-proofs.md#req-pscstore-1-7bdtev)
- [`REQ-SP-8-9ZCCEJ` (Construct proofs from the mirrored chain anchor, which may lag the chain but…)](../../../../specification/disputes/state-proofs.md#req-sp-8-9zccej)
- [`REQ-FIN-7-RTZWQZ` (The threshold is unanimous over the _relevant participant set_)](../../../../specification/protocol-model/finality.md#req-fin-7-rtzwqz)
- [`REQ-FIN-4-ZFDDS6` (Consequently, in a channel with N participants, N consecutive blocks authored…)](../../../../specification/protocol-model/finality.md#req-fin-4-zfdds6)
- [`REQ-FP-7-4DD0D7` (A valid dispute fraud proof applied within the kill period kills the committed…)](../../../../specification/disputes/fraud-proofs.md#req-fp-7-4dd0d7)
- [`REQ-PROOFSTORE-2-DBN7SY` (Advance with own finality)](../../../../specification/storage/proof-store.md#req-proofstore-2-dbn7sy)
- [`REQ-PROOFSTORE-3-FDNJYN` (Seeding from a verified synchronization)](../../../../specification/storage/proof-store.md#req-proofstore-3-fdnjyn)
- [`REQ-PROOFSTORE-4-XB8Z9W` (Re-rooting on a chain anchor advance)](../../../../specification/storage/proof-store.md#req-proofstore-4-xb8z9w)
- [`REQ-PROOFSTORE-5-ZH56D4` (Reset on a fork change)](../../../../specification/storage/proof-store.md#req-proofstore-5-zh56d4)
- [`REQ-PROOFSTORE-6-X7FT2K` (Readers use the stored proof)](../../../../specification/storage/proof-store.md#req-proofstore-6-x7ft2k)
- [`INV-PROOFSTORE-2-4K6815` (The record may lag history but never lead it)](../../../../specification/storage/proof-store.md#inv-proofstore-2-4k6815)
- [`REQ-PROOFSTORE-8-R38KY5` (History pruning)](../../../../specification/storage/proof-store.md#req-proofstore-8-r38ky5)
- [`REQ-PROOFSTORE-9-H50Z18` (The tail and the head)](../../../../specification/storage/proof-store.md#req-proofstore-9-h50z18)
- [`REQ-PROOFSTORE-10-0TA996` (The verdict on a received proof)](../../../../specification/storage/proof-store.md#req-proofstore-10-0ta996)
- [`REQ-PROOFSTORE-11-JKK01Y` (A snapshot update when the stored proof grows)](../../../../specification/storage/proof-store.md#req-proofstore-11-jkk01y)
- [`INV-PROOFSTORE-3-VTD51G` (The final point never moves down and never changes at one height)](../../../../specification/storage/proof-store.md#inv-proofstore-3-vtd51g)
- [`INV-PROOFSTORE-4-H3SWXY` (No write drops a tail block the node signed)](../../../../specification/storage/proof-store.md#inv-proofstore-4-h3swxy)
- [`REQ-SNAPSTORE-2-Q7E6TQ` (Derived reads fail explicitly)](../../../../specification/storage/snapshots-and-states.md#req-snapstore-2-q7e6tq)
- [`REQ-SP-9-RNXP56` (Both synchronization and dispute audit try the peer's latest finalized state,…)](../../../../specification/disputes/state-proofs.md#req-sp-9-rnxp56)
- [`REQ-MIRROR-3-THD7K8` (Cache, never authority)](../../../../specification/enforcement/local-mirror.md#req-mirror-3-thd7k8)
- [`REQ-FP-10-2FZ8GT` (Two conflicting final histories)](../../../../specification/disputes/fraud-proofs.md#req-fp-10-2fz8gt)

## UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D

Proof construction

- Setup: Build proofs across membership changes, virtual-finality windows, genesis anchoring, and suffix fallback
- Oracle: Milestones at every change point; virtual coverage computed per the union rule; proofs verify under the canonical facet

- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P1` — hop per membership change
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P2` — virtual coverage window
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P3` — genesis-anchored fallback
- [ ] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P4` — suffix fallback
- [ ] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P5` — facet-verification round trip
- [ ] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P6` — proof requested at the exact join-block height, raised threshold completed only above it → tops out at the requested height
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P7` — A participant with history pruned below an observed anchor, a later exit hop and virtual voting rebuilds its latest proof and keeps its replay state; no proof at the anchor below its final point is built
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P8` — A spectator synced with the anchor as latest final stores its block, snapshot and exact full state and rebuilds a valid anchor proof
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P9` — A compact spectator with later finality and overlapping exit evidence rebuilds its latest proof and retains the latest final state without history below the exit
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P10` — After a replay above the active view, the auditor constructs its own dispute ending at its frozen height and snapshot; the newer replayed latest state is the audit result and no replayed block is stored
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P11` — The same disconnected peer reconnects and progresses live; its own constructed dispute uses its latest active snapshot and the new head carries its author or confirmation signature
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P12` — An audit-verified final block above the active view, its state posted: no exact final proof at its height is built, and default construction ends below it
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P13` — Backward search finds the latest final point and retains its unfinalized tail inside one chain-valid milestone
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P14` — An exit hop whose supporting run overlaps a later final point keeps that point as a separate last milestone and the chain verifies both
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P15` — Two membership changes each retain minimum forward signer coverage; the latest fully signed head becomes a separate final milestone found backward
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P16` — When backward search finds no later final start than the preceding join milestone, construction extends that milestone through the latest block without duplicating its start
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P17` — When block n+1 supplies finality evidence for n, both full and finalized-only proofs keep n+1; snapshot preparation targets n and has update calldata
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P18` — Construction with a current mirrored anchor starts at that same anchor, retains only later final hops and verifies from the chain anchor
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P19` — Construction with a mirror lagging the chain starts at the older genesis and still verifies from the newer canonical anchor
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P20` — A private finalized point above genesis supplies the verification start while construction remains rooted at mirrored genesis
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P21` — Verification from a newer private final point changes neither mirror nor chain snapshot, nor subsequent proof construction rooted at their anchor
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P22` — Missing required anchor-run blocks make construction throw; restoring the genuine blocks permits an explicit new attempt yielding the expected chain-valid run
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P24` — Loss of a required join confirmation lowers the proved final point to the preceding block and retains the join in a chain-valid unfinalized tail
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P26` — Required proof-block absence makes dispute construction throw and leaves the chain dispute window without commitments
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P27` — Required proof-block absence makes sync payload generation throw and return no replacement payload
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P29` — With required proof material present, snapshot posting sends updateStateSnapshotSameFork and the chain adopts the newer last-milestone final point
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P30` — A canonical chain walk connection failure during snapshot posting propagates and leaves the chain snapshot unchanged
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P31` — A hop consuming then removing a joiner, absent from both endpoint participant sets, is not final at the latest block above the exit without that joiner; adding its signature makes SDK construction retain it and the local canonical walk verify
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P32` — An ordinary join hop retains exactly the previous/resulting participant union signatures and produces chain-valid finalized-only and tailed proofs
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P33` — Before successor anchor adoption, an empty successor proof uses its authenticated genesis at both mirror and chain tiers, never the ancestor anchor
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P34` — Before successor anchor adoption, an unfinalized genesis-linked block-zero run uses successor genesis at both tiers and replays from index zero
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P35` — Ancestor genesis evidence supplied for a successor fork fails both mirror and chain verification
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P36` — Genuine successor genesis verifies, but substituting its origin fork causes both mirror and chain verification to fail
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P37` — Shared proof verification accepts its latest private final start without invoking mirror-anchor or chain walks
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P38` — With no private final state above the anchor, shared verification accepts the mirror walk and never invokes the chain walk
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P39` — A proof conflicting at private final height returns false there but is accepted from the mirrored anchor
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P40` — A genesis-only lagging mirror fails to verify while the newer chain anchor establishes the same proof
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P41` — A mirror missing consumed inbound evidence returns false; canonical chain verification accepts
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P42` — An unlinked block causes all three tiers to return false; shared verification returns the chain invalid verdict without throwing
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P44` — A local EVM connection failure during mirror walk throws with no chain fallback
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P45` — A node RPC failure after the mirror cannot verify throws without an invalid-proof verdict
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P46` — A later joiner synced past a finalized exit retains its exit hop, rebuilds a genesis-start proof after joining and progress, and constructs a dispute whose proof verifies on chain
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P47` — After a departure and later join, a synced peer retains the departure hop and one later hop past the join, serves a rebuilt proof that synchronizes a fresh spectator to the same state, and posts a chain snapshot with the departed member absent and the joiner present
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P48` — With its mirror held behind the chain anchor, a builder produces a larger genesis-start proof accepted by chain verification and real spectator sync; after mirror release it rebuilds from the current anchor
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P49` — A spectator synced across an unposted departure retains the departure hop and verifies reconstructed proofs before and after progress; after adopting the exit snapshot it rebuilds from that anchor without older proof blocks
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P50` — After exit-anchor adoption, with the older blocks and snapshots pruned, a synced spectator rebuilds and serves a verified proof, constructs a chain-verified dispute proof, then posts a newer snapshot
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P51` — A sync-only observer persists separated milestone runs supported by several-block virtual voting, leaves every gap block absent, reconstructs the same runs and constructs a chain-verified dispute proof
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P52` — A sync-only observer accepts overlapping compact milestones, retains matching shared-block hashes and signer sets with no gap history, and rebuilds the same chain-verified runs and a chain-verified dispute proof
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P53` — A peer reconstructs chain-valid proofs while synced, pending, participating and after progress, holds one hop at or past the join, then rebuilds from a moved anchor and constructs a chain-verified dispute proof
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P54` — A former spectator now participating holds no older blocks and snapshots after anchor movement, yet rebuilds and serves a verified proof, constructs a chain-verified dispute proof and posts a newer snapshot
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P55` — Before successor adoption a participant and a fresh synced spectator build chain-valid proofs from successor genesis while the chain snapshot stays on the source fork; after adoption and progress the spectator rebuilds from the successor anchor
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P56` — A build preflight rejected by the local trusted-start walk because consumed inbound evidence is missing falls through to the canonical walk; when it accepts, construction returns a proof independently accepted by the chain view
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P57` — When both local trusted-start and canonical build preflight walks reject because consumed inbound evidence is missing, construction throws and returns no proof
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P58` — With block zero and one available but a required signer absent, construction returns one genesis-linked run [0,1]; the canonical walk accepts, replay begins at index zero, and the finalized snapshot remains genesis
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P59` — an exact final proof keeps later virtual votes and rejects the unfinalized support height
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P60` — a chain anchor advance during verification returns the checked start and skips malformed old history in persistence
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P61` — a mirror anchor advance during verification returns the checked start and skips malformed old history in persistence
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P62` — Exact construction at a join height is the stored proof's prefix to its join hop and verifies on chain at exactly that height without moving the view
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P63` — Exact construction at an exit height is the stored proof's prefix to its exit hop, verifies on chain at exactly that height without the leaver, and does not change when a stored block's sole later confirmation is removed
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P66` — `tryBuildStateProof` below the mirrored anchor returns no proof: this view is behind the chain, and no proof is built from history below the anchor
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P67` — The pruned block below a participant change, above the anchor and below the stored final point, leaves construction building the stored hops
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P68` — A missing tail block above the stored final point makes construction throw the missing-block error
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P69` — A missing stored snapshot of an exit block below the stored final point leaves construction building the stored hops
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P70` — Snapshot posting with the block below a participant change, below the stored final point, pruned still sends the update, and the chain adopts the stored final point
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P71` — The pruned block below a participant change, below the stored final point, leaves the local final tier walking the proof and accepting it; no later tier runs
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P72` — The run of the stored final point ends above the head (a synced run not replayed to its end): construction gives no proof, and a proof once the replay ends
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P73` — Exact construction at a join height whose member's sole vote is a later one that completes no run (four members, two offline) is the stored proof's prefix to its join hop, and does not change when that later vote is removed

## UNIT-TEST-AGREEMENT-MANAGER-4-GFM6GB

The stored proof is written only by the own advance, the sync install, the re-root, the reset and the compaction by a received proof, and a write never replaces a later stored final point.

- Setup: A spectator that holds its own earlier final point syncs to a later served final point, to the final point it already stores, and with its held install interrupted by a conflicting block or by a stored-proof change; a pending auditor audits a dispute above its own final point; an advance of the old fork runs after a fork change; a peer loses its stored block at its stored final point; a peer's stored proof is re-rooted directly at the held snapshot below its final point; a peer's re-root of the disputed fork's stored proof is held while it installs the reduced successor fork's genesis; a peer stores a reduced fork's genesis built from its block 1 state and resets its stored proof there; a participant audits a leaver's dispute that ends below its final point and proves its exit hop with fewer blocks, with and without its compaction write held while an advance moves its stored proof
- Oracle: The stored proof read back through `getLocalFinalizedSnapshot` and the `Type.StoredProof` encoding of the record; the install state; the sync result's rejections and blacklist flag; the proof built over the stored final point

- [x] `UNIT-TEST-AGREEMENT-MANAGER-4-GFM6GB.P1` — a sync to a later final point stores the served final point with its state
- [x] `UNIT-TEST-AGREEMENT-MANAGER-4-GFM6GB.P2` — a sync to the final point already stored leaves the stored proof unchanged
- [x] `UNIT-TEST-AGREEMENT-MANAGER-4-GFM6GB.P4` — an install whose stored proof changed after the staging aborts and writes neither the state nor the staged proof
- [x] `UNIT-TEST-AGREEMENT-MANAGER-4-GFM6GB.P5` — an audit that accepts a proof ending at a later final point than the auditor's own, its state posted, writes nothing: the stored proof and the view stay byte for byte
- [x] `UNIT-TEST-AGREEMENT-MANAGER-4-GFM6GB.P6` — an advance of the old fork after a fork change writes nothing and keeps the new fork's stored proof
- [x] `UNIT-TEST-AGREEMENT-MANAGER-4-GFM6GB.P9` — a reset at a genesis of a fork with no stored proof makes that genesis, with its state and no hop, the stored proof and drops the old fork's
- [x] `UNIT-TEST-AGREEMENT-MANAGER-4-GFM6GB.P10` — a sync from the own final point whose last hop changes no membership drops that hop, which the served final point covers
- [x] `UNIT-TEST-AGREEMENT-MANAGER-4-GFM6GB.P11` — own final points with no membership change keep one hop, at the latest final point
- [x] `UNIT-TEST-AGREEMENT-MANAGER-4-GFM6GB.P14` — a re-root while the state at the new anchor and the blocks below the final point are pruned passes from the own hop: the anchor moves there, the hop and the final point with its state are kept
- [x] `UNIT-TEST-AGREEMENT-MANAGER-4-GFM6GB.P15` — a re-root of the old fork held across the successor fork's genesis install writes nothing when released and keeps the successor's stored proof
- [x] `UNIT-TEST-AGREEMENT-MANAGER-4-GFM6GB.P16` — an audit that accepts a proof ending below the auditor's final point, whose first block alone proves the auditor's two-block exit hop, compacts nothing: the stored proof stays byte for byte, the exit hop keeps both blocks and the latest height stays

## UNIT-TEST-AGREEMENT-MANAGER-6-DWQN9W

The final history of a received proof that a reverse-direction kill takes F from.

- Setup: Three participants with an anchor and two final blocks; participant 2 reads the final history of a served proof that verified only from the anchor, whose final point at participant 2's final height is a crafted threshold-final block signed by all three
- Oracle: The conflict and regression points are the served hop point above the anchor with the crafted snapshot's hash, its proof ends at exactly that snapshot, no other height is proved, and the stored proof is unchanged

- [x] `UNIT-TEST-AGREEMENT-MANAGER-6-DWQN9W.P1` — a served hop point above the anchor is the only point for both kills, proved exactly by its hop prefix; another height has no proof; nothing is stored

## UNIT-TEST-STATE-PROOF-MODULE-1-Q9ZFKF

The own final points come from the stored hops: listed with or without those the local diamond's anchor already covers, and as held now without the queued writes.

- Setup: A factory-built stored proof of four hops installed at a peer whose mirrored anchor is block 2; a real final point whose re-root is held in the write queue; a factory-built stored proof with no hop
- Oracle: The heights listed, against the hops the factory built; the held point equals the stored final point read before the re-root was queued; none without a hop

- [x] `UNIT-TEST-STATE-PROOF-MODULE-1-Q9ZFKF.P1` — every hop point is listed, also at and below the mirrored anchor
- [x] `UNIT-TEST-STATE-PROOF-MODULE-1-Q9ZFKF.P2` — only the hop points above the mirrored anchor are provable
- [x] `UNIT-TEST-STATE-PROOF-MODULE-1-Q9ZFKF.P3` — the held final point is answered while a queued re-root waits
- [x] `UNIT-TEST-STATE-PROOF-MODULE-1-Q9ZFKF.P4` — a stored proof with no hop has no held final point

## UNIT-TEST-STATE-PROOF-MODULE-2-PW7PY7

Exactly one final point is proved, from the stored proof only.

- Setup: Three peers with blocks 0..2 final; the stored proof kept, its hop signatures dropped, or its hops removed; a height at the mirrored anchor
- Oracle: The hash the canonical walk of the proof ends at equals the stored final point, or no proof

- [x] `UNIT-TEST-STATE-PROOF-MODULE-2-PW7PY7.P1` — the stored point at the height is proved by its own hop
- [x] `UNIT-TEST-STATE-PROOF-MODULE-2-PW7PY7.P2` — a stored point that does not prove from the anchor gives no proof
- [x] `UNIT-TEST-STATE-PROOF-MODULE-2-PW7PY7.P3` — with no stored point at the height there is no proof
- [x] `UNIT-TEST-STATE-PROOF-MODULE-2-PW7PY7.P4` — at the mirrored anchor's height there is no proof

## UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A

The stored proof is kept minimal: covered hops are dropped, each run is cut to its hop's signers, and a form that does not verify is not written.

- Setup: Factory-built signed blocks and snapshots over a genesis with three participants, with listed members and signers for each block, stored at a peer and advanced or re-rooted there; JOINs held or hidden; an installed record that was kept uncompacted; three seeded random histories
- Oracle: Each stored hop's final height and the signers of its run, against hand-written lists; the stored record unchanged where nothing is written; the canonical walk of the stored hops from the anchor ends at the last final block

- [x] `UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P1` — a join hop, then a final point above it: the join hop is gone
- [x] `UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P2` — an exit hop, then final points above it: the exit hop stays, the last hop is replaced
- [x] `UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P3` — a member that joins and exits inside one hop: that hop stays
- [x] `UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P4` — two join hops in a row, proven in one advance: both are gone
- [x] `UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P5` — the leaver signed a block above its exit: the exit hop is gone and that signature is kept
- [x] `UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P6` — a run of a dropped hop holds a signature of no signer of the direct hop: the kept run drops it
- [x] `UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P7` — a drop makes an earlier hop droppable: the pass runs again
- [x] `UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P8` — the JOINs a hop consumes are not held: the hop stays, until they are held
- [x] `UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P9` — the minimal form does not verify from the anchor: the proof advances without it
- [x] `UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P10` — an advance with no later final point: nothing is written
- [x] `UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P11` — joins and two exits: one hop per exit, and the last one
- [x] `UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P12` — a random history, seed 5: the proof walks to the last final block, with at most one hop per exit plus one
- [x] `UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P13` — a random history, seed 6: the proof walks to the last final block, with at most one hop per exit plus one
- [x] `UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P14` — a random history, seed 9: the proof walks to the last final block, with at most one hop per exit plus one
- [x] `UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P15` — a re-root inside a hop: the hop stays, cut to the signers from the new anchor
- [x] `UNIT-TEST-STATE-PROOF-MODULE-4-E3JR3A.P16` — a re-root below a join hop that the next hop covers: the join hop is gone

## UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD

The tail and the head follow executed blocks, admitted signatures and installs, and no write loses a block.

- Setup: The staged histories of the minimal-proof cases (also one whose block 0 keeps the genesis snapshot data and state), appended to a peer's stored proof in order, twice, out of order or unlinked, signed late (also while a compaction or an advance waits at its walk), advanced, re-rooted, and installed above and below the head or on another fork. The staged blocks do not execute, so an advance or re-root gets their staged states in the state store in place of the open tail's replay; the supplied states not kept at the final point or the head are dropped after it
- Oracle: The final height, the heights and signers of the tail, the head height and the state at it, against hand-written values; the encoded record unchanged where a write is refused

- [x] `UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P1` — an executed block is appended: it is the tail, and the head is the state after it
- [x] `UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P2` — an advance: the tail starts above the new final point, the head stays
- [x] `UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P3` — the run of the final point goes on into the tail: its blocks are stored in the tail only, and the hop proves with them
- [x] `UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P4` — a late signature on a tail block: the next advance moves the final point
- [x] `UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P5` — a signature on a block below the final block: the stored proof does not change
- [x] `UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P6` — a block above the next height that links to the head: refused, the stored proof does not change
- [x] `UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P7` — a block at the next height that does not link to the head: refused, the stored proof does not change
- [x] `UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P8` — a first block that does not link to the genesis: refused, the stored proof does not change
- [x] `UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P9` — the same block appended again: refused, the stored proof does not change
- [x] `UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P10` — a block appended while an advance runs: it stays above the new final point
- [x] `UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P11` — a re-root below the final point: the tail and the head stay
- [x] `UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P12` — a re-root at a tail block: the proof restarts there, the tail above it and the head stay
- [x] `UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P14` — the state of a block of the fork is installed, below, at or above the head: the stored proof does not change
- [x] `UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P15` — the genesis of another fork is installed: the old tail is gone, the head is that genesis
- [x] `UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P16` — a block appended with a snapshot it does not commit, or with a state that snapshot does not commit: refused, the stored proof does not change
- [x] `UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P17` — the genesis is installed again as opened later, before any block: the proof restarts there
- [x] `UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P18` — the genesis is installed again as opened later, above a block: the stored proof does not change
- [x] `UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P20` — a proof through the head is requested while an advance runs, and a block is appended before it is built: it ends at that block
- [x] `UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P21` — a tail block whose snapshot is not held during an advance: the build fails, nothing is written, the stored proof stays and the failure is logged
- [x] `UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P22` — a signature on the final block: it joins the last hop's run, and the exit hop it now covers is dropped
- [x] `UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P23` — a final block appended with no advance call: the stored proof advances to it by itself
- [x] `UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P24` — a late signature that makes a tail block final, with no advance call: the stored proof advances to it by itself
- [x] `UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P25` — a signature on the final block of a one-hop proof: the last hop's run is cut to the final block
- [x] `UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P26` — a block that makes the head below it final appended: a read right after the append sees the new final point, the advance needs no replay
- [x] `UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P27` — a signature on the hop block of an earlier hop: it joins that hop's run, and the exit hop it now covers is dropped
- [x] `UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P28` — a late signature on the final block while the compaction an earlier signature queued waits at its walk: it joins the last hop's run, and the exit hop it now covers is dropped
- [x] `UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P29` — a signature on the hop block of an earlier hop while an advance waits at its walk: it joins that hop's run, and the exit hop it now covers is dropped
- [x] `UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P30` — block 0 keeps the genesis snapshot data: the next block is appended above it at height 1, and the head is the state after that block
- [x] `UNIT-TEST-STATE-PROOF-MODULE-5-TEEHAD.P31` — block 0 keeps the genesis snapshot data and is final: the next blocks are appended above the final point, and an advance moves the final point and the final proof past it

## UNIT-TEST-STATE-PROOF-MODULE-6-GF1SDF

After every write of the stored proof the fork holds its points alone.

- Setup: Store a factory-built history through the stored proof; advance, re-root and store a block as a dispute audit does; read the held block, snapshot and state at every height. An advance or re-root gets the staged states in the state store in place of the open tail's replay (the staged blocks do not execute); the supplied states not kept at the final point or the head are dropped after it.
- Oracle: The held points per height equal a hand-written list.

- [x] `UNIT-TEST-STATE-PROOF-MODULE-6-GF1SDF.P1` — blocks are appended above a final point that does not move: only the final point (the genesis) and the head keep a state; the blocks between keep their block and snapshot
- [x] `UNIT-TEST-STATE-PROOF-MODULE-6-GF1SDF.P2` — an advance from the genesis anchor: below the final point only the genesis is held, with its state, since it is the anchor
- [x] `UNIT-TEST-STATE-PROOF-MODULE-6-GF1SDF.P3` — an exit hop stays below the final point: its block and snapshot are held, its state is not
- [x] `UNIT-TEST-STATE-PROOF-MODULE-6-GF1SDF.P4` — a re-root at a tail block: nothing between the genesis and the anchor is held, and the genesis state is gone

## UNIT-TEST-STATE-PROOF-MODULE-7-HY7ZSR

The reads by height and by hash answer from the stored proof, or not at all.

- Setup: Store a factory-built history with a hop, a final point and a tail; call each read at the genesis, below and at the final point, in the tail, at and above the head.
- Oracle: The results equal hand-written values; a missing point gives nothing, never a guess.

- [x] `UNIT-TEST-STATE-PROOF-MODULE-7-HY7ZSR.P1` — the snapshot at a height: that of the genesis, the final point, a tail block or the head; none below the final point or above the head
- [x] `UNIT-TEST-STATE-PROOF-MODULE-7-HY7ZSR.P2` — the block below a height: the genesis below height 0, the held block, else nothing
- [x] `UNIT-TEST-STATE-PROOF-MODULE-7-HY7ZSR.P3` — the participants before and after a tail block: the members of both snapshots, also when the resulting one is named
- [x] `UNIT-TEST-STATE-PROOF-MODULE-7-HY7ZSR.P4` — the participants before and after the final block, the block below it gone: the signers of the hop that proves it stand in
- [x] `UNIT-TEST-STATE-PROOF-MODULE-7-HY7ZSR.P5` — the executed blocks: the tail and the hop runs from the head down
- [x] `UNIT-TEST-STATE-PROOF-MODULE-7-HY7ZSR.P6` — a point: known when held or below the final point; not above the head, at a held block that commits another, or on an unknown fork

## UNIT-TEST-STATE-PROOF-MODULE-8-VWAG8C

The own proof starts each milestone at a point the stored proof holds.

- Setup: Store a factory-built history with a join and two exits below the final point; build the own proof.
- Oracle: The snapshot the first block of each milestone commits is in the stored proof.

- [x] `UNIT-TEST-STATE-PROOF-MODULE-8-VWAG8C.P1` — a join and two exits below the final point: the snapshot each milestone's first block commits is in the stored proof

## UNIT-TEST-AGREEMENT-MANAGER-7-GJPZDX

The audit results and other data of a fork the chain anchor left live until the node no longer executes or audits that fork (`releaseLeftForks`).

- Setup: A pending auditor that holds a dispute's reduced head only as its audit result gets an anchor event on its fork and then one on another fork while it still executes the first; four peers adopt a snapshot, a dispute reduces the channel to the next fork while one honest peer's reduction attempts are held, the adoption reaches that peer, its reduction is released, and the chain adopts a snapshot of the next fork; an audit of a dispute on the left fork is parked before its walk across all that
- Oracle: The left fork's reduce data, and the left fork's data at the held peer right after the anchor left the fork and after the next anchor event

- [x] `UNIT-TEST-AGREEMENT-MANAGER-7-GJPZDX.P1` — the anchor leaves the fork the auditor still executes: the reduced head held only as its audit result still gives reduce data
- [x] `UNIT-TEST-AGREEMENT-MANAGER-7-GJPZDX.P2` — the anchor leaves the fork while the held peer still executes it: its data stays; after it follows the reduced fork, the next anchor event prunes it
- [x] `UNIT-TEST-AGREEMENT-MANAGER-7-GJPZDX.P3` — an audit of the left fork runs: the fork is held, the audit ends without an error, and the fork is released when it ends
