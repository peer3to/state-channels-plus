# StateProofModule.test.ts

Test file: [test/unit/StateProofModule.test.ts](../../../../../../test/unit/StateProofModule.test.ts)
Exercises: [StateProofModule.ts](../../../../implementation/source/src/stateProof/StateProofModule.ts.md), [Finality.ts](../../../../implementation/source/src/stateProof/Finality.ts.md), [IncomingProofs.ts](../../../../implementation/source/src/stateProof/IncomingProofs.ts.md), [ProofBuilder.ts](../../../../implementation/source/src/stateProof/ProofBuilder.ts.md), [ProofStore.ts](../../../../implementation/source/src/stateProof/ProofStore.ts.md), [AuditResultStorage.ts](../../../../implementation/source/src/storage/AuditResultStorage.ts.md)

## Overview

The suite tests the state-proof module in two ways. Session cases run three to five real peers and
read or change one peer's module through the host: they stage a final block with an unfinalized tail,
a late signer, a join, a leave, a reduced successor fork or a lowered block bound, and compare the
stored proof, its final point, its tip and the presence of each block, snapshot and state. Proofs that
must verify on chain are walked by the deployed contract. Standalone cases build a module over
in-memory stores with two signing wallets and record its finality reports, post requests and
forced-exit requests.

A lowered block bound or byte threshold replaces the limit read from the chain or the configuration
where a case needs a real dispute; the cases at 31 and 32 blocks use the chain's own bound. The freeze
case stages the release directly, as a node does that dropped its dispute before it signed one. The sync cases
past the bound use a verified proof served by a real responder.

## Tests

