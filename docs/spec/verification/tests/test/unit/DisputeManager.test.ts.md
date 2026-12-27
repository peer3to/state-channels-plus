# DisputeManager.test.ts

Test file: [test/unit/DisputeManager.test.ts](../../../../../../test/unit/DisputeManager.test.ts)
Exercises: [DisputeManager.ts](../../../../implementation/source/src/disputeManager/DisputeManager.ts.md), [DisputeBundleSender.ts](../../../../implementation/source/src/disputeManager/DisputeBundleSender.ts.md), [DisputeBuilder.ts](../../../../implementation/source/src/disputeManager/DisputeBuilder.ts.md), [ADiamondStateMachine.ts](../../../../implementation/source/src/ADiamondStateMachine.ts.md), [evmErrorHandler.ts](../../../../implementation/source/src/utils/evmErrorHandler.ts.md)

## Overview

The suite drives `DisputeManager`, `DisputeBuilder` and `DisputeBundleSender` on live in-process channels through `execOnHost`. Upload cases record the sent calls with `recordDisputeSubmissions` and inject failures as real custom-error revert data, so the SDK's own decoder decides each outcome. Other cases forward a held upload to the chain, so the chain itself refuses it.

Admission cases check that a dispute waits for authoring, block commit and counter-signing already admitted, and that these stay closed until a refusal reopens them. Construction cases check the fields of the built dispute against the stored state: the maintained proof, which confirmation signatures it keeps, the timeout, the applied fraud proofs with their slashes, and the inbound and outbound runs. The chain's proof check accepts the constructed disputes.

Submission cases check the sent method, the independent calls of a bundle (`applyFraudProofs` before the upload), the size and milestone limits checked before upload, and each named refusal. A race that a later view can answer is rebuilt from current storage and sent again. A refusal that contradicts the dispute's own input, a repeated call and an unrecognized failure are fatal, and the proof then stays frozen.

Kill cases check a proof that is no longer stored, a cleared window, an expired kill period, a kill that lands after the period, an already killed dispute, two concurrent kills and the fresh audit after a refused kill.

The gas-limit cases (staging in `test/fixtures/ReplayGasLimitStaging.ts`) send real fraud-proof transactions. A stub scales the chain's `estimateGas` answer or fails a `getStateTransitionReplayGas` read. The oracles are the recorded estimate, the exact `gasLimit` of the send, the replay-requirement reads, the mined receipts and the slashes. A send that replays a transition gets its estimate plus the replay requirement, bounded by the block gas limit and `MAX_TRANSACTION_GAS`. A send that replays none gets its estimate plus the signer's headroom and reads no requirement. A failed requirement or latest-block read is fatal and sends nothing.

## Tests

