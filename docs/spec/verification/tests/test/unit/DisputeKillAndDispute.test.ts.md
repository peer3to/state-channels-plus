# DisputeKillAndDispute.test.ts

Test file: [test/unit/DisputeKillAndDispute.test.ts](../../../../../../test/unit/DisputeKillAndDispute.test.ts)

## Overview

Exercises audit handling of an invalid first dispute and an invalid dispute after the auditor has committed. Checks replacement construction, evidence publication and kill-only handling. A slow auditor, parked in its own construction while another auditor's kill and replacement land and the evidence period closes, then sends its kill and dispute in one best-effort multicall; the test reads the recorded multicall (method, kill first, the upload refusal decoded from the mined receipt), the absence of a lone kill, the window commitments, its marker and its contract-event block states. A second slow auditor, parked the same way while a kill lands alone and another auditor's replacement closes the window after the evidence end, queues a replacement from its kill handler; the test counts the constructions its `dispute()` started, reads both recorded uploads and their refusals, its marker and its contract-event block states.

Three more slow-auditor cases (staging in `test/fixtures/DisputeAuditStaging.ts`) end in the same lost-race
no-op, checked by one shared assertion: the multicall landed with its kill first, the dispute did not land,
the marker rolled back, no kill was sent alone and the event pipeline has no failed block and is not
disposed. In the first a stub answers the best-effort estimate with the least gas at which the multicall
succeeds, which the kill (replaying nothing) declares with the signer's headroom; the recorded estimates show the all-or-nothing estimate refused with
`RaceConditionDisputeEvidencePeriodExpired` and the best-effort estimate accepted, and the mined refusal
still names that race. In the second the upload is refused with no revert data (`0x`); in the third its
facet reverts without data, which the proxy reports as `Error("StateChannelManagerProxy - Delegatecall failed")`.
Two refusal cases send the kill-and-dispute directly: an upload refused with `ErrorDisputerNotMsgSender`
makes `dispute()` reject with that error, and an empty refusal while the all-or-nothing estimate
succeeded makes it reject with "dispute upload reverted: 0x". In both the kill landed once in the
recorded multicall, nothing was applied alone, the marker is false and the window holds only the other
replacement.

A stub refuses the kill so the kill-and-dispute multicall reverts as a whole; the test reads the
recorded multicall (reverted, not waited), the lone upload sent after it (landed), its window
commitment, one initiation event, another peer's committed copy, and the kill applied alone. A
second stub makes the auditor read its stored kill proof undecodable, so the chain refuses the kill
alone and in the multicall's estimate; the test reads the lone upload (landed), its window
commitment, no kill applied, the spammer not slashed, and the kill's refusal as one failed
contract-event block and the first detached error.

Further resend cases combine the recorder's failure spec (its first submission refused at the send
or in the mined receipt, with a named custom error) with a stub that fails the auditor's lone-kill
estimates (`failKillEstimates`: a named refusal or a transport failure, counted). They read the
recorded multicall and uploads, the window commitment, the number of lone-kill estimates, the
initiation count across a resend of a sent multicall, the kills applied alone, the spammer's slash,
and the first detached error: the retried upload lands before the kill's refusal surfaces; a check
alone answered moot, or with a transport failure, resends and sends the kill alone after; a kill
the chain takes alone leaves the refusal as the upload's, read by its decoded custom error; a kill
period that ended fails the dispute without a check or a resend (one estimate: the lone kill
after). The recorder's custom errors are the CALL_EXCEPTION errors ethers builds, so their message
does not name the error. One split case also refuses the first lone upload: the retried upload
lands, then the lone kill's failure surfaces. Two split cases also store an invalid-transition fraud proof
against peer 3 on the auditor and set its limit one byte below that proof's multicall with the
upload, after checking the kill alone fits: the kill, the proof and the upload land alone in three
transactions, ordered by the block of the kill log, the proof's slash log and the upload's commit
log, and the upload lists the proof's slash; when the lone kill and the lone proof both fail to
send, the upload lands without the slash and the kill's failure is the first detached error.

## Tests

