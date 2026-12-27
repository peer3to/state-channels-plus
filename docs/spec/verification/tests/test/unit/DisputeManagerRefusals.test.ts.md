# DisputeManagerRefusals.test.ts

Test file: [test/unit/DisputeManagerRefusals.test.ts](../../../../../../test/unit/DisputeManagerRefusals.test.ts)

## Overview

The suite sends real transactions that the chain refuses and checks how the dispute manager handles each refusal. Upload cases: a leaver whose exit is proven by the membership read stops quietly, a rebuilt dispute equal to the refused one is fatal before a second send, and a refusal on a fork that a sync already left starts no recovery. Kill cases: the refused kill leads to a fresh audit of the same dispute, which either finds the dispute valid, or finds another reason and sends the new kill. One bundle meets a kill race and the end of the evidence period together, and both refusals are read from its receipt. The reduction-challenge case checks that a local, off-chain inserted participant keeps its role when the chain refuses its challenge. The oracles are sent transactions, decoded refusals, chain commitments, slashes, peer status and detached errors.

## Tests

- `the chain refuses the leaver's upload with ErrorCantParticipateInDispute while the leaver has received no event of its exit snapshot → the membership read proves the exit: quiet, SYNCED, one onLeftChannel; the late snapshot events add none and abort nothing`: REQ-DISPUTE-PIPE-17-F8JXF8.T1.P11, UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P70
- `an auditor's stored kill says a listed slash is not on chain, and the slash lands before the kill → the chain refuses the kill (RaceConditionOnChainSlashes), the fresh audit finds the dispute valid: no second kill, no fatal error, the dispute stays committed and its disputer unslashed`: UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P17
- `a lone kill refused by a race whose fresh audit finds another reason → the new kill is sent and lands`: UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P18
- `one bundle meets both a kill race and the end of the evidence period → both refusals are read from its receipt, the upload is not retried, and the fresh audit's kill goes alone and lands inside the kill period`: REQ-DISPUTE-PIPE-17-F8JXF8.T1.P9, UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB.P19
- `an upload refused for a missing slash whose rebuilt dispute is the same → fatal before the second send, the proof stays frozen`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P71
- `an upload refused for a moved inbound head after a sync left the fork → no inbound run is loaded, no retry and no fatal error`: UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P72
- `a reduction challenge refused with ErrorCantParticipateInDispute while the local state seats this off-chain inserted participant and the chain does not list it → it keeps PARTICIPATING: no onLeftChannel and no abort`: UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37.P32
