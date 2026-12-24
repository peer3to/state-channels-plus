# JoinCollectionError.ts

> **Source:** [src/rpc/network/services/joinChannel/JoinCollectionError.ts](../../../../../../../../../src/rpc/network/services/joinChannel/JoinCollectionError.ts)

## Requirements

- [`REQ-JOINSIG-2-RR2G4Q` (All-or-nothing unanimity)](../../../../../../../specification/peer-communication/join-authorization.md#req-joinsig-2-rr2g4q)
- [`REQ-TJOIN-5-Q795M7` (Phase-specific failure)](../../../../../../../specification/peer-communication/targeted-channel-join.md#req-tjoin-5-q795m7)

## UNIT-TEST-JOIN-COLLECTION-ERROR-1-W9DB6V

Collection failure report

- Setup: Fail a join collection with one unreachable member, with one erroring member, with one wrong-signer member, with one wrong-signer and one erroring member together, with one member that signs for another snapshot, and with such a member and an erroring one together
- Oracle: The error's name is `JoinCollectionError`; its message names every failed member by checksum address, each with its reason (`unreachable`, `no-answer`, `wrong-signer`, `other-snapshot`) and detail; it is a snapshot race, which is collected again, only when every failure is `other-snapshot`

- [x] `UNIT-TEST-JOIN-COLLECTION-ERROR-1-W9DB6V.P1` — one unreachable member after the reachability grace: the name and the message with the member, `unreachable` and its detail
- [x] `UNIT-TEST-JOIN-COLLECTION-ERROR-1-W9DB6V.P2` — one erroring member and one wrong-signer member: the name and the message with each member, its reason and its detail
- [x] `UNIT-TEST-JOIN-COLLECTION-ERROR-1-W9DB6V.P3` — every failure is `other-snapshot`: a snapshot race, which is collected again; after the last round the message names the member, `other-snapshot` and that it signed for another one
- [x] `UNIT-TEST-JOIN-COLLECTION-ERROR-1-W9DB6V.P4` — one `other-snapshot` member and one erroring member: no snapshot race, so no further round, and the message names both with their reasons
