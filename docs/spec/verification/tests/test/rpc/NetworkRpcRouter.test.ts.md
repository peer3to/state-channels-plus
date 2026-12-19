# NetworkRpcRouter.test.ts

Test file: [test/rpc/NetworkRpcRouter.test.ts](../../../../../../test/rpc/NetworkRpcRouter.test.ts)
Exercises: [NetworkRpcRouter](../../../../implementation/source/src/rpc/router/NetworkRpcRouter.ts.md)

## Overview

Uses actual SDK roots and a real WebRTC provider to check one router per manager and shared normalized ingress. Live sessions exercise dispute and spectate replies, guest accounting and guard replay after a delayed handshake. Observers delegate to production ingress; they implement no routing.

The closed-transport case wraps the real SDK host's router in a real `ws` socket pair through a `LocalTransport`, closes that transport (the server socket is then `CLOSING`), and makes the socket emit a serialized `initHandshakeService` request, as `ws` still does for frames it already received. The oracles: `onRpc` ran once, the service's `runRPC` never ran, the manager logger wrote no verbose or error line, and the router has no pending request.

The disposed-manager case links a `LocalTransport` on a real socket pair, calls the manager's
`dispose()` without awaiting it, and asserts in the same tick that the manager reports disposed and
the transport is closed. It then links a second transport after the cut and registers it as the
local discovery does: the registration closes it and its socket, the socket's `send` is never called,
an inbound request never reaches the service's `runRPC` and the router has no pending request.

A protected request sent before authentication spends receive bytes without starting a handler.
A local WebSocket pair with a network transport on each end exercises the real challenge signer,
the reply path and pending request removal against one runtime's counters.
The two-way exchange also covers the final acknowledgment sent after one side has authenticated.
Invalid envelopes and oversized receipts each count once before the ordinary close, with no execution charge.

## Tests

- `gives the real SDK manager one router shared by services and loopback`: UNIT-TEST-NETWORK-RPC-ROUTER-1-XKT6DT.P1
- `converts WebRTC strings Buffer and Uint8Array before router ingress`: UNIT-TEST-NETWORK-RPC-ROUTER-1-XKT6DT.P2
- `drops network frames on a closed transport before dispatch or logging`: UNIT-TEST-NETWORK-RPC-ROUTER-1-XKT6DT.P4, REQ-RPC-6-E60S4J.T1.P12
- `ignores internal messages after close at both receive entry points`: UNIT-TEST-RUNTIME-RPC-ROUTER-1-C1MH7M.P18
- `closes registered unauthenticated transports when its manager is disposed`: UNIT-TEST-PROFILE-DISPOSAL-1-HPXAWA.P1
- `a disposed manager closes a late transport at registration and drops its inbound frames`: REQ-SDK-ARCH-2-QBZAT8.T1.P3
- `charges receipt but no execution when authentication guards refuse a request`: UNIT-TEST-NETWORK-RPC-ROUTER-1-XKT6DT.P5, UNIT-TEST-ARPC-SERVICE-1-S4T98Z.P29
- `accounts for a signed challenge and correlated reply in the critical class`: UNIT-TEST-NETWORK-RPC-ROUTER-1-XKT6DT.P6, UNIT-TEST-ARPC-ROUTER-1-459EX2.P29, UNIT-TEST-ATRANSPORT-1-7DGX9R.P14
- `counts the UTF-8 bytes of a malformed envelope once before closing the connection`: UNIT-TEST-NETWORK-RPC-ROUTER-1-XKT6DT.P7
- `counts oversized receipts once before closing the connection`: UNIT-TEST-NETWORK-RPC-ROUTER-1-XKT6DT.P8
- `keeps both acknowledgments critical when one peer authenticates before sending`: UNIT-TEST-NETWORK-RPC-ROUTER-1-XKT6DT.P9
- `charges deferred participant dispute execution and its reply as critical after proof`: UNIT-TEST-NETWORK-RPC-ROUTER-1-XKT6DT.P10
- `charges a participant dispute request and reply as critical`: UNIT-TEST-NETWORK-RPC-ROUTER-1-XKT6DT.P11
- `charges a participant spectate request and reply as critical`: UNIT-TEST-NETWORK-RPC-ROUTER-1-XKT6DT.P12
- `charges an authenticated guest block confirmation as optional`: UNIT-TEST-NETWORK-RPC-ROUTER-1-XKT6DT.P13
- `charges an acknowledgment received from an authenticated guest as optional`: UNIT-TEST-NETWORK-RPC-ROUTER-1-XKT6DT.P14
