# IsForkDisputedService.ts

> **Source:** [src/rpc/network/services/isForkDisputedService/IsForkDisputedService.ts](../../../../../../../../../src/rpc/network/services/isForkDisputedService/IsForkDisputedService.ts)

## Requirements

- [`REQ-DACK-1-ESEGGG` (One round per fork per peer pair)](../../../../../../../specification/peer-communication/dispute-acknowledgment.md#req-dack-1-eseggg)
- [`REQ-DACK-2-MJZENJ` (Bilateral records)](../../../../../../../specification/peer-communication/dispute-acknowledgment.md#req-dack-2-mjzenj)

## UNIT-TEST-IS-FORK-DISPUTED-SERVICE-1-8DQFCE

Round semantics

- Setup: Run rounds normally, duplicate in both directions, across reconnects, with confirming/refusing/silent peers
- Oracle: One round per fork per pair; duplicates violate; records survive churn; refusal/silence counts one close

- [ ] `UNIT-TEST-IS-FORK-DISPUTED-SERVICE-1-8DQFCE.P1` — normal round bilateral records
- [x] `UNIT-TEST-IS-FORK-DISPUTED-SERVICE-1-8DQFCE.P2` — duplicate request violation
- [ ] `UNIT-TEST-IS-FORK-DISPUTED-SERVICE-1-8DQFCE.P3` — record survives reconnect
- [ ] `UNIT-TEST-IS-FORK-DISPUTED-SERVICE-1-8DQFCE.P4` — refusal strike
- [ ] `UNIT-TEST-IS-FORK-DISPUTED-SERVICE-1-8DQFCE.P6` — duplicate answer violation
- [x] `UNIT-TEST-IS-FORK-DISPUTED-SERVICE-1-8DQFCE.P7` — timeout strike and reconnection