- `U127: the initial dispute names a state below the peer's view -> the first audit finds more evidence and the peer's own dispute lands at once`: REQ-DISPUTE-PIPE-6-6FZB9M.T3.P1, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P41, UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P25
- `U128: the initial dispute already represents the peer's state; a later lower-state dispute is still audited, and the peer submits nothing`: REQ-DISPUTE-PIPE-6-6FZB9M.T3.P2, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P42
- `U129: the initial dispute is invalid -> the auditor's kill and its own dispute go in one multicall, kill first; the dispute lists none of the kill's slashes, needs the open window, and lands`: REQ-DISPUTE-PIPE-6-6FZB9M.T3.P3, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P43, REQ-FP-7-4DD0D7.T11.P15
- `an auditor audits an invalid dispute -> the state proof it built during the audit serves the kill and dispute: one build, and the multicall lands`: UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P22
- `the state proof built during the audit fails -> the kill and dispute builds its own: two builds, and the multicall lands`: UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P23
- `a peer that already disputed audits an invalid dispute -> no state proof is built, and its kill goes out alone and lands`: UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P24
- `U129: the replacement lists none of the kill's slashes -> held before the multicall, an auditor already finds it valid; the multicall lands the kill first and the replacement stays valid`: REQ-DISPUTE-PIPE-6-6FZB9M.T3.P4, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P44
- `a slow auditor's kill and dispute land after another auditor's kill and replacement closed the evidence period → the multicall lands its kill, its refused upload is a no-op, no kill is sent alone, and its event pipeline stays alive`: REQ-DISPUTE-PIPE-6-6FZB9M.T1.P12, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P48
- `a slow auditor's kill and dispute land after the evidence period closed, and a searching estimator answers the least gas at which the best-effort multicall succeeds, sent with the signer's headroom → the upload still reaches its evidence check and names the lost evidence race: a no-op, the kill landed in the multicall, no kill is sent alone, and the event pipeline stays alive`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P50
- `a slow auditor's kill and dispute land after the evidence period closed and the upload's refusal carries no revert data → the all-or-nothing estimate's refusal classifies it as the lost evidence race: a no-op, the kill landed in the multicall, no kill is sent alone, and the event pipeline stays alive`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P51, UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P34
- `a slow auditor's kill and dispute land after the evidence period closed and the upload's facet reverts without data, which the proxy reports as its "Delegatecall failed" Error(string) → the all-or-nothing estimate's refusal classifies it as the lost evidence race: a no-op, the kill landed in the multicall, no kill is sent alone, and the event pipeline stays alive`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P52, UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P35
- `the upload of a mined kill-and-dispute multicall is refused with a custom error no dispute handler takes (ErrorDisputerNotMsgSender) → the kill landed once in the multicall, the marker rolled back, dispute() rejects with the refusal, and no kill is sent alone`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P53, UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P36
- `the upload of a mined kill-and-dispute multicall is refused without revert data while its all-or-nothing estimate succeeded → nothing classifies the refusal: the kill landed once in the multicall, the marker rolled back, dispute() rejects, and no kill is sent alone`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P54, UNIT-TEST-EVM-ERROR-HANDLER-1-DP1MJF.P37
- `a kill lands while a slow auditor's kill and dispute is in flight → the replacement it queues is built and its lone upload, refused because the evidence period closed, is a no-op`: REQ-DISPUTE-PIPE-6-6FZB9M.T1.P13, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P49
- `CN-5: the kill and the auditor's own dispute do not fit one transaction -> the kill goes alone first, then the dispute alone; it lists no slash, needs the open window, and lands`: REQ-FP-7-4DD0D7.T11.P25
- `CN-5: the kill and the auditor's own dispute do not fit one transaction, and the lone kill's send fails -> its own dispute is still uploaded and lands without a slash; the spammer stays unslashed and the kill's failure surfaces after the upload`: REQ-FP-7-4DD0D7.T11.P26
- `CN-5: the kill and the auditor's own dispute do not fit one transaction, and its fraud proof does not fit with its upload either -> three transactions: the kill alone, then the fraud proof alone, then the upload alone, which lists the proof's slash and lands`: REQ-FP-7-4DD0D7.T11.P41, UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T.P19
- `CN-5: the kill, the auditor's fraud proof and its upload each go alone, and both the lone kill and the lone fraud proof fail -> its own dispute is still uploaded without the proof's slash and lands, and the kill's failure, not the fraud proof's, surfaces after the upload`: REQ-FP-7-4DD0D7.T11.P42, UNIT-TEST-DISPUTE-MANAGER-3-0KFW5T.P20
- `CN-5: the kill and the auditor's own dispute do not fit one transaction, the lone kill's send fails, and the upload is refused as a fraud proof the chain no longer judges -> its own dispute is retried and lands, and the kill's failure surfaces after it`: REQ-DISPUTE-PIPE-6-6FZB9M.T3.P13, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P65
- `the kill in the auditor's kill-and-dispute multicall reverts and with it the whole multicall -> its own dispute is sent again alone and lands, then the kill goes alone and lands`: REQ-DISPUTE-PIPE-6-6FZB9M.T3.P5, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P57
- `the chain refuses the kill in the auditor's kill-and-dispute for a reason that is not moot, alone too, and with it the whole multicall -> its own dispute is sent again alone and lands, the kill is not sent again, and its refusal surfaces after the upload`: REQ-DISPUTE-PIPE-6-6FZB9M.T3.P6, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P58
- `the kill's refusal alone is not moot and our resent upload is refused as a fraud proof the chain no longer judges -> our own dispute is retried and lands first, and the kill's refusal surfaces after it`: REQ-DISPUTE-PIPE-6-6FZB9M.T3.P7, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P59
- `the multicall is refused for a reason that is not moot, but the kill alone is now refused as moot -> our dispute is sent again alone and lands, the kill goes alone after it and lands, and dispute() does not fail`: REQ-DISPUTE-PIPE-6-6FZB9M.T3.P8, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P60
- `the multicall is refused for a reason that is not moot and the check of the kill alone fails without a refusal (a transport failure) -> our dispute is sent again alone and lands, and the kill goes alone after it and lands`: REQ-DISPUTE-PIPE-6-6FZB9M.T3.P9, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P61
- `the mined kill-and-dispute multicall fails with a refusal that is not moot, and the chain refuses the kill alone too -> our dispute is sent again alone and lands, its initiation is reported once, the kill is not sent again, and its refusal surfaces after the upload`: REQ-DISPUTE-PIPE-6-6FZB9M.T3.P10, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P62
- `the multicall is refused for a reason that is not moot and the chain takes the kill alone -> the refusal is the upload's: no resend, dispute() rejects with it, and the kill goes alone after it and lands`: REQ-DISPUTE-PIPE-6-6FZB9M.T3.P11, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P63
- `the mined kill-and-dispute multicall fails because the kill period ended -> dispute() rejects with RaceConditionDisputeKillPeriodExpired, the kill alone is not checked, and our dispute is not sent again`: REQ-DISPUTE-PIPE-6-6FZB9M.T3.P12, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P64
