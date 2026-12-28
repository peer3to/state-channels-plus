# DisputeVerificationFacet.sol

> **Source:** [contracts/V1/StateChannelDiamondProxy/DisputeVerificationFacet.sol](../../../../../../../contracts/V1/StateChannelDiamondProxy/DisputeVerificationFacet.sol)

## Requirements

- [`REQ-CONTRACT-SIZE-1-881Q6E` (Deployment size enforcement)](../../../../../specification/enforcement/contracts.md#req-contract-size-1-881q6e)
  Contradicts: the facet imports the development console, and `_isBalanceInvariantValid` keeps eight live logging calls in a production facet ([`FIND-CONTRACT-DEVLOG-1-S97S2H`](../../../../../audit/open-findings.md#find-contract-devlog-1-s97s2h)).
- [`INV-ENFDIS-1-1K65DT` (Commitment-exact reduction)](../../../../../specification/enforcement/dispute-window.md#inv-enfdis-1-1k65dt)
- [`REQ-DIS-4-6J6YYG` (Reduction runs only from the kill-period end on and consumes exactly the…)](../../../../../specification/disputes/disputes.md#req-dis-4-6j6yyg)
- [`INV-DIS-7-9GGZSD` (In a fork whose reduction applies an on-chain slash of a participant of the…)](../../../../../specification/disputes/disputes.md#inv-dis-7-9ggzsd)
- [`INV-DIS-8-1GY6Q5` (A fork applies at most one timeout)](../../../../../specification/disputes/disputes.md#inv-dis-8-1gy6q5)
- [`REQ-SM-8-8CHSQ8` (A successful slash or removal MUST return and record exactly one corresponding…)](../../../../../specification/protocol-model/state-machines.md#req-sm-8-8chsq8)
- [`REQ-SM-10-JD8TSF` (Slashing or removal of a participant absent from the state being transformed…)](../../../../../specification/protocol-model/state-machines.md#req-sm-10-jd8tsf)
- [`REQ-DIS-2-PKVZ7E` (Upload is limited to dispute-eligible senders)](../../../../../specification/disputes/disputes.md#req-dis-2-pkvz7e)
  Partial: `reduceAndFinalize` checks no eligibility, so anyone can reduce; only `challengeDisputeReduction` admits by bounded chain eligibility. Who may reduce is open per [`OQ-27-GT4W09` (Reducer eligibility is disabled)](../../../../../specification/open-questions.md#oq-27-gt4w09).
- [`INV-MSG-6-1C22RD` (Balance invariant)](../../../../../specification/settlement/cross-layer-messages.md#inv-msg-6-1c22rd)
- [`REQ-MSG-1-AY3A77` (Snapshots MUST commit both stream tips + totals)](../../../../../specification/settlement/cross-layer-messages.md#req-msg-1-ay3a77)
- [`REQ-MSG-11-VS3ZGC` (A deposited-but-unincluded joiner MUST be able to force inclusion via the…)](../../../../../specification/settlement/cross-layer-messages.md#req-msg-11-vs3zgc)
- [`REQ-MSG-12-1RRB0W` (Anyone MUST be able to verify the balance invariant trustlessly for a claimed…)](../../../../../specification/settlement/cross-layer-messages.md#req-msg-12-1rrb0w)
- [`REQ-DIS-3-C4KYSF` (An uploaded dispute records its commitment immediately)](../../../../../specification/disputes/disputes.md#req-dis-3-c4kysf)
- [`INV-DIS-5-J1QZ92` (The reduced result is independent of the order in which valid dispute inputs…)](../../../../../specification/disputes/disputes.md#inv-dis-5-j1qz92)
- [`REQ-DIS-6-Y92H1M` (Every initiated dispute window MUST end in a canonical successor fork, genesis…)](../../../../../specification/disputes/disputes.md#req-dis-6-y92h1m)
- [`INV-FIN-8-G6V1M1` (Valid transitions that lacked finality when a dispute began are not reverted)](../../../../../specification/protocol-model/finality.md#inv-fin-8-g6v1m1)
- [`REQ-FP-1-9PD823` (Fraud-proof enforcement is separate from the dispute game)](../../../../../specification/disputes/fraud-proofs.md#req-fp-1-9pd823)
- [`REQ-FP-5-ZXW0J5` (A dispute may list any subset of recorded slashes)](../../../../../specification/disputes/fraud-proofs.md#req-fp-5-zxw0j5)
- [`REQ-FP-7-4DD0D7` (A valid dispute fraud proof applied before the kill-period end marks the…)](../../../../../specification/disputes/fraud-proofs.md#req-fp-7-4dd0d7)
- [`REQ-LIF-4-SW8GVY` (Every initiated dispute runs through the dispute game and produces a canonical…)](../../../../../specification/settlement/lifecycle.md#req-lif-4-sw8gvy)
- [`REQ-DIS-11-WQK8P2` (A dispute MUST list on-chain slashes only of participants of its latest state…)](../../../../../specification/disputes/disputes.md#req-dis-11-wqk8p2)
- [`REQ-DIS-18-46V55N` (Reduction ranks the surviving views by the highest final block, then by the…)](../../../../../specification/disputes/disputes.md#req-dis-18-46v55n)

- [`REQ-SM-11-VVP01C` (Application-defined participant insertion)](../../../../../specification/protocol-model/state-machines.md#req-sm-11-vvp01c)
  Partial: `computeDisputeOutputSnapshotData` takes the reduced snapshot's participants from the state machine unchecked, so refusing the zero address in a consumer's own insertion is integrator-owned and not generically enforced ([`FIND-ZERO-PARTICIPANT-1-YM9RJ6`](../../../../../audit/open-findings.md#find-zero-participant-1-ym9rj6)).

## UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3

Reduction algebra

- Setup: Reduce permuted surviving sets with conflicting views, killed disputes, absent and ineligible timeouts, tie-breaks and slash precedence
- Oracle: The highest final block wins, then the highest tip whose last milestone holds it, then the lower hash; only a view that holds the winning final block gives a timeout, and the lowest pair applies; every input order gives the same result

- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P1` — two views at one tip pair: the lower tip hash wins
- [ ] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P2` — slash union + filtering
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P3` — the lowest timeout pair is selected, inbound height first
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P4` — a dispute without a timeout is skipped and does not cancel a timeout
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P5` — slashes-suppress-timeout
- [ ] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P6` — order permutations (documents [`OQ-4-JGDCNX` (Dispute-reduction order-independence)](../../../../../verification/open-questions.md#oq-4-jgdcnx))
- [ ] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P7` — idempotent finalize
- [ ] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P8` — exact-set matching
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P9` — snapshot already past the slashed signer still folds its on-chain slash: the fold reads no participant set
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P10` — test_computeDisputeOutputState_absentSlashPreservesStateAndEmitsNoExit
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P11` — test_computeDisputeOutputState_absentRemovalPreservesStateAndEmitsNoExit
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P18` — a stale-admitted departed signer receives a real chain slash record; applying that recorded slash to absent local state preserves balances and emits no exit
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P20` — a block-bearing reduction whose latest block does not link to the supplied snapshot reverts naming the claimed and computed snapshot hashes
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P21` — killing a dispute the window never committed reverts naming the channel, fork and absent commitment, leaving the committed set untouched
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P23` — `reduceAndFinalize` with one submitted dispute the window never committed reverts naming both commitment hash arrays, distinguishing the substituted dispute at equal length
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P24` — `challengeDisputeReduction` by an eligible participant submitting one extra dispute beyond the committed set reverts naming both commitment hash arrays, so the extra hash is identifiable
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P25` — an inbound message the state machine refuses during dispute output generation reverts naming its block and message index, participant, message type, and the hash of the state the walk was seeded with rather than the state reached by the preceding message
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P26` — a refused inbound message in a later block reverts naming a non-zero block index and a different non-zero message index, so the two indices cannot be swapped or confused, alongside its participant, message type and the seed state hash
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P27` — `challengeDisputeReduction` by an eligible participant after the reduce-challenge period ended reverts naming the computed period end and the strictly later call timestamp
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P28` — a child fork whose reduction sees the parent fork's already applied slash as a candidate plus a timeout removes the timed-out participant: the slashed signer is no participant of the child fork, so the slash is not applied and does not suppress the timeout
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P29` — `reduceAndFinalize` with the committed set plus one dispute the window never committed reverts naming both commitment hash arrays, so the extra hash is identifiable
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P30` — `reduceAndFinalize` with only one of two committed disputes reverts naming both commitment hash arrays, so the missing hash is identifiable
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P31` — `reduce` after a same-fork adoption kept the channel's inbound head and pruned the blocks below it, and no newer inbound block landed: the output keeps that head's hash and the snapshot's inbound height, not 0
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P32` — `reduce` after a same-fork prune whose walk stops on a stored inbound block above the snapshot's inbound head: the output carries that block's hash and its own height
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P33` — `reduce` after a same-fork prune where an inbound block newer than the window's expiry landed: the walk steps over it and ends on the kept head, with the snapshot's inbound height
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P34` — `reduce` after an open-channel storage clearing reports the snapshot's inbound head with its real height, not zero
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P35` — a view that conflicts with a threshold-final block is not killed and loses the reduction to it, in both input orders
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P36` — a longer side history that bypasses a later JOIN loses the reduction to the final history that consumed it, and the joiner's final outcomes are kept
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P37` — `reduceAndFinalize` takes exactly the surviving disputes: an added killed dispute and a missing surviving dispute revert
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P38` — a threshold-final window keeps the final output as its reduced result; a reduction to another fork and a challenge revert
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P39` — a slash recorded one second before the kill-period end removes its participant in the reduction
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P40` — `reduceAndFinalize` one second before the kill-period end reverts naming the end and the call time
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P41` — a slash recorded at the kill-period end leaves the reduction result unchanged
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P42` — a slash recorded after the finalization leaves the reduced result unchanged
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P43` — retained slash records remove their participants in the next fork's reduction, listed or not
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P44` — a retained slash record removes its address again after a rejoin
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P45` — a timeout on a branch the final history prunes removes nobody when its dispute is uploaded first
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P46` — a timeout on a branch the final history prunes removes nobody when its dispute is uploaded last
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P47` — a timeout above the shared final block removes its target when its dispute is uploaded first
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P48` — a timeout above the shared final block removes its target when its dispute is uploaded last
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P49` — a double-sign slash applies instead of the timeout when the timeout dispute is uploaded first
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P50` — a double-sign slash applies instead of the timeout when the timeout dispute is uploaded last
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P51` — a final block at a higher inbound height ranks above a higher final block
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P52` — at an equal final inbound height the higher final block wins over a higher tip
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P53` — at an equal final block a tip at a higher inbound height ranks above a higher tip
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P54` — at an equal final block and tip inbound height the higher tip wins
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P55` — conflicting final blocks at one pair select the higher tip before any hash
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P56` — three views select the same block in every input order
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P57` — the higher tip wins when its last milestone holds the exact higher final block of another view
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P58` — a higher tip whose last milestone holds another block at the final height loses
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P59` — identical views reduce to their common tip
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P60` — views final at block zero reduce to the highest tip, and rank below a higher final block that their tail holds
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P61` — the chain anchor inside a last milestone is the final block of that view
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P62` — more retained blocks give a view no rank
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P63` — at an equal timeout inbound height the lower timeout height is selected
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P64` — two timeouts at one pair select the same timeout in either input order
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P65` — disputes without any timeout select none
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P66` — a timeout on a branch that the winning final history prunes is ignored
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P67` — an eligible timeout is selected over a lower ineligible one
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P68` — a timeout of a view with a lower final block is eligible when its last milestone holds the winning final block
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P69` — a timeout of a last milestone that ends below the winning final block is ignored
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P70` — at an equal final pair only a view that holds the winning final block gives a timeout
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P71` — a timeout of a history below a final block that consumed a JOIN is ignored
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P72` — histories that diverge above the shared final block both give timeouts
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P73` — at equal final and tip pairs the timeout follows the lower tip hash
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P74` — among three histories only the view that holds the winning final block gives its timeout
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P75` — a timeout of a run below the chain anchor is ignored
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P76` — a timeout of a run that holds the chain anchor is eligible
- [x] `UNIT-TEST-DISPUTE-VERIFICATION-FACET-1-PVCKN3.P77` — an honest timeout dispute that loses to a final side history is not killed and its submitter is not slashed

## UNIT-TEST-SM-DISPUTE-VERIFICATION-1-ZAJQV6

Dispute-state restoration

- Setup: Call `computeDisputeOutputState` with a valid encoded `latestStateMachineState` and slash or removal targets, and with malformed state bytes.
- Oracle: Decoding `encodedModifiedState` shows the supplied participants and balances minus exactly the removed targets; malformed bytes revert the call and return no output.
- Specification: [`INV-SM-2-0FTJ2T` (getState/\_setState exact inverses)](../../../../../specification/protocol-model/state-machines.md#inv-sm-2-0ftj2t)
- Specification tests: [`INV-SM-2-0FTJ2T.T1`](../../../../../specification/protocol-model/state-machines.md#inv-sm-2-0ftj2t.t1)

- [ ] `UNIT-TEST-SM-DISPUTE-VERIFICATION-1-ZAJQV6.P1` — The supplied dispute output state is restored exactly before membership mutation
- [ ] `UNIT-TEST-SM-DISPUTE-VERIFICATION-1-ZAJQV6.P2` — malformed state rejects atomically

## UNIT-TEST-SM-DISPUTE-VERIFICATION-2-DKTKDF

Apply removals and slashes

- Setup: Call `computeDisputeOutputState` on a Math state (with an `address(0)` sentinel participant) with no targets, a `selfRemoval`, a `selfRemoval` plus a `timeout`, an `onChainSlashes` entry, a non-member, duplicated targets, and a state machine whose hook returns false or reverts.
- Oracle: Each successful hook call yields one `MESSAGE_TYPE_EXIT` message in `outboundMessageBlock.messages` with the target's balance, slashes first and then removals in `_calculateRemovals` order, and the target leaves the decoded state; no targets keep every participant with no messages, a false hook adds no exit, and a reverting hook reverts the whole call.
- Specification: [`REQ-SM-8-8CHSQ8` (A successful slash or removal MUST return and record exactly one corresponding…)](../../../../../specification/protocol-model/state-machines.md#req-sm-8-8chsq8)
- Specification tests: [`REQ-SM-8-8CHSQ8.T1`](../../../../../specification/protocol-model/state-machines.md#req-sm-8-8chsq8.t1)

- [x] `UNIT-TEST-SM-DISPUTE-VERIFICATION-2-DKTKDF.P1` — Zero targets return an empty canonical exit set
- [ ] `UNIT-TEST-SM-DISPUTE-VERIFICATION-2-DKTKDF.P2` — hook-false cases leave no partial result
- [x] `UNIT-TEST-SM-DISPUTE-VERIFICATION-2-DKTKDF.P3` — one existing target returns its canonical exit
- [x] `UNIT-TEST-SM-DISPUTE-VERIFICATION-2-DKTKDF.P4` — many existing targets return canonical exits in deterministic order
- [ ] `UNIT-TEST-SM-DISPUTE-VERIFICATION-2-DKTKDF.P5` — a non-member target is handled canonically
- [ ] `UNIT-TEST-SM-DISPUTE-VERIFICATION-2-DKTKDF.P6` — hook-revert cases leave no partial result
- [ ] `UNIT-TEST-SM-DISPUTE-VERIFICATION-2-DKTKDF.P7` — duplicate targets leave no partial result

## UNIT-TEST-SM-DISPUTE-VERIFICATION-3-PHT5BB

Withdrawal calculation

- Setup: Call `computeDisputeOutputState` with a snapshot `totalWithdrawals` and exits whose balances sum exactly, overflow or underflow the state machine's balance algebra, or carry custom `Balance.data` the implementation rejects.
- Oracle: `outputState.totalWithdrawals` and `outboundMessageBlock.totalBalance` equal the snapshot total plus every exit balance through `addBalance`; a rejecting balance operation reverts the call with no output.
- Specification: [`REQ-BAL-1-Z8RH4V` (subtractBalance rejects underflow)](../../../../../specification/protocol-model/state-machines.md#req-bal-1-z8rh4v), [`REQ-BAL-3-P7Q83F` (addBalance and aggregations reject overflow)](../../../../../specification/protocol-model/state-machines.md#req-bal-3-p7q83f)
- Specification tests: [`REQ-BAL-1-Z8RH4V.T1`](../../../../../specification/protocol-model/state-machines.md#req-bal-1-z8rh4v.t1), [`REQ-BAL-3-P7Q83F.T1`](../../../../../specification/protocol-model/state-machines.md#req-bal-3-p7q83f.t1)

- [ ] `UNIT-TEST-SM-DISPUTE-VERIFICATION-3-PHT5BB.P1` — Returned exit balances aggregate exactly
- [ ] `UNIT-TEST-SM-DISPUTE-VERIFICATION-3-PHT5BB.P2` — underflow rejects without an accepted output
- [ ] `UNIT-TEST-SM-DISPUTE-VERIFICATION-3-PHT5BB.P3` — overflow rejects without an accepted output
- [ ] `UNIT-TEST-SM-DISPUTE-VERIFICATION-3-PHT5BB.P4` — malformed custom values reject without an accepted output

## UNIT-TEST-SM-DISPUTE-VERIFICATION-4-ES92Q5

Wrapper/facet equivalence

- Setup: Run the same slash and removal targets through `slashParticipant`/`removeParticipant` directly on the state machine and through `computeDisputeOutputState`.
- Oracle: Each successful wrapper call records one exit message matching its returned exit, and the facet's outbound block carries one exit per successful target built from the returned exits, so the state machine's own recorded message is not counted a second time.
- Specification: [`REQ-SM-8-8CHSQ8` (A successful slash or removal MUST return and record exactly one corresponding…)](../../../../../specification/protocol-model/state-machines.md#req-sm-8-8chsq8)
- Specification tests: [`REQ-SM-8-8CHSQ8.T1`](../../../../../specification/protocol-model/state-machines.md#req-sm-8-8chsq8.t1)

- [ ] `UNIT-TEST-SM-DISPUTE-VERIFICATION-4-ES92Q5.P1` — Removal and slashing return paths each record one successful exit; reduction consumes the returned exit once
