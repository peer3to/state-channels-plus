# evmErrorHandler.ts

> **Source:** [src/utils/evmErrorHandler.ts](../../../../../../src/utils/evmErrorHandler.ts)

## Requirements

- [`REQ-LC-23-SBA62Q` (What the chain access answers from proven state and what goes to the endpoint…)](../../../../specification/runtime/light-client.md#req-lc-23-sba62q)
- [`REQ-DISPUTE-PIPE-6-6FZB9M` (Minimal intervention and convergence)](../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-6-6fzb9m)
- [`REQ-MIRROR-4-YFM94G` (Local evaluation is funded and fails loudly)](../../../../specification/enforcement/local-mirror.md#req-mirror-4-yfm94g)
- [`REQ-ENFSM-1-DKJCY2` (Injected context, bounded gas)](../../../../specification/enforcement/execution-and-consumer.md#req-enfsm-1-dkjcy2)
- [`REQ-JOINSIG-1-D5P6WP` (Pinned-state authorization)](../../../../specification/peer-communication/join-authorization.md#req-joinsig-1-d5p6wp)
- [`REQ-CHAINOBS-8-RD871G` (Exhausted chain read is fatal)](../../../../specification/runtime/chain-observation.md#req-chainobs-8-rd871g)
- [`REQ-DISPUTE-PIPE-4-3YVDSA` (Atomic recovery)](../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-4-3yvdsa)

## UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF

Classification

- Setup: Decode each named error; unknown errors; non-revert failures; a mined revert without revert data retried with and without a caller `gasLimit`
- Oracle: Named handlers fire exactly; unknowns report unhandled; decode robust; an unanswered request is thrown and not handled; a retry with a caller `gasLimit` preflights and resends at that limit, one without preflights unlimited and resends at a fresh estimate; a resend the node refuses at submission goes to the caller's `onRefusedSubmission` and counts as handled

- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P1` — RaceConditionChannelAlreadyOpen
- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P2` — unknown error
- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P3` — malformed revert data
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P4` — RaceConditionBlockCalldataTimestampTooLate
- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P5` — RaceConditionSnapshotForkMismatch
- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P6` — RaceConditionBlockHeightTooOld
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P7` — RaceConditionJoinChannelExpired
- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P8` — RaceConditionJoinChannelSnapshotMismatch
- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P9` — RaceConditionPendingInboundNotConsumed
- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P10` — RaceConditionJoinChannelForkDisputed
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P11` — RaceConditionDisputeEvidencePeriodExpired
- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P12` — RaceConditionDisputeKillPeriodNotExpired
- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P14` — RaceConditionDisputeAlreadyReduced
- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P15` — RaceConditionReductionExpectationDoesntMatch
- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P17` — RaceConditionDisputeTimeoutCalldataPosted
- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P18` — RaceConditionDisputeTimeoutPreviousBlockProducerPostedCalldataMismatch
- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P19` — RaceConditionDisputeTimeoutNotMinTimestamp
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P20` — RaceConditionDisputeTimeoutWindowCreatedTooEarly
- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P22` — RaceConditionGenesisTimestampNotAvailable
- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P23` — RaceConditionOnChainSlashes
- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P24` — ErrorCantParticipateInDispute
- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P25` — ErrorDisputePostedAuditingDataMismatch
- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P26` — ErrorDisputeChallengePeriodExpired
- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P27` — ErrorDisputeCommitmentNotAvailable
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P28` — generated error union includes all reachable ECDSA errors
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P29` — ECDSAInvalidSignatureS decodes with its argument
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P30` — generated artifact inputs include every routed facet
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P38` — `isProvenSubmissionFailure` is true for a submission the chain refuses with a decoded custom error
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P39` — `isProvenSubmissionFailure` is true for a mined submission whose receipt failed, with no decoded reason
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P40` — `isProvenSubmissionFailure` is false for a failure with no receipt and no decoded revert
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P41` — `isProvenSubmissionFailure` is false for a reverted call with no receipt and no revert data
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P42` — a mined revert retried with the caller's `gasLimit` preflights at that limit; a preflight that reverts at that limit sends no second transaction and reports unhandled
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P43` — a mined revert retried with the caller's `gasLimit` whose preflight passes is resent at that `gasLimit`
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P44` — a mined revert retried without a caller `gasLimit` preflights without a limit and is resent at a fresh estimate
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P46` — `replayMinedCall` runs the call again at the latest block, not at the block that mined it
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P47` — `ErrorDisputeExecutionOutOfGas`, which only the local dispute executor raises, decodes with its gas limit and gas used
- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P48` — a retried transaction that mines returns its receipt
- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P49` — an error without a code, which is a request no node answered, is thrown again with no replay and no resend
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P50` — a resend the node refuses at submission is handed to the caller's `onRefusedSubmission` and reported handled, with no second replay

## UNIT-TEST-EVM-ERROR-HANDLER-2-9FDW1W

Invalid state transition rule

- Setup: Run a Math machine on a real `ContractExecutor` (inline, or SDK-owned with a corrupted request) and classify the error of a reverting, an under-funded, an input-exhausted and an executor-failed transition
- Oracle: Exactly the in-EVM revert is invalid; the refusal, the frame out-of-gas and the executor failure are not

- [x] `UNIT-TEST-EVM-ERROR-HANDLER-2-9FDW1W.P1` — a transition that reverts inside the local EVM is an invalid state transition
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-2-9FDW1W.P2` — the machine's refusal to run under-funded (`ErrorInsufficientGasForStateTransition`) is not an invalid state transition
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-2-9FDW1W.P3` — an out-of-gas of the call's own frame (input copy before the stipend check) is not an invalid state transition
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-2-9FDW1W.P4` — a failed executor connection (no revert marker) is not an invalid state transition
