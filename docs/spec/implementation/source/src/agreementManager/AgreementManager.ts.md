# AgreementManager.ts

> **Source:** [src/agreementManager/AgreementManager.ts](../../../../../../src/agreementManager/AgreementManager.ts)

## Requirements

- [`REQ-FIN-3-9P9J4Q` (A signature on block B is also an indirect vote for every ancestor of B on the…)](../../../../specification/protocol-model/finality.md#req-fin-3-9p9j4q)
- [`REQ-SP-1-9YABY1` (Every milestone starts with a final block)](../../../../specification/disputes/state-proofs.md#req-sp-1-9yaby1)
- [`REQ-SP-2-ST4JJ4` (Proofs connect the trusted start through required final membership hops to the…)](../../../../specification/disputes/state-proofs.md#req-sp-2-st4jj4)
- [`REQ-SP-3-SP1JG4` (A membership hop requires signatures from the union of the previous…)](../../../../specification/disputes/state-proofs.md#req-sp-3-sp1jg4)
- [`REQ-SP-8-FBJVPV` (Each peer maintains one minimal proof per fork while the fork progresses)](../../../../specification/disputes/state-proofs.md#req-sp-8-fbjvpv)
- [`REQ-SP-9-V7XH7J` (Both synchronization and dispute audit try the peer's latest finalized state,…)](../../../../specification/disputes/state-proofs.md#req-sp-9-v7xh7j)
- [`REQ-SP-10-JMVHTB` (A peer keeps the blocks of its maintained proof, the snapshots of the proof's…)](../../../../specification/disputes/state-proofs.md#req-sp-10-jmvhtb)
- [`REQ-MIRROR-6-0WSB4V` (Replicated channel state is read from the chain, proven when the light client…)](../../../../specification/enforcement/local-mirror.md#req-mirror-6-0wsb4v)
- [`REQ-IX-4-BB35GC`](../../../../specification/disputes/README.md#req-ix-4-bb35gc)
- [`REQ-FIN-7-RTZWQZ` (The threshold is unanimous over the _relevant participant set_)](../../../../specification/protocol-model/finality.md#req-fin-7-rtzwqz)
- [`REQ-FIN-4-ZFDDS6` (Consequently, in a channel with N participants, N consecutive blocks authored…)](../../../../specification/protocol-model/finality.md#req-fin-4-zfdds6)
- [`REQ-SP-4-NCSEX4` (Every fork has one deterministic genesis block at height zero)](../../../../specification/disputes/state-proofs.md#req-sp-4-ncsex4)
- [`REQ-DVP-2-RG8QR3` (Reducer reads event-synchronized windows)](../../../../specification/disputes/dispute-processing.md#req-dvp-2-rg8qr3)

## UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D

Maintained proof and proof verification

- Setup: Running channels whose maintained proof crosses membership changes, virtual-finality runs, a moved chain anchor, pruning and synchronization; verify a proof from the node's own final state and from the chain's anchor, with a conflicting, unlinked or unreachable tier
- Oracle: The maintained proof has a milestone per required final hop, a last milestone at the latest final block with its unfinalized tail, and starts at the chain's anchor; the chain's walk accepts it; the first accepting tier answers and a failed chain read throws

- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P1` — hop per membership change
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P2` — virtual coverage window
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P5` — facet-verification round trip
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P7` — A participant whose history was pruned at and below the chain's anchor keeps its latest proof from that anchor, which the chain accepts, and its replay state
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P8` — A spectator synced with the anchor as latest final holds its block, snapshot and exact full state and a proof from that anchor that verifies
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P9` — A compact spectator with later finality and overlapping join evidence holds its latest proof and the state of its latest final point without history below the join
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P10` — After a replay above its view, the auditor constructs its own dispute ending at its frozen height and snapshot; the replayed latest state stays readable as an audit result
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P11` — The same disconnected peer reconnects and progresses live; its own constructed dispute uses its latest active snapshot and the new head carries its author or confirmation signature
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P13` — The last milestone starts at the latest final block and holds its unfinalized tail inside one chain-valid milestone
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P14` — A join hop whose supporting run overlaps a later final point keeps that point as a separate last milestone and the chain verifies both
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P15` — Two membership changes each keep the shortest run that covers their required signers; the latest fully signed head becomes a separate final milestone
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P16` — When no block after the preceding join milestone's start is final, the tail extends that milestone through the latest block without duplicating its start
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P17` — When block n+1 supplies finality evidence for n, the proof keeps n+1 and its final point is n; snapshot preparation targets n and has update calldata
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P18` — The maintained proof of a peer whose own finalized state reaches the chain's anchor starts at that anchor, keeps only later final hops and verifies from it
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P19` — The maintained proof of a peer whose own finalized state is below a newer chain anchor starts at the chain's anchor and the chain walk accepts it
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P20` — A private final point above the anchor supplies the verification start while the maintained proof stays rooted at the chain's anchor
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P21` — Verification from a newer private final point changes neither the chain snapshot nor the start of the maintained proof
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P29` — With required proof material present, snapshot posting sends updateStateSnapshotSameFork and the chain adopts the newer last-milestone final point
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P31` — A direct hop from the anchor over a joiner's join and exit is not final without the joiner's signature; the maintained proof ends that hop at the joiner's last signed block and keeps its signature
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P32` — An ordinary join hop retains exactly the previous/resulting participant union signatures and produces chain-valid finalized-only and tailed proofs
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P33` — Before successor anchor adoption, a proof of the successor's genesis block zero alone starts at the successor genesis at the chain tier, never at the ancestor anchor
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P34` — Before successor anchor adoption, a proof of genesis block zero and an unfinalized block one starts at the successor genesis at the chain tier and replays from block one
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P35` — Ancestor genesis evidence supplied for a successor fork fails chain verification
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P36` — Genuine successor genesis verifies, but substituting its origin fork causes chain verification to fail
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P37` — Shared proof verification accepts its latest private final start without invoking the chain walk
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P38` — With no private final state above the anchor, shared verification accepts the chain walk alone
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P39` — A proof conflicting at private final height returns false there but is accepted from the chain's anchor
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P40` — A requester with no finalized state that accepts the proof walks it from the chain anchor: establishes the same proof
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P42` — An unlinked block causes the private-final and chain tiers to return false; shared verification returns the chain invalid verdict without throwing
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P45` — A node RPC failure during the chain walk throws without an invalid-proof verdict
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P46` — A later joiner synced past a finalized join keeps its participant-change hop, holds a genesis-start proof after joining and progress, and constructs a dispute whose proof verifies on chain
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P47` — After a departure and later join, a synced peer keeps both change hops, serves its proof that synchronizes a fresh spectator to the same state, and posts a chain snapshot with the departed member absent and the joiner present
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P48` — A builder whose own finalized state is below the chain anchor produces the same proof as a current builder, starting at the chain's anchor and accepted by chain verification and real spectator sync
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P49` — A spectator synced across an unposted departure keeps the departure hop and holds verified proofs before and after progress; after adopting the exit snapshot its proof starts at that anchor without older proof blocks
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P50` — After exit-anchor adoption pruned older blocks and snapshots, a synced spectator serves a verified proof, constructs a chain-verified dispute proof, then posts a newer snapshot
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P51` — A sync-only observer keeps separated milestone runs supported by several-block virtual voting, leaves every gap block absent, holds the same runs and constructs a chain-verified dispute proof
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P52` — A sync-only observer accepts overlapping compact milestones, keeps matching shared-block hashes and signer sets with no gap history, and holds the same chain-verified runs and a chain-verified dispute proof
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P53` — A peer holds chain-valid proofs while synced, pending, participating and after progress, keeps the finalized join hop, then starts at a moved anchor and constructs a chain-verified dispute proof
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P54` — A former spectator now participating prunes older blocks and snapshots after anchor movement, serves a verified proof, constructs a chain-verified dispute proof and posts a newer snapshot
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P55` — Before successor adoption a participant and a fresh synced spectator hold chain-valid proofs from successor genesis while the chain snapshot stays on the source fork; after adoption and progress the spectator's proof starts at the successor anchor
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P58` — With a block one that lacks a required signer, the proof is one genesis-linked milestone of blocks zero and one; the chain's walk accepts it and the finalized snapshot remains genesis
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P60` — a chain anchor advance during verification returns the checked start and skips malformed old history in persistence
- [x] `UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P81` — A node RPC failure during the walk from the local final point throws, and no later tier runs

## UNIT-TEST-AGREEMENT-MANAGER-2-FY9GCX

Reduction inbound evidence

- Setup: Build reduce data with a complete store, a dropped recoverable event, an unrecoverable range, a reduced head the node never received, and a reduced head whose snapshot the node stored without its state
- Oracle: Complete data passes; chain recovery restores dropped events; exhaustion or an unheld reduced head returns unavailable before local reduction, never a throw

- [ ] `UNIT-TEST-AGREEMENT-MANAGER-2-FY9GCX.P1` — complete local range
- [x] `UNIT-TEST-AGREEMENT-MANAGER-2-FY9GCX.P2` — missing event recovered from chain
- [x] `UNIT-TEST-AGREEMENT-MANAGER-2-FY9GCX.P3` — recovery exhaustion returns unavailable for retry
- [x] `UNIT-TEST-AGREEMENT-MANAGER-2-FY9GCX.P4` — a non-genesis reduced head whose snapshot the node never received returns unavailable for retry, not a throw
- [ ] `UNIT-TEST-AGREEMENT-MANAGER-2-FY9GCX.P5` — a non-genesis reduced head whose snapshot the node stored without its state (a verified proof hop) returns unavailable for retry, not a throw
