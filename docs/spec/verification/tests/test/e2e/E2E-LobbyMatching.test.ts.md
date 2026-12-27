# E2E-LobbyMatching.test.ts

Test file: [test/e2e/E2E-LobbyMatching.test.ts](../../../../../../test/e2e/E2E-LobbyMatching.test.ts)
Exercises: [LobbyMatchingService.ts](../../../../implementation/source/src/rpc/network/services/lobbyMatching/LobbyMatchingService.ts.md), [OpenChannelNegotiationService.ts](../../../../implementation/source/src/rpc/network/services/openChannelNegotiation/OpenChannelNegotiationService.ts.md), [LocalDiscoveryServer.ts](../../../../implementation/source/src/utils/node/LocalDiscoveryServer.ts.md)

## Overview

These default-threaded E2E cases use real authenticated transports, the default main RPC root,
negotiated transcripts, and the deployed manager. They cover normal matching, opening, a synchronized
post-open transition after discovery leave, topic
isolation, many-peer convergence without honest-peer blacklists, timeout punishment, accepted-lease
profile loss punished on both sides in either bound order, final-profile
loss, transport upgrades during selection and commitment handoff, invalid raw traffic, stale channel
events, deferred negotiation handoff, and LocalDiscovery replacement while a committed lobby topic remains
observed. The replacement cases count real authentication calls before and after handoff. Both terminal
owners stop replacement by leaving the topic.

The normal matching case counts on-chain transactions: the higher participant sends exactly one opening
transaction and the lower sends none. The exact submitted payload and both signatures are asserted by the
`OpenChannelNegotiationService` suite.

The opening-data case runs both peers with a custom root that derives opening data from the agreed terms, on a
consumer whose genesis folds that data in. It checks that the recorded state hash is the one of
the opening's own joins and data and not of empty data, that both runtimes run the chain's fork with that hash, and that both hold block one with two signatures.

The deployed-value case uses a consumer whose genesis number is an immutable plus a stored value, both nonzero on
chain. It checks that the hook called on chain returns their sum, and that the recorded state hash and both
runtimes' state hash are the genesis with the immutable alone.

The rejected-terms case matches two real peers whose deposits overflow the Math genesis hook's sum. The lower peer
suspends the higher one, neither blacklists the other and no channel opens. Both stay in the lobby, a third peer
joins, and the lower opens the only channel with it. The higher peer then holds exactly one strike against the lower:
the lost first match, with no second one.

The promotion case holds matched negotiation on both peers and asserts that each already lists the other
in ordinary connection tracking while no channel ID exists, so the first block is broadcast to it.
Both joins then leave and the held negotiations fail: neither peer rematches and both connection sets
are empty.
The commitment-handoff upgrade case also asserts that the WebRTC replacement is in that set.

The first-block case holds `completeLobby` on both founders after the open, advances one turn, and
asserts that both reach block #1 while neither founder's `onPostingCalldata` fired, so the block reached
the other founder over P2P and not through the chain fallback.

The pending-selection upgrade case holds the pick reply and its matching RPC-expiry task until the real WebRTC upgrade completes. It asserts one captured expiry task, pending selection and no blacklist, then releases the reply and observes channel opening. The bound-order cases exercise timeout liability separately.

The disconnect-during-selection case holds the completion of the higher peer's channel selection (its event listener's subscription removal) after the lower peer's terms validated, then isolates the lower peer, so the unsigned attempt is cleared while the selection is still pending. A third peer joins the same topic; once both sides of the new pair selected the new ID and one `openProposal` reply is parked, the stale selection is released. The oracle is that the new pair opens exactly the negotiated channel, both peers reach `PARTICIPATING` on it, the dead ID never opens, and neither new partner blacklists the other. Without the selection guards the released selection re-subscribes the higher peer's listener to the dead channel, the higher peer never observes its own opening, and the case times out waiting for `PARTICIPATING`.

