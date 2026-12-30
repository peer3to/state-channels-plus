# P2pRuntimeHostRoot.ts

> **Source:** [src/rpc/internal/roots/P2pRuntimeHostRoot.ts](../../../../../../../../src/rpc/internal/roots/P2pRuntimeHostRoot.ts)

## Requirements

- [`REQ-RPC-9-8FFE6S` (Application host root)](../../../../../../specification/peer-communication/rpc.md#req-rpc-9-8ffe6s)
- [`REQ-RUNTIME-2-KBXKTG` (Ownership and ordering)](../../../../../../specification/runtime/execution.md#req-runtime-2-kbxktg)
- [`REQ-RUNTIME-3-VQXW59` (Lifecycle convergence)](../../../../../../specification/runtime/execution.md#req-runtime-3-vqxw59)
- [`REQ-RUNTIME-1-RSM6MZ` (Transfer-safe boundary)](../../../../../../specification/runtime/execution.md#req-runtime-1-rsm6mz)
- [`REQ-IX-8-FY54AV` (Execution equivalence)](../../../../../../specification/interactions.md#req-ix-8-fy54av)
- [`REQ-ID-3-KR0BE3` (Confined signing authority)](../../../../../../specification/protocol-model/identity.md#req-id-3-kr0be3)
- [`REQ-QSTORE-2-VYWJAQ` (Independent source allowances)](../../../../../../specification/storage/queue.md#req-qstore-2-vywjaq)
- [`REQ-SDK-ARCH-6-8DE4ER` (Chain spending is observable)](../../../../../../specification/runtime/sdk.md#req-sdk-arch-6-8de4er)
- [`REQ-MIRROR-4-YFM94G` (Local evaluation is funded and fails loudly)](../../../../../../specification/enforcement/local-mirror.md#req-mirror-4-yfm94g)
- [`REQ-ENFSM-1-DKJCY2` (Injected context, bounded gas)](../../../../../../specification/enforcement/execution-and-consumer.md#req-enfsm-1-dkjcy2)
- [`REQ-ENFSM-3-JZK0FB` (Genesis derivation)](../../../../../../specification/enforcement/execution-and-consumer.md#req-enfsm-3-jzk0fb)
- [`REQ-LC-8-BBYC51` (A participant follows the channel it has selected and its state machine contract)](../../../../../../specification/runtime/light-client.md#req-lc-8-bbyc51)
- [`REQ-LC-13-A4P3HJ` (The light client runs in a root of its own, one per participant, in the thread…)](../../../../../../specification/runtime/light-client.md#req-lc-13-a4p3hj)
- [`REQ-LC-17-A7Y32V` (The application's precompiles run locally)](../../../../../../specification/runtime/light-client.md#req-lc-17-a7y32v)
- [`REQ-SDK-ARCH-4-GTN7QN` (Execution isolation)](../../../../../../specification/runtime/sdk.md#req-sdk-arch-4-gtn7qn)
- [`REQ-LC-15-X13XBD` (A root that ends, does not start, reports an error or does not answer a ping in…)](../../../../../../specification/runtime/light-client.md#req-lc-15-x13xbd)
- [`REQ-LC-24-FWD539` (The whole storage of the state machine contract comes with the pushes)](../../../../../../specification/runtime/light-client.md#req-lc-24-fwd539)

## UNIT-TEST-P2P-RUNTIME-HOST-1-TJYWGM

Host protocol for [`INV-RUNTIME-1-AKRHAK` (Execution equivalence)](../../../../../../specification/runtime/execution.md#inv-runtime-1-akrhak) and [`REQ-RUNTIME-3-VQXW59` (Lifecycle convergence)](../../../../../../specification/runtime/execution.md#req-runtime-3-vqxw59)

- Setup: Drive the request surface inline and workered incl. readiness failures, disposal mid-flight, and signing requests
- Oracle: Equivalent behavior; readiness gates return; every request settles once

- [x] `UNIT-TEST-P2P-RUNTIME-HOST-1-TJYWGM.P1` — inline-SDK/inline-VM baseline
- [ ] `UNIT-TEST-P2P-RUNTIME-HOST-1-TJYWGM.P2` — disposal settlement
- [ ] `UNIT-TEST-P2P-RUNTIME-HOST-1-TJYWGM.P3` — signing confinement probes
- [x] `UNIT-TEST-P2P-RUNTIME-HOST-1-TJYWGM.P4` — event forwarding fidelity
- [x] `UNIT-TEST-P2P-RUNTIME-HOST-1-TJYWGM.P5` — delayed readiness in inline mode
- [x] `UNIT-TEST-P2P-RUNTIME-HOST-1-TJYWGM.P6` — readiness rejection cleanup in inline mode
- [x] `UNIT-TEST-P2P-RUNTIME-HOST-1-TJYWGM.P7` — inline-SDK/dedicated-VM mode
- [x] `UNIT-TEST-P2P-RUNTIME-HOST-1-TJYWGM.P8` — worker-SDK/inline-VM mode
- [x] `UNIT-TEST-P2P-RUNTIME-HOST-1-TJYWGM.P9` — worker-SDK/dedicated-VM mode
- [x] `UNIT-TEST-P2P-RUNTIME-HOST-1-TJYWGM.P10` — delayed readiness in worker mode
- [x] `UNIT-TEST-P2P-RUNTIME-HOST-1-TJYWGM.P11` — readiness rejection cleanup in worker mode
- [x] `UNIT-TEST-P2P-RUNTIME-HOST-1-TJYWGM.P12` — an uncaught error in the sdk thread surfaces as a host error and uploads main as well
- [x] `UNIT-TEST-P2P-RUNTIME-HOST-1-TJYWGM.P13` — a setup that fails releases its roots and application logger descendants while keeping the caller logger and its sibling active; after separate inline discovery cleanup, process crash-listener counts return to baseline

## INTEGRATION-TEST-RUNTIME-DETACHED-ERROR-1-5GWDEC

Detached contract-executor errors through the runtime port

- Setup: Build a real runtime whose dedicated contract-executor worker is a scripted entry (inline host through `HostContext.createContractExecutor`; sdk-worker host through an outer test worker entry), arm one failure after readiness, and keep calling
- Oracle: Exactly one `hostError` per arm, delivered through `onHostError`, with `eventLoopDelay` for a watchdog trip; the runtime still serves; disposal drains and the worker exits; no starvation retry

- [x] `INTEGRATION-TEST-RUNTIME-DETACHED-ERROR-1-5GWDEC.P1` — inline host: a contract-executor watchdog trip is one `hostError` with delay data and the worker keeps serving
- [x] `INTEGRATION-TEST-RUNTIME-DETACHED-ERROR-1-5GWDEC.P2` — sdk-worker host: a contract-executor watchdog trip is one `hostError` with delay data and the worker keeps serving
- [x] `INTEGRATION-TEST-RUNTIME-DETACHED-ERROR-1-5GWDEC.P3` — inline host: a contract-executor autonomous throw is one `hostError` and the worker keeps serving
- [x] `INTEGRATION-TEST-RUNTIME-DETACHED-ERROR-1-5GWDEC.P4` — sdk-worker host: a contract-executor autonomous throw is one `hostError` and the worker keeps serving
- [x] `INTEGRATION-TEST-RUNTIME-DETACHED-ERROR-1-5GWDEC.P5` — inline host: a contract-executor unhandled rejection is one `hostError` and the worker keeps serving
- [x] `INTEGRATION-TEST-RUNTIME-DETACHED-ERROR-1-5GWDEC.P6` — sdk-worker host: a contract-executor unhandled rejection is one `hostError` and the worker keeps serving

## UNIT-TEST-P2P-RUNTIME-HOST-32-V48CB1

Pre-deployment request dispatch

- Setup: Create a real port and host before deployComplete; each signer/hostRpc request returns the same request ID and Runtime is not ready before payload decode, while deploy signer reads succeed.
- Oracle: Each variation below states its observable result; preserve all unrelated stored state and lifecycle policy.

- [x] `UNIT-TEST-P2P-RUNTIME-HOST-32-V48CB1.P1` — rejects sendTransaction before deployment
- [x] `UNIT-TEST-P2P-RUNTIME-HOST-32-V48CB1.P2` — rejects callView before deployment
- [x] `UNIT-TEST-P2P-RUNTIME-HOST-32-V48CB1.P3` — rejects connectToChannel before deployment
- [x] `UNIT-TEST-P2P-RUNTIME-HOST-32-V48CB1.P4` — rejects cancelConnectToChannel before deployment
- [x] `UNIT-TEST-P2P-RUNTIME-HOST-32-V48CB1.P5` — rejects leaveChannel before deployment
- [x] `UNIT-TEST-P2P-RUNTIME-HOST-32-V48CB1.P6` — rejects joinLobby before deployment
- [x] `UNIT-TEST-P2P-RUNTIME-HOST-32-V48CB1.P7` — rejects leaveLobby before deployment
- [x] `UNIT-TEST-P2P-RUNTIME-HOST-32-V48CB1.P8` — rejects joinChannel before deployment
- [x] `UNIT-TEST-P2P-RUNTIME-HOST-32-V48CB1.P9` — rejects topUpBalance before deployment
- [x] `UNIT-TEST-P2P-RUNTIME-HOST-32-V48CB1.P10` — rejects collectJoinChannelConfirmation before deployment
- [x] `UNIT-TEST-P2P-RUNTIME-HOST-32-V48CB1.P11` — rejects getChannelStatus before deployment
- [x] `UNIT-TEST-P2P-RUNTIME-HOST-32-V48CB1.P12` — rejects setIsLeader before deployment
- [x] `UNIT-TEST-P2P-RUNTIME-HOST-32-V48CB1.P13` — rejects disconnectFromPeers before deployment
- [x] `UNIT-TEST-P2P-RUNTIME-HOST-32-V48CB1.P14` — rejects hostRpc before deployment
- [x] `UNIT-TEST-P2P-RUNTIME-HOST-32-V48CB1.P15` — allows deploy signer address reads before deployment

## UNIT-TEST-P2P-RUNTIME-HOST-33-W7YA4J

Local EVM call-gas wiring

- Setup: Start a host against a manager whose replay gas exceeds 0xffffff, inline and with a dedicated executor; then with a failing `getStateTransitionReplayGas`
- Oracle: The executor in each placement runs every call with `localEvmCallGasLimit(getGasLimit(), getStateTransitionReplayGas())`; the executor starts with the chain reads; a failed read fails startup and ends that executor

- [x] `UNIT-TEST-P2P-RUNTIME-HOST-33-W7YA4J.P1` — inline executor gets the host-computed call-gas limit
- [x] `UNIT-TEST-P2P-RUNTIME-HOST-33-W7YA4J.P2` — dedicated-worker executor gets the same limit after the decimal-string round trip
- [x] `UNIT-TEST-P2P-RUNTIME-HOST-33-W7YA4J.P3` — a failed `getGasLimit` or `getStateTransitionReplayGas` read fails host startup (inline executor): readiness rejects with the read's error, the executor requested at the start never gets its configuration, and every runtime root the start created, the executor's included, is closed
- [x] `UNIT-TEST-P2P-RUNTIME-HOST-33-W7YA4J.P4` — the same failed read with a dedicated executor thread: readiness rejects, the executor thread requested at the start never gets its configuration, and every runtime root the start created is closed

## UNIT-TEST-P2P-RUNTIME-HOST-35-YY8P9R

Replay requirement within the per-transaction gas cap

- Setup: Start a host against the Math manager with `MAX_TRANSACTION_GAS` set one gas below, then equal to, the manager's `getStateTransitionReplayGas`
- Oracle: Below, readiness rejects with an error naming the requirement and the cap, and every runtime root it started is closed; equal, the runtime starts

- [x] `UNIT-TEST-P2P-RUNTIME-HOST-35-YY8P9R.P1` — a replay requirement one gas above `MAX_TRANSACTION_GAS` fails host startup naming both figures and closes every runtime root it started
- [x] `UNIT-TEST-P2P-RUNTIME-HOST-35-YY8P9R.P2` — a replay requirement equal to `MAX_TRANSACTION_GAS` starts the host

## UNIT-TEST-P2P-RUNTIME-HOST-36-Z741VG

Startup chain requests

- Setup: Start a three-peer session with one peer behind a recording WebSocket proxy
- Oracle: The proxy saw one `eth_chainId`, and one latest-block read per clock synchronization pass, each of which also reads one earlier block by number

- [x] `UNIT-TEST-P2P-RUNTIME-HOST-36-Z741VG.P1` — the startup clock log uses the block the clock synchronization read and reads no latest block of its own
- [x] `UNIT-TEST-P2P-RUNTIME-HOST-36-Z741VG.P2` — the chain id is asked once, by the node socket's own detection

## UNIT-TEST-P2P-RUNTIME-HOST-37-367TNY

Consumer facet code at startup

- Setup: Start a host against a manager whose consumer facet address holds no code
- Oracle: Readiness rejects with an error naming the missing code, and every runtime root it started is closed

- [x] `UNIT-TEST-P2P-RUNTIME-HOST-37-367TNY.P1` — a consumer facet without code fails host startup and closes every runtime root it started

## UNIT-TEST-P2P-RUNTIME-HOST-34-517JAX

Exact local owner for the custom RPC

- Setup: Two real inline SDK runtimes in one realm load a custom-RPC manifest whose constructor creates a real child root under the owner it receives.
- Oracle: Each constructor receives its own host instance, distinct from the other runtime's, before that host stored its runtime; each child is registered in its owner's children. Disposing the second runtime closes its child; the first child stays open and registered and the first runtime keeps serving. Forbidden: a shared or looked-up owner, an owner crossing a port.

- [x] `UNIT-TEST-P2P-RUNTIME-HOST-34-517JAX.P1` — two inline peers: exact distinct owners before readiness, children attached to their own owner, one peer's disposal leaves the other peer and its child usable

## UNIT-TEST-HOST-RELEASED-PROVIDER-1-H172F6

Clock-owned provider on dispose

- Setup: Dispose a runtime whose proxied provider the Clock reads through, cut and restore its node; inline, then init the Clock with another provider; in a worker, hold the disposal after its provider listeners are removed
- Oracle: The provider stays open, its node never reconnects, a worker's provider has no listener left, and an inline provider and its nodes are destroyed once the Clock replaces it

- [x] `UNIT-TEST-HOST-RELEASED-PROVIDER-1-H172F6.P1` — inline: kept open without reconnects, destroyed on Clock replacement
- [x] `UNIT-TEST-HOST-RELEASED-PROVIDER-1-H172F6.P2` — worker: the provider its Clock reads through stays open with no listener and no reconnects

## UNIT-TEST-HOST-CLOSED-PROVIDER-1-PSCC8X

Own provider closed on dispose

- Setup: Inline, init the Clock with another runtime's provider; an ethers transaction wait on this runtime's proxied provider whose head read is held at the proxy; hold the disposal inside the provider's close after its listeners are removed, then let it go on and release the head read; or a read on that provider its node proxy swallows
- Oracle: No rejection is left unhandled, the disposal completes, and the provider and its nodes end destroyed; with the swallowed read, the disposal completes no earlier than the 5 s close bound and before twice it, and the read rejects as cancelled

- [x] `UNIT-TEST-HOST-CLOSED-PROVIDER-1-PSCC8X.P1` — inline: a transaction wait's head read in flight at the close is answered before the provider is destroyed
- [x] `UNIT-TEST-HOST-CLOSED-PROVIDER-1-PSCC8X.P2` — inline: a read its node never answers is rejected and the disposal completes at the close bound
