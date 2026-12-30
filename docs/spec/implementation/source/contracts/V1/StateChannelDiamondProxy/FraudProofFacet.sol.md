# FraudProofFacet.sol

> **Source:** [contracts/V1/StateChannelDiamondProxy/FraudProofFacet.sol](../../../../../../../contracts/V1/StateChannelDiamondProxy/FraudProofFacet.sol)

## Requirements

- [`INV-ENFFP-1-BGVZN4` (Slash set integrity)](../../../../../specification/enforcement/fraud-slashing.md#inv-enffp-1-bgvzn4)
- [`REQ-ENFFP-1-BREACW` (Symmetric stake on submission)](../../../../../specification/enforcement/fraud-slashing.md#req-enffp-1-breacw)
- [`REQ-ENFFP-2-JXMYNB` (Proof-type completeness at the boundary)](../../../../../specification/enforcement/fraud-slashing.md#req-enffp-2-jxmynb)
- [`INV-HIST-1-5N44K9` (Block commits to the state snapshot hash)](../../../../../specification/protocol-model/history-and-commitments.md#inv-hist-1-5n44k9)
- [`INV-HIST-4-DSMGGT` (forkId = keccak256)](../../../../../specification/protocol-model/history-and-commitments.md#inv-hist-4-dsmggt)
- [`INV-HIST-2-27M8VA` (Hash-linking)](../../../../../specification/protocol-model/history-and-commitments.md#inv-hist-2-27m8va)
- [`REQ-BAL-3-P7Q83F` (addBalance and aggregations reject overflow)](../../../../../specification/protocol-model/state-machines.md#req-bal-3-p7q83f)
  Partial: `isBlockReplayValid` sums withdrawals through the integrator's `addBalance`; overflow rejection is integrator-owned and not generically enforced ([`FIND-INTEGRATOR-1-5MF8N9`](../../../../../audit/open-findings.md#find-integrator-1-5mf8n9)).
- [`REQ-SM-6-BJZVQ5` (Turn authorization enforced generically at the protocol layer)](../../../../../specification/protocol-model/state-machines.md#req-sm-6-bjzvq5)
  Partial: On-chain invalid-state-transition replay does not perform the generic leader check, so wrong-turn slashing still depends on an in-contract guard ([`OQ-26-XH59SP` (On-chain wrong-turn enforceability)](../../../../../specification/open-questions.md#oq-26-xh59sp)).
- [`INV-FIN-2-MK27J6` (Signing a block is a binding, non-equivocating vote for that block and the…)](../../../../../specification/protocol-model/finality.md#inv-fin-2-mk27j6)
- [`REQ-FP-1-9PD823` (Fraud-proof enforcement is separate from the dispute game)](../../../../../specification/disputes/fraud-proofs.md#req-fp-1-9pd823)
- [`REQ-SM-13-GMM7D1` (A block that leaves the serialized state unchanged MUST be an invalid state…)](../../../../../specification/protocol-model/state-machines.md#req-sm-13-gmm7d1)
- [`REQ-FP-2-CH4DA1` (Every block fraud-proof handler is sound)](../../../../../specification/disputes/fraud-proofs.md#req-fp-2-ch4da1)
- [`REQ-DIS-10-SAHJBN` (Timeout claims MUST satisfy the deadline, linkage, schedule, and existence…)](../../../../../specification/disputes/disputes.md#req-dis-10-sahjbn)
- [`REQ-FP-6-TS1QAV` (An invalid fraud-proof submission slashes its submitter when the submitter is…)](../../../../../specification/disputes/fraud-proofs.md#req-fp-6-ts1qav)
- [`INV-FP-8-BFNRSY` (Proof application is idempotent)](../../../../../specification/disputes/fraud-proofs.md#inv-fp-8-bfnrsy)
- [`REQ-TIME-1-FM4651` (Chain time is authoritative)](../../../../../specification/protocol-model/time.md#req-time-1-fm4651)
- [`REQ-TIME-4-83V27Z` (Timeouts/fraud proofs/slashing use only objectively validated timestamps)](../../../../../specification/protocol-model/time.md#req-time-4-83v27z)
- [`REQ-DA-2-KYZ70M` (The specification of any timing-sensitive rule MUST state which of these…)](../../../../../specification/security/data-availability.md#req-da-2-kyz70m)
- [`INV-TRUST-1-6TYWDH` (Every safety-relevant disagreement MUST be resolvable by the chain from…)](../../../../../specification/security/trust-model.md#inv-trust-1-6tywdh)
- [`REQ-TRUST-1-K5PS99` (Version one uses only objective, deterministic, mathematically verifiable…)](../../../../../specification/security/trust-model.md#req-trust-1-k5ps99)
- [`REQ-FP-10-Z3V0SY` (A conflicting-histories proof slashes exactly the participants who support both…)](../../../../../specification/disputes/fraud-proofs.md#req-fp-10-z3v0sy)
- [`INV-HIST-5-B4A6E3` (A block's inboundHeight equals the inbound height of the snapshot it commits to)](../../../../../specification/protocol-model/history-and-commitments.md#inv-hist-5-b4a6e3)

- [`REQ-SM-11-VVP01C` (Application-defined participant insertion)](../../../../../specification/protocol-model/state-machines.md#req-sm-11-vvp01c)
  Partial: `isBlockReplayValid` stores the state machine's participants in the resulting snapshot unchecked, so refusing the zero address in a consumer's own insertion is integrator-owned and not generically enforced ([`FIND-ZERO-PARTICIPANT-1-YM9RJ6`](../../../../../audit/open-findings.md#find-zero-participant-1-ym9rj6)).

## UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG

Proof application

- Setup: Apply each type valid/invalid/mismatched from eligible and ineligible submitters, incl. replay-heavy transitions
- Oracle: A valid proof slashes exactly the named offenders once; an invalid proof or another offender set slashes the eligible submitter; replay matches client-side execution

- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P1` — BlockDoubleSign valid
- [ ] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P2` — BlockDoubleSign invalid→self-slash
- [ ] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P3` — offender mismatch
- [ ] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P4` — skip-if-slashed
- [ ] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P5` — replay parity with the local deployment
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P6` — BlockInvalidStateTransition valid
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P7` — WrongGenesis valid
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P8` — InvalidTimestamp valid
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P9` — ForgedInboundMessageBlock valid
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P10` — BlockInvalidStateTransition invalid→self-slash
- [ ] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P11` — WrongGenesis invalid→self-slash
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P12` — InvalidTimestamp invalid→self-slash
- [ ] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P13` — ForgedInboundMessageBlock invalid→self-slash
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P14` — WrongGenesis naming an origin fork with no dispute window reverts `RaceConditionDisputeWindowNotOpen(channelId, originForkId)` instead of a kill-period deadline
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P15` — WrongGenesis against an open dispute window whose kill period is still running reverts `RaceConditionDisputeKillPeriodNotExpired(killPeriodEnd, currentTimestamp)`, with the deadline measured from the last evidence submission and strictly ahead of the current timestamp
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P16` — WrongGenesis whose open window leaves no genesis timestamp available reverts `RaceConditionGenesisTimestampNotAvailable(channelId, originForkId, forkId)` naming the channel and both forks
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P17` — BlockInvalidStateTransition against an honest first block with any previous snapshot and state that are not its predecessor's, from a non-participant: nobody is slashed
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P18` — BlockInvalidStateTransition against an honest later block with any previous snapshot and state, and either its real predecessor block or any decodable predecessor block that is not the real one, from a non-participant: the call succeeds and nobody is slashed
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P19` — BlockInvalidStateTransition against an honest first block with an unlinked previous snapshot on another fork, from an eligible submitter: the submitter is slashed and the signer is not
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P20` — BlockInvalidStateTransition with a linked predecessor whose replay does not give the block's snapshot hash: the signer is slashed
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P21` — BlockInvalidStateTransition whose signed block links to a previous snapshot of another fork: the signer is slashed
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P22` — the unlinked other-fork proof nested in `DisputeInvalidBlockInStateProofApplyFraudProof` against an honest dispute holding the block, from an eligible submitter: the dispute stays committed, the disputer and signer are kept, the submitter is slashed
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P23` — BlockInvalidStateTransition against an honest later block with a decodable predecessor block that is not the real one, from an eligible submitter: the submitter is slashed and the signer is not
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P24` — BlockInvalidStateTransition whose predecessor bytes do not decode as a block: the call reverts and nobody is slashed
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P25` — BlockInvalidStateTransition whose later block links, through its real predecessor block, to a previous snapshot of another fork: the signer is slashed
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P26` — ForgedInboundMessageBlock citing a genuine inbound block that same-fork adoption pruned, below the snapshot's inbound head, from an outsider, reverts `RaceConditionBlockHeightTooOld(snapshotHeight, forgedHeight)`; neither author nor submitter is slashed
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P27` — the same pruned genuine inbound block from an eligible submitter reverts the same way; the submitter keeps its stake
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P28` — ForgedInboundMessageBlock citing the snapshot's own inbound head (height equal to the snapshot's inbound height) reverts `RaceConditionBlockHeightTooOld`; nobody is slashed
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P29` — ForgedInboundMessageBlock citing a genuine stored inbound block one above the snapshot's inbound head returns invalid: the eligible submitter is slashed, the author is not
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P30` — ForgedInboundMessageBlock citing a fabricated inbound block one above the snapshot's inbound head slashes the author
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P31` — a fabricated inbound block at any height from an outsider or an eligible submitter: at or below the snapshot's inbound head the proof reverts and nobody is slashed; above it the author is slashed and the submitter is not
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P32` — any pruned genuine inbound block from an outsider or an eligible submitter reverts; nobody is slashed
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P33` — WrongGenesis citing a block one that does not link to the fork's block zero while the on-chain snapshot is still the genesis: the author is slashed, the prover kept
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P34` — WrongGenesis citing a block one that links to block zero while the snapshot is still the genesis: the handler goes on to the origin window, which the opened genesis has none of, and reverts `RaceConditionDisputeWindowNotOpen`; nobody is slashed
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P35` — WrongGenesis citing an unlinked block one after a same-fork adoption moved the snapshot past genesis reverts `RaceConditionBlockHeightTooOld`; nobody is slashed
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P36` — the same past-genesis WrongGenesis with a linked block one from an outsider reverts the same way; nobody is slashed
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P37` — past genesis, a block one with any previous-block hash from an eligible submitter or an outsider: always refused, nobody slashed
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P39` — WrongGenesis citing another channel's block one is invalid in the context channel: the author is not slashed there, the eligible prover is
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P40` — after a height-0 snapshot was refused, WrongGenesis citing the honest linked block one is still judged at genesis and reverts `RaceConditionDisputeWindowNotOpen`; nobody is slashed
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P41` — BlockInvalidStateTransition against a block at the inbound height of its snapshot is invalid
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P42` — BlockInvalidStateTransition against a block that claims another inbound height than its snapshot: the author is slashed
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P43` — the supporters of both conflicting histories are found, with a signer of a later linked block counted for the earlier blocks
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P44` — ConflictingHistories without any dispute slashes exactly the signers of both histories
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P45` — ConflictingHistories whose runs start at their common block is invalid: only the sender is slashed
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P46` — ConflictingHistories whose slash set misses a signer of both histories: only the sender is slashed
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P47` — ConflictingHistories whose slash set names an address that did not sign both histories: only the sender is slashed
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P48` — ConflictingHistories with an empty slash set: the sender is slashed
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P49` — ConflictingHistories of another channel: only the sender is slashed
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P50` — ConflictingHistories whose named addresses are all slashed is skipped: the sender is not slashed
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-1-BWVNPG.P51` — a block fraud proof slashes the disputer of an expired window, and its dispute stays

## UNIT-TEST-FRAUD-PROOF-FACET-2-RVFP04

Timestamp-fraud predicate

- Setup: `hasInvalidTimestamp(InvalidTimestampProof)` through the deployed diamond, for block one (previous block: the unsigned block zero) and for a later block (previous signed block), over attacker-chosen timestamps, channel/fork ids and signatures; for a later block also with the previous block posted before or after its signed time, with and without the next author's signature on it, and with a correct, missing or wrong posting time in the proof
- Oracle: A boolean verdict only: never reverts on any input, never flags an honestly-skewed block, flips exactly at each branch’s deadline, is a single contiguous valid interval, ignores channel/fork identity while the previous block is not posted, and is inert for an unauthentic block; a post moves the upper bound only when it is later than the signed time, and a posting time that does not match the commitment proves nothing; no state is written and no participant is slashed by the predicate

- [x] `UNIT-TEST-FRAUD-PROOF-FACET-2-RVFP04.P1` — block-one branch never reverts on arbitrary timestamps
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-2-RVFP04.P2` — later-block branch never reverts on arbitrary timestamps
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-2-RVFP04.P3` — the valid region is one contiguous interval (no valid/invalid/valid hole)
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-2-RVFP04.P4` — the verdict is insensitive to channel id and fork id
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-2-RVFP04.P5` — honest skew up to `evidenceTime + p2pTime` is never flagged
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-2-RVFP04.P6` — first-block grace boundary and one second past it
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-2-RVFP04.P7` — a later block gets no first-block grace: boundary and one second past it
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-2-RVFP04.P8` — a forged author signature makes the proof inert at any timestamp
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-2-RVFP04.P9` — previous block signed more than `p2pTime` after its own post: valid from its signed timestamp up to `p2pTime` later, fraud one second outside either bound
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-2-RVFP04.P10` — previous block posted after its signed timestamp: valid from its signed timestamp up to `p2pTime` after the post, fraud one second outside either bound
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-2-RVFP04.P11` — previous block posted after its signed timestamp and signed by the next author: valid up to `p2pTime` after the signed timestamp, fraud one second past it
- [x] `UNIT-TEST-FRAUD-PROOF-FACET-2-RVFP04.P12` — a posted previous block with a missing or understated posting time in the proof: no fraud, for a block that the committed posting time proves fraudulent

## UNIT-TEST-SM-FRAUD-PROOF-1-S1Q656

Challenged transition replay

- Setup: Call `applyFraudProofs` with a `BlockInvalidStateTransition` proof whose signed block, previous block and snapshot are bound, varying whether the block's transaction, the supplied `previousStateStateMachineState`, or the block's `stateSnapshotHash` differ from an honest replay.
- Oracle: When the replay through `executeStateTransition` reproduces `stateSnapshotHash`, `runFraudProof` returns `address(0)` and the proof sender is slashed; a rejected transaction or a mismatched result slashes the block signer, and a pre-state that does not hash to the snapshot's `stateMachineStateHash` is an invalid proof that slashes the sender.
- Specification: [`INV-SM-1-J7BP6D` (Transitions deterministic)](../../../../../specification/protocol-model/state-machines.md#inv-sm-1-j7bp6d)
- Specification tests: [`INV-SM-1-J7BP6D.T1`](../../../../../specification/protocol-model/state-machines.md#inv-sm-1-j7bp6d.t1)

- [ ] `UNIT-TEST-SM-FRAUD-PROOF-1-S1Q656.P1` — Matching transitions reproduce the commitment
- [ ] `UNIT-TEST-SM-FRAUD-PROOF-1-S1Q656.P2` — a changed input is detected through the correct fraud-proof outcome
- [ ] `UNIT-TEST-SM-FRAUD-PROOF-1-S1Q656.P3` — a changed pre-state is detected through the correct fraud-proof outcome
- [ ] `UNIT-TEST-SM-FRAUD-PROOF-1-S1Q656.P4` — a changed result is detected through the correct fraud-proof outcome

## UNIT-TEST-SM-FRAUD-PROOF-2-2CFSPP

Outbound balance aggregation

- Setup: Replay a signed block whose transition emits zero, one or many outbound messages, including balances that overflow `addBalance` or carry custom data the implementation rejects.
- Oracle: The recomputed snapshot adds each message balance to `totalWithdrawals` once and raises `latestOutboundMessageBlockHeight` by one only when messages exist; a rejecting `addBalance` reverts the whole `applyFraudProofs` call, so no slash is recorded.
- Specification: [`REQ-BAL-3-P7Q83F` (addBalance and aggregations reject overflow)](../../../../../specification/protocol-model/state-machines.md#req-bal-3-p7q83f)
- Specification tests: [`REQ-BAL-3-P7Q83F.T1`](../../../../../specification/protocol-model/state-machines.md#req-bal-3-p7q83f.t1)

- [ ] `UNIT-TEST-SM-FRAUD-PROOF-2-2CFSPP.P1` — Zero exits aggregate exactly
- [ ] `UNIT-TEST-SM-FRAUD-PROOF-2-2CFSPP.P2` — one exit aggregates exactly
- [ ] `UNIT-TEST-SM-FRAUD-PROOF-2-2CFSPP.P3` — many exits aggregate exactly
- [ ] `UNIT-TEST-SM-FRAUD-PROOF-2-2CFSPP.P4` — overflow rejection cannot partially update the proof result
- [ ] `UNIT-TEST-SM-FRAUD-PROOF-2-2CFSPP.P5` — custom-value rejection cannot partially update the proof result

## UNIT-TEST-SM-FRAUD-PROOF-3-ZK3SQ2

Author validation dependency

- Setup: Replay a `BlockInvalidStateTransition` proof for a Math `add` block authored by the next writer, by another member and by a non-member, and for an application whose transition omits the `getNextToWrite` check.
- Oracle: The facet never calls `getNextToWrite` itself: with Math a wrong or non-member author makes the transition revert and `runFraudProof` returns the signer, while the correct author with a correct snapshot returns `address(0)`; an application that omits the check replays a wrong-author block as valid, which is the visible gap of P2.
- Specification: [`REQ-SM-5-3GS7A7` (getNextToWrite authorizes the next block author)](../../../../../specification/protocol-model/state-machines.md#req-sm-5-3gs7a7)
- Specification tests: [`REQ-SM-5-3GS7A7.T1`](../../../../../specification/protocol-model/state-machines.md#req-sm-5-3gs7a7.t1)

- [ ] `UNIT-TEST-SM-FRAUD-PROOF-3-ZK3SQ2.P1` — A correct author is exercised explicitly
- [ ] `UNIT-TEST-SM-FRAUD-PROOF-3-ZK3SQ2.P2` — the missing generic on-chain check remains a visible failing/gap case
- [ ] `UNIT-TEST-SM-FRAUD-PROOF-3-ZK3SQ2.P3` — a wrong author is exercised explicitly
- [ ] `UNIT-TEST-SM-FRAUD-PROOF-3-ZK3SQ2.P4` — a non-member author is exercised explicitly

## UNIT-TEST-SM-FRAUD-PROOF-4-4WZT2H

Failure and retry

- Setup: Submit `applyFraudProofs` with a proof whose replay is rejected or whose aggregation overflows, repeat it, then submit a valid proof for another block in a later call.
- Oracle: A rejected transaction slashes the signer once and a repeat changes nothing, an overflow reverts the whole call every time, and the later proof's verdict equals its verdict on a fresh deployment because `executeStateTransition` restores the supplied pre-state before every replay.
- Specification: [`INV-SM-1-J7BP6D` (Transitions deterministic)](../../../../../specification/protocol-model/state-machines.md#inv-sm-1-j7bp6d), [`REQ-BAL-3-P7Q83F` (addBalance and aggregations reject overflow)](../../../../../specification/protocol-model/state-machines.md#req-bal-3-p7q83f)
- Specification tests: [`INV-SM-1-J7BP6D.T1`](../../../../../specification/protocol-model/state-machines.md#inv-sm-1-j7bp6d.t1), [`REQ-BAL-3-P7Q83F.T1`](../../../../../specification/protocol-model/state-machines.md#req-bal-3-p7q83f.t1)

- [ ] `UNIT-TEST-SM-FRAUD-PROOF-4-4WZT2H.P1` — A failed replay is deterministic and a later valid proof is not contaminated by prior work
- [ ] `UNIT-TEST-SM-FRAUD-PROOF-4-4WZT2H.P2` — a failed aggregation is deterministic and a later valid proof is not contaminated by prior work
