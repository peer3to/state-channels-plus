# OpenChannelNegotiationService.test.ts

Test file: [test/rpc/openChannelNegotiation/OpenChannelNegotiationService.test.ts](../../../../../../../test/rpc/openChannelNegotiation/OpenChannelNegotiationService.test.ts)
Exercises: [OpenChannelNegotiationService.ts](../../../../../implementation/source/src/rpc/network/services/openChannelNegotiation/OpenChannelNegotiationService.ts.md)

## Overview

Use authenticated host transports and real encoded terms; inspect exact admission, retained attempt, zero balance rejection and blacklist/retry outcome.

The worker-hosted component probes cover deferred replay, local channel-ID derivation, unsigned abandonment, invalid numeric terms, initiator silence, wrong peers and attempts, duplicate and conflicting terms, malformed proposals, signed-attempt retention, typed internal chain-open observation, expiry completion, and a terms request whose attempt is cleared during its balance check or its channel selection. Each independent failure scenario has its own test declaration.

The deposit cases stub only the manager's `open`: its simulation and receipt fail with the encoded
`ErrorJoinChannelAtomicFailure` of the peer or of this node, and the oracle is the session bar, the recorded
verdict, the strikes and the number of openings sent.

The deadline cases stub the time of the latest chain block before, at and after the opening deadline and count the reads. The fatal cases make one chain read of the observed opening fail and expect the error at the runtime's error funnel.

## Tests

