# RpcRateLimiter.test.ts

Test file: [test/rpc/RpcRateLimiter.test.ts](../../../../../../test/rpc/RpcRateLimiter.test.ts)
Exercises: [RpcRateLimiter](../../../../implementation/source/src/rpc/router/RpcRateLimiter.ts.md)

## Overview

Exercises the real limiter with explicit time and two wallet addresses. Checks stage outcomes, live occupancy and aggregate counters, including shared block work through rejection, snapshots and concurrent handler admission. A synthetic minute exercises independent peer and shared credit with coinciding receive bursts. Admission counts exclude scheduling from concurrency. The samples describe spare capacity and do not measure device performance.

During a pause, a fully refilled address yields its slot to a new participant. A depleted address keeps its record.

## Tests

- `admits an exact burst and recovers only after sufficient elapsed time`: UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P1
- `reports indivisible oversize demand without spending either balance`: UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P2
- `preserves the final participant share after other peers and handshake traffic spend theirs`: UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P3
- `shares an address balance across overlapping transports and role changes`: UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P4
- `carries spending before proof into the verified account exactly once`: UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P5
- `combines guest demand without consuming participant credit`: UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P6
- `refuses new identities until a depleted record has recovered`: UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P7
- `keeps optional execution occupied across refill until its handler settles`: UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P8
- `retains mandatory execution after exhausting its observation allowance`: UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P9
- `keeps receive bytes spent when optional execution is refused`: UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P10
- `records excess in observation mode without suppressing the invocation`: UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P11
- `rejects a profile that cannot track its supported participants`: UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P12
- `scales optional bandwidth to the tightest resource without reducing critical capacity`: UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P13
- `clamps reduced balances and grows one step per interval without refunding spend`: UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P14
- `pauses optional work when an adaptive sample expires`: UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P15
- `allows recovery when successive samples arrive just after the growth interval`: UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P16
- `carries the full reconnect debit onto an already depleted address`: UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P17
- `keeps depleted identities through a paused sampling window`: UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P18
- `transfers only actual provisional spend when the guest ceiling changes`: UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P19
- `rejects a sampling deadline that cannot accommodate the growth interval`: UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P20
- `recovers a disposable handler after a temporary execution deficit`: UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P21
- `charges scheduled block work to overhead while preserving each participant allowance`: UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P22, REQ-RPC-5-CV1R1Y.T1.P16
- `observes overlapping required block work through rejection and releases both slots`: UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P23, REQ-RPC-5-CV1R1Y.T1.P19
- `shares critical occupancy with handlers and leaves disposable execution independent`: UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P24
- `fits a handshake and two coincident confirmation bursts before sustaining four blocks per second`: UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P25, REQ-RPC-5-CV1R1Y.T1.P17
- `refills shared execution independently while protecting the last participant credit`: UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P26
- `rejects a shared execution rate with no refill`: UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P27
- `rejects an unsafe aggregate even when each execution budget is a safe integer`: UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P28
- `counts overlap only at start when a scheduled merge outlives the receiving handler`: UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P29, REQ-RPC-5-CV1R1Y.T1.P18
- `reports a guest call larger than the shared burst without spending participant credit`: UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P30
- `allows a new participant during a pause when the previous identity has fully recovered`: UNIT-TEST-RPC-RATE-LIMITER-1-3GFTRE.P31