- `a freeze first counts the signatures merged before it; while frozen a late signature is discarded but its on-chain timestamp is kept, and after resume only a new merge moves finality`: UNIT-TEST-STATE-PROOF-MODULE-1-0BM46T.P1, REQ-SP-14-AECZR6.T1.P1
- `an append to a frozen proof throws and writes nothing; after resume the same block extends the tip`: UNIT-TEST-STATE-PROOF-MODULE-1-0BM46T.P2, REQ-SP-14-AECZR6.T1.P2, REQ-BLKSTORE-3-S9V2KC.T1.P1
- `only this node's own dispute freezes the proof: another peer's stored dispute does not, the freeze for its own dispute does, and its release before a signature opens the proof again`: UNIT-TEST-STATE-PROOF-MODULE-1-0BM46T.P3, REQ-SP-14-AECZR6.T1.P3
- `a frozen proof takes a newer chain anchor as its start and stays frozen`: UNIT-TEST-STATE-PROOF-MODULE-1-0BM46T.P4, REQ-SP-14-AECZR6.T1.P4
- `installing a frozen fork's proof again throws and keeps the frozen proof`: UNIT-TEST-STATE-PROOF-MODULE-1-0BM46T.P5
- `reinstalling an unfrozen proof of the same fork keeps its audit results`: UNIT-TEST-PROOF-STORE-1-0NPAWR.P1, REQ-DSTORE-4-S6F2M4.T1.P1
- `a new fork's install keeps the old fork's frozen proof and its audit results next to the new active proof`: UNIT-TEST-PROOF-STORE-1-0NPAWR.P2
- `deleting a fork removes its proof, the blocks, snapshots and full states it kept, and its audit results`: UNIT-TEST-PROOF-STORE-1-0NPAWR.P3, REQ-DSTORE-4-S6F2M4.T1.P2
- `an anchor below the start or equal to it is ignored and another snapshot at the start's height conflicts; none of them writes`: UNIT-TEST-STATE-PROOF-MODULE-2-NQ1GFH.P1
- `an anchor above the tip is ahead and writes nothing`: UNIT-TEST-STATE-PROOF-MODULE-2-NQ1GFH.P2
- `an anchor that differs from the retained block at its height conflicts and writes nothing`: UNIT-TEST-STATE-PROOF-MODULE-2-NQ1GFH.P3
- `an anchor on a retained tail block becomes the start: what is at or below it is pruned and the tail above stays`: UNIT-TEST-STATE-PROOF-MODULE-2-NQ1GFH.P4, REQ-SP-15-MZCRY7.T1.P2
- `an anchor whose block was pruned locally becomes the start, the milestone above it stays and the chain still verifies the proof`: UNIT-TEST-STATE-PROOF-MODULE-2-NQ1GFH.P5
- `an anchor from which the milestone above no longer collects its required signers conflicts and writes nothing`: UNIT-TEST-STATE-PROOF-MODULE-2-NQ1GFH.P6
- `whole proof bytes one below the threshold (measured size + 1) with a final point above the start → no snapshot post and no force exit`: UNIT-TEST-STATE-PROOF-MODULE-3-9MFVX7.P1
- `whole proof bytes at the threshold (measured size) with a final point above the start, reached by a tail block → one snapshot post, no force exit`: UNIT-TEST-STATE-PROOF-MODULE-3-9MFVX7.P2
- `at the byte threshold with a final point above the start, every further change requests a snapshot post (the posting service drops repeats): further tail blocks request one each; once finality moved onto the tip and pruned the proof below the threshold nothing is requested until the proof is back at it`: UNIT-TEST-STATE-PROOF-MODULE-3-9MFVX7.P3
- `the whole proof's bytes include the unfinalized tail: with the same final point a longer or larger tail measures more, and the tracked tail block count follows the tail`: UNIT-TEST-PROOF-BUILDER-1-SMADYB.P1
- `whole proof bytes one below the threshold (measured size + 1) with no final point above the start → no snapshot post and no force exit`: UNIT-TEST-STATE-PROOF-MODULE-3-9MFVX7.P4
- `whole proof bytes exactly at the threshold (measured size) with no final point above the start (an unconfirmed tail), reached by a tail block → force exit (the early dispute) requested, no snapshot post; a further tail block requests it again (the leave service ignores a repeat)`: UNIT-TEST-STATE-PROOF-MODULE-3-9MFVX7.P5
- `a last milestone one block below the chain's block bound (block zero and 30 tail blocks) → not at the bound, no force exit`: UNIT-TEST-STATE-PROOF-MODULE-3-9MFVX7.P6, REQ-SP-13-HDX4ZE.T1.P1
- `a last milestone at the chain's block bound (block zero and 31 tail blocks, 32 in total) → at the bound, force exit requested once, and a 33rd block is never appended: append fails and the tail stays`: UNIT-TEST-STATE-PROOF-MODULE-3-9MFVX7.P7
- `the last milestone reaching the block bound requests force exit from that block; a peer at the bound neither authors nor takes a further block, without a verdict on its author`: UNIT-TEST-STATE-PROOF-MODULE-3-9MFVX7.P8
- `a participant's last milestone reaching its (lowered) block bound with nothing final above the start → its real force exit starts its self-removal dispute at once: one upload by that participant, self-removal set, landed on chain`: UNIT-TEST-STATE-PROOF-MODULE-3-9MFVX7.P9
- `a participant's whole proof reaching its (lowered) byte threshold with nothing final above the start → its real force exit (the early dispute) starts its self-removal dispute at once: one upload by that participant, self-removal set, landed on chain`: UNIT-TEST-STATE-PROOF-MODULE-3-9MFVX7.P10, REQ-SP-13-HDX4ZE.T1.P6
- `a pending participant's sync whose tail passes the block bound → the progress up to the bound is taken, the rest is not, the sync abstains with no verdict on the responder, and force exit is requested at the taken tip`: UNIT-TEST-STATE-PROOF-MODULE-4-3SAQFX.P1, REQ-SYNC-6-0SX5EG.T1.P5
- `a synced spectator's sync whose tail passes the block bound → no verdict on the responder; after the merge took the progress up to the bound, the spectator aborts`: UNIT-TEST-STATE-PROOF-MODULE-4-3SAQFX.P2, REQ-SYNC-6-0SX5EG.T1.P6
- `a lagging participant's sync onto a reduced successor whose tail passes the block bound at block zero → the successor is installed at its genesis without its tail, no verdict on the responder, and force exit is requested on the successor alone`: UNIT-TEST-STATE-PROOF-MODULE-4-3SAQFX.P3
- `at the block bound, a block for the next height whose author signature does not authenticate is refused before inspection: not taken, no verdict and the sender stays connected; a late signature on a held block still merges; a peer below the bound judges the same block and disconnects its sender`: UNIT-TEST-STATE-PROOF-MODULE-3-9MFVX7.P11
- `at the block bound, the pipeline itself refuses a block for the next height without any signer recovery on it (no verdict, the connection kept, the tip unchanged); a peer below the bound recovers its signers to judge it`: UNIT-TEST-STATE-PROOF-MODULE-3-9MFVX7.P12
- `late signatures on the tail move finality to the tip: one milestone remains and the blocks, snapshots and states below it are pruned`: UNIT-TEST-STATE-PROOF-MODULE-5-5V0Z3V.P1, REQ-SP-12-ZS12X3.T1.P1, REQ-BLKSTORE-3-S9V2KC.T1.P7
- `deleting an old fork keeps the full state its successor's genesis shares, and the successor takes its next block`: UNIT-TEST-PROOF-STORE-1-0NPAWR.P4
- `pruning keeps a full state an audit result still holds and deletes the one no owner holds`: UNIT-TEST-PROOF-STORE-1-0NPAWR.P5
- `signatures merged block by block and the same signatures merged as a received proof in the other order give the same proof; a repeated merge changes nothing`: UNIT-TEST-STATE-PROOF-MODULE-5-5V0Z3V.P2, REQ-SP-12-ZS12X3.T1.P5
- `a received proof whose first block needs the hop signer lookup (a departing signer outside its participants) and whose later block gets the signature that finalizes it → the proof and finality reflect every merged signature, the same as the other order; a repeated merge changes nothing`: UNIT-TEST-INCOMING-PROOFS-1-06EMZ2.P3
- `a merged signature by a non-participant or one the contracts reject is not stored, and the proof is unchanged`: UNIT-TEST-INCOMING-PROOFS-1-06EMZ2.P1, REQ-SP-12-ZS12X3.T1.P4
- `a synced install and a later received proof whose block carries several valid signatures of one participant and an outsider's signature → the retained block keeps the participant's first signature alone and no outsider's; the merge leaves the proof unchanged`: UNIT-TEST-INCOMING-PROOFS-1-06EMZ2.P2
- `a consumed top-up adds no required signer: the fixed set's proof keeps one milestone at the tip and the chain verifies it`: UNIT-TEST-STATE-PROOF-FINALITY-1-8VB1HG.P4
- `a copy of a held fork takes blocks and signatures of its own: the source keeps its tip, final point and signers and reports nothing; a fork not held has no copy`: UNIT-TEST-STATE-PROOF-MODULE-6-8ZY8SS.P1
- `a detached tip above the held one → Install, nothing changes yet; the install takes the detached tip and final point and reports the finality advance once`: UNIT-TEST-STATE-PROOF-MODULE-6-8ZY8SS.P2
- `a detached proof that starts at final block 2 and holds no block 1, another unfinalized block 1 held here → Install with no conflict: the install drops the held block 1`: UNIT-TEST-STATE-PROOF-MODULE-6-8ZY8SS.P3
- `a detached proof of a fork the module does not hold → Install, and it is installable`: UNIT-TEST-STATE-PROOF-MODULE-6-8ZY8SS.P4
- `a detached tip at a lower block height but a higher inbound height → Install: inbound progress decides first, and the install takes it`: UNIT-TEST-STATE-PROOF-MODULE-6-8ZY8SS.P5, REQ-SYNC-6-0SX5EG.T1.P10
- `a detached tip at a higher block height but a lower inbound height → not installable: the held tip stays`: UNIT-TEST-STATE-PROOF-MODULE-6-8ZY8SS.P6
- `a detached proof with the same tip and one more signature → Merged: the held block takes the signature and the finality advance is reported once; the same merge again changes and reports nothing`: UNIT-TEST-STATE-PROOF-MODULE-6-8ZY8SS.P7
- `a detached proof with the same tip and one more signature whose signer it already recovered → Merged, and neither that merge nor its repeat recovers a signer again`: UNIT-TEST-STATE-PROOF-MODULE-6-8ZY8SS.P8
- `a detached proof below the held tip → Merged: the held tail stays and the lower block takes the detached signature`: UNIT-TEST-STATE-PROOF-MODULE-6-8ZY8SS.P9
- `a longer detached proof with another block at a held height → Conflict: nothing is taken, its run from that height and a copy of the held proof are returned, later changes of the held proof do not reach that copy`: UNIT-TEST-STATE-PROOF-MODULE-6-8ZY8SS.P10
- `a further detached proof of a frozen fork → Frozen: nothing is taken`: UNIT-TEST-STATE-PROOF-MODULE-6-8ZY8SS.P11
- `a detached proof judged installable, then the held proof reaches its tip → no longer installable`: UNIT-TEST-STATE-PROOF-MODULE-6-8ZY8SS.P12
- `a chain anchor the held proof adopted after the detached copy started survives the install: the proof still starts at it and holds nothing below it`: UNIT-TEST-STATE-PROOF-MODULE-6-8ZY8SS.P13
- `a signature the held proof took after the detached copy started survives the install: the held final point is kept and no finality advance is reported again`: UNIT-TEST-STATE-PROOF-MODULE-6-8ZY8SS.P14, REQ-SYNC-6-0SX5EG.T1.P2
- `a genesis install and blocks without the second signature report nothing; one signature that finalizes three blocks reports once; the same signature again reports nothing`: UNIT-TEST-STATE-PROOF-MODULE-7-HK1K00.P1, REQ-SDK-ARCH-3-WHTDWX.T1.P11
- `each appended block that both participants signed reports its own advance`: UNIT-TEST-STATE-PROOF-MODULE-7-HK1K00.P2
- `an adopted chain anchor above the final point reports once; an adopted anchor at the final point, and the same anchor again, report nothing`: UNIT-TEST-STATE-PROOF-MODULE-7-HK1K00.P3, REQ-LIF-17-9A230C.T1.P2, REQ-LIF-17-9A230C.T1.P3
- `a join block and the blocks after it lack one participant's signature, then a later block gets it → finality stays below the join until then; the join stays its own milestone with its run through the later block (no hop from the start over it), the later block follows, and the chain verifies the proof`: UNIT-TEST-STATE-PROOF-FINALITY-1-8VB1HG.P1
- `a join block lacking signatures, then they arrive on the join block itself → the join becomes its own milestone, the later fully signed block follows, and the chain verifies the proof`: UNIT-TEST-STATE-PROOF-FINALITY-1-8VB1HG.P2
- `a node holding a JOIN milestone signed directly on its block installs a newer proof that proves the same JOIN through a longer run → the shorter local run is kept: the JOIN block keeps its signatures and the longer run's supporting block is not retained`: UNIT-TEST-INCOMING-PROOFS-1-06EMZ2.P5
- `a node holding a JOIN milestone installs a newer proof whose copy of the JOIN block carries other valid signatures of its author and of a held signer → the first admitted signatures stay: the held author signature and each held confirmation, none of the newer copy's`: UNIT-TEST-INCOMING-PROOFS-1-06EMZ2.P6
- `a participant leaves and the remaining participants sign the later blocks → the exit block stays its own milestone, the latest block follows, and the chain verifies the proof`: UNIT-TEST-STATE-PROOF-FINALITY-1-8VB1HG.P3
- `every peer derives the same block-zero proof for a successor fork, whether it installed the fork or not`: UNIT-TEST-STATE-PROOF-MODULE-8-SB01NA.P1
- `a synced install whose final point's signers sit in the tail block above it → the install holds the final point alone, neither proof is provable yet; appending the executed tail block makes both provable, the chain verifies them and the proof ends at the tip`: UNIT-TEST-STATE-PROOF-MODULE-8-SB01NA.P2
- `a participant's synced install whose tail block is not executed, then the final block's missing signature merged → the proof through the tip is its executed view, a last milestone of the final block alone that the chain verifies; its dispute submits that view and lands on chain`: UNIT-TEST-STATE-PROOF-MODULE-8-SB01NA.P3
- `a synced install whose tail block is not executed → a sync request is answered as a responder still syncing, never with the unexecuted tail block; once the executed view proves the final point the served tail is the final block alone`: UNIT-TEST-STATE-PROOF-MODULE-8-SB01NA.P4
- `a spectator's synced install with its tail block replayed, then that block's author equivocates at its height through the pipeline → the double sign is detected against the replayed block and the spectator takes its fraud response: it stops following the channel`: UNIT-TEST-STATE-PROOF-MODULE-8-SB01NA.P5
- `a participant's synced install with its tail block replayed, then that block's author equivocates at its height through the pipeline → the double sign is detected against the replayed block and a double-sign fraud proof stored; the other block is not appended and the proof stays unchanged`: UNIT-TEST-STATE-PROOF-MODULE-8-SB01NA.P6
- `a synced install of overlapping runs whose exit hop needs the departing signer's signature on the first occurrence of a block the final milestone repeats without it → the retained block holds both occurrences' signatures, not the outsider's also on the first, and the final point is provable`: UNIT-TEST-INCOMING-PROOFS-1-06EMZ2.P4
- `with no milestone above the start there is no final-only proof, and a non-genesis snapshot is refused`: UNIT-TEST-PROOF-BUILDER-1-SMADYB.P2
- `the participant union of block one, from the snapshots the module holds, equals direct computation with the same snapshots`: UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P4, UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P14, UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P16, REQ-SNAPSTORE-2-Q7E6TQ.T1.P4
- `returns no previous block when the predecessor is absent`: UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P5
- `returns block zero as the previous block of block one`: UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P9
- `should return genesis state snapshot at height 0 (block zero)`: UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P3
- `should return no state snapshot when height is any negative number`: none
- `should return state snapshot from block when height >= 0`: UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P1, UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P7, REQ-SNAPSTORE-2-Q7E6TQ.T1.P1
- `genesis snapshot doesn't exist`: UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P12
- `block confirmation doesn't exist`: UNIT-TEST-STORAGE-FACADE-1-TF3MZ1.P2, REQ-SNAPSTORE-2-Q7E6TQ.T1.P2
- `correct block height, wrong forkId`: none
- `modifying retrieved snapshot doesn't affect stored snapshot`: UNIT-TEST-STORAGE-FACADE-2-KRDP9Q.P1, REQ-STOR-6-SKP0KM.T1.P5
