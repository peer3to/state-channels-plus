# StateProofModule.ts

> **Source:** [src/stateProof/StateProofModule.ts](../../../../../../src/stateProof/StateProofModule.ts)

## Requirements

- [`REQ-GOSSIP-6-79B0PE` (Block size limit)](../../../../specification/peer-communication/block-gossip.md#req-gossip-6-79b0pe)
- [`REQ-SP-8-FBJVPV` (Each peer maintains one minimal proof per fork while the fork progresses)](../../../../specification/disputes/state-proofs.md#req-sp-8-fbjvpv)
- [`REQ-SP-10-JMVHTB` (A peer keeps the blocks of its maintained proof, the snapshots of the proof's…)](../../../../specification/disputes/state-proofs.md#req-sp-10-jmvhtb)
- [`REQ-SP-12-ZS12X3` (A valid new signature of a required signer merges into its retained block, also…)](../../../../specification/disputes/state-proofs.md#req-sp-12-zs12x3)
- [`REQ-SP-13-HDX4ZE` (A milestone holds at most 32 blocks, its first block included)](../../../../specification/disputes/state-proofs.md#req-sp-13-hdx4ze)
- [`REQ-SP-14-AECZR6` (The proof freezes when this peer stops signing on the fork to submit its own…)](../../../../specification/disputes/state-proofs.md#req-sp-14-aeczr6)
- [`REQ-SP-15-MZCRY7` (A newer same-fork chain anchor becomes the start of the maintained proof, also…)](../../../../specification/disputes/state-proofs.md#req-sp-15-mzcry7)
- [`REQ-SP-4-NCSEX4` (Every fork has one deterministic genesis block at height zero)](../../../../specification/disputes/state-proofs.md#req-sp-4-ncsex4)
- [`REQ-SYNC-6-0SX5EG` (Canonical merge)](../../../../specification/peer-communication/synchronization.md#req-sync-6-0sx5eg)
- [`REQ-DSTORE-4-S6F2M4` (Audit results survive a proof replacement)](../../../../specification/storage/dispute-evidence.md#req-dstore-4-s6f2m4)
- [`REQ-STOR-4-MF6FT6` (Obligation-bounded retention)](../../../../specification/storage/durability.md#req-stor-4-mf6ft6)
- [`REQ-BLKSTORE-3-S9V2KC` (The tip is the proof's last block)](../../../../specification/storage/blocks.md#req-blkstore-3-s9v2kc)
- [`REQ-SNAPSTORE-2-Q7E6TQ` (Derived reads fail explicitly)](../../../../specification/storage/snapshots-and-states.md#req-snapstore-2-q7e6tq)
- [`REQ-LIF-17-9A230C` (Following chain snapshots)](../../../../specification/settlement/lifecycle.md#req-lif-17-9a230c)
- [`REQ-SDK-ARCH-3-WHTDWX` (Event fidelity)](../../../../specification/runtime/sdk.md#req-sdk-arch-3-whtdwx)
- [`REQ-SDK-ARCH-4-GTN7QN` (Execution isolation)](../../../../specification/runtime/sdk.md#req-sdk-arch-4-gtn7qn)

## UNIT-TEST-STATE-PROOF-MODULE-1-0BM46T

Freeze: the own-upload marker fixes the proof

- Setup: Real sessions with a final block and an unfinalized tail; set and clear the own-upload marker on one peer; merge signatures, append a block, adopt a chain anchor and install the fork again while the marker is set
- Oracle: While frozen, the stored proof, its final point, its tip and its stored signatures stay equal to the values read at the freeze; the only changes are a newer anchor and an on-chain timestamp; after the marker is cleared, new input is taken

- [x] `UNIT-TEST-STATE-PROOF-MODULE-1-0BM46T.P1` — signatures merged before the freeze count; a late signature while frozen is discarded, its on-chain timestamp is kept, and after resume only a new merge moves finality
- [x] `UNIT-TEST-STATE-PROOF-MODULE-1-0BM46T.P2` — an append to a frozen proof throws and writes nothing; after resume the same block extends the tip
- [x] `UNIT-TEST-STATE-PROOF-MODULE-1-0BM46T.P3` — another peer's stored dispute does not freeze the proof; the own-upload marker does, and its removal unfreezes it
- [x] `UNIT-TEST-STATE-PROOF-MODULE-1-0BM46T.P4` — a frozen proof takes a newer chain anchor as its start and stays frozen
- [x] `UNIT-TEST-STATE-PROOF-MODULE-1-0BM46T.P5` — an install of a frozen fork throws and keeps the frozen proof

## UNIT-TEST-STATE-PROOF-MODULE-2-NQ1GFH

Re-root at a newer chain anchor

- Setup: Call `reRoot` on a held fork with anchors below, at and above the start, above the tip, on a retained tail block, on a pruned block, and with changed content
- Oracle: The outcome is `Adopted`, `Ignored`, `Ahead` or `Conflict`; only `Adopted` writes; an adopted proof starts at the anchor, holds nothing below it, keeps its final point or moves it up, and verifies on chain

- [x] `UNIT-TEST-STATE-PROOF-MODULE-2-NQ1GFH.P1` — an anchor below or equal to the start is ignored and another snapshot at the start's height conflicts; none of them writes
- [x] `UNIT-TEST-STATE-PROOF-MODULE-2-NQ1GFH.P2` — an anchor above the tip is ahead and writes nothing
- [x] `UNIT-TEST-STATE-PROOF-MODULE-2-NQ1GFH.P3` — an anchor that differs from the retained block at its height conflicts and writes nothing
- [x] `UNIT-TEST-STATE-PROOF-MODULE-2-NQ1GFH.P4` — an anchor on a retained tail block becomes the start; what is at or below it is pruned and the tail above it stays
- [x] `UNIT-TEST-STATE-PROOF-MODULE-2-NQ1GFH.P5` — an anchor whose block was pruned becomes the start, the milestone above it stays and the chain verifies the proof
- [x] `UNIT-TEST-STATE-PROOF-MODULE-2-NQ1GFH.P6` — an anchor from which the milestone above it does not collect its required signers conflicts and writes nothing

## UNIT-TEST-STATE-PROOF-MODULE-3-9MFVX7

Growth triggers

- Setup: Standalone proofs with an exact encoded size and an exact tail length, and real sessions with a lowered byte threshold or block bound; record the post requests and the forced-exit requests
- Oracle: The proof at the byte threshold requests a post when a final point is above the start and the forced exit when none is; a full last milestone requests the forced exit; each request repeats at each later change; below both limits nothing is requested; no block above the bound is taken

- [x] `UNIT-TEST-STATE-PROOF-MODULE-3-9MFVX7.P1` — one byte below the threshold with a final point above the start: no request
- [x] `UNIT-TEST-STATE-PROOF-MODULE-3-9MFVX7.P2` — at the threshold with a final point above the start: one post request and no forced exit
- [x] `UNIT-TEST-STATE-PROOF-MODULE-3-9MFVX7.P3` — at the threshold each further change requests a post again; after finality moved and the proof is below the threshold nothing is requested until the proof is back at it
- [x] `UNIT-TEST-STATE-PROOF-MODULE-3-9MFVX7.P4` — one byte below the threshold with no final point above the start: no request
- [x] `UNIT-TEST-STATE-PROOF-MODULE-3-9MFVX7.P5` — at the threshold with no final point above the start: the forced exit is requested, no post, and a further block requests it again
- [x] `UNIT-TEST-STATE-PROOF-MODULE-3-9MFVX7.P6` — a last milestone one block below the block bound: not at the bound and no request
- [x] `UNIT-TEST-STATE-PROOF-MODULE-3-9MFVX7.P7` — a last milestone at the block bound: the forced exit is requested once, and the append of a further block throws and keeps the tail
- [x] `UNIT-TEST-STATE-PROOF-MODULE-3-9MFVX7.P8` — the block that reaches the bound requests the forced exit; a peer at the bound neither authors nor takes a further block and gives no verdict on its author
- [x] `UNIT-TEST-STATE-PROOF-MODULE-3-9MFVX7.P9` — a participant at the bound with nothing final above the start: its forced exit uploads one self-removal dispute
- [x] `UNIT-TEST-STATE-PROOF-MODULE-3-9MFVX7.P10` — a participant at the byte threshold with nothing final above the start: its forced exit uploads one self-removal dispute
- [x] `UNIT-TEST-STATE-PROOF-MODULE-3-9MFVX7.P11` — a block for the next height with an unauthentic author signature is refused at the bound with no verdict, a late signature on a held block still merges, and a peer below the bound judges the same block
- [x] `UNIT-TEST-STATE-PROOF-MODULE-3-9MFVX7.P12` — at the bound the block pipeline refuses a block for the next height with no signer recovery on it

## UNIT-TEST-STATE-PROOF-MODULE-4-3SAQFX

A dry run past the block bound keeps the progress up to it

- Setup: A sync whose verified proof has a tail longer than the (lowered) block bound; the requester is a pending participant, a synced spectator, or a participant that joins a reduced successor fork
- Oracle: The canonical proof takes the blocks up to the bound and none above it; the responder is not penalized; the forced exit is requested at the taken tip, or the spectator aborts

- [x] `UNIT-TEST-STATE-PROOF-MODULE-4-3SAQFX.P1` — a pending participant takes the progress up to the bound and requests the forced exit at the taken tip
- [x] `UNIT-TEST-STATE-PROOF-MODULE-4-3SAQFX.P2` — a spectator takes the progress up to the bound and then aborts
- [x] `UNIT-TEST-STATE-PROOF-MODULE-4-3SAQFX.P3` — a proof whose tail passes the bound at block zero installs the successor at its genesis without the tail and requests the forced exit on the successor alone

## UNIT-TEST-STATE-PROOF-MODULE-5-5V0Z3V

Signature merges move finality and compact the proof

- Setup: Real sessions with an unfinalized tail that lacks one participant's signatures; merge the missing signatures block by block, as one received proof, in different orders and twice
- Oracle: The final point is the highest block whose required signers signed, directly or through linked blocks; blocks, snapshots and states below it are deleted; the stored proof does not depend on the merge order; a repeated merge changes nothing

- [x] `UNIT-TEST-STATE-PROOF-MODULE-5-5V0Z3V.P1` — late signatures on the tail move finality to the tip, one milestone stays, and everything below it is pruned
- [x] `UNIT-TEST-STATE-PROOF-MODULE-5-5V0Z3V.P2` — the same signatures merged in two orders, block by block or as a received proof, give the same proof; a repeated merge changes nothing

## UNIT-TEST-STATE-PROOF-MODULE-6-8ZY8SS

Merge of a detached proof

- Setup: Standalone proofs with two signers; copy the held fork into a detached module or start one from a served point, change both sides, then call `merge`, `isInstallable` and `installFork`
- Oracle: `merge` returns `Install`, `Merged`, `Conflict` or `Frozen`; `Install`, `Conflict` and `Frozen` change nothing; an install keeps the held start, the held first signatures and a final point that is not behind the held one

- [x] `UNIT-TEST-STATE-PROOF-MODULE-6-8ZY8SS.P1` — a copy takes blocks and signatures of its own and never changes the source; a fork not held has no copy
- [x] `UNIT-TEST-STATE-PROOF-MODULE-6-8ZY8SS.P2` — a detached tip above the held one gives `Install`; the install takes its tip and final point and reports the finality advance once
- [x] `UNIT-TEST-STATE-PROOF-MODULE-6-8ZY8SS.P3` — a detached proof that starts at a final block above another held unfinalized block installs with no conflict and drops the held block
- [x] `UNIT-TEST-STATE-PROOF-MODULE-6-8ZY8SS.P4` — a detached proof of a fork not held gives `Install` and is installable
- [x] `UNIT-TEST-STATE-PROOF-MODULE-6-8ZY8SS.P5` — a detached tip with a lower block height and a higher inbound height installs
- [x] `UNIT-TEST-STATE-PROOF-MODULE-6-8ZY8SS.P6` — a detached tip with a higher block height and a lower inbound height is not installable
- [x] `UNIT-TEST-STATE-PROOF-MODULE-6-8ZY8SS.P7` — the same tip with one more signature gives `Merged`: the signature is taken, the finality advance is reported once, and a repeat changes nothing
- [x] `UNIT-TEST-STATE-PROOF-MODULE-6-8ZY8SS.P8` — a merged signature whose signer the detached proof recovered is not recovered again
- [x] `UNIT-TEST-STATE-PROOF-MODULE-6-8ZY8SS.P9` — a detached proof below the held tip gives `Merged`: the held tail stays and the lower block takes the signature
- [x] `UNIT-TEST-STATE-PROOF-MODULE-6-8ZY8SS.P10` — another block at a held height gives `Conflict` with the run from that height and an independent copy of the held proof; nothing is taken
- [x] `UNIT-TEST-STATE-PROOF-MODULE-6-8ZY8SS.P11` — a frozen fork gives `Frozen` and takes nothing
- [x] `UNIT-TEST-STATE-PROOF-MODULE-6-8ZY8SS.P12` — an installable proof is not installable after the held proof reached its tip
- [x] `UNIT-TEST-STATE-PROOF-MODULE-6-8ZY8SS.P13` — an anchor the held proof adopted after the copy stays the start after the install
- [x] `UNIT-TEST-STATE-PROOF-MODULE-6-8ZY8SS.P14` — a signature the held proof took after the copy survives the install and is not reported again

## UNIT-TEST-STATE-PROOF-MODULE-7-HK1K00

One report for each advance of the final point

- Setup: Standalone proofs with two signers and a recording `finalityAdvanced` trigger; append, merge and re-root
- Oracle: One report for each change that moves the final point up, whatever the number of blocks it passes; no report for any other change

- [x] `UNIT-TEST-STATE-PROOF-MODULE-7-HK1K00.P1` — a genesis install and blocks without the second signature report nothing; one signature that finalizes three blocks reports once; the same signature again reports nothing
- [x] `UNIT-TEST-STATE-PROOF-MODULE-7-HK1K00.P2` — each appended block that both participants signed reports its own advance
- [x] `UNIT-TEST-STATE-PROOF-MODULE-7-HK1K00.P3` — an adopted anchor above the final point reports once; an adopted anchor at the final point and the same anchor again report nothing

## UNIT-TEST-STATE-PROOF-MODULE-8-SB01NA

Proof reads and an install before the tail is executed

- Setup: Successor forks installed at one peer only, and a peer whose fork is installed again from its own served proof with the tail block not appended
- Oracle: Reads return the executed view only: a proof is returned when the held signatures prove it, it ends at the executed tip, and the chain verifies it

- [x] `UNIT-TEST-STATE-PROOF-MODULE-8-SB01NA.P1` — each peer derives the same block-zero proof for a successor fork, installed or not
- [x] `UNIT-TEST-STATE-PROOF-MODULE-8-SB01NA.P2` — an install whose final point has its signers in the block above it is not provable; after the append of that block both proofs are provable and end at the tip
- [x] `UNIT-TEST-STATE-PROOF-MODULE-8-SB01NA.P3` — the missing signature on the final block makes the executed view provable, and a dispute that submits it lands on chain
- [x] `UNIT-TEST-STATE-PROOF-MODULE-8-SB01NA.P4` — a sync request before the proof is provable is answered as still syncing; after that the served tail is the final block alone
- [x] `UNIT-TEST-STATE-PROOF-MODULE-8-SB01NA.P5` — a second block by the author of a replayed tail block is a double signature at a spectator, which stops following the channel
- [x] `UNIT-TEST-STATE-PROOF-MODULE-8-SB01NA.P6` — a second block by the author of a replayed tail block is a double signature at a participant, which stores the fraud proof and keeps its proof unchanged

## UNIT-TEST-STORAGE-FACADE-1-TF3MZ1

Derived reads join explicitly and fail explicitly

- Setup: A standalone proof with its genesis, block zero and one block; call `getPrevious` and `getParticipantsUnion` for present, absent and pruned links; compare the union with `getParticipantsUnion` of `participantUtils.ts` on the same snapshots
- Oracle: Complete joins return exact copies; each missing link gives an explicit absence; height 0 resolves to block zero, which commits to the fork genesis

- [x] `UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P1` — snapshot-at-coordinates full join
- [x] `UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P2` — missing block at coordinates
- [x] `UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P3` — height 0 resolves block zero's genesis snapshot
- [x] `UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P4` — membership-change union with explicit resulting hash
- [x] `UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P5` — an absent predecessor gives no previous block
- [x] `UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P7` — previous-snapshot full join
- [x] `UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P9` — block zero is the previous block of block one
- [ ] `UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P11` — missing snapshot for block hash
- [x] `UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P12` — missing genesis snapshot
- [x] `UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P14` — membership-change union without explicit resulting hash
- [x] `UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P16` — the union read from the held snapshots equals direct computation with the same snapshots
- [x] `UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P17` — unions overlapping snapshots and canonicalizes addresses
- [x] `UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P18` — preserves both sides of disjoint membership changes
- [x] `UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P19` — accepts an absent previous snapshot
- [x] `UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P20` — accepts an absent resulting snapshot
- [x] `UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P21` — returns an empty union for absent or empty snapshots
