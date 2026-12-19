# RpcProxyTypes.test.ts

Test file: [test/rpc/RpcProxyTypes.test.ts](../../../../../../test/rpc/RpcProxyTypes.test.ts)

## Overview

Compile-time checks independently reject concrete roots missing startup or disposal.
A service can assign a cost to a one-way notification. Adding a request method to the same
declaration must fail type checking.

The suite exercises actual SDK-owned components and connections. Each declaration checks its named outcome through the production implementation; shared setup and fault controls live in fixtures.

## Tests

- `reads a mutable peer service context when the captured method is called`: UNIT-TEST-RPC-PROXY-1-R74W81.P1
- `preserves bound arguments results void acknowledgement and explicit sends`: UNIT-TEST-RPC-PROXY-1-R74W81.P2
- `keeps runtime proxy roots non-thenable`: UNIT-TEST-RPC-PROXY-1-R74W81.P3
- `rejects unrelated roots and cross-category router transport and service types`: UNIT-TEST-RUNTIME-SERVICE-1-WH4SSY.P3, UNIT-TEST-ROOT-DISPOSAL-1-NMS66W.P6, UNIT-TEST-ARPC-SERVICE-1-S4T98Z.P30

The bound-type fixture also checks concrete remote handles, assignment to the common-root handle type, and rejection of domain services absent from that type.
