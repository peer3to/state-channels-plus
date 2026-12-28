# OwnDisputeAcceptance.test.ts

Test file: [test/unit/OwnDisputeAcceptance.test.ts](../../../../../../test/unit/OwnDisputeAcceptance.test.ts)

## Overview

A peer has at most one accepted dispute per fork. The cases find work after the acceptance or during the upload and check what is sent. A timeout found after the acceptance is stored only; a timeout found while an upload is in flight enters the rebuilt dispute after the chain refuses that upload. A block fraud proof found after the acceptance goes alone through `applyFraudProofs`, also after the kill period ended, and nothing is sent when its offender is already slashed; a stored proof that the chain no longer judges is left out. Two cases check the height pair of a claimed timeout: block height and inbound height follow the latest block, not the chain's inbound head. One case ends the peer's role before the retry and expects no second upload and no error. The oracles are the recorded uploads, the slashing calls on chain, the window commitments and an honest audit.

## Tests

- `the writer's timeout timer fires after our dispute was accepted for another reason → the timeout is stored, nothing more is uploaded and the accepted dispute claims no timeout`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P73
- `the writer's timeout timer fires while our upload is in flight and the chain refuses that upload → the rebuilt dispute claims the timeout and lands; nothing more is uploaded`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P74
- `a top-up is pending on chain when the writer times out → our dispute names the chain's inbound head, but the timeout follows the latest block at its old inbound height, and an auditor accepts it`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P75
- `the latest block consumed the top-up → the timeout of the next writer follows it at the new inbound height, and an auditor accepts it`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P76
- `the chain refuses our upload and we hold neither participant role by the time of its retry → no second upload and no fatal error`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P77
- `the audit of another dispute finds a participant that signed two histories after our dispute was accepted → its fraud proof goes alone and slashes it; our dispute stays the only one`: UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P20
- `the lone fraud proof of a participant that signed two histories after our dispute was accepted is refused at submission, the disputer unable to pay its fee → logged, not fatal and sent again on the next block, a later send of the fork joining that resend; once the disputer can pay, the one resend slashes the offender`: UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P31, REQ-DISPUTE-PIPE-4-3YVDSA.T1.P25
- `a participant that signed two histories is found after the kill period of the window ended → the block fraud proof still goes alone and slashes it`: UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P21
- `the signer of two histories found after our accepted dispute is already slashed on chain → nothing is sent`: UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P22
- `a proof the chain no longer judges is stored next to one found after our accepted dispute → the good one goes alone and slashes its offender, the stale one's author stays unslashed`: UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P23
