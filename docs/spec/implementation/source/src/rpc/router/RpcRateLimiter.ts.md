# RpcRateLimiter.ts

> **Source:** [src/rpc/router/RpcRateLimiter.ts](../../../../../../../src/rpc/router/RpcRateLimiter.ts)

## Requirements

- [`REQ-RPC-5-CV1R1Y` (Resource bounds)](../../../../../specification/peer-communication/rpc.md#req-rpc-5-cv1r1y)
  Partial: `beginExecution` observes required work at invocation granularity. Downstream VM, proof and signature costs have no calibrated bounds ([`OQ-6-4JPNE5` (P2P gossip rate limiting)](../../../../../specification/open-questions.md#oq-6-4jpne5)).

## UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE

Check admission, persistence and resource isolation across identity and capacity changes.

- Setup: Supply monotonic timestamps, opaque connection identities, wallet addresses and fixed or adaptive budgets. Hold a handler across refill.
- Oracle: Compare each decision, release and aggregate count to the available balances. No refused stage spends credit, and no later refusal refunds a completed stage.

- [x] `UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P1` — admits an exact burst and recovers only after sufficient elapsed time
- [x] `UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P2` — reports indivisible oversize demand without spending either balance
- [x] `UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P3` — preserves the final participant share after other peers and handshake traffic spend theirs
- [x] `UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P4` — shares an address balance across overlapping transports and role changes
- [x] `UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P5` — carries spending before proof into the verified account exactly once
- [x] `UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P6` — combines guest demand without consuming participant credit
- [x] `UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P7` — refuses new identities until a depleted record has recovered
- [x] `UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P8` — keeps optional execution occupied across refill until its handler settles
- [x] `UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P9` — retains mandatory execution after exhausting its observation allowance
- [x] `UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P10` — keeps receive bytes spent when optional execution is refused
- [x] `UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P11` — records excess in observation mode without suppressing the invocation
- [x] `UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P12` — rejects a profile that cannot track its supported participants
- [x] `UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P13` — scales optional bandwidth to the tightest resource without reducing critical capacity
- [x] `UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P14` — clamps reduced balances and grows one step per interval without refunding spend
- [x] `UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P15` — pauses optional work when an adaptive sample expires
- [x] `UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P16` — allows recovery when successive samples arrive just after the growth interval
- [x] `UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P17` — carries the full reconnect debit onto an already depleted address
- [x] `UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P18` — keeps depleted identities through a paused sampling window
- [x] `UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P19` — transfers only actual provisional spend when the guest ceiling changes
- [x] `UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P20` — rejects a sampling deadline that cannot accommodate the growth interval
- [x] `UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P21` — recovers a disposable handler after a temporary execution deficit
