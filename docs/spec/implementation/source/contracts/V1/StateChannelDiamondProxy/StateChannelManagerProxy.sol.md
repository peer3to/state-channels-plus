# StateChannelManagerProxy.sol

> **Source:** [contracts/V1/StateChannelDiamondProxy/StateChannelManagerProxy.sol](../../../../../../../contracts/V1/StateChannelDiamondProxy/StateChannelManagerProxy.sol)

## Requirements

- [`INV-CONTRACT-ARCH-1-TWQHTM` (Single logical state)](../../../../../specification/enforcement/contracts.md#inv-contract-arch-1-twqhtm)
- [`REQ-CONTRACT-ARCH-1-9W5390` (Stable external boundary)](../../../../../specification/enforcement/contracts.md#req-contract-arch-1-9w5390)
- [`REQ-CONTRACT-ARCH-3-GEGD78` (Internal-call confinement)](../../../../../specification/enforcement/contracts.md#req-contract-arch-3-gegd78)
- [`REQ-CONTRACT-ARCH-4-FZ3CJE` (Upgrade and deployment integrity)](../../../../../specification/enforcement/contracts.md#req-contract-arch-4-fz3cje)
  Partial: the constructor rejects only a codeless route target in `_registerRoute`; an incompatible code-bearing module is accepted ([`FIND-DEPLOY-1-T2XFRK`](../../../../../audit/open-findings.md#find-deploy-1-t2xfrk)).
- [`REQ-CONTRACT-ARCH-5-QT17P1` (Complete operation ownership)](../../../../../specification/enforcement/contracts.md#req-contract-arch-5-qt17p1)
  Partial: `fallback` refuses the `AConsumerFacet` hooks to outside callers but sends every other unregistered selector to the consumer facet by delegatecall, so keeping an integrator's own operations off channel state is integrator-owned and not enforced ([`OQ-17-6Z5Q0J` (Consumer-facet functions are externally reachable)](../../../../open-questions.md#oq-17-6z5q0j)).
- [`REQ-ENFADM-1-V926CA` (Self-submission with pinned state)](../../../../../specification/enforcement/admission-and-funds.md#req-enfadm-1-v926ca)
- [`REQ-ENFADM-3-6A3BEB` (Custody through the adapter only)](../../../../../specification/enforcement/admission-and-funds.md#req-enfadm-3-6a3beb)
- [`REQ-ENFADM-4-2NN96F` (Opening terms expire at their deadline)](../../../../../specification/enforcement/admission-and-funds.md#req-enfadm-4-2nn96f)
- [`REQ-ENFADM-5-4BC624` (Open, join and top-up refuse the zero address as a participant)](../../../../../specification/enforcement/admission-and-funds.md#req-enfadm-5-4bc624)
- [`REQ-LIF-8-2HDG3A` (Enumerable open-channel lifecycle)](../../../../../specification/settlement/lifecycle.md#req-lif-8-2hdg3a)
- [`REQ-LIF-11-KEEN0N` (Open records the agreed commitment)](../../../../../specification/settlement/lifecycle.md#req-lif-11-keen0n)
- [`INV-ENFSM-1-762ACD` (Replay from supplied state only)](../../../../../specification/enforcement/execution-and-consumer.md#inv-enfsm-1-762acd)
- [`REQ-ENFSM-1-DKJCY2` (Injected context, bounded gas)](../../../../../specification/enforcement/execution-and-consumer.md#req-enfsm-1-dkjcy2)
- [`REQ-ENFSM-2-G4HBKG` (Adapter confinement)](../../../../../specification/enforcement/execution-and-consumer.md#req-enfsm-2-g4hbkg)
- [`INV-HIST-4-DSMGGT` (forkId = keccak256)](../../../../../specification/protocol-model/history-and-commitments.md#inv-hist-4-dsmggt)
- [`INV-SM-1-J7BP6D` (Transitions deterministic)](../../../../../specification/protocol-model/state-machines.md#inv-sm-1-j7bp6d)
- [`REQ-SM-4-Z32M0W` (Ordering/encoding/round-trip defined explicitly)](../../../../../specification/protocol-model/state-machines.md#req-sm-4-z32m0w)
- [`REQ-ENFADM-6-3XP7ZE` (Who can open a channel ID)](../../../../../specification/enforcement/admission-and-funds.md#req-enfadm-6-3xp7ze)
- [`REQ-LIF-1-A5BN02` (The best-case complete lifecycle needs at least two base-layer transactions)](../../../../../specification/settlement/lifecycle.md#req-lif-1-a5bn02)
- [`REQ-LIF-6-VG861M` (Four protocol windows are configured on the manager at deployment and mirrored…)](../../../../../specification/settlement/lifecycle.md#req-lif-6-vg861m)
- [`REQ-TIME-3-MT1MMF` (Window values and skew bound are explicit configuration trade-offs)](../../../../../specification/protocol-model/time.md#req-time-3-mt1mmf)
- [`INV-DA-1-TS7HX2` (A posted block-calldata commitment MUST be immutable for its key and binding)](../../../../../specification/security/data-availability.md#inv-da-1-ts7hx2)
- [`REQ-DATA-1-1KNRQS` (Decoders reject malformed, truncated, trailing, out-of-range, wrong-tag, and…)](../../../../../specification/protocol-model/data-types.md#req-data-1-1knrqs)

## UNIT-TEST-MANAGER-PROXY-1-NTYR71

Opening and calldata posting

- Setup: Open with valid/dup/zero ids, a zero-address participant in the terms, unanimous and short signatures, one participant, succeeding and failing deposits, a consumer whose genesis hook reverts, non-empty opening data, terms at and past their opening deadline, a duplicate open after the deadline and a reopen after a full close; record a state diff of a valid two-seat open; post calldata within/after the window, as non-author, and twice
- Oracle: Only valid unanimous opens within their deadline store genesis; an open stores the genesis inbound record under the full emitted block's hash; posting guards enforce author/no-overwrite/deadline; a zero-address participant in the terms reverts with `ErrorZeroAddressParticipant`; with valid unanimous signatures, fewer balances than participants reverts the open with panic `0x32` and no channel opens ([`DEF-1-92NTAG`](../../../../../audit/open-findings.md#def-1-92ntag)); a two-seat open writes exactly 19 fresh manager slots on an empty list and 17 into a freed list position, and reads none of the configuration words the proxy holds as immutables

- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P1` — valid open
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P2` — duplicate channel id
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P3` — short threshold
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P4` — a failing deposit reverts the whole open, naming its index and participant
- [ ] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P5` — non-author post revert
- [ ] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P6` — with valid unanimous signatures, fewer balances than participants reverts the open with panic `0x32` and no channel opens ([`DEF-1-92NTAG`](../../../../../audit/open-findings.md#def-1-92ntag))
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P7` — zero channel id
- [ ] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P9` — overwrite post revert
- [ ] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P10` — post-deadline post revert
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P11` — every real participant signs and the `address(0)` slot carries a signature from a key outside the list: the open reverts with `ErrorZeroAddressParticipant` before the unanimous signature check
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P12` — duplicate participants rejected
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P14` — overwrite post revert carries the fork id, transaction count, posting participant and the stored commitment
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P15` — non-author post revert carries the block author and the actual sender
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P16` — a participant list larger than the channel's configured participant maximum is rejected, naming the requested and permitted sizes
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P17` — a list at exactly the maximum passes the bound and fails later, so the check rejects above the limit rather than at it
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P18` — terms submitted at exactly their opening deadline open, so the deadline gate is inclusive like join
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P19` — terms submitted after their opening deadline revert with `RaceConditionOpenChannelExpired` carrying the deadline and chain time
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P20` — an already-open channel whose terms are past their deadline reports `RaceConditionChannelAlreadyOpen` first, not `RaceConditionOpenChannelExpired`
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P21` — a noncanonical post reverts with `ErrorNonCanonicalEncoding` and stores no commitment
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P22` — a canonical post stores the signed-block/timestamp commitment, including a retry at a previously rejected key
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P24` — an admitted open emits inbound JOIN message data equal to the canonical encoding of each admitted join
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P25` — an open stores the genesis inbound block under the hash of the full emitted block: it is found, it is the snapshot's inbound head at height 1 with the open's deposit total, no participant is pending and the block does not read as uncommitted
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P26` — fewer than two participants reverts naming the participant count before any deposit
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P27` — open stores the signed genesis hash, the terms' participants, the deposit tip and the inclusion time, and the fork id hashes the snapshot data
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P28` — open succeeds with a consumer whose genesis hook reverts, so it never calls the hook
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P29` — `ChannelOpened` carries the stored snapshot and the opening data
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P30` — the already-open check passes after a full close, so the ID opens again
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P31` — a two-seat open on an empty list writes exactly 19 fresh manager slots: 17 for the snapshot, the balance tracker and the genesis inbound record, plus the first list entry and the count
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P32` — an open reads none of the configuration words its own code uses (participant maximum, state machine, utility facet) from manager storage
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P34` — a two-seat open into a freed list position, with another channel listed, writes exactly 17 fresh manager slots
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P35` — an open calls the consumer's deposit hook with the manager itself as the caller
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P37` — the zero address in the first slot of the terms reverts with `ErrorZeroAddressParticipant` and the channel stays closed
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P38` — terms listing the zero address twice revert with `ErrorZeroAddressParticipant`, not `ErrorDuplicateParticipant`
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P39` — the channel is open when the first deposit hook of its open runs
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P40` — an outsider that submits every signature reverts with `ErrorOpenChannelInvalidSubmitter` naming it, directly and in a `multicall`
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P41` — the last participant of the terms opens
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P42` — an ID computed from the participants and salt of the terms opens
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P43` — a computed ID with another participant set reverts with `ErrorNegotiatedChannelIdMismatch` naming both IDs
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P44` — a computed ID with the participants in another order reverts the same way
- [x] `UNIT-TEST-MANAGER-PROXY-1-NTYR71.P45` — a computed ID with another salt reverts the same way

## UNIT-TEST-MANAGER-PROXY-2-KJRMB8

Selector routing, interface agreement and confinement

- Setup: Resolve every function of each facet's compiled ABI through `facetAddressForSelector` on a deployed diamond; reconcile the proxy ABI, the routed facet ABIs and the `StateChannelManagerInterface` ABI against each other; call routed operations, each `onlySelf` op directly and via composition, and multicall compositions with a failing leg; with a token-custody consumer facet, open, join, exit and close a channel, and call each `AConsumerFacet` hook as an outsider directly, as a `multicall` leg and as a `multicallIndependent` final leg
- Oracle: Each facet's routed selectors resolve to that facet's deployed address and nowhere else; deliberately excluded facet functions and unknown selectors resolve to the consumer facet; no routed selector is shadowed by a proxy-implemented function; the interface declares exactly the callable surface, with the implementor's mutability and signature; routed calls execute against one state; direct internal calls revert; multicall is all-or-nothing; the manager's own open, join, exit and close move the exact token amounts through the hooks; an outsider's hook call reverts with the `onlySelf` reason and leaves every token balance unchanged, while a consumer-defined selector still routes

- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P1` — every routed dispute-manager selector resolves to that facet
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P2` — depositAssetsComposable and takeDepositsComposable direct revert
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P3` — `multicall` whose last call reverts reverts whole with the exact revert data of that call
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P4` — every routed dispute-verification selector resolves to that facet
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P5` — every routed fraud-proof selector resolves to that facet
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P6` — every routed dispute-fraud-proof selector resolves to that facet
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P7` — every routed state-snapshot selector resolves to that facet
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P8` — every routed join-channel selector resolves to that facet
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P9` — every routed state-proof selector resolves to that facet
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P10` — a consumer-facet call reaches the consumer facet through the fallback: the genesis hook answers through the diamond as on the facet
- [ ] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P11` — withdrawAssetsComposable direct revert
- [ ] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P12` — executeStateTransition direct revert
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P13` — atomic deposit failure rolls back prior adapter effects
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P16` — empty deposit batch reverts before adapter execution
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P17` — every routed utility-view selector resolves to the utility facet
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P18` — the utility facet's stateless helpers are absent from the routing table
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P19` — the dispute-verification facet's internal steps are absent from the routing table
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P20` — the fraud-proof facet's internal step is absent from the routing table
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P21` — no selector is defined by two facet ABIs
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P22` — an unknown selector resolves to the consumer facet
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P23` — the proxy's own selectors are absent from the routing table
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P24` — no routed facet selector is shadowed by a proxy-implemented function
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P25` — every proxy-implemented and routed function is declared on the interface
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P26` — the interface declares nothing the proxy neither implements nor routes
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P27` — every interface declaration repeats the implementing function's state mutability
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P28` — every interface declaration repeats the implementing function's full signature
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P29` — constructor duplicate selector registration reverts with the exact selector
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P30` — deployed facet inventory equals the canonical routed-facet owner
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P32` — constructor rejects a codeless routed target with the exact selector and address
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P33` — a registered selector executes on a deployed facet
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P34` — routed open-channel count and page selectors resolve through the utility facet
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P35` — an atomic deposit failure reached through `joinChannel` names the failing batch index and that join’s participant
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P36` — `multicall` whose earlier call reverts reverts whole and keeps no effect
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P37` — `multicall` whose calls all succeed returns each result in order
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P38` — `multicall` with an empty list returns no results
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P39` — `multicall` whose sole call reverts reverts with its exact revert data
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P40` — a deposit batch whose deposits all succeed appends one JOIN message per deposit and advances the inbound head and totals
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P41` — an atomic open reaches the deposit hook and pulls every opening deposit into custody
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P42` — a join reaches the deposit hook and pulls the join deposit into custody
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P43` — a same-fork snapshot update carrying an exit reaches the withdraw hook and pays the exiting participant, leaving the rest in custody
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P44` — a final close pays every exiting participant and empties custody
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P45` — an outsider's direct call to each custody hook (`withdraw`, `deposit` of an approved wallet) reverts with the `onlySelf` reason and moves no funds
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P46` — an outsider's `multicall` with a `withdraw` leg reverts with the `onlySelf` reason and moves no funds
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P47` — an outsider's `multicallIndependent` with a `withdraw` call reports the `onlySelf` revert in `MulticallCallFailed` and moves no funds
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P48` — a consumer operation that calls the `withdraw` hook on the diamond itself passes the fallback and pays out, so only outside callers are refused
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P49` — every function of the compiled `AConsumerFacet` ABI that can change state, called by an outsider with its bare selector, reverts with the `onlySelf` reason
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P50` — a deposit whose token reverts fails the open with the participant's index, address and the token's revert data, and moves no funds
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P51` — a deposit whose token uses all the gas fails the open without naming a participant
- [x] `UNIT-TEST-MANAGER-PROXY-2-KJRMB8.P52` — a deposit hook whose module runs out of gas behind the manager's delegatecall helper fails an independent batch with that reason and names no participant

## UNIT-TEST-MANAGER-PROXY-3-C3NY4X

Funded replay or no verdict

- Setup: Open a channel and submit `applyFraudProofs` invalid-transition proofs over an honest `add` block, a never-finishing `burn` block, and an honest block whose transition catches an inner out-of-gas (16M budget), each below the machine requirement, with ample gas, with fuzzed gas, and with the measured cost with and without `getStateTransitionReplayGas()`; call `executeStateTransition` as the diamond across a sweep of small gas amounts
- Oracle: Below the requirement every replay reverts with `ErrorInsufficientGasForStateTransition` and nobody is slashed; funded, the honest blocks keep their author standing and the `burn` block slashes it; for any attached gas an honest author is never slashed and the `burn` author is slashed exactly when the call succeeded; cost plus replay gas always funds the replay; a starved machine frame yields `ErrorStateTransitionFrameOutOfGas`, never a verdict

- [x] `UNIT-TEST-MANAGER-PROXY-3-C3NY4X.P1` — an under-funded replay of a never-finishing transition reverts with the machine's refusal and slashes nobody
- [x] `UNIT-TEST-MANAGER-PROXY-3-C3NY4X.P2` — an under-funded replay of a cheap honest transition reverts with the machine's refusal and slashes nobody
- [x] `UNIT-TEST-MANAGER-PROXY-3-C3NY4X.P3` — fuzzed attached gas never slashes the author of an honest cheap block
- [x] `UNIT-TEST-MANAGER-PROXY-3-C3NY4X.P4` — a funded replay of a never-finishing transition slashes the author
- [x] `UNIT-TEST-MANAGER-PROXY-3-C3NY4X.P5` — fuzzed attached gas never acquits a never-finishing transition: the author is slashed exactly when the call succeeds
- [x] `UNIT-TEST-MANAGER-PROXY-3-C3NY4X.P6` — a funded replay of a cheap honest block fails the proof and keeps the author standing
- [x] `UNIT-TEST-MANAGER-PROXY-3-C3NY4X.P7` — an under-funded replay of a transition that catches an inner out-of-gas reverts with the machine's refusal and slashes nobody
- [x] `UNIT-TEST-MANAGER-PROXY-3-C3NY4X.P8` — a funded replay of a transition that catches an inner out-of-gas fails the proof and keeps the author standing
- [x] `UNIT-TEST-MANAGER-PROXY-3-C3NY4X.P9` — fuzzed attached gas never slashes the author of a block whose transition catches an inner out-of-gas
- [x] `UNIT-TEST-MANAGER-PROXY-3-C3NY4X.P10` — a call carrying only its measured funded cost is refused, and the same call carrying that cost plus `getStateTransitionReplayGas()` is judged
- [x] `UNIT-TEST-MANAGER-PROXY-3-C3NY4X.P11` — a machine frame left too little gas to reach its own check fails with empty returndata and `executeStateTransition` reverts with `ErrorStateTransitionFrameOutOfGas`
- [x] `UNIT-TEST-MANAGER-PROXY-3-C3NY4X.P12` — fuzzing both the attached gas and the size of the replayed transition's input (up to 128 KiB) never slashes the author of an honest transition that catches an inner out-of-gas
- [x] `UNIT-TEST-MANAGER-PROXY-3-C3NY4X.P13` — with many outbound messages left in the machine's storage by an earlier transition, fuzzed attached gas never slashes the author of an honest transition that catches an inner out-of-gas: the deletion either fits beside the full budget or the replay is refused

## UNIT-TEST-MANAGER-PROXY-4-4H4FFY

Independent calls

- Setup: On a deployed diamond, call `multicallIndependent` with failing calls in the middle, alone and several times, with a call that fails after an own effect, with an empty list, and with a gas sweep below the cost of the calls
- Oracle: A failed call undoes only its own effects and emits `MulticallCallFailed` with its index and exact revert data; every other call keeps its effects; a lack of gas reverts every call and emits no report

- [x] `UNIT-TEST-MANAGER-PROXY-4-4H4FFY.P7` — a failed middle call keeps the effects of the earlier and later calls and is reported
- [x] `UNIT-TEST-MANAGER-PROXY-4-4H4FFY.P8` — a failed call undoes its own effects
- [x] `UNIT-TEST-MANAGER-PROXY-4-4H4FFY.P9` — several failed calls are each reported with their index and exact revert data
- [x] `UNIT-TEST-MANAGER-PROXY-4-4H4FFY.P10` — a sole failed call does not revert the transaction and is reported
- [x] `UNIT-TEST-MANAGER-PROXY-4-4H4FFY.P11` — an empty call list succeeds and emits no report
- [x] `UNIT-TEST-MANAGER-PROXY-4-4H4FFY.P12` — a lack of gas reverts every call and is never reported as a failed call

## UNIT-TEST-SM-MANAGER-PROXY-1-8GBCH7

Replay execution

- Setup: Call `executeStateTransition(channelId, encodedState, tx)` from the diamond itself (`onlySelf`) with a pre-state and a transaction the configured `stateMachineImplementation` accepts, leaving zero, one or many outbound messages.
- Oracle: It returns `(true, state, messages)` where `state` and the ordered `messages` equal a direct `setState` plus `stateTransition` on the same implementation.
- Specification: [`INV-SM-1-J7BP6D` (Transitions deterministic)](../../../../../specification/protocol-model/state-machines.md#inv-sm-1-j7bp6d)
- Specification tests: [`INV-SM-1-J7BP6D.T1`](../../../../../specification/protocol-model/state-machines.md#inv-sm-1-j7bp6d.t1)

- [ ] `UNIT-TEST-SM-MANAGER-PROXY-1-8GBCH7.P1` — Restore the supplied pre-state, call the configured implementation, and return the exact success classification, state bytes, and ordered messages

## UNIT-TEST-SM-MANAGER-PROXY-2-579ESN

Replay failure

- Setup: Call `executeStateTransition` with a transition that reverts with a reason, one that reverts bare (surfacing as "AStateMachine - Call failed - result length 0"), and a machine frame that runs out of gas with empty returndata.
- Oracle: A transition revert returns `success == false`, the restored pre-state bytes and no outbound messages; empty returndata reverts with `ErrorStateTransitionFrameOutOfGas` and an `ErrorInsufficientGasForStateTransition` refusal is re-raised, so no verdict is returned.
- Specification: [`INV-SM-1-J7BP6D` (Transitions deterministic)](../../../../../specification/protocol-model/state-machines.md#inv-sm-1-j7bp6d)
- Specification tests: [`INV-SM-1-J7BP6D.T1`](../../../../../specification/protocol-model/state-machines.md#inv-sm-1-j7bp6d.t1)

- [ ] `UNIT-TEST-SM-MANAGER-PROXY-2-579ESN.P1` — A revert with data produces the expected rejection without accepting partial replay output
- [ ] `UNIT-TEST-SM-MANAGER-PROXY-2-579ESN.P2` — a revert without data produces the same rejection
- [ ] `UNIT-TEST-SM-MANAGER-PROXY-2-579ESN.P3` — a failed low-level call produces the same rejection

## UNIT-TEST-SM-MANAGER-PROXY-3-XKZ0BK

State restoration

- Setup: Call `executeStateTransition` with a valid `encodedState`, with truncated bytes and with a differently shaped encoding, then again with a valid state.
- Oracle: A valid state is restored through `stateMachineImplementation.setState`, so the result matches a direct run from those bytes; a malformed or incompatible encoding reverts in `setState`, and the next valid call returns the same result as on a fresh machine.
- Specification: [`INV-SM-2-0FTJ2T` (getState/\_setState exact inverses)](../../../../../specification/protocol-model/state-machines.md#inv-sm-2-0ftj2t)
- Specification tests: [`INV-SM-2-0FTJ2T.T1`](../../../../../specification/protocol-model/state-machines.md#inv-sm-2-0ftj2t.t1)

- [ ] `UNIT-TEST-SM-MANAGER-PROXY-3-XKZ0BK.P1` — Valid encodings restore exactly
- [ ] `UNIT-TEST-SM-MANAGER-PROXY-3-XKZ0BK.P2` — malformed encodings reject and do not contaminate later calls
- [ ] `UNIT-TEST-SM-MANAGER-PROXY-3-XKZ0BK.P3` — incompatible encodings reject and do not contaminate later calls

## UNIT-TEST-SM-MANAGER-PROXY-4-C2TN34

Forwarded interface semantics

- Setup: Compare `executeStateTransition` outputs with direct `setState`, `stateTransition` and `getState` calls on `stateMachineImplementation` for the same inputs and for different `channelId` values.
- Oracle: The proxy returns the implementation's success flag, state bytes and `Message[]` unchanged, and `channelId` does not affect the result because every channel shares one implementation.
- Specification: [`REQ-SM-9-QK86SJ` (A conforming state machine MUST provide the complete interface above)](../../../../../specification/protocol-model/state-machines.md#req-sm-9-qk86sj)
- Specification tests: [`REQ-SM-9-QK86SJ.T1`](../../../../../specification/protocol-model/state-machines.md#req-sm-9-qk86sj.t1)

- [ ] `UNIT-TEST-SM-MANAGER-PROXY-4-C2TN34.P1` — The proxy forwards canonical inputs/outputs to the configured implementation without introducing a second state-machine meaning