- `dispute admission refuses a changed fork before construction`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P27
- `inline background fraud dispute reports an unexpected recovery error to top-level handling`: REQ-DISPUTE-PIPE-9-TDWQPV.T1.P40, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P24
- `worker background fraud dispute reports an unexpected recovery error to top-level handling`: REQ-DISPUTE-PIPE-9-TDWQPV.T1.P41, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P25
- `a live fork change during a refused upload prevents obsolete recovery and re-entry`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P23, REQ-DISPUTE-PIPE-9-TDWQPV.T1.P33
- `a refused contribution does not turn an already removed on-chain slash into a reason`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P22, REQ-DISPUTE-PIPE-9-TDWQPV.T1.P32
- `an existing-window refusal with no new slashes stops after one attempt`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P16, REQ-DISPUTE-PIPE-9-TDWQPV.T1.P26
- `repeated existing-window refusals with unchanged slashes do not spin`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P17, REQ-DISPUTE-PIPE-9-TDWQPV.T1.P27
- `concurrent existing-window refusals release the dispute mutex before recovery`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P18, REQ-DISPUTE-PIPE-9-TDWQPV.T1.P28
- `a failed authoritative slash read remains visible after marker rollback`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P19, REQ-DISPUTE-PIPE-9-TDWQPV.T1.P29
- `an unrelated upload error does not enter slash recovery`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P20, REQ-DISPUTE-PIPE-9-TDWQPV.T1.P30
- `authoring already admitted finishes before a dispute task captures its state`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P11, REQ-DISPUTE-PIPE-8-BVR8XV.T1.P5
- `a block admitted to commit finishes before a dispute task captures its state`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P12, REQ-DISPUTE-PIPE-8-BVR8XV.T1.P6
- `a counter-signature already requested finishes before a dispute task captures its state`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P13, REQ-DISPUTE-PIPE-8-BVR8XV.T1.P7
- `a refused dispute reopens own-turn authoring before a retry`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P14, REQ-DISPUTE-PIPE-8-BVR8XV.T1.P8
- `a refused dispute reopens counter-signing before a retry`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P15, REQ-DISPUTE-PIPE-8-BVR8XV.T1.P9
- `a non-timeout dispute refused as a predecessor mismatch contradicts our input → fatal: one upload, no rebuilt dispute, no mismatch recheck, and the proof stays frozen`: REQ-DISPUTE-PIPE-10-BT8YAR.T1.P17, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P45
- `our own dispute whose state proof has a milestone above the chain's block bound → fatal before upload: nothing is uploaded`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P78
- `our own encoded dispute is one word above the size cap → fatal before upload: nothing is uploaded`: REQ-DIS-17-YXP422.T1.P6, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P79
- `our own encoded dispute is exactly at the size cap → it is uploaded and lands`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P80
- `successor fork: the ancestor fork's slash, also one a kill lands first, is not listed`: REQ-DIS-11-WQK8P2.T1.P3
- `successor fork while the chain anchor is still on the parent fork (no successor snapshot posted) → the dispute built on the successor is accepted by an honest auditor, and the chain accepts its proof`: UNIT-TEST-DISPUTE-MANAGER-5-M4E8PZ.P18
- `healthy fork → well-formed dispute, the chain accepts its proof`: none
- `no block produced yet → the dispute's proof is block zero alone and pins the genesis snapshot`: UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P2, UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P4
- `a fork reduced past a lagging inbound store head → the auditing data still matches what an auditor recomputes`: UNIT-TEST-DISPUTE-MANAGER-5-M4E8PZ.P19
- `a peer behind the head → constructDispute builds a complete dispute over what it has`: none
- `constructDispute reads its maintained proof once and the chain accepts the dispute`: UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P27
- `an unfinalized tail above the final point, both other participants authoring its blocks → the dispute proof's last milestone carries no confirmation signature (every required signer authors a block of the run), while the stored blocks keep theirs; the chain walks the proof and accepts its latest state`: UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P28
- `an unfinalized one-block tail above the final point → the final block's confirmation by the tail block's author is dropped (its author signature counts) and the other participant's is kept; the tail block carries none, the stored blocks keep theirs; the chain walks the proof and accepts its latest state`: REQ-SP-12-ZS12X3.T1.P7, UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P29
- `no final point above the genesis, an unfinalized tail → the dispute proof's single run carries no confirmation signature while the stored tail blocks keep theirs; the chain walks the proof and accepts its latest state`: UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P30
- `a dispute over an unfinalized tail whose blocks both other participants author uploads with its trimmed proof → committed on chain with no confirmation signature on any run block (the run's authors are every required signer)`: none
- `latest block final → the dispute's last milestone is that block with its required signatures alone; sent without calldata and committed on chain`: UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P31
- `a participant has a stored fraud proof → constructDispute bundles it + marks them slashed`: none
- `stored forged-inbound proof whose inbound block is the snapshot's inbound head → constructDispute leaves it out, author not marked slashed`: UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P17
- `stored forged-inbound proof above the snapshot's inbound head → constructDispute bundles it, author marked slashed`: UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P18
- `stale forged-inbound proof stored before a valid proof against the same author → constructDispute applies the valid one`: UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P19
- `stored forged-inbound proof citing a genuine inbound block still held above the head → constructDispute leaves it out`: UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P20
- `latest block final by everyone → postedAuditingData false`: UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P9
- `unfinalized inbound join at the head → postedAuditingData true (calldata needed)`: UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P6
- `a fresh timeout planted for the next writer → carried into dispute.input.timeout`: UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P7
- `a stored timeout at a height a later accepted block passed → the next dispute carries no timeout, drops it, and no auditor kills it`: REQ-DISPUTE-PIPE-13-R2QJZN.T2.P1
- `a stored timeout above the proof's next height → not attached and kept stored`: REQ-DISPUTE-PIPE-13-R2QJZN.T2.P2
- `stored WrongGenesis proof while the chain holds the fork past genesis → constructDispute leaves it out and drops it, author not marked slashed`: UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P21
- `stored WrongGenesis proof while the chain still holds the genesis → constructDispute bundles it, author marked slashed`: UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P22
- `stored WrongGenesis proof whose block one its named author did not sign → the chain's simulation slashes the sender, not the address the proof names: constructDispute leaves it out and drops it, and nobody is slashed on chain`: UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P29
- `WrongGenesis proof stored, then the chain passes genesis before dispute() → the proof is left out, the dispute has no reason and is not sent, nobody slashed`: UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P23
- `own fully-synced fork proof → one milestoneSnapshot per proof milestone`: none
- `the chain anchor holds the fork's first outbound block and a later exit sits above it → the outbound run is only the block above the anchor, the chain accepts the dispute`: UNIT-TEST-DISPUTE-MANAGER-5-M4E8PZ.P8
- `recoverable gap → complete, and the hash still agrees with the disputer's`: none
- `unrecoverable gap → the auditing-data build throws`: none
- `own head above an unrecoverable mid-gap → our dispute fails fatally with the missing inbound run, not a storage throw`: REQ-MSGSTORE-1-6ME9D7.T2.P4
- `own head above a recoverable mid-gap → the self-removal dispute names that head, recovers the missing block and lands on chain`: REQ-MSGSTORE-1-6ME9D7.T2.P6
- `the genesis proof (block zero alone) → latest state snapshot is the genesis`: none
- `no fraud proof, settled fork → uploadDispute alone`: UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T.P2, UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T.P5, UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P3
- `no fraud proof, unfinalized fork → uploadDisputeWithCalldata alone`: UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T.P3
- `a fraud proof, settled fork → independent calls applyFraudProofs + uploadDispute`: UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T.P1
- `a fraud proof, unfinalized fork → independent calls applyFraudProofs + uploadDisputeWithCalldata`: UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T.P22
- `an upload the node refuses at submission, the disputer unable to pay its fee, is logged and not fatal and is disputed again on the next block; once the disputer can pay, its dispute is committed`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P83
- `a lone upload mined without revert data whose resend the node refuses at submission, the disputer unable to pay its fee, is logged and not fatal: the marker rolls back and the fork is disputed again on the next block; once the disputer can pay, its dispute is committed`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P84, UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P50
- `a second dispute of the fork while the resend of its upload refused at submission waits joins that resend and sends nothing of its own; once the disputer can pay, the one resend commits the dispute for both: no repeated-call fatal`: REQ-DISPUTE-PIPE-4-3YVDSA.T1.P26, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P85
- `a kill-and-dispute bundle the node refuses at submission, the auditor unable to pay its fee, is logged and not fatal and sent again on the next block, the kill still with the upload; once the auditor can pay, the spammer is slashed and the auditor's dispute is committed`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P86
- `ErrorCantParticipateInDispute while the chain still lists this participant → its dispute is required and refused: fatal, one upload`: REQ-DISPUTE-PIPE-17-F8JXF8.T1.P12, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P4
- `a view behind the chain's anchor (a leaver whose latest block the remaining participants' exit snapshot passed) → dispute() resolves with no upload and the fork stays undisputed`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P55
- `an inbound block landing after construction refuses the upload → the retry loads the inbound run and lands at the chain's head`: REQ-DIS-2-PKVZ7E.T2.P1, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P34
- `an inbound block landing after construction refuses the upload and the run cannot be loaded → the dispute fails fatally, its landed fraud proof stays`: REQ-DIS-2-PKVZ7E.T2.P2, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P35
- `a retry refused again at the same chain inbound head → fatal, no third upload`: REQ-DIS-2-PKVZ7E.T2.P3, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P36
- `an inbound refusal naming the dispute's own anchor as the chain head → fatal, no retry`: REQ-DIS-2-PKVZ7E.T2.P4, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P37
- `an inbound refusal of a kill-carrying dispute → the kill of the refused bundle lands, and the retry uploads our dispute alone and lands`: REQ-DIS-2-PKVZ7E.T2.P5, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P38
- `RaceConditionDisputeTimeoutWindowCreatedTooEarly → the refused timeout is dropped with no recheck; with no other reason nothing more is sent and the marker is reset`: REQ-DISPUTE-PIPE-10-BT8YAR.T1.P7, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P5
- `the chain passes genesis while a WrongGenesis proof and the dispute that lists its slash are in flight → the chain refuses the proof (RaceConditionBlockHeightTooOld) and the upload (RaceConditionOnChainSlashes); one rebuilt dispute without the proof is sent and lands`: REQ-DISPUTE-PIPE-17-F8JXF8.T1.P4, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P56
- `RaceConditionDisputeTimeoutCalldataPosted → the refused timeout is dropped and the posted block the freeze held queued is stored, with no recheck`: REQ-DISPUTE-PIPE-11-HRGJ43.T1.P1, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P31
- `the writer posts while the plain timeout upload is in flight and a JOIN is pending → the chain refuses the timeout, and the retry lands at once for the JOIN, without a timeout and without the posted block`: REQ-DISPUTE-PIPE-11-HRGJ43.T1.P6, REQ-BLOCK-PIPE-15-KAKJ4K.T1.P8
- `an upload the evidence period closed on while a posted block lands → the attempt ends quietly and the posted block the freeze held queued is stored`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P81
- `RaceConditionDisputeTimeoutNotMinTimestamp while a posted block lands → the refusal re-arms the check and the posted block the freeze held queued is stored`: REQ-DISPUTE-PIPE-11-HRGJ43.T1.P4, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P33
- `RaceConditionDisputeTimeoutCalldataPosted, then an authentic block failing its state transition → the fraud-proof dispute carries no timeout`: REQ-DISPUTE-PIPE-11-HRGJ43.T1.P2, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P32
- `RaceConditionDisputeEvidencePeriodExpired at send → resolves as a no-op after one upload and the marker rolls back`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P46
- `RaceConditionDisputeEvidencePeriodExpired at wait → resolves as a no-op after one upload and the marker rolls back`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P47
- `after a late revert on the wait, a retry submits replacement evidence, and the fork is closed to our signing while it holds`: REQ-DISPUTE-PIPE-8-BVR8XV.T1.P3, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P2, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P7
- `dispute start closes the fork: our turn produces no block`: REQ-DISPUTE-PIPE-8-BVR8XV.T1.P1, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P8
- `dispute start closes the fork: a delivered block gets no signature of ours`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P9, UNIT-TEST-BLOCK-COMMIT-SERVICE-1-V6TP9S.P2
- `an unrecognized send failure → dispute() rejects with it as fatal, the proof stays frozen`: REQ-DISPUTE-PIPE-5-RZZB48.T4.P7, UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P10
- `an unrecognized wait() failure → dispute() rejects with it as fatal, the proof stays frozen`: REQ-DISPUTE-PIPE-5-RZZB48.T4.P8, UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P11
- `already-disputed fork → dispute() short-circuits before constructDispute`: none
- `two concurrent dispute() calls → the mutex serializes them, only the first uploads`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P1, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P3
- `a lone kill the node refuses at submission, the killer unable to pay its fee, is logged and not fatal and sent again on the next block; once the killer can pay, it lands within a kill period no longer than chainFallbackTime, as by default, and slashes the spammer`: UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P27
- `a kill the node refuses at submission until its kill period ends before its next block logs an error once, sends nothing then and is not sent again: dispute() resolves, no host error, and the spammer stays unslashed`: UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P28
- `a resend of a refused kill read while its kill period is still open but ends before the next block sends nothing: the period's end is logged as an error, no kill reaches the chain and nothing is fatal`: UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P29
- `a resend of a refused kill in its kill period's last block after another member's kill is on chain sends nothing and logs no error: nothing of it is outstanding is logged at info, no kill reaches the chain and nothing is fatal`: UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P32
- `a resend of a refused kill read after its kill period ended, another member's kill on chain, sends nothing and logs no error: nothing of it is outstanding is logged at info, no kill reaches the chain and nothing is fatal`: REQ-DISPUTE-PIPE-17-F8JXF8.T1.P22, UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P33
- `a lone kill mined without revert data whose resend the node refuses at submission, the killer unable to pay its fee, is logged and not fatal and sent again on the next block; once the killer can pay, it lands and slashes the spammer`: UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P30, REQ-DISPUTE-PIPE-4-3YVDSA.T1.P22
- `a kill whose counter is no longer stored → nothing is submitted and dispute() resolves`: UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P2
- `a reduced fork's stored dispute fraud proofs outlive its cleanup → no kill goes out once a later same-fork snapshot cleared its window`: UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P3
- `expired kill period → no dispute fraud proof is sent, not alone and not with an upload: nobody is slashed and the dispute stays, not killed`: UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P5
- `a kill sent inside the kill period that lands after it → the chain ignores it: no kill, no slash, one send, and dispute() resolves`: REQ-DISPUTE-PIPE-5-RZZB48.T4.P6, UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P9
- `the dispute is killed and its slash is on chain, the window is open → nothing is sent`: UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P24
- `the dispute is killed, the window is open and the proof names a slash the chain misses → the proof goes alone once`: UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P25
- `RaceConditionOnChainSlashes on a lone kill → the killed dispute is audited again; the fresh audit finds the same kill, which the chain refused, so it is fatal before a second send`: REQ-DISPUTE-PIPE-17-F8JXF8.T1.P6, UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P6
- `RaceConditionBlockHeightTooOld on a lone kill → the killed dispute is audited again; the fresh audit finds the same kill, which the chain refused, so it is fatal before a second send`: UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P14
- `RaceConditionGenesisTimestampNotAvailable on a lone kill → its WrongGenesis proof is dropped: no second audit, no retry, dispute() resolves`: UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P7
- `an unrecognized apply failure at send → dispute() rejects with it as fatal, nothing retried`: REQ-DISPUTE-PIPE-5-RZZB48.T4.P9, UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P12
- `an unrecognized apply failure at wait → dispute() rejects with it as fatal, nothing retried`: REQ-DISPUTE-PIPE-5-RZZB48.T4.P10, REQ-DISPUTE-PIPE-17-F8JXF8.T1.P13, UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P13
- `live kill window → the stored proof is submitted and its transaction awaited`: UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P1
- `a participant observing the kill's slash → its slash handler asks the chain whether the fork is disputed, not its local diamond`: UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P32, REQ-MIRROR-6-0WSB4V.T1.P21
- `two lone kills inside one live kill window → one slash, the loser lands as a no-op`: UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P26
- `a dispute sends its bundle at its estimate plus the replay requirement`: UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P14
- `a dispute whose estimate plus the replay requirement exceeds MAX_TRANSACTION_GAS sends its bundle at MAX_TRANSACTION_GAS`: UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P26
- `a dispute whose estimate plus the replay requirement exceeds the block gas limit sends its bundle at the block gas limit`: UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P27
- `a kill whose estimate covers only part of the work still lands at its estimate plus the replay requirement`: UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P15
- `a kill whose proof replays no transition is sent at its estimate plus the signer's headroom, without the replay requirement, and lands`: UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P20
- `a dispute that kills a dispute whose proof replays no transition sends its bundle at its estimate plus the signer's headroom, without the replay requirement, and the kill lands`: UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P23
- `a kill whose proof replays no transition lands while the replay requirement read would fail, without reading it`: UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P32
- `a dispute whose only fraud proof replays no transition sends its bundle at its estimate plus the signer's headroom, without reading the replay requirement`: UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P33
- `a dispute that kills a dispute whose proof replays no transition and bundles a replaying fraud proof sends its bundle at its estimate plus the replay requirement`: UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P34
- `a kill whose estimate plus the replay requirement exceeds the block gas limit is sent at the block gas limit`: UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P18
- `a kill whose estimate plus the replay requirement exceeds MAX_TRANSACTION_GAS is sent at MAX_TRANSACTION_GAS and lands`: UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P21, REQ-ENFSM-1-DKJCY2.T1.P25
- `a kill capped below what its replay needs is mined and reverts, is not resent, and leaves the timeout dispute committed`: UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P28, REQ-ENFSM-1-DKJCY2.T1.P26, UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P42
- `a capped kill whose preflight at its limit passes is resent at the replay gas, and both sends revert`: UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P30, UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P43
- `a kill whose proof replays no transition and runs out of its headroom is resent at a fresh estimate and lands`: UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P31, UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P44
- `a dispute whose kill-and-dispute bundle is capped below what its replay needs is mined and reverts as a whole without a resend: fatal, no kill sent alone`: UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P29
- `a kill whose latest-block read fails is fatal: nothing is sent and the disputer stays unslashed`: UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P19
- `a kill that refutes a timeout with posted calldata replays the block and lands at its estimate plus the replay requirement`: UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P17
- `a dispute that kills a timeout dispute by refuting it with posted calldata sends its bundle at its estimate plus the replay requirement, and the kill lands`: UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P24
- `a kill whose state proof holds a block with an invalid transition replays it and lands at its estimate plus the replay requirement`: UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P25
- `a poker-sized transition budget's timeout refutation kill lands within MAX_TRANSACTION_GAS at its estimate plus the replay requirement`: UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P22
- `the dispute and kill sends share one replay requirement read`: UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P10
- `a failed replay requirement read is fatal for the dispute: nothing is sent and it is not read again`: UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P12
- `a failed replay requirement read is fatal for the kill: nothing is sent, it is not read again and the disputer stays unslashed`: UNIT-TEST-DISPUTE-MANAGER-6-YRBGQ9.P13
- `fraud proof stored while constructDispute is held at getStateProof → lands in fraudProofsToApply and onChainSlashes`: UNIT-TEST-DISPUTE-MANAGER-2-FB6G5R.P1, UNIT-TEST-DISPUTE-BUILDER-1-HZMQMN.P8
