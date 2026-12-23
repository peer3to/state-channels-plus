# NetworkRpcRouter.ts

> **Source:** [src/rpc/router/NetworkRpcRouter.ts](../../../../../../../src/rpc/router/NetworkRpcRouter.ts)

## Requirements

- [`REQ-RPC-5-CV1R1Y` (Resource bounds)](../../../../../specification/peer-communication/rpc.md#req-rpc-5-cv1r1y)
  Partial: Enforcement covers only declared disposable notifications. Required work remains observable above budget ([`OQ-6-4JPNE5` (P2P gossip rate limiting)](../../../../../specification/open-questions.md#oq-6-4jpne5)).
- [`REQ-RPC-2-SZDTTM` (Request lifecycle)](../../../../../specification/peer-communication/rpc.md#req-rpc-2-szdttm)
- [`REQ-RPC-6-E60S4J` (Ordered ingress verification)](../../../../../specification/peer-communication/rpc.md#req-rpc-6-e60s4j)
- [`REQ-RPC-7-9CBSHK` (Guard semantics)](../../../../../specification/peer-communication/rpc.md#req-rpc-7-9cbshk)

Invalid envelopes count as optional receive demand before the existing refusal. Both directions of an active handshake retain critical accounting through the final acknowledgment. Guard replay preserves pre-proof receipt and uses the verified class for execution and the reply.

## UNIT-TEST-NETWORK-RPC-ROUTER-1-XKT6DT

Network router ownership and shared receive forwarding.

- Setup: Hold finalization on one side of a live reconnect. Exercise participants and a spectator on authenticated sockets. Actual SDK services, loopback, real provider WebRTC channel, and a real `ws` socket pair whose SDK-side transport is closed while the socket still emits a received frame.
- Oracle: Each network copy is counted once. A deferred participant request executes once as critical and its reply stays critical. Guest confirmations and late acknowledgments spend optional credit. One router and unchanged results, normalized frames and pending counts; `onRpc` drops a frame on a closed transport before the size bound, dispatch or logging. Existing peer-boundary families retain byte-limit, timeout, foreign-response and retirement obligations.

- [x] `UNIT-TEST-NETWORK-RPC-ROUTER-1-XKT6DT.P1` — A real SDK manager owns exactly one router shared by network services and loopback, and a self request leaves no pending entry
- [x] `UNIT-TEST-NETWORK-RPC-ROUTER-1-XKT6DT.P2` — Real WebRTC string, Buffer and Uint8Array frames normalize to the same UTF-8 text; unknown responses leave unrelated pending work unchanged
- [x] `UNIT-TEST-NETWORK-RPC-ROUTER-1-XKT6DT.P4` — A request frame emitted by a closing socket after its transport closed reaches `onRpc` once and is dropped: no service dispatch, no verbose or error log line, no pending request
- [x] `UNIT-TEST-NETWORK-RPC-ROUTER-1-XKT6DT.P5` — Account for unauthenticated bytes before guard refusal, retaining the ordinary close consequence
- [x] `UNIT-TEST-NETWORK-RPC-ROUTER-1-XKT6DT.P6` — A real challenge and its signed reply each spend one critical send and one critical receipt
- [x] `UNIT-TEST-NETWORK-RPC-ROUTER-1-XKT6DT.P7` — counts the UTF-8 bytes of a malformed envelope once before closing the connection
- [x] `UNIT-TEST-NETWORK-RPC-ROUTER-1-XKT6DT.P8` — counts oversized receipts once before closing the connection
- [x] `UNIT-TEST-NETWORK-RPC-ROUTER-1-XKT6DT.P9` — keeps both acknowledgments critical when one peer authenticates before sending
- [x] `UNIT-TEST-NETWORK-RPC-ROUTER-1-XKT6DT.P10` — charges deferred participant dispute execution and its reply as critical after proof
- [x] `UNIT-TEST-NETWORK-RPC-ROUTER-1-XKT6DT.P11` — charges a participant dispute request and reply as critical
- [x] `UNIT-TEST-NETWORK-RPC-ROUTER-1-XKT6DT.P12` — charges a participant spectate request and reply as critical
- [x] `UNIT-TEST-NETWORK-RPC-ROUTER-1-XKT6DT.P13` — charges an authenticated guest block confirmation as optional
- [x] `UNIT-TEST-NETWORK-RPC-ROUTER-1-XKT6DT.P14` — charges an acknowledgment received from an authenticated guest as optional
