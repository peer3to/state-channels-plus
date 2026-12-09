# RuntimeChainContext.ts

> **Source:** [src/evm/p2pRuntime/RuntimeChainContext.ts](../../../../../../../src/evm/p2pRuntime/RuntimeChainContext.ts)

## Requirements

- [`REQ-RUNTIME-1-RSM6MZ` (Transfer-safe boundary)](../../../../../specification/runtime/execution.md#req-runtime-1-rsm6mz)
- [`REQ-CHAINOBS-1-5JTHY8` (Ordered endpoint set)](../../../../../specification/runtime/chain-observation.md#req-chainobs-1-5jthy8)
- [`REQ-CHAINOBS-2-2NCSQ3` (One endpoint per request, with failover)](../../../../../specification/runtime/chain-observation.md#req-chainobs-2-2ncsq3)
- [`REQ-CHAINOBS-4-JA3YF8` (Application chain access over the same endpoint set)](../../../../../specification/runtime/chain-observation.md#req-chainobs-4-ja3yf8)
- [`REQ-LC-4-E29Y46` (The light client is on when the endpoint serves it)](../../../../../specification/runtime/light-client.md#req-lc-4-e29y46)
- [`REQ-LC-11-MTCBF9` (With the reads compared, each answer is checked against the endpoint's at its…)](../../../../../specification/runtime/light-client.md#req-lc-11-mtcbf9)
- [`REQ-LC-13-A4P3HJ` (The light client runs in a root of its own, one per participant, in the thread…)](../../../../../specification/runtime/light-client.md#req-lc-13-a4p3hj)
- [`REQ-LC-17-A7Y32V` (The application's precompiles run locally)](../../../../../specification/runtime/light-client.md#req-lc-17-a7y32v)

## UNIT-TEST-RUNTIME-CHAIN-CLEANUP-1-3H7PT8

Provider cleanup

- Setup: Real runtime construction and public cleanup.
- Oracle: The provider closes, has no listeners and permits repeated destruction.

- [x] `UNIT-TEST-RUNTIME-CHAIN-CLEANUP-1-3H7PT8.P3` — Cleanup without subscriptions
- [x] `UNIT-TEST-RUNTIME-CHAIN-CLEANUP-1-3H7PT8.P4` — Cleanup with a block subscription

## UNIT-TEST-RUNTIME-CHAIN-URLS-1-VRHEVW

Endpoint list resolution and startup

- Setup: Pure resolution of config values; real startup against private nodes behind cuttable proxies.
- Oracle: Resolved URLs equal the hand-written list in order; startup succeeds with one reachable endpoint and fails naming each when none is.

- [x] `UNIT-TEST-RUNTIME-CHAIN-URLS-1-VRHEVW.P1` — list unset
- [x] `UNIT-TEST-RUNTIME-CHAIN-URLS-1-VRHEVW.P2` — list empty
- [x] `UNIT-TEST-RUNTIME-CHAIN-URLS-1-VRHEVW.P3` — ordered list
- [x] `UNIT-TEST-RUNTIME-CHAIN-URLS-1-VRHEVW.P4` — invalid entry
- [x] `UNIT-TEST-RUNTIME-CHAIN-URLS-1-VRHEVW.P5` — one of two unreachable
- [x] `UNIT-TEST-RUNTIME-CHAIN-URLS-1-VRHEVW.P6` — none reachable, endpoints named without path or query
- [x] `UNIT-TEST-RUNTIME-CHAIN-URLS-1-VRHEVW.P7` — a silent endpoint does not delay startup
- [x] `UNIT-TEST-RUNTIME-CHAIN-URLS-1-VRHEVW.P8` — endpoint with a fragment rejected, named by scheme and host
- [x] `UNIT-TEST-RUNTIME-CHAIN-URLS-1-VRHEVW.P9` — endpoint with an out-of-range port rejected without its secret
- [x] `UNIT-TEST-RUNTIME-CHAIN-URLS-1-VRHEVW.P10` — startup over a malformed endpoint opens no node
- [x] `UNIT-TEST-RUNTIME-CHAIN-URLS-1-VRHEVW.P11` — invalid signing key opens no node
- [x] `UNIT-TEST-RUNTIME-CHAIN-URLS-1-VRHEVW.P12` — a `LOG_QUERY_MAX_BLOCKS` of zero or a fraction rejects startup and opens no node
- [x] `UNIT-TEST-RUNTIME-CHAIN-URLS-1-VRHEVW.P13` — `createRpcNodesProvider` called directly with no reachable endpoint rejects with `Chain access requires a reachable WebSocket provider at …`, naming every endpoint by scheme and host
