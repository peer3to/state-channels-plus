# DisputeValidationService.test.ts

Test file: [test/unit/DisputeValidationService.test.ts](../../../../../../test/unit/DisputeValidationService.test.ts)
Exercises: [DisputeValidationService](../../../../implementation/source/src/stateManager/dispute/DisputeValidationService.ts.md)

## Overview

These component cases drive dispute validation, persistence, timeout and race paths through real channel history and the host's public owners. Each case checks the audit result together with the stored dispute fraud proof, if any.

Three declarations are skipped and cover nothing (`none`); each has a disposition comment in the test file. A `false` replay with an empty dispute-fraud-proof store is unreachable, because every path to `false` stores its proof first. The all-signed timeout threshold is unreachable through a real upload: a disputer inside the block's participant set gets `DisputeNotLatestState` first, and the chain refuses one outside it. The equality boundary of the too-early check needs an upload mined in one chosen second, which the shared node does not allow; both sides of the boundary are tested.

Blind pending-auditor staging disconnects the auditor before the participants finalize the withheld head, so neither gossip nor sync delivers it. The chain join and the real audit still run, the tests assert that the auditor never finalized that head, and the returned handle reconnects it.

## Tests

- `dispute.input.latestInboundMessageBlockHash = random -> false + DisputeInboundHashNotInChain`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P1
- `milestones[0].blockConfirmations[0].signedBlock.encodedBlock = junk AND postedAuditingData false -> false + DisputeLastMilestoneNotFinalAndNoAuditingData`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P2
- `milestones[-1].blockConfirmations[-1] header.channelId = random -> false + DisputeStateProofHeaderMismatch`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P4
- `milestones[-1].blockConfirmations[-1] header.forkId = random -> false + DisputeStateProofHeaderMismatch`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P5
- `milestones[-1].blockConfirmations += copy signed by a confirmer -> false + DisputeInvalidBlockStructure at blockIndex 1`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P126
- `dispute.input.latestStateSnapshotHash = random -> false + DisputeInvalidStateProof`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P7
- `dispute.input.onChainSlashes += unslashed address -> false + DisputeOnChainSlashesNotSubset`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P8, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P12, UNIT-TEST-DISPUTE-FRAUD-PROOF-SERVICE-1-ZVPVC0.P7
- `stateProof truncated below the disputer's latest signed block -> false + DisputeNotLatestState carrying that block`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P9
- `disputer's latest signed height == latestStateSnapshot.blockHeight -> not flagged, true`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P10
- `untampered dispute over real history -> true, no proof`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P11
- `milestones[0].blockConfirmations[0].signedBlock.encodedBlock = junk AND postedAuditingData true -> false + DisputeInvalidStateProof`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P12, REQ-DISPUTE-PIPE-9-TDWQPV.T1.P38
- `postedAuditingData true + matching auditingData -> the chain accepts the proof, true`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P13
- `auditingData.latestStateSnapshot.timestamp += 1, committed by the dispute (its posted latest snapshot is not the proof's latest state) -> false + DisputeInvalidStateProof, which the chain accepts`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P14
- `dispute.postedAuditingData = false on an unfinalized head -> false + DisputeLastMilestoneNotFinalAndNoAuditingData`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P15
- `auditingData.latestStateSnapshot.snapshotData.totalDeposits.amount += 1, audited by a pending auditor without a final block at the forged head -> false + DisputeInvalidBalanceInvariant`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P16
- `auditingData.inboundMessageBlocks nonempty (real join) -> chain verified, true`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P17
- `dispute.input.lastInboundMessageBlockHeight = an earlier real inbound block below snapshotData.latestInboundMessageBlockHeight -> false + DisputeInboundAnchorBehindLatestState`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P18
- `dispute.input.latestInboundMessageBlockHash = ZeroHash AND lastInboundMessageBlockHeight = 0 -> false + DisputeInboundAnchorBehindLatestState`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P19
- `the same ZeroHash + height 0 pair on the posted-auditing-data path -> false + DisputeInboundAnchorBehindLatestState`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P20
- `dispute.input.latestInboundMessageBlockHash = pre-join head -> joiner still holds milestones[-1].blockConfirmations[0], audits it`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P21
- `settled path, unrecoverable gap -> the audit throws, zero proofs`: none
- `settled path, recoverable gap -> full audit, zero proofs, the run is now held`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P24
- `posted path with an emptied posted run + gap -> the audit throws, zero proofs`: none
- `a genesis proof (block zero alone) -> stored genesis snapshot + forkId == snapshotDataHash, true`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P26
- `one genesis-linked run from block 0 (partial-signature fork) -> true`: none
- `dispute.input.forkId and block zero's fork = random on a genesis proof -> no stored genesis, the audit throws`: none
- `milestones[-1].blockConfirmations[-1] = forged head committing a forged snapshot -> false + DisputeInvalidBlockInStateProofApplyFraudProof`: none
- `onBlockConfirmationStruct false with an empty disputeFraudProofs store -> throw`: none
- `dispute.outputSnapshotDataHash = random -> false + DisputeInvalidOutputState`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P32
- `requireExistingDisputeWindow true with no other reason -> valid without a fraud proof`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P23
- `timeout.participant = 0 AND onChainSlashes = [] AND selfRemoval false -> false + InvalidDisputeReason`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P33
- `successor fork dispute lists the on-chain slash of a participant only the ancestor fork had -> false + InvalidDisputeReason, whatever its other reasons`: REQ-DIS-11-WQK8P2.T1.P4
- `same invalid dispute audited twice -> false both times, disputeFraudProofs stays at 1`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P34
- `dispute.input.timeout.blockHeight += 1 -> false + TimeoutNotLinkedToLatestState`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P44
- `dispute.input.timeout.participant = a peer that is not next to write -> false + TimeoutParticipantNotNext`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P45
- `window creation timestamp > previous block timestamp + timeoutWaitTime -> timeout checks pass, true`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P46
- `a timely timeout -> the window's creation time is read from the chain, not the local diamond, and the timeout checks pass, true`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P132, REQ-MIRROR-6-0WSB4V.T1.P1
- `window creation timestamp < previous block timestamp + timeoutWaitTime -> false + TimeoutTooEarly`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P47
- `the chain holds a counted post of the previous block this node cannot recover -> false + TimeoutTooEarly from the block's signed timestamp`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P133
- `window creation timestamp == previous block timestamp + timeoutWaitTime -> false + TimeoutTooEarly`: none
- `timeout.participantSignatureOnPreviousBlock: 0x / timed-out signer / other signer -> TimeoutTooEarly, none, TimeoutTooEarly`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P49
- `block at timeout.blockHeight signed by every participant -> false + TimeoutThreshold`: none
- `timeout.blockHeight = a block whose calldata is on-chain, isForced true -> false + TimeoutCalldataPosted`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P51
- `timeout.blockHeight = an honest first block whose calldata is on-chain -> false + TimeoutCalldataPosted`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P130
- `timeout.blockHeight = an honest block carrying an inbound top-up whose calldata is on-chain -> false + TimeoutCalldataPosted`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P131
- `timeout that verified no post of the preceding block -> a later post is not counted: a timely posting still refutes the timeout (TimeoutCalldataPosted, disputer slashed)`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P134
- `timeout dispute audited before the window reaches the local chain view -> throw`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P53
- `a replay holds the state mutex with the predecessor state installed while the timeout audit peeks the next writer -> the audit settles under the hold and judges the disputed state, true, no TimeoutParticipantNotNext`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P129, UNIT-TEST-SM-EVM-ADAPTER-5-ZH1AXW.P5
- `fork advances while the audit is parked at getOnChainSlashedParticipants -> false + DisputeNotLatestState`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P54
- `the reduction is final on chain and the successor is not installed yet -> the failure throws; once the successor is installed -> the same failure is ignored, no counter`: REQ-DISPUTE-PIPE-5-RZZB48.T1.P32, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P135
- `the successor is installed and the reduction is not on chain yet -> the failure throws; once the reduction is final on chain -> the same failure is ignored, no counter`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P136
- `a dispute of a fork this node never held -> the failure throws, no counter`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P137
