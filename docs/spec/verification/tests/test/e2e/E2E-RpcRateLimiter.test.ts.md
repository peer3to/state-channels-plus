# E2E-RpcRateLimiter.test.ts

Test file: [test/e2e/E2E-RpcRateLimiter.test.ts](../../../../../../test/e2e/E2E-RpcRateLimiter.test.ts)

## Overview

Two senders each spend their execution allowance on one affordable notification. Each second delivery exhausts the balance without exceeding the burst. The custom RPC root declares one disposable notification. Two connected peers exercise exact UTF-8 send cost, receive refusal, execution refusal, self-delivery and continued request settlement. Three peers exchange a real block above both critical byte limits. Every stored signer set must include the author and the two confirming peers. A rejected request must release its slot before a later successful call. A rotation of six authors exercises simultaneous optional overload on every receiver while checking all six signature sets on every peer. The recovery case drives the actual host capacity input on both peers, checks request delivery while optional work is paused and verifies only the fresh notification arrives after refill.

## Tests

- `delivers a best-effort frame exactly at the UTF-8 send bound and drops the larger copy`: INTEGRATION-TEST-RPC-7-WNN0CC.P1
- `refuses an oversized optional receipt while preserving the next reply on the same connection`: INTEGRATION-TEST-RPC-7-WNN0CC.P2, REQ-RPC-5-CV1R1Y.T1.P12
- `skips over-budget execution without blocking loopback or a remote request`: INTEGRATION-TEST-RPC-7-WNN0CC.P3, REQ-RPC-5-CV1R1Y.T1.P13
- `finalizes with all three signatures despite optional drops and over-budget confirmations`: INTEGRATION-TEST-RPC-7-WNN0CC.P4, REQ-RPC-5-CV1R1Y.T1.P14
- `releases execution occupancy after a rejected peer request`: INTEGRATION-TEST-RPC-7-WNN0CC.P5
- `finalizes a six-peer rotation while every participant exceeds optional execution credit`: INTEGRATION-TEST-RPC-7-WNN0CC.P6
- `resumes disposable traffic on the same session after capacity returns without replaying a drop`: INTEGRATION-TEST-RPC-7-WNN0CC.P7, REQ-RPC-5-CV1R1Y.T1.P4
- `admits each sender at its execution bound and drops the next affordable notification`: INTEGRATION-TEST-RPC-7-WNN0CC.P8, REQ-RPC-5-CV1R1Y.T1.P3, REQ-RPC-5-CV1R1Y.T1.P10, REQ-RPC-5-CV1R1Y.T1.P11
