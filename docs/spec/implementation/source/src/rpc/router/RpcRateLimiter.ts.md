# RpcRateLimiter.ts

> **Source:** [src/rpc/router/RpcRateLimiter.ts](../../../../../../../src/rpc/router/RpcRateLimiter.ts)

## Requirements

- [`REQ-RPC-5-CV1R1Y` (Resource bounds)](../../../../../specification/peer-communication/rpc.md#req-rpc-5-cv1r1y)
  Partial: A pause preserves whether each optional balance was depleted. A recovered identity can still give up its slot while optional admission is paused. `beginExecution` counts invocations. Shared block tasks spend overhead and runtime credit at scheduling. The runtime adds the independently sized execution allowance to all participant shares. Critical concurrency counts actual starts, including excess required work. Queued processing and stored merges record separate elapsed times. VM, proof and signature costs have no calibrated bounds ([`OQ-6-4JPNE5` (P2P gossip rate limiting)](../../../../../specification/open-questions.md#oq-6-4jpne5)).

## UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE

Check admission, persistence and resource isolation across identity and capacity changes.

- Setup: Supply monotonic timestamps, opaque connection identities, wallet addresses and fixed or adaptive budgets. Hold a handler across refill. Schedule shared work before spending participant credit and overlap two tasks through rejection. Include five authenticated addresses, coincident arrivals, sustained refill, a smaller guest burst, invalid shared credit and unsafe totals.
- Oracle: Compare each decision, release and aggregate count to the available balances. No refused stage spends credit, and no later refusal refunds a completed stage. Cancelled or delayed starts cannot inflate active occupancy. Refilling shared credit leaves participant allowances available.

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
- [x] `UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P22` — charges scheduled block work to overhead while preserving each participant allowance
- [x] `UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P23` — observes overlapping required block work through rejection and releases both slots
- [x] `UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P24` — shares critical occupancy with handlers and leaves disposable execution independent
- [x] `UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P25` — fits a handshake and two coincident confirmation bursts before sustaining four blocks per second
- [x] `UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P26` — refills shared execution independently while protecting the last participant credit
- [x] `UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P27` — rejects a shared execution rate with no refill
- [x] `UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P28` — rejects an unsafe aggregate even when each execution budget is a safe integer
- [x] `UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P29` — counts overlap only at start when a scheduled merge outlives the receiving handler
- [x] `UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P30` — reports a guest call larger than the shared burst without spending participant credit
- [x] `UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P31` — allows a new participant during a pause when the previous identity has fully recovered