The two commit-in-flight refusal cases keep the selector's commit open on purpose: they park the
advertiser's commit reply and hold the selector's commit RPC timeout and the advertiser's reservation
expiry, so only the released reply settles the commit. In the third-peer case a third peer joins the
topic and, once its transport to the selector is live, sends a raw `exchangeTerms` request to the
selector. The oracle is that the selector blacklists the third peer within one agreement window while
the same commit is still in flight and the selector has no negotiation attempt. A deferred request
waits two agreement windows, so this refusal was not a deferral. After the reply is released, the
advertiser and the selector open one channel, the third peer has no channel ID, and the selector does
not blacklist the advertiser. When the commit-in-flight branch admits any peer, the third peer's
request is deferred and the case times out waiting for the blacklist.

In the rejected-commit case the advertiser sends a raw `exchangeTerms` request to the selector before
the parked reply, on the same transport, and the reply is then released as `rejected` without running
the advertiser's commit endpoint. Right after the selector's commit settles, the selector has not
blacklisted the advertiser, so the request was deferred. The oracle is that the deferred request later
expires and the selector blacklists the advertiser, the selector has no negotiation attempt, and
neither peer has a channel ID. When expiry does not apply the failure policy, the case times out
waiting for the blacklist.

The signed-attempt remote-abort case waits for both peers to observe transport closure before checking their respective zero/one strike outcomes.

The expired-opening case shortens the lower proposer's opening window to six seconds with a host stub
that offsets only the clock read that derives the deadline. Six seconds is below the higher peer's
30-second minimum, so a second stub offsets only the higher peer's clock read that sets its deadline
bounds, lowering that minimum to one second for this one proposal; a real deadline over 30 seconds plus
setup, matching, and the expiry observation would not fit the global test timeout. The case parks the
higher peer's real submission after it co-signed. It waits until the higher peer's own expiry observation ends the signed attempt,
then polls the latest block until its timestamp is past the deadline, and only then releases the
retained signatures to the real submission. The wait sends no transactions and calls no time RPC: it
relies on the interval-mined E2E node to advance chain time, so on an automine node it times out. A
record-only wrapper reads the reverted transaction's error back from its trace. The oracle is exactly
one recorded rejection, `RaceConditionOpenChannelExpired`, and the negotiated channel still closed on
chain. Without the contract check the same release opens the channel and the case fails.

The late-mined-opening case uses the same two deadline stubs and the submission hold. It also holds
both peers' opening-expiry observation tasks, so the signed attempts stay current. After the latest
block is past the deadline, it asserts the higher peer's attempt is unchanged and only then releases
the submission, so the higher peer's own `open` is mined late on a live attempt. The oracle is exactly
one recorded rejection, `RaceConditionOpenChannelExpired`; the higher peer's attempt then ends, the
negotiated channel stays closed, and the higher peer records no strike and no blacklist against the
lower peer. The case then drops the higher peer's held expiry task, runs the lower peer's held task to
end its signed attempt, and requires both peers to open one fresh channel with a different ID on the
same topic. It then requires no detached error: the reverted receipt is logged and the higher peer's
runtime keeps running. When the receipt-failure close spends a strike instead, the case fails on the
strike count.

The simulated-revert case uses the same staging but parks the higher peer's simulation of its own
opening instead of the send, so the simulation runs after the deadline on a live attempt. The oracle is one
recorded `RaceConditionOpenChannelExpired` from the simulation, zero sent opening transactions, the
attempt ended with no strike or blacklist against the lower peer, and, after the lower peer's held expiry
runs, a fresh channel opened on the same topic with exactly one sent opening and no detached error.

The two spent-deposit cases use a consumer (`SpendableDepositMathConsumerFacet`) whose deposit reverts
while its participant has marked the funds as spent on chain. The higher peer parks its opening, the lower
peer spends its deposit in a mined transaction after it signed, and the parked step goes on. Parked before
the simulation: one recorded `ErrorJoinChannelAtomicFailure`, no sent opening, and the lower peer suspended
without a blacklist. Parked after the simulation: one sent opening fails on chain with the same error, and
the lower peer is blacklisted.

