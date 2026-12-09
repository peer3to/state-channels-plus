# MembershipService.ts

> **Source:** [src/stateManager/membership/MembershipService.ts](../../../../../../../src/stateManager/membership/MembershipService.ts)

## Requirements

- [`REQ-SDK-ARCH-1-RB8R22` (Explicit ownership)](../../../../../specification/runtime/sdk.md#req-sdk-arch-1-rb8r22)
- [`REQ-TJOIN-3-DCZKS6` (Verified synchronization and membership)](../../../../../specification/peer-communication/targeted-channel-join.md#req-tjoin-3-dczks6)
- [`REQ-GOSSIP-4-J5Z4DF` (Eligible transport contribution)](../../../../../specification/peer-communication/block-gossip.md#req-gossip-4-j5z4df)
- [`REQ-AUTH-5-BQG9AG` (Post-authentication engagement follows the local lifecycle)](../../../../../specification/peer-communication/synchronization.md#req-auth-5-bqg9ag)
- [`REQ-DISPUTE-PIPE-8-BVR8XV` (Dispute admission orders block signatures)](../../../../../specification/disputes/dispute-processing.md#req-dispute-pipe-8-bvr8xv)
- [`REQ-LIF-10-QR8NQ9` (Terminal runtime departure)](../../../../../specification/settlement/lifecycle.md#req-lif-10-qr8nq9)
- [`REQ-JOINSIG-1-D5P6WP` (Pinned-state authorization)](../../../../../specification/peer-communication/join-authorization.md#req-joinsig-1-d5p6wp)
- [`REQ-MSGSTORE-1-6ME9D7` (Content-addressed store with tip tracking)](../../../../../specification/storage/message-blocks.md#req-msgstore-1-6me9d7)
- [`INV-MEMBERSHIP-PENDING-1-2H1T75` (Submitted joins are locally pending before acknowledgement)](../../../../../specification/peer-communication/join-authorization.md#inv-membership-pending-1-2h1t75)
- [`REQ-MIRROR-6-0WSB4V` (Replicated channel state is read from the chain, proven when the light client…)](../../../../../specification/enforcement/local-mirror.md#req-mirror-6-0wsb4v)
- [`REQ-MIRROR-7-W4ADP7` (A chain read that gets no answer is no verdict)](../../../../../specification/enforcement/local-mirror.md#req-mirror-7-w4adp7)
- [`REQ-FP-10-P8EG4H` (A recorded slash MUST stay recorded while its participant stays in the channel)](../../../../../specification/disputes/fraud-proofs.md#req-fp-10-p8eg4h)

## UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF

Source eligibility and membership facts

- Setup: Hold, fail or race the pinned chain membership read and its log recovery; deliver join events, slashes and snapshots; read membership for real and absent sources. For consolidation, exercise the membership owner and the join-observation, snapshot-departure and expiry/drop caller boundaries with a real signer locally pending, pending only on chain, seated only on chain, or absent from both chain sets; ask a join-signature responder whose local view lists the signer, or does not list its own landed join yet; handle, or never handle, a joiner's inbound event and a later snapshot that consumes it, whether it is in the threshold set
- Oracle: Consolidated membership reads preserve the join-observation timing and direct-chain semantics without new caches or outage fallback: `isSignerPendingAtLastPendingSetChange` reads the chain's pending set pinned at the latest block of an inbound-messages or snapshot event this peer handled (false before any, and undefined with a warning when no read answers, which the join check past the authorization deadline answers with a recheck while the chain lists the signer; a failed pinned read goes on to the read at the newest fully handled block and then to the chain membership synchronization at the head block, which moves the pin there when it succeeds, leaves it when its head read fails or its run cannot be recovered, and rejects when a handler fails), `observePendingSetChangedAt` only moves that block forward, `isSignerPendingOnChain` reads the chain's pending set alone, `isSignerOnChain` reads the chain's seated and pending sets, and `isSignerInThresholdSet` reads the chain's threshold set alone. Cached hits make no read; one refresh is shared by concurrent misses; a slash cannot be undone by an older result; a chain search that does not return a needed log returns `false`; a failed chain read or local application rejects; reset clears every cached set

- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P15` — a slash observed during a held refresh cannot be undone by its older result
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P16` — a committed off-chain addition during refresh is eligible when the chain result misses it
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P17` — an unseen slash does not force a read on an existing positive cache hit
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P20` — current membership is an O(1) cached hit with no chain or VM reads
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P21` — equivalent address casing uses the same cached identity
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P22` — an unknown source refreshes once and remains absent
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P25` — reset removes both cached sets until a verified chain refresh
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P26` — a delivered join event makes a pending-only sender a cache hit
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P30` — publishing a real snapshot preserves unconsumed pending JOINs and performs no membership read
- [ ] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P31` — concurrent cache misses share one refresh and decide from chain membership
- [ ] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P32` — unavailable inbound recovery leaves cached membership unchanged and does not blacklist the source
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P33` — the storage-clear event clears chain and off-chain eligibility and keeps every known slash
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P34` — an unopened channel refresh on a fresh runtime has no eligible source
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P52` — a snapshot participant missing from the cache while a JOIN is pending is admitted by the refresh, with no spectate sync and no blacklist, even when its sync would fail
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P67` — a local diamond failure while the refresh applies a slash log it recovered from the chain rejects the refresh with that failure, not `false`
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P68` — a local diamond failure while the refresh applies an inbound log it recovered from the chain rejects the refresh with that failure, not `false`
- [ ] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P69` — a failed secondary pending-set read in the apply step (the pinned set does not list the signer) rejects the refresh instead of returning `false`; kept by engineer decision (2026-10-10), RPC redundancy is planned

- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P70` — join observation stays absent while the chain lists a pending join whose inbound event the joiner has not handled; no early force-join counters
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P71` — join observation starts force-join counters when the pending set pinned at the last handled event lists the signer
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P72` — departure protection reads the chain's pending set even though the joiner handled its JOIN's inbound event
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P73` — departure protection finds no local pending signer, reads the chain's pending set, confirms it pending on chain and does not declare departure
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P74` — departure protection's pending lookup (`isSignerPendingOnChain`) answers false for a real signer that neither the pinned nor the head pending set lists
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P75` — the direct-chain lookup of the expiry/drop checks (`isSignerOnChain`) answers true for a real peer seated on chain with no pending entry
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P76` — the direct-chain lookup of the expiry/drop checks (`isSignerOnChain`) answers true for a real joiner pending on chain whose inbound event it has not handled
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P77` — the direct-chain expiry/drop check finds the signer in neither chain set and permits the existing expiry/drop decision
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P79` — `isSignerInThresholdSet` for a signer whose own landed join this node has not handled yet reads the chain's threshold set and answers `true`
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P80` — `isSignerPendingOnChain` reads the chain's pending set for a pending joiner that handled its JOIN's inbound event
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P81` — `isSignerInThresholdSet` asks the chain alone
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P82` — the pending lookup follows the last handled pending-set block: before the JOIN's block it lists nothing, at it the JOIN, and an older event handled later does not move the pin back
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P83` — a JOIN that a later handled snapshot consumed is no longer pending at the pin
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P86` — a pinned read that fails at the pin moves the pin to the newest fully handled block (below the completed-block watermark) when that is later, and the join is observed there
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P88` — a pinned read that no step answers synchronizes the chain membership: the pin moves to the head block and the join is observed there
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P89` — the same lookup answers false at the head block when the chain no longer lists the signer, and the pin moves there
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P90` — an inbound block the node lacks is recovered through the handlers, which run at the head block's pin
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P91` — an inbound run that cannot be recovered leaves the pin and the join unobserved, with no second read at the unmoved pin, and the join check past the deadline arms its recheck
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P92` — a head block read of the synchronization that gets no answer leaves the pin, answers undefined and warns once for the pin over repeated checks
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P93` — a multicall of the synchronization that gets no answer leaves the pin, answers undefined and warns once for the pin over repeated checks
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P94` — a handler failure inside the synchronization rejects the lookup and is not taken as a failed read
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P95` — a failed read at the block below the watermark goes on to the synchronization, which answers at the head block
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P96` — a readable pin is answered by the read at the pin and makes no synchronization read
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P97` — two lookups at once over a discarded pin share one synchronization
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P98` — a pinned pending-set read that no step answers (the synchronization gets no answer either) answers undefined and warns, and the join check does not reject
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P99` — a join check past the authorization deadline whose pinned read failed and whose synchronization got no answer arms a recheck, and the next check observes the join
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P100` — a pinned read that keeps failing with no later fully handled block and no synchronization answer answers undefined and warns once for that pin
- [x] `UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P101` — the storage-clear event keeps a source slashed whose slash the node handled
