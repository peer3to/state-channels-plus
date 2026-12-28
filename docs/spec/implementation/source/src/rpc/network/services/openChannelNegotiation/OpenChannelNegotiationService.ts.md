# OpenChannelNegotiationService.ts

> **Source:** [src/rpc/network/services/openChannelNegotiation/OpenChannelNegotiationService.ts](../../../../../../../../../src/rpc/network/services/openChannelNegotiation/OpenChannelNegotiationService.ts)

## Requirements

- [`INV-NEG-1-6FW90P` (Negotiated-terms-only signing)](../../../../../../../specification/peer-communication/channel-negotiation.md#inv-neg-1-6fw90p)
- [`REQ-NEG-1-RTKPT1` (Deterministic proposer and submitter)](../../../../../../../specification/peer-communication/channel-negotiation.md#req-neg-1-rtkpt1)
- [`REQ-NEG-2-ED48TZ` (Chain-observed completion)](../../../../../../../specification/peer-communication/channel-negotiation.md#req-neg-2-ed48tz)
- [`REQ-MIRROR-7-W4ADP7` (Only an answer decides a chain read)](../../../../../../../specification/enforcement/local-mirror.md#req-mirror-7-w4adp7)
- [`REQ-NEG-4-ZQ0985` (Committed-attempt admission and recovery)](../../../../../../../specification/peer-communication/channel-negotiation.md#req-neg-4-zq0985)
- [`REQ-BLOCK-PIPE-14-64VHKK` (Blocks before the observed opening)](../../../../../../../specification/block-progression/block-processing.md#req-block-pipe-14-64vhkk)
- [`REQ-CHAINOBS-8-RD871G` (Exhausted chain read is fatal)](../../../../../../../specification/runtime/chain-observation.md#req-chainobs-8-rd871g)

## UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2

Terms integrity and completion

- Setup: Run negotiations from both directions; deliver altered/cold/wrong-role proposals; race opens; lapse deadlines; contend the slot
- Oracle: Only self-rebuilt terms co-sign; invalid terms punish and clean up; completion only occurs through the chain.

- [ ] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P1` — local-initiated negotiation
- [ ] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P2` — altered channelId
- [ ] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P3` — cold proposal refused
- [ ] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P4` — wrong-role proposer
- [ ] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P5` — race-lost open defers
- [ ] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P6` — deadline lapse resets
- [ ] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P7` — slot busy
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P8` — invalid amount rejects and cleans up
- [ ] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P9` — remote-initiated negotiation
- [ ] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P10` — altered participants
- [ ] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P11` — altered balances
- [ ] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P13` — altered data
- [ ] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P14` — altered deadline
- [ ] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P15` — third-party proposal ignored
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P16` — early replay, derived ID, and unsigned abandonment
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P17` — delayed ID selection and initiator silence
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P18` — submission failure, signed cancellation, final loss, open observation, and expiry
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P19` — wrong peer rejected
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P20` — wrong attempt rejected
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P21` — duplicate and conflicting terms rejected
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P22` — malformed proposal rejected
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P24` — an authoritative targeted open settles one selected-channel handoff, preserves the fixed target, and punishes neither peer
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P25` — an ordinary opening receipt proven to have failed closes with no strike, never excludes, and retries with no detached rejection
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P26` — an unsigned remote abort clears the attempt with no verdict and no strike
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P27` — a remote abort against a locally signed attempt keeps it observed with no strike
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P28` — a remote abort ends a targeted attempt as targeted-failed with no strike
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P29` — a duplicate abort for an ended attempt is rejected
- [ ] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P30` — a silent initiator, a committed-peer loss, and an expired signed opening each record one strike and no verdict
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P31` — the latest chain block is before the opening deadline: the attempt stays and the opening is read again
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P32` — the latest chain block is at the opening deadline: the attempt stays and the opening is read again
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P33` — the latest chain block is one second past the opening deadline: the attempt ends and no further read runs
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P34` — an `isChannelOpen` read that no provider answers is fatal through the error funnel
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P35` — a `getParticipants` read of an observed opening that no provider answers is fatal through the error funnel
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P36` — an internal `getParticipants` failure of an observed opening is fatal and the attempt is kept
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P37` — a receipt that fails after its attempt ended is logged as not current, changes no attempt, and leaves no detached rejection
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P38` — a targeted receipt failure while the target is unopened ends the attempt as targeted-failed carrying the error, with no detached rejection
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P39` — an opening whose simulation reverts is never sent, closes with no strike, and retries
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P40` — a targeted opening whose simulation reverts while the target is unopened is never sent and carries the revert
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P41` — a simulation reporting the channel already open sends nothing and keeps an ordinary attempt with its peer connected
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P42` — an attempt that ends while its simulation is in flight sends nothing
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P43` — a simulation that fails without an answer of the chain (a revert or out of gas) is reported as fatal, sends nothing and blames no peer
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P44` — an opening receipt wait that fails without proof (no mined failed receipt, no decoded revert) rejects into the fatal handling, logs no revert, strikes no one and keeps the attempt
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P45` — an ordinary simulation that names the peer's deposit sends nothing and suspends the peer without a verdict
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P46` — a targeted simulation that names the peer's deposit sends nothing and suspends the peer
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P47` — an ordinary mined failure that names the peer's deposit blacklists the peer and keeps the attempt
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P48` — a targeted mined failure that names the peer's deposit blacklists the peer
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P49` — a mined failure on the peer's deposit after the attempt ended still blacklists the peer
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P50` — a simulation that names this node's own deposit closes the peer with no strike and keeps the attempt
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P51` — a mined failure on this node's own deposit closes the peer with no strike and keeps the attempt
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P52` — a mined failure whose new simulation passes closes the peer with no strike and keeps the attempt
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P53` — a mined failure on the peer's deposit blacklists the peer when the attempt ended during the send
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P54` — a simulation that names the peer's deposit suspends the peer when the attempt ended during the simulation
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P55` — a mined failure whose new simulation finds the channel already open keeps the attempt and the peer
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P56` — terms that finish late behind a repeat of them keep the deadline read armed
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P57` — a proposal repeated while the first one is checked sends one opening
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P58` — a conflicting proposal that arrives while the first one is checked blacklists the peer and sends one opening
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-1-G73XX2.P59` — a targeted simulation that finds the channel already open sends nothing, hands off to the open channel and blames no peer

## UNIT-TEST-OPEN-CHANNEL-NEGOTIATION-SERVICE-32-8V0VCD

Negotiation admission and balance

- Setup: Use authenticated host transports and real encoded terms; inspect exact admission, retained attempt, zero balance rejection and blacklist/retry outcome.
- Oracle: Each variation below states its observable result; preserve all unrelated stored state and lifecycle policy.

- [x] `UNIT-TEST-OPEN-CHANNEL-NEGOTIATION-SERVICE-32-8V0VCD.P1` — characterizes selector commitment admission
- [x] `UNIT-TEST-OPEN-CHANNEL-NEGOTIATION-SERVICE-32-8V0VCD.P2` — characterizes advertiser commitment admission
- [x] `UNIT-TEST-OPEN-CHANNEL-NEGOTIATION-SERVICE-32-8V0VCD.P3` — characterizes absent commitment admission
- [x] `UNIT-TEST-OPEN-CHANNEL-NEGOTIATION-SERVICE-32-8V0VCD.P4` — characterizes malformed commitment admission
- [x] `UNIT-TEST-OPEN-CHANNEL-NEGOTIATION-SERVICE-32-8V0VCD.P5` — rejects zero local opening balance before installing an attempt
- [x] `UNIT-TEST-OPEN-CHANNEL-NEGOTIATION-SERVICE-32-8V0VCD.P6` — blacklists zero remote opening balance and clears its unsigned attempt
- [x] `UNIT-TEST-OPEN-CHANNEL-NEGOTIATION-SERVICE-32-8V0VCD.P7` — losing the committed peer bars it from the lobby session and leaves its identity standing intact
- [x] `UNIT-TEST-OPEN-CHANNEL-NEGOTIATION-SERVICE-32-8V0VCD.P8` — a terms request whose attempt is cleared during its channel selection keeps the reset status and leaves no channel subscription
- [x] `UNIT-TEST-OPEN-CHANNEL-NEGOTIATION-SERVICE-32-8V0VCD.P9` — a terms request whose attempt is cleared during its balance check selects no channel
- [x] `UNIT-TEST-OPEN-CHANNEL-NEGOTIATION-SERVICE-32-8V0VCD.P10` — the lower address selects no channel while its terms request is pending

## UNIT-TEST-OPEN-NEGOTIATION-SERVICE-2-KVTMDA

Opening-data and genesis hooks, stale-attempt rule

- Setup: Run a committed ordinary negotiation with a probe peer on each side of the address order, through the base service (default hook) and a root service that derives, fails, or holds `buildOpeningData`; agree a counterparty balance of `MaxUint256` so the real Math genesis hook reverts on its checked sum; deliver proposals with an altered genesis hash, an altered counterparty balance, or the agreed derived data with the genesis hash of empty data, on a Math consumer whose genesis folds in the opening data; answer the lower's signed proposal with the higher's own genesis failure and run the opening deadline; cancel a held attempt, start a replacement with another peer, then settle the held hook; open the ordinary derived ID, or a targeted attempt's selected ID, first with another participant set and a hash no genesis derives from; count the genesis hook calls that reach the chain from staging to the outcome
- Oracle: The proposal or accepted data equals the hook result for the exact agreed terms in address order, and the proposal's genesis hash equals the hash the genesis hook derives for the signed terms and the chain records; an opening-data failure ends the attempt with no signature and no action against the peer, and in an ordinary attempt the released handoff then closes the connection, so the counterparty counts one lost peer, and a lower that already signed counts one more close at the deadline; a genesis hook that rejects the agreed terms ends an ordinary attempt with no signature and suspends the peer for the session with no verdict, and ends a targeted attempt with no penalty; an altered genesis hash or term is refused and the proposer blacklisted, the term check running before the genesis hook; a higher that cannot co-sign after the lower signed costs it one counted close at the deadline, no blacklist; a late hook result or failure after cancellation leaves the replacement current with its channel, deadline and pending outcome, and the replacement opens while the old peer gets no signature and no penalty; a foreign open with an underivable hash retries an ordinary attempt and blacklists its peer, hands a targeted attempt off with no blacklist, and installs nothing either way; the runtime derives the hash on its local copy of the consumer facet, so none of its genesis hook calls reaches the chain

- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-2-KVTMDA.P1` — lower role, default hook: proposes empty data, no deriving hook is called, the channel opens
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-2-KVTMDA.P2` — higher role, default hook: accepts an empty-data proposal, no deriving hook is called, the channel opens
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-2-KVTMDA.P3` — lower role, deriving hook: one hook call with the exact agreed channel ID, participants and balances in address order, and the proposal carries its result; on a consumer whose genesis folds in the data, the signed hash differs from the empty data's and the runtime installs a genesis with the chain's hash
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-2-KVTMDA.P4` — higher role, deriving hook: one hook call with the exact agreed terms in address order, and a proposal carrying that data is co-signed and opens; on a consumer whose genesis folds in the data, the signed hash differs from the empty data's and the runtime installs a genesis with the chain's hash
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-2-KVTMDA.P5` — lower role, hook fails: attempt and channel ID cleared, no proposal sent, retry outcome, no strike, blacklist or close
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-2-KVTMDA.P6` — higher role, hook fails: the proposal is refused with "Opening data unavailable", nothing is co-signed, attempt and channel ID cleared, retry outcome, the higher penalizes no one (the lower's close at the deadline is P25)
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-2-KVTMDA.P7` — lower role, hook result arrives after cancellation: no proposal for the old attempt and the replacement stays current and opens
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-2-KVTMDA.P8` — lower role, hook failure arrives after cancellation: the replacement stays current with its channel, deadline and pending outcome, and opens
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-2-KVTMDA.P9` — higher role, hook result arrives after cancellation: the old proposal is answered without signing, the old channel never opens, the replacement stays current and opens
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-2-KVTMDA.P10` — higher role, hook failure arrives after cancellation: the old proposal fails with "Opening data unavailable", the replacement stays current and opens
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-2-KVTMDA.P11` — after a cancelled attempt's late failure the replacement opens with exactly the local and new peer, and the old peer gets no proposal, open, strike, blacklist or close
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-2-KVTMDA.P12` — lower role: the proposal carries the genesis hash the hook derives for the signed terms, and the chain records that hash
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-2-KVTMDA.P13` — higher role: the chain records the genesis hash the higher peer derives for the terms it co-signed
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-2-KVTMDA.P14` — higher role, the proposal's genesis hash differs from the locally derived one: refused with "Genesis state hash mismatch", the proposer blacklisted, the attempt cleared, no open
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-2-KVTMDA.P15` — higher role, the proposal alters the counterparty balance to one the genesis hook would reject: refused as a balance mismatch and the proposer blacklisted, so the term check runs before the hook
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-2-KVTMDA.P16` — lower role, the genesis hook rejects the agreed balances: attempt and channel ID cleared, no proposal sent, retry outcome, the peer closed and suspended for the session, no blacklist
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-2-KVTMDA.P17` — higher role, the genesis hook rejects the agreed balances: the proposal is refused with "Genesis hook rejects the opening terms", nothing is co-signed or opened, attempt and channel ID cleared, retry outcome, the proposer closed and suspended for the session, no blacklist (the lower's close at the deadline is P25)
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-2-KVTMDA.P18` — lower role, the genesis hash arrives after cancellation: no proposal for the old attempt and the replacement stays current with its channel, deadline and pending outcome, and opens
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-2-KVTMDA.P19` — higher role, the genesis hash arrives after cancellation for a stale proposal carrying a junk hash: the old proposal is answered without signing or a mismatch verdict, the old peer has no blacklist or strike, the old channel never opens, the replacement stays current and opens
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-2-KVTMDA.P21` — lower role, the genesis hook fails after cancellation: no proposal for the old attempt, no penalty for the old peer, the replacement stays current with its channel, deadline and pending outcome, and opens
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-2-KVTMDA.P22` — higher role, the genesis hook fails after cancellation: the old proposal fails with "Genesis hook rejects the opening terms", the old peer has no blacklist, the old channel never opens, the replacement stays current and opens
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-2-KVTMDA.P23` — targeted mode, another participant set opens the selected channel first with a hash no genesis derives from: `observed-target-open` outcome, no blacklist, the runtime keeps running with no genesis installed
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-2-KVTMDA.P25` — lower role, the higher answers the signed proposal with its own genesis failure and keeps the connection open: the proposal carries the hash the real hook derives, no strike before the deadline, then one counted close at the deadline, no blacklist, retry outcome, no open
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-2-KVTMDA.P27` — higher role, deriving hook: a proposal carrying the agreed opening data with the genesis hash the hook derives from empty data is refused with "Genesis state hash mismatch", the proposer blacklisted, the attempt cleared, no open
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-2-KVTMDA.P28` — lower role: the proposer derives the genesis hash on its local consumer facet copy; no genesis hook call reaches the chain from staging to the outcome
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-2-KVTMDA.P29` — higher role: the responder derives the genesis hash on its local consumer facet copy; the only genesis hook call that reaches the chain is the probe's own proposal hash
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-2-KVTMDA.P30` — lower role, the genesis hook run fails outside the EVM: fatal with that error, the attempt cleared, no proposal, no strike, blacklist or close
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-2-KVTMDA.P31` — higher role, the genesis hook run fails outside the EVM: fatal with that error, the proposal is refused, the attempt is cleared, nothing is co-signed or opened and the proposer is not blamed
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-2-KVTMDA.P32` — targeted mode, the genesis hook rejects the agreed balances: `targeted-failed` outcome, the attempt cleared, the channel stays selected, no proposal, strike, suspension or close
- [x] `UNIT-TEST-OPEN-NEGOTIATION-SERVICE-2-KVTMDA.P33` — lower role, another participant set tries to open the derived ID first: the chain refuses it by name, and the attempt completes with its own opening and no blacklist

## UNIT-TEST-OBSERVED-OPEN-CLASSIFICATION-1-2WWP73

Await target-open classification

- Setup: Hold participant lookup, observe target open, release signing, then finish classification.
- Oracle: No opening submits before or after targeted handoff; exactly one handoff occurs and no peer is blacklisted.

- [x] `UNIT-TEST-OBSERVED-OPEN-CLASSIFICATION-1-2WWP73.P1` — signature completes while target participant lookup is pending
