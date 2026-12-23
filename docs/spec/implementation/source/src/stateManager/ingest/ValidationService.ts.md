# ValidationService.ts

> **Source:** [src/stateManager/ingest/ValidationService.ts](../../../../../../../src/stateManager/ingest/ValidationService.ts)

## Requirements

- [`REQ-BLOCK-PIPE-2-PCXNT6` (Complete pre-execution validation)](../../../../../specification/block-progression/block-processing.md#req-block-pipe-2-pcxnt6)
- [`REQ-BLOCK-PIPE-3-WW2SB7` (Strategy-complete deviations)](../../../../../specification/block-progression/block-processing.md#req-block-pipe-3-ww2sb7)
- [`REQ-BLOCK-PIPE-8-N529VH` (Evidence precedes escalation)](../../../../../specification/block-progression/block-processing.md#req-block-pipe-8-n529vh)
- [`REQ-TIME-4-83V27Z` (Timeouts/fraud proofs/slashing use only objectively validated timestamps)](../../../../../specification/protocol-model/time.md#req-time-4-83v27z)
- [`REQ-LIF-7-0XZBDM` (A committed dispute suspends the processing of received blocks on the disputed…)](../../../../../specification/settlement/lifecycle.md#req-lif-7-0xzbdm)
- [`INV-MIRROR-1-VAF778` (Single implementation)](../../../../../specification/enforcement/local-mirror.md#inv-mirror-1-vaf778)
- [`REQ-SM-5-3GS7A7` (getNextToWrite authorizes the next block author)](../../../../../specification/protocol-model/state-machines.md#req-sm-5-3gs7a7)
- [`REQ-SM-6-BJZVQ5` (Turn authorization enforced generically at the protocol layer)](../../../../../specification/protocol-model/state-machines.md#req-sm-6-bjzvq5)
  Partial: On-chain invalid-state-transition replay does not perform the generic leader check, so wrong-turn slashing still depends on an in-contract guard ([`OQ-26-XH59SP` (On-chain wrong-turn enforceability)](../../../../../specification/open-questions.md#oq-26-xh59sp)).
- [`REQ-MIRROR-1-XCY9CB` (Constrained equivalence)](../../../../../specification/enforcement/local-mirror.md#req-mirror-1-xcy9cb)
- [`REQ-MIRROR-6-0WSB4V` (Replicated channel state is read from the chain, proven when the light client…)](../../../../../specification/enforcement/local-mirror.md#req-mirror-6-0wsb4v)
- [`REQ-MIRROR-7-W4ADP7` (Only an answer decides a chain read)](../../../../../specification/enforcement/local-mirror.md#req-mirror-7-w4adp7)
- [`REQ-BLOCK-PIPE-12-Z0T6BY` (Paused queue of a disputed fork)](../../../../../specification/block-progression/block-processing.md#req-block-pipe-12-z0t6by)
- [`REQ-BLOCK-PIPE-15-KAKJ4K` (Late calldata post)](../../../../../specification/block-progression/block-processing.md#req-block-pipe-15-kakj4k)

## UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV

Predicate chain

- Setup: Violate each predicate alone and in combinations across contexts; drive time edges with and without recoverable calldata
- Oracle: First relevant failure routes to its hook; recovery retry legitimizes exactly the granted cases; a subjective drop never produces evidence

- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P1` — channel predicate alone
- [ ] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P2` — combination order
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P3` — double-sign conflict class
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P4` — timestamp boundary with recovery retry
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P5` — on-time post short-circuit
- [ ] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P6` — subjective window live-only
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P7` — channel-open predicate alone
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P8` — author-membership predicate alone
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P9` — conflict-classification predicate alone
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P10` — live-gates predicate alone
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P11` — linkage predicate alone
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P12` — scheduled-leader predicate alone
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P13` — objective-timestamp predicate alone
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P14` — on-chain post-timing predicate alone
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P15` — linked invalid-transition conflict class
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P16` — wrong-genesis conflict class
- [ ] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P17` — replayed-own-block double-sign conflict class
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P18` — unlinked unattributable conflict class
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P19` — timestamp boundary without recoverable calldata
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P20` — author-membership predicate binds the author to the previous snapshot and to a coordinate-matched resulting snapshot
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P21` — a block replayed from a verified synchronization proof outside the agreement window applies while the same live arrival is dropped
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P22` — a linked insertion from the wrong leader reaches the SDK deviation without changing state or eligibility
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P23` — live normalization without source attribution strips bad confirmations without blaming the author
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P24` — a malformed-only copy retains its author envelope and charges the rejected confirmation
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P25` — normalization strips an unrecoverable confirmation and punishes only its supplier
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P26` — spectating normalization preserves valid confirmations after a malformed first value
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P27` — shared malformed confirmation punishes both actual suppliers
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P28` — duplicate malformed bytes use one charged slot and are removed once
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P29` — sourceless replay strips irrelevant malformed confirmations without transport punishment
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P30` — calldata strategy strips a merged malformed confirmation as the live strategy does
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P32` — With older history pruned, another block at the final point's height by a participant that signed the stored one is provable conflicting signing: the fork is disputed at once
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P33` — With older history pruned, an unlinked arrival at the actual next height reaches blockIsNotLinkedAndIsNotFirstBlock and returns DISCONNECT without a dispute
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P35` — Compact sync installs above an already queued gossip block while omitting its history; release drops that block without closing the spectator or blacklisting honest sources, and the spectator then follows a new live head
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P36` — forged-inbound detector: a carried genuine inbound block that is the snapshot's inbound head, absent from local storage, is not flagged
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P37` — forged-inbound detector: a fabricated inbound block one above the snapshot's inbound head, absent locally and on chain, is flagged and returned
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P38` — `isDisputedFork` with no dispute record of its own asks the chain whether the fork is disputed, not the local diamond
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P39` — on-chain post timing: a block received within `agreementTime` with no stored on-chain timestamp reads nothing from the chain and is accepted
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P40` — on-chain post timing: a block received outside `agreementTime` with no stored on-chain timestamp is recovered from the chain, and an on-time posting is accepted and persisted
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P41` — the objective timestamp check of a first block is asked of the chain: a timestamp before genesis is disputed with an invalid-timestamp proof
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P42` — the previous block's calldata commitment is on the chain but its on-chain timestamp unknown: the calldata is recovered first and then the chain is asked; a block valid under the recovered posting time is accepted after one recovery and the timestamp is stored
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P43` — the objective timestamp check of a later block whose previous block has no calldata on the chain is asked of the chain: a timestamp before its parent's is disputed with an invalid-timestamp proof
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P44` — the previous block's calldata is recovered and the block is still invalid under the recovered posting time: the chain's check disputes it
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P45` — the previous block's commitment read and the chain's timestamp check are one chain call: no answer to it fails both
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P46` — `isDisputedFork` whose chain read gets no answer rejects with a `ChainReadFailedError` that keeps the read's error as its cause, and the failure is reported fatal
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P47` — a post one second before the deadline and one exactly at it are on time: accepted, no forced timeout
- [x] `UNIT-TEST-VALIDATION-SERVICE-1-3EJ7YV.P48` — a height-two post one second past the deadline without first-block grace is late

## UNIT-TEST-SM-VALIDATION-1-1GFNNY

Author decision

- Setup: Call `validateBlockConfirmation` with blocks authored by the selected writer and by other authors at empty, one-participant and many-participant pre-states across a full turn cycle, and with a non-member author.
- Oracle: Only the author equal to `diamondStateMachine.getNextToWrite()` on the pre-state passes; a wrong member author reaches `strategy.invalidStateTransitionDetected` and a non-member reaches `strategy.blockAuthorIsNotParticipant`.
- Specification: [`REQ-SM-5-3GS7A7` (getNextToWrite authorizes the next block author)](../../../../../specification/protocol-model/state-machines.md#req-sm-5-3gs7a7)
- Specification tests: [`REQ-SM-5-3GS7A7.T1`](../../../../../specification/protocol-model/state-machines.md#req-sm-5-3gs7a7.t1)

- [ ] `UNIT-TEST-SM-VALIDATION-1-1GFNNY.P1` — An empty participant state accepts exactly the selected author
- [ ] `UNIT-TEST-SM-VALIDATION-1-1GFNNY.P2` — a one-participant state accepts exactly the selected author
- [ ] `UNIT-TEST-SM-VALIDATION-1-1GFNNY.P3` — a many-participant state accepts exactly the selected author across a full turn cycle
- [ ] `UNIT-TEST-SM-VALIDATION-1-1GFNNY.P4` — a wrong author is rejected
- [ ] `UNIT-TEST-SM-VALIDATION-1-1GFNNY.P5` — a non-member author is rejected

## UNIT-TEST-SM-VALIDATION-2-NNZ28B

Strategy coverage

- Setup: Feed the same wrong-author block to `validateBlockConfirmation` under `BlockValidationStrategy`, `CalldataCommittedStrategy`, `SpectatingValidationStrategy` and `DisputeValidationStrategy`.
- Oracle: Each strategy's `invalidStateTransitionDetected` receives the block: the live and calldata-committed strategies create an invalid-state-transition proof, request a dispute and return `DISPUTE`; spectating aborts unless the peer is a committed participant; dispute replay applies the proof against the replay predecessor.
- Specification: [`REQ-SM-5-3GS7A7` (getNextToWrite authorizes the next block author)](../../../../../specification/protocol-model/state-machines.md#req-sm-5-3gs7a7)
- Specification tests: [`REQ-SM-5-3GS7A7.T1`](../../../../../specification/protocol-model/state-machines.md#req-sm-5-3gs7a7.t1)

- [ ] `UNIT-TEST-SM-VALIDATION-2-NNZ28B.P1` — The live strategy receives the deviation with the correct precomputed attribution and side effect
- [ ] `UNIT-TEST-SM-VALIDATION-2-NNZ28B.P2` — the stored strategy receives the same deviation with the correct attribution and side effect
- [ ] `UNIT-TEST-SM-VALIDATION-2-NNZ28B.P3` — the spectating strategy receives the same deviation with the correct attribution and side effect
- [ ] `UNIT-TEST-SM-VALIDATION-2-NNZ28B.P4` — the dispute strategy receives the same deviation with the correct attribution and side effect

## UNIT-TEST-SM-VALIDATION-3-8KG380

Membership boundaries

- Setup: Commit a join, a removal or a slash in the block before the one under test, then call `validateBlockConfirmation` with the state machine at that post-change state.
- Oracle: The eligible author equals `getNextToWrite()` of the exact post-change pre-state; an author chosen from the stale pre-change state is rejected through `invalidStateTransitionDetected`.
- Specification: [`REQ-SM-5-3GS7A7` (getNextToWrite authorizes the next block author)](../../../../../specification/protocol-model/state-machines.md#req-sm-5-3gs7a7)
- Specification tests: [`REQ-SM-5-3GS7A7.T1`](../../../../../specification/protocol-model/state-machines.md#req-sm-5-3gs7a7.t1)

- [ ] `UNIT-TEST-SM-VALIDATION-3-8KG380.P1` — A join immediately before validation changes the eligible author according to the exact pre-state, never stale state
- [ ] `UNIT-TEST-SM-VALIDATION-3-8KG380.P2` — a removal immediately before validation changes the eligible author according to the exact pre-state
- [ ] `UNIT-TEST-SM-VALIDATION-3-8KG380.P3` — a slash immediately before validation changes the eligible author according to the exact pre-state

## UNIT-TEST-SM-VALIDATION-4-8032ZY

Selector failure

- Setup: Run a queued entry through `onBlockConfirmation` while `diamondStateMachine.getNextToWrite()` throws.
- Oracle: The error surfaces from `onBlockConfirmation`, `assembleFromTransaction` never runs, and the mutex is released with the state machine on its pre-state.
- Specification: [`REQ-SM-5-3GS7A7` (getNextToWrite authorizes the next block author)](../../../../../specification/protocol-model/state-machines.md#req-sm-5-3gs7a7)
- Specification tests: [`REQ-SM-5-3GS7A7.T1`](../../../../../specification/protocol-model/state-machines.md#req-sm-5-3gs7a7.t1)

- [ ] `UNIT-TEST-SM-VALIDATION-4-8032ZY.P1` — Query failure rejects/defer the work through the defined pipeline without executing the transition or losing the queued entry
