# DisputeAgreementService.test.ts

Test file: [test/unit/DisputeAgreementService.test.ts](../../../../../../../test/unit/DisputeAgreementService.test.ts)
Exercises: [DisputeAgreementService](../../../../implementation/source/src/rpc/network/services/disputeAgreement/DisputeAgreementService.ts.md)

## Overview

A real channel. The cases hand views and signatures to the service of one member, as its RPC endpoint does after it read the sender; the other members are silent, so a case sees only the message it sends. The cases read the kept round, the fraud proof storage and the connection.

## Tests

- `of another member passes the audit → it is kept, and the receiver answers with its own view without freezing its proof`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P1
- `from a sender that is no required member → ignored`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P2
- `that names another author than its sender → dropped`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P3, UNIT-TEST-DISPUTE-AGREEMENT-1-7KA8YX.P1
- `that lists the leave of a member other than its author → dropped`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P4
- `with other auditing data than its hash commits to → dropped`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P5
- `above the size limit of a sync answer → dropped`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P6, UNIT-TEST-DISPUTE-AGREEMENT-1-7KA8YX.P2
- `whose dispute is of another fork than the message names → dropped`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P7
- `of a fork the receiver has not installed yet → kept without a slot in the current round, and judged once that fork is installed`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P24
- `of a fork the receiver left → ignored: it takes no slot in the round of the active fork`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P25
- `beyond the second of one member → ignored, a valid one too: no final dispute`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P26, UNIT-TEST-DISPUTE-AGREEMENT-1-7KA8YX.P5
- `after one of its member that matches no merged dispute → it counts: the final dispute is complete`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P27
- `that is running when a join reaches the chain → the joiner gets the member's view, and its own view counts`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P28
- `of a fork this member left → sharing a view of it sends nothing and leaves the active fork's round as it is`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P29
- `with an output its state proof does not give → judged invalid without a penalty and without a counter-proof`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P8
- `that lists a slash with no fraud proof for it → judged invalid`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P9
- `with a timeout before the writer's deadline while the fork has no window → judged invalid`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P12
- `built at a chain block our node has not reached → judged once our node reaches it, and the join it names counts`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P47, UNIT-TEST-DISPUTE-AGREEMENT-1-7KA8YX.P6
- `replaced while it waits for its chain block → the newer one counts at once, and the older one is never audited`: UNIT-TEST-DISPUTE-AGREEMENT-1-7KA8YX.P10
- `built at a chain block no node reaches → it does not count after agreementTime, and a newer view of its sender does`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P46, UNIT-TEST-DISPUTE-AGREEMENT-1-7KA8YX.P7
- `with a timeout before the writer's deadline, uploaded with the same bytes after it → the receiver kept no counter-proof, accepts the dispute, and nobody is slashed`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P45
- `with a timeout while the chain holds a post of the writer that the receiver cannot read → judged invalid without a counter-proof`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P23
- `whose invalid fraud proof names the receiver itself → judged invalid, and the receiver keeps no proof that would slash it`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P13
- `whose fraud proof names only a member slashed before → the unjudged proof is not kept`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P14
- `after two dropped ones of its sender → ignored`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P21
- `whose answer the receiver cannot build → a fatal failure of the receiver, and the view still counts`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P22
- `beyond the second of one member → ignored`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P10, UNIT-TEST-DISPUTE-AGREEMENT-1-7KA8YX.P3
- `of another channel → dropped`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P15
- `with a block above the size limit of a block → dropped`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P16
- `whose auditing data does not hold the state it claims → it does not count, and there is no penalty`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P17
- `that proves a newer block than the receiver holds → the block enters the receiver's open proof`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P18
- `that proves a newer block than a frozen receiver holds → valid, and the frozen proof stays as it is`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P19
- `with the fraud proof of a slash the receiver does not know → valid, and the receiver keeps the proof`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P11
- `whose first fraud proof names a member it does not list → the proof of the listed slash is judged, and the view is valid`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P20
- `that does not recover to its sender over the merged dispute → counts for nothing: no final dispute`: REQ-DISPUTE-AGREE-4-VCDWEK.T1.P11, UNIT-TEST-DISPUTE-AGREEMENT-1-7KA8YX.P4
- `before the receiver shared its view → ignored: no round opens`: REQ-DISPUTE-AGREE-4-VCDWEK.T1.P15
- `whose merged dispute lacks a block the member signed → the member shares its newer view and signs the dispute with that block`: REQ-DISPUTE-AGREE-3-W2G7HF.T1.P4
- `in which a member is slashed on chain after it sent its view → the merged dispute is built without that view`: REQ-DISPUTE-AGREE-2-3QNJ30.T1.P9
- `with a listed slash while a dispute of the window is still audited → the member merges only after that audit`: REQ-DISPUTE-AGREE-2-3QNJ30.T1.P10
- `with a listed slash while an invalid dispute of a member slashed before stands in the window → the member merges once that dispute is killed, before its own audit ended`: REQ-DISPUTE-AGREE-2-3QNJ30.T1.P11
- `in which one member's only view is dropped → nothing is merged until its replacement counts, then the member signs`: REQ-DISPUTE-AGREE-2-3QNJ30.T1.P12
- `whose complete final dispute the chain refuses → our own dispute is due, and another merge of the same outcome completes and is sent`: REQ-DISPUTE-AGREE-4-VCDWEK.T1.P19
- `in which the member only signed the timeout of another view and no final dispute comes → its own dispute goes out without another wait`: REQ-DISPUTE-AGREE-5-B0A2G6.T1.P16
- `in which the member only signed and no final dispute comes → its own dispute goes out once, agreementTime after its signature`: REQ-DISPUTE-AGREE-5-B0A2G6.T1.P12
- `in which the member only signed and a final dispute is on chain by then → it uploads nothing`: REQ-DISPUTE-AGREE-5-B0A2G6.T1.P13
- `complete with a final dispute that names another member when the member's chain point comes → it uploads that dispute without the wait of two blocks`: REQ-DISPUTE-AGREE-5-B0A2G6.T1.P14
- `that the member answered and in which its view then gains a reason → its negotiation shares the new view`: REQ-DISPUTE-AGREE-3-W2G7HF.T1.P14
- `answered long before the member has a reason → its own negotiation still waits the whole time`: REQ-DISPUTE-AGREE-5-B0A2G6.T1.P8
- `of a fork the member leaves settled while it waits → the wait ends and the fork counts as settled`: REQ-DISPUTE-AGREE-5-B0A2G6.T1.P9
- `of a fork the receiver has not installed yet, from an outsider, above the size limit or older than another one of its sender → not kept`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P30
- `from many senders that are no required members while no round runs → no round opens, and the chain's members are not read`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P44
- `from many senders that are no required members of a running round → none is kept, and the chain's members are not read again`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P31
- `not started, whose joiner sent its view before our node saw its join → the joiner answers our first view with its own again`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P34
- `not started, whose joiner joins while the members are read for its view → the view counts`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P39
- `that is running, whose joiner sent its view before our node saw its join → the join event sends our view, and the joiner answers with its own again`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P36
- `that starts before our node saw a join the chain already lists → the joiner gets our view with the join event, and its answer counts`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P43
- `that is running when a snapshot first lists a member seated off chain → that member gets the member's view, and its own view counts`: REQ-DISPUTE-AGREE-1-FRWRTH.T1.P38
- `missing from the only required member → no final dispute`: UNIT-TEST-DISPUTE-AGREEMENT-1-7KA8YX.P8
- `in which our dispute gains a fraud proof but no other byte → its replacement goes out, the same view again does not`: UNIT-TEST-DISPUTE-AGREEMENT-1-7KA8YX.P9
