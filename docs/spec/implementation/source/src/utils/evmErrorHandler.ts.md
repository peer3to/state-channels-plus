# evmErrorHandler.ts

> **Source:** [src/utils/evmErrorHandler.ts](../../../../../../src/utils/evmErrorHandler.ts)

## Requirements

- [`REQ-DISPUTE-PIPE-6-6FZB9M` (Minimal intervention and convergence)](../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-6-6fzb9m)
- [`REQ-MIRROR-4-H9C4YS` (Local-first evaluation, adverse answer confirmed)](../../../../specification/enforcement/local-mirror.md#req-mirror-4-h9c4ys)
- [`REQ-ENFSM-1-DKJCY2` (Injected context, bounded gas)](../../../../specification/enforcement/execution-and-consumer.md#req-enfsm-1-dkjcy2)
- [`REQ-JOINSIG-1-8X1A4V` (Pinned-state authorization)](../../../../specification/peer-communication/join-authorization.md#req-joinsig-1-8x1a4v)

## UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF

Classification

- Setup: Decode each named error; unknown errors; non-revert failures; a mined revert without revert data retried with and without a caller `gasLimit`; a mined transaction re-executed with `reExecuteTransaction` with and without its capped limit, and one whose call still passes
- Oracle: Named handlers fire exactly; unknowns report unhandled; decode robust; a retry with a caller `gasLimit` preflights and resends at that limit, one without preflights unlimited and resends at a fresh estimate; a re-execution returns the call's error (or undefined when it passes) and sends nothing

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
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P13` — RaceConditionDisputeKillPeriodExpired
- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P14` — RaceConditionDisputeAlreadyReduced
- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P15` — RaceConditionReductionExpectationDoesntMatch
- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P17` — RaceConditionDisputeTimeoutCalldataPosted
- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P18` — RaceConditionDisputeTimeoutPreviousBlockProducerPostedCalldataMismatch
- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P19` — RaceConditionDisputeTimeoutNotMinTimestamp
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P20` — RaceConditionDisputeTimeoutWindowCreatedTooEarly
- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P21` — RaceConditionUnexpectedBlockCalldataPosted
- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P22` — RaceConditionGenesisTimestampNotAvailable
- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P23` — RaceConditionOnChainSlashes
- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P24` — ErrorCantParticipateInDispute
- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P25` — ErrorDisputePostedAuditingDataMismatch
- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P26` — ErrorDisputeChallengePeriodExpired
- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P27` — ErrorDisputeCommitmentNotAvailable
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P28` — generated error union includes all reachable ECDSA errors
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P29` — ECDSAInvalidSignatureS decodes with its argument
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P30` — generated artifact inputs include every routed facet
- [ ] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P31` — a local revert as the local signer wraps it is an EVM execution failure
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P32` — an error without the revert marker is not an EVM execution failure
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P34` — a mined best-effort upload refused with no revert data (`0x`) is reasonless and takes the decoded refusal of the failed all-or-nothing estimate (the evidence race), so it is handled as that race
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P35` — a mined best-effort upload whose facet reverted without data, which the proxy reports as `Error("StateChannelManagerProxy - Delegatecall failed")`, is reasonless and takes the estimate refusal the same way
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P36` — the `MulticallLastCallFailed` revert data is read only from the manager's own receipt log with that topic, and a decoded custom error no handler takes is rethrown
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P37` — a reasonless refusal while the all-or-nothing estimate succeeded has no estimate refusal to take and is rethrown as "dispute upload reverted: 0x"
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P38` — `isProvenSubmissionFailure` is true for a submission the chain refuses with a decoded custom error
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P39` — `isProvenSubmissionFailure` is true for a mined submission whose receipt failed, with no decoded reason
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P40` — `isProvenSubmissionFailure` is false for a failure with no receipt and no decoded revert
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P41` — `isProvenSubmissionFailure` is false for a reverted call with no receipt and no revert data
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P42` — a mined revert retried with the caller's `gasLimit` preflights at that limit; a preflight that reverts at that limit sends no second transaction and reports unhandled
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P43` — a mined revert retried with the caller's `gasLimit` whose preflight passes is resent at that `gasLimit`
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P44` — a mined revert retried without a caller `gasLimit` preflights without a limit and is resent at a fresh estimate
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P45` — `reExecuteTransaction` of a mined transaction that failed with no revert data, without a limit, returns the call's error that decodes as the chain's custom error
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P46` — `reExecuteTransaction` with the capped limit the transaction was sent with runs out of gas at that limit: no reason decodes
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P47` — `reExecuteTransaction` of a transaction whose call still passes returns undefined and sends nothing (the sender's nonce stays)

## UNIT-TEST-EVM-ERROR-HANDLER-2-9FDW1W

Invalid state transition rule

- Setup: Run a Math machine on a real `ContractExecutor` (inline, or SDK-owned with a corrupted request) and classify the error of a reverting, an under-funded, an input-exhausted and an executor-failed transition
- Oracle: Exactly the in-EVM revert is invalid; the refusal, the frame out-of-gas and the executor failure are not

- [x] `UNIT-TEST-EVM-ERROR-HANDLER-2-9FDW1W.P1` — a transition that reverts inside the local EVM is an invalid state transition
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-2-9FDW1W.P2` — the machine's refusal to run under-funded (`ErrorInsufficientGasForStateTransition`) is not an invalid state transition
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-2-9FDW1W.P3` — an out-of-gas of the call's own frame (input copy before the stipend check) is not an invalid state transition
- [x] `UNIT-TEST-EVM-ERROR-HANDLER-2-9FDW1W.P4` — a failed executor connection (no revert marker) is not an invalid state transition
