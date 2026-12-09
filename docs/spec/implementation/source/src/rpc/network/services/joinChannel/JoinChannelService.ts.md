# JoinChannelService.ts

> **Source:** [src/rpc/network/services/joinChannel/JoinChannelService.ts](../../../../../../../../../src/rpc/network/services/joinChannel/JoinChannelService.ts)

## Requirements

- [`INV-JOINSIG-1-JX5EC4` (Identity triple-binding)](../../../../../../../specification/peer-communication/join-authorization.md#inv-joinsig-1-jx5ec4)
- [`REQ-JOINSIG-1-D5P6WP` (Pinned-state authorization)](../../../../../../../specification/peer-communication/join-authorization.md#req-joinsig-1-d5p6wp)
- [`REQ-JOINSIG-2-RR2G4Q` (All-or-nothing unanimity)](../../../../../../../specification/peer-communication/join-authorization.md#req-joinsig-2-rr2g4q)
- [`REQ-JOINSIG-3-VAGFVD` (Refusal is penalty-free)](../../../../../../../specification/peer-communication/join-authorization.md#req-joinsig-3-vagfvd)
- [`REQ-ID-3-KR0BE3` (Confined signing authority)](../../../../../../../specification/protocol-model/identity.md#req-id-3-kr0be3)
- [`REQ-MSG-10-7JS45Q` (Joining MUST carry the joiner's signature plus the full threshold set's…)](../../../../../../../specification/settlement/cross-layer-messages.md#req-msg-10-7js45q)

## UNIT-TEST-JOIN-CHANNEL-SERVICE-1-32GSQS

Collector unanimity

- Setup: Collect with responsive/silent/erroring/wrong-signer/unreachable members, two failing members in one collection, one member whose handshake completes inside the reachability grace, and deadline pressure
- Oracle: Only full unanimity assembles; every failure mode fails whole; requests never outlive the join deadline; a failed collection is one `JoinCollectionError` raised after every member's outcome is in, naming each failed member with its reason; an unreachable-member failure names every threshold member with no transport; a member reachable within the grace joins the unanimous set; a handshake that leaves another member unreachable does not end the grace

- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-1-32GSQS.P1` — unanimous success
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-1-32GSQS.P2` — single silent member
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-1-32GSQS.P3` — preflight unreachable
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-1-32GSQS.P4` — deadline-bounded timeout
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-1-32GSQS.P5` — self-collection-only guard
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-1-32GSQS.P6` — single erroring member
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-1-32GSQS.P7` — single wrong-signer member
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-1-32GSQS.P8` — on-chain-slashed member excluded from collection
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-1-32GSQS.P9` — deadline at or before collector time rejects before signature requests
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-1-32GSQS.P10` — pending threshold member without a transport fails preflight
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-1-32GSQS.P11` — returned snapshot and fork pins equal the collector's current chain view
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-1-32GSQS.P13` — with `JOIN_CHANNEL_DEADLINE_SECONDS` configured, a prepared first-join confirmation carries `deadlineTimestamp` equal to the chain time read during preparation plus that lifetime
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-1-32GSQS.P14` — a snapshot post that lands after the collector pinned the snapshot and before any countersigner reads the chain: every member refuses the earlier pin, the collection is collected once more, and the returned pin is the moved snapshot's
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-1-32GSQS.P15` — a threshold member whose handshake completes while the collector waits through the reachability grace: the collection waits, then assembles every countersignature
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-1-32GSQS.P16` — a handshake during the reachability grace that leaves another threshold member unreachable: the collection keeps waiting and requests no signature until that member is reachable
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-1-32GSQS.P17` — one wrong-signer member and one erroring member in one collection: one `JoinCollectionError` names both members, each with its reason and detail
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-1-32GSQS.P18` — the snapshot moves again while the second round is held at its threshold read: the collection fails with every member's refusal of the second pin, each member was asked twice, and no third round runs
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-1-32GSQS.P19` — the collector's second snapshot read fails after its members refused the pin: the collection fails with the first round's refusals and each member was asked once
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-1-32GSQS.P20` — a failed collection on an unchanged snapshot is not collected again: each member was asked once

## UNIT-TEST-JOIN-CHANNEL-SERVICE-2-834WFZ

Responder validation chain

- Setup: Request signatures with each binding/authority violated and fully valid, with the pin of the on-chain snapshot, of an earlier snapshot, of a snapshot the chain has not got and with no pin, with the member's chain snapshot read failing, with a threshold member's chain calls and block reads held, with a member whose local view does not list its own landed join yet, and with deadlines around the responder's own clock second
- Oracle: Only fully bound, in-threshold requests pinned to the on-chain snapshot are signed, over the encoded join with the pinned snapshot hash; failures are penalty-free errors; `signJoinRequest` checks the deadline against `Clock.getTimeInSeconds()` and reads the chain's threshold set

- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-2-834WFZ.P1` — all triple-binding violations
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-2-834WFZ.P3` — exact and expired deadline boundaries
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-2-834WFZ.P4` — non-member authority
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-2-834WFZ.P5` — valid countersign byte-exactness
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-2-834WFZ.P6` — missing authenticated peer address
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-2-834WFZ.P7` — signed-join decode failure
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-2-834WFZ.P8` — valid signature from the wrong embedded signer
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-2-834WFZ.P9` — authenticated requester differs from the participant
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-2-834WFZ.P10` — malformed participant signature
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-2-834WFZ.P11` — wrong channel
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-2-834WFZ.P12` — exact responder deadline (the responder's local clock second) accepted
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-2-834WFZ.P13` — deadline after boundary rejected
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-2-834WFZ.P16` — validation refusal keeps the session usable for retry
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-2-834WFZ.P17` — after the snapshot moved, a join pinned to the earlier snapshot is refused and the same join pinned to the moved snapshot is signed
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-2-834WFZ.P19` — a threshold member whose local view does not list its own landed join yet confirms membership on chain and signs
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-2-834WFZ.P20` — a pin for a snapshot the chain has not got is refused
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-2-834WFZ.P21` — a request without a snapshot pin is refused
- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-2-834WFZ.P22` — a member whose chain snapshot read fails gives no countersignature

## UNIT-TEST-JOIN-CHANNEL-SERVICE-32-BQYC6G

Join balance admission

- Setup: A real signed zero balance invokes the receiver service; the exact join balance error and actual blacklist side effect are observed.
- Oracle: Each variation below states its observable result; preserve all unrelated stored state and lifecycle policy.

- [x] `UNIT-TEST-JOIN-CHANNEL-SERVICE-32-BQYC6G.P1` — rejects a signed zero balance and blacklists the requesting joiner