- `characterizes selector commitment admission`: UNIT-TEST-OPEN-CHANNEL-NEGOTIATION-SERVICE-32-8V0VCD.P1
- `characterizes advertiser commitment admission`: UNIT-TEST-OPEN-CHANNEL-NEGOTIATION-SERVICE-32-8V0VCD.P2
- `characterizes absent commitment admission`: UNIT-TEST-OPEN-CHANNEL-NEGOTIATION-SERVICE-32-8V0VCD.P3
- `characterizes malformed commitment admission`: UNIT-TEST-OPEN-CHANNEL-NEGOTIATION-SERVICE-32-8V0VCD.P4
- `rejects zero local opening balance before installing an attempt`: UNIT-TEST-OPEN-CHANNEL-NEGOTIATION-SERVICE-32-8V0VCD.P5
- `blacklists zero remote opening balance and clears its unsigned attempt`: UNIT-TEST-OPEN-CHANNEL-NEGOTIATION-SERVICE-32-8V0VCD.P6
- `a terms request whose attempt is cleared during the balance check selects no channel and keeps the reset status`: UNIT-TEST-OPEN-CHANNEL-NEGOTIATION-SERVICE-32-8V0VCD.P9
- `a terms request whose attempt is cleared during the channel selection keeps the reset status and subscribes nothing`: UNIT-TEST-OPEN-CHANNEL-NEGOTIATION-SERVICE-32-8V0VCD.P8, UNIT-TEST-STATE-CHANNEL-EVENT-LISTENER-1-XHNMVW.P21
- `the lower address selects no channel while its terms request is pending`: UNIT-TEST-OPEN-CHANNEL-NEGOTIATION-SERVICE-32-8V0VCD.P10
- `replays an early committed request and clears an unsigned abandoned attempt`: UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P16, REQ-NEG-4-ZQ0985.T1.P1, REQ-NEG-4-ZQ0985.T1.P7, REQ-NEG-4-ZQ0985.T1.P10
- `strikes a lost committed peer instead of blacklisting it`: UNIT-TEST-OPEN-CHANNEL-NEGOTIATION-SERVICE-32-8V0VCD.P7
- `treats an unsigned remote abort as a lifecycle exit with no verdict and no strike`: UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P26
- `keeps a locally signed attempt observed after a remote abort`: UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P27
- `ends a targeted attempt on a remote abort without penalizing the peer`: UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P28
- `rejects a duplicate abort for an attempt that already ended`: UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P29
- `rejects a non-finite opening amount and clears the attempt`: UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P8
- `strikes a silent lower-address initiator and clears the attempt`: UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P17, REQ-NEG-4-ZQ0985.T1.P3, REQ-NEG-4-ZQ0985.T1.P17
- `blacklists a wrong peer without changing the selected attempt`: UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P19
- `blacklists the selected peer for a wrong attempt and clears it`: UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P20, REQ-NEG-4-ZQ0985.T1.P4
- `accepts duplicate terms but punishes conflicting terms`: UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P21, REQ-NEG-4-ZQ0985.T1.P5
- `blacklists and clears a malformed opening proposal`: UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P22, REQ-NEG-4-ZQ0985.T1.P13
- `retains signed attempts and observes chain open through the internal event bus`: UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P18, REQ-NEG-1-RTKPT1.T1.P4, REQ-NEG-1-RTKPT1.T1.P6, REQ-NEG-4-ZQ0985.T1.P8, REQ-NEG-2-ED48TZ.T1.P6, REQ-NEG-2-ED48TZ.T1.P7, REQ-NEG-4-ZQ0985.T1.P15
- `targeted open during local signature wait skips transaction submission`: REQ-TJOIN-2-MFWADG.T1.P4
- `target-open classification blocks submission until participant lookup completes`: UNIT-TEST-OBSERVED-OPEN-CLASSIFICATION-1-2WWP73.P1
- `targeted authoritative open returns the selected-channel handoff outcome`: UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P24
- `negotiation probe settles at the observed-open handoff boundary`: none
- `tx wait rejection becomes observed-open handoff when the targeted channel opened`: REQ-TJOIN-2-MFWADG.T1.P5
- `tx wait rejection ends a targeted attempt as targeted-failed carrying the error while the target is unopened, with no detached rejection`: UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P38
- `a mined ordinary opening failure closes the peer at once, keeps the attempt until the opening deadline, then retries, and leaves no detached rejection`: UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P25, REQ-NEG-4-ZQ0985.T1.P18
- `a receipt wait that fails without proof is left to the fatal handling and ends or penalizes nothing`: UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P44
- `a receipt that fails after its attempt ended is logged as not current and leaves no detached rejection`: UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P37
- `an opening whose simulation reverts is never sent, closes with no strike, and retries`: UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P39
- `a targeted opening whose simulation reverts while the target is unopened is never sent and carries the revert`: UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P40
- `a simulation reporting the channel already open sends nothing and keeps an ordinary attempt with its peer connected`: REQ-NEG-4-ZQ0985.T1.P40, UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P41
- `a simulation that fails without an answer of the chain is reported as fatal, sends nothing and blames no peer`: UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P43
- `an attempt that ends while its simulation is in flight sends nothing`: UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P42
- `the simulation names the peer's deposit → nothing is sent and the peer is rejected for the session, with no verdict`: REQ-NEG-4-ZQ0985.T1.P23, UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P45
- `the attempt ends during the simulation, which names the peer's deposit → nothing is sent and the peer is still rejected for the session`: REQ-NEG-4-ZQ0985.T1.P34, UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P54
- `a targeted opening whose simulation names the peer's deposit → the peer is rejected for the session`: REQ-NEG-4-ZQ0985.T1.P26, UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P46
- `a targeted opening whose simulation finds the channel already open → nothing is sent, the attempt hands off to the open channel and the peer stays connected`: REQ-NEG-4-ZQ0985.T1.P41, UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P59
- `the mined opening fails and the chain names the peer's deposit → the peer is blacklisted and the attempt goes on`: REQ-NEG-4-ZQ0985.T1.P24, UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P47
- `a targeted mined opening fails and the chain names the peer's deposit → the peer is blacklisted`: REQ-NEG-4-ZQ0985.T1.P27, UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P48
- `the receipt fails on the peer's deposit after the attempt ended → the peer is still blacklisted`: REQ-NEG-4-ZQ0985.T1.P28, UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P49
- `the attempt ends while its opening is being sent, and the opening then fails on the peer's deposit → the peer is still blacklisted`: REQ-NEG-4-ZQ0985.T1.P31, UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P53
- `the simulation names this node's own deposit → the peer is not blamed and the attempt goes on`: REQ-NEG-4-ZQ0985.T1.P25, UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P50
- `the mined opening fails on this node's own deposit → the peer is not blamed and the attempt goes on`: REQ-NEG-4-ZQ0985.T1.P29, UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P51
- `the mined opening fails but would pass at the latest block → no reason is known, the peer is not blamed and the attempt goes on`: REQ-NEG-4-ZQ0985.T1.P30, UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P52
- `the mined opening fails because another account landed the same opening first → the attempt goes on and the peer stays connected`: REQ-NEG-4-ZQ0985.T1.P35, UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P55
- `terms that finish late behind a repeat of them keep the deadline read armed`: REQ-NEG-4-ZQ0985.T1.P37, UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P56
- `a proposal repeated while the first one is still checked sends one opening`: REQ-NEG-4-ZQ0985.T1.P38, UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P57
- `a conflicting proposal that arrives while the first one is still checked blacklists the peer and sends one opening`: REQ-NEG-4-ZQ0985.T1.P39, UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P58
- `clears the selected ID after an unsigned ordinary failure and resumes matching`: none
- `matched negotiation ignores expired matchmaking timeout`: none
- `submitted opening transaction ignores expired matchmaking timeout`: none
- `the latest chain block is before the opening deadline → the attempt stays and the opening is read again`: UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P31
- `the latest chain block is exactly at the opening deadline → an opening can still land there: the attempt stays and the opening is read again`: REQ-NEG-2-ED48TZ.T1.P8, UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P32
- `the latest chain block is one second past the opening deadline → the attempt ends at once, with no further read`: REQ-NEG-2-ED48TZ.T1.P9, UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P33
- `an isChannelOpen read that no RPC provider answers → fatal through the runtime's error funnel: the scheduled task does not swallow it`: REQ-CHAINOBS-8-RD871G.T1.P1, UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P34
- `classifying an observed opening: a getParticipants read that no RPC provider answers → fatal through the runtime's error funnel`: UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P35
- `classifying an observed opening: an internal getParticipants failure → fatal through the runtime's error funnel, the attempt is kept`: UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P36
- `ordinary joinLobby forwards supplied and default balances with an internal deadline`: none
- `targeted auto-open forwards supplied and default balances with an internal deadline`: none