The too-close-deadline case shortens the lower proposer's opening window to ten seconds, below the
higher peer's 30-second minimum, without lowering that minimum, and installs the submission hold on the
higher peer so that any submission would be parked and counted. It waits until the higher peer
blacklists the lower peer, then asserts that the proposer's stub derived the short deadline, that the
higher peer parked no submission, and that no opening rejection was recorded: the proposer is excluded
before the higher peer signs or submits anything. It then waits until the lower peer's own signed attempt ends at its
deadline before leaving the lobby.

The stalled-start case runs every peer's SDK in its own worker, so each keeps its own Clock, and stages a third peer behind an RPC node proxy whose head stopped: block number and
latest block read as the block current at the stall, and no subscription notification passes. The peer's
runtime starts after the head has aged three agreement windows, and its protocol clock trails peer 0's by
more than `agreementTime`. Once the proxy resumes, the two clocks come within one second, the two peers
match through the lobby and open one channel, and peer 0 has not suspended the late peer.

## Tests

- `matches two authenticated peers, derives one ID, and opens one channel`: INTEGRATION-TEST-LOBBY-MATCHING-1-6WE54B.P1, REQ-LOBBY-1-PZTPKD.T1.P1, REQ-LOBBY-9-N894C0.T1.P8, REQ-NEG-1-RTKPT1.T1.P7
- `opens a channel whose genesis depends on opening data both peers derive, and both sign its first block`: INV-NEG-1-6FW90P.T1.P20
- `opens a channel whose genesis hook reads an immutable and a stored value: both peers derive it with the immutable and with zero for the storage`: REQ-ENFSM-3-JZK0FB.T1.P3, REQ-ENFSM-3-JZK0FB.T1.P4
- `suspends a matched peer whose deposit the genesis hook rejects, without a rematch, and then opens with another peer`: INV-NEG-1-6FW90P.T1.P21
- `keeps two caller-supplied lobby topics isolated`: INTEGRATION-TEST-LOBBY-MATCHING-1-6WE54B.P2, REQ-LOBBY-1-PZTPKD.T1.P2
- `converges four peers on one topic into two exclusive pairs`: INTEGRATION-TEST-LOBBY-MATCHING-1-6WE54B.P3, INV-LOBBY-1-TW7RZT.T1.P1, INV-LOBBY-1-TW7RZT.T1.P3, REQ-LOBBY-4-E0TARV.T1.P3
- `suspends a repeatedly silent picker at the retry bound and pairs with another peer on the same topic`: INTEGRATION-TEST-LOBBY-MATCHING-1-6WE54B.P4, REQ-LOBBY-7-BXQ1QA.T1.P1, REQ-LOBBY-7-BXQ1QA.T1.P3, REQ-LOBBY-7-BXQ1QA.T1.P8
- `matches a peer whose runtime started while its RPC node served a stale head once the node recovers`: REQ-TIME-7-P2RMVT.T1.P5
- `treats final profile loss during selection as neutral and retries immediately`: INTEGRATION-TEST-LOBBY-MATCHING-1-6WE54B.P5, REQ-LOBBY-8-31BE0F.T1.P5
- `strikes both sides after commitment silence and lets the same pair rematch`: INTEGRATION-TEST-LOBBY-MATCHING-1-6WE54B.P6, REQ-LOBBY-7-BXQ1QA.T1.P2, REQ-LOBBY-7-BXQ1QA.T1.P4
- `excludes both sides when the advertiser bound fires before the selector bound`: INTEGRATION-TEST-LOBBY-MATCHING-1-6WE54B.P13, REQ-LOBBY-7-BXQ1QA.T1.P5
- `excludes both sides when the selector bound fires before the advertiser bound`: INTEGRATION-TEST-LOBBY-MATCHING-1-6WE54B.P14, REQ-LOBBY-7-BXQ1QA.T1.P6
- `keeps a pending selection intact through a successful transport upgrade`: INTEGRATION-TEST-LOBBY-MATCHING-1-6WE54B.P9, REQ-LOBBY-6-QSZEXP.T1.P1, REQ-LOBBY-8-31BE0F.T1.P3
- `keeps the committed pair intact when transport upgrade completes during negotiation handoff`: INTEGRATION-TEST-LOBBY-MATCHING-1-6WE54B.P10, REQ-LOBBY-8-31BE0F.T1.P6
- `promotes the committed peer into the connection set at commitment and drops it when the negotiation fails`: INTEGRATION-TEST-LOBBY-MATCHING-1-6WE54B.P21
- `delivers block #1 of a lobby-opened channel over P2P before the lobby session ends`: INTEGRATION-TEST-LOBBY-MATCHING-1-6WE54B.P22
- `keeps a reservation unchanged under stale, duplicate, malformed, and wrong-peer RPCs`: INTEGRATION-TEST-LOBBY-MATCHING-1-6WE54B.P7, REQ-LOBBY-4-E0TARV.T1.P4, REQ-LOBBY-9-N894C0.T1.P1, REQ-LOBBY-2-TSWRV6.T1.P5
- `queues early negotiation while matched initialization and ID selection are held`: INTEGRATION-TEST-LOBBY-MATCHING-1-6WE54B.P8
- `defers the advertiser's first negotiation request that reaches the selector before its commit acknowledgement: one channel opens and neither side blacklists the other`: INTEGRATION-TEST-LOBBY-MATCHING-1-6WE54B.P18
- `blacklists a third peer's negotiation request that reaches the selector while its commit is in flight: the pair still opens one channel without it`: INTEGRATION-TEST-LOBBY-MATCHING-1-6WE54B.P19
- `refuses the advertiser's deferred negotiation request when the selector's commit is rejected: the request expires, the selector blacklists the advertiser, and no channel opens`: INTEGRATION-TEST-LOBBY-MATCHING-1-6WE54B.P20, REQ-NEG-4-ZQ0985.T1.P2
- `rematches and opens one channel after the counterparty disconnects while the higher peer is still selecting the channel`: none
- `leaves the lobby topic at handoff so the matched pair stops redialing non-selected peers during negotiation`: INTEGRATION-TEST-LOBBY-MATCHING-1-6WE54B.P11, REQ-LOBBY-9-N894C0.T1.P14
- `leaves the targeted lobby topic at handoff so the matched pair stops redialing non-selected peers during negotiation`: INTEGRATION-TEST-LOBBY-MATCHING-1-6WE54B.P12, REQ-LOBBY-9-N894C0.T1.P15
- `treats a remote negotiation abort as a lobby exit, not a fault`: INTEGRATION-TEST-LOBBY-MATCHING-1-6WE54B.P15, REQ-NEG-4-ZQ0985.T1.P12
- `ends a lobby join left during the negotiation handoff instead of rematching`: REQ-LOBBY-9-N894C0.T1.P26
- `keeps a signed attempt observing the chain after a remote abort and opens on the observed submission`: INTEGRATION-TEST-LOBBY-MATCHING-1-6WE54B.P16
- `rejects retained opening signatures submitted on chain after the SDK expired the opening terms`: REQ-ENFADM-4-2NN96F.T1.P4
- `closes the peer without a strike and rematches after the expiry check when a live attempt's own opening is mined after the deadline`: REQ-NEG-4-ZQ0985.T1.P19
- `sends no opening whose simulation reverts, closes the peer without a strike, and rematches`: REQ-NEG-4-ZQ0985.T1.P22
- `sends no opening after the peer spent its deposit, and rejects that peer for the session`: REQ-NEG-4-ZQ0985.T1.P32
- `blacklists a peer that spent its deposit after the simulation, once the opening fails on chain`: REQ-NEG-4-ZQ0985.T1.P33
- `completes on the opening that a blacklisted peer funds and sends again after it failed`: REQ-NEG-4-ZQ0985.T1.P36
- `excludes a proposer whose opening deadline leaves less than the minimum window, without submitting`: INV-NEG-1-6FW90P.T1.P11
- `retries a targeted connect on the same runtime after a remote abort`: INTEGRATION-TEST-LOBBY-MATCHING-1-6WE54B.P17
