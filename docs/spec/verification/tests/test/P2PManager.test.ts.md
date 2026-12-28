# P2PManager.test.ts

Test file: [test/P2PManager.test.ts](../../../../../test/P2PManager.test.ts)
Exercises: [P2PManager.ts](../../../implementation/source/src/P2PManager.ts.md)

## Overview

Register a real transport with a competing profile identity; getConnectedPeers includes the transport address and excludes the profile address.

The suite drives the real host-side manager through its custom-RPC control fixture. It covers the
ordered frame gates, UTF-8 byte boundaries, every implemented request settlement and race with
registry/timer cleanup, disconnect and disposal cleanup, original-transport retirement, bulk
penalties, broadcast, and peer-registry snapshots. The connection-set probe adds a Holepunch and a
WebRTC transport, re-adds the first, and closes it twice; it asserts the exact ordered
`onConnectionsChanged` sets with their transport types and that the repeated add and close emit nothing. The ingress probes authenticate fault senders
and prove that oversized, malformed-envelope, unknown-service, and unknown-endpoint traffic
blacklists them. A throwing local service only disconnects. The lifecycle probe also proves that a
fault on a retired authenticated transport blacklists the current address profile and closes both
transports.

The initial-sync genesis and abort cases keep the original participants authoring through the fresh
observer's spawn and the held-request window. This prevents a participant timeout from changing the
fork before the settlement behavior is exercised; protocol time values are unchanged.

The early targeted-cancel case parks the first opened-status read of a connect with opening permission
through the stub service, cancels during that read and then releases it; the cancel must return `true`,
the connect `false`, and the lobby must show no matching session and no joined topic.

The initial-sync cases use participants that never answer, keep answering still syncing, or have their participant check held. They read the requests, the one deadline of two agreement windows, the abort and the connect result. The deadline also passes while a check or a sync is held: the observer does not abort before the held work ends, a check that ends then starts no sync, and only a verified sync succeeds. The genesis-settle case expects no abort from a deadline task that runs after the settle.

The deadline-start cases keep the observer without a connection or connect a participant at a chosen time. They read the delays of the
scheduled deadline tasks and run the held task to reach the deadline.

The after-cut probe disposes the manager, then builds a Holepunch transport and an open WebRTC
channel through the real constructors over recording sockets and feeds each a dispatch frame; both
must be closed with their sockets, with no frame written, no dispatch and no open connection.

The late-join dispose case holds the observer's discovery join until 200 ms after the network cut,
past the root's release of the discovery sessions, disposes the runtime while the connect runs, and requires the connect's runtime-disposed rejection and the whole
disposal inside four seconds: the join resumes after the cut, and a session it opened would hold the
worker to its five-second drain bound. The Holepunch late-join probe cuts the network of a worker
runtime that never created a swarm, then joins a topic: no swarm and no recorded topic. A second probe
starts that first join and cuts the network in the same turn, while the join loads the swarm module:
no swarm.

## Tests

- `prefers a transport address over its registered profile address`: UNIT-TEST-P2PMANAGER-32-RX8SQP.P1
- `applies the frame-size, response, envelope, and service gates in order`: UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P1, UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P6, UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P7, UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P8, UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P12, REQ-RPC-1-FF89Z0.T1.P3, REQ-RPC-1-FF89Z0.T1.P4, REQ-RPC-1-FF89Z0.T1.P5, REQ-RPC-6-E60S4J.T1.P1, REQ-RPC-6-E60S4J.T1.P2, REQ-RPC-6-E60S4J.T1.P3
- `accepts an exact-limit multibyte frame and rejects the first byte over`: UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P22, UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P27, REQ-RPC-5-CV1R1Y.T1.P1, REQ-RPC-5-CV1R1Y.T1.P5
- `keeps valid dispatches and disconnects false or throwing service dispatches`: UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P13
- `settles success, remote-error, default-error, and synchronous-send requests once`: UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P14, REQ-RPC-2-SZDTTM.T1.P1, REQ-RPC-2-SZDTTM.T1.P6, INTEGRATION-TEST-RPC-3-ZKFXGT.P1
- `uses the agreement-time default or an explicit request timeout and releases both timers`: UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P16, REQ-RPC-2-SZDTTM.T1.P7
- `settles the response-timeout race exactly once in both orders`: UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P2, UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P4, REQ-RPC-2-SZDTTM.T1.P10, INTEGRATION-TEST-RPC-3-ZKFXGT.P6
- `settles the remote-error-timeout race exactly once in both orders`: UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P17, REQ-RPC-2-SZDTTM.T1.P13, INTEGRATION-TEST-RPC-3-ZKFXGT.P9
- `settles the response-remote-error race exactly once in both orders`: UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P21, REQ-RPC-2-SZDTTM.T1.P2, INTEGRATION-TEST-RPC-3-ZKFXGT.P10
- `settles the response-disconnect race exactly once in both orders`: UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P9, REQ-RPC-2-SZDTTM.T1.P12, INTEGRATION-TEST-RPC-3-ZKFXGT.P7
- `settles the remote-error-disconnect race exactly once in both orders`: UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P18, REQ-RPC-2-SZDTTM.T1.P15, INTEGRATION-TEST-RPC-3-ZKFXGT.P11
- `settles the timeout-disconnect race exactly once in both orders`: UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P10, REQ-RPC-2-SZDTTM.T1.P17, INTEGRATION-TEST-RPC-3-ZKFXGT.P12
- `uses distinct request IDs and settles concurrent responses once`: UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P19, INTEGRATION-TEST-RPC-3-ZKFXGT.P14
- `closes later unpromoted transports and Holepunch after an earlier close fails`: UNIT-TEST-PROFILE-DISPOSAL-1-HPXAWA.P2
- `rejects and releases every pending request during disposal`: UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P20, UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P23, REQ-RPC-2-SZDTTM.T1.P19, INTEGRATION-TEST-RPC-3-ZKFXGT.P5
- `cleans pending state and retains peer identity when transport close throws`: UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P24, UNIT-TEST-PROFILE-MANAGER-1-PTVSZ5.P6
- `original transport retirement keeps its pending request pending on the replacement, whose reply settles it`: UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P25, REQ-TJOIN-4-SDPZJW.T1.P3
- `reports no disconnection when the remote retires the original transport while the replacement stays live, and one when the last transport closes`: UNIT-TEST-ATRANSPORT-1-7DGX9R.P13, REQ-UPG-2-WH7BC7.T1.P6
- `unrelated peer cannot settle pending request`: UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P3, REQ-RPC-2-SZDTTM.T1.P5, INTEGRATION-TEST-RPC-3-ZKFXGT.P13, REQ-TJOIN-4-SDPZJW.T1.P4
- `routes a response by peer address before retirement and ignores duplicates`: UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P5, UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P11, REQ-RPC-2-SZDTTM.T1.P3, REQ-TJOIN-4-SDPZJW.T1.P1
- `deduplicates connections, broadcasts once, blacklists peers, and reports known addresses`: UNIT-TEST-P2P-MANAGER-2-HR5HCB.P1, UNIT-TEST-P2P-MANAGER-2-HR5HCB.P2, UNIT-TEST-P2P-MANAGER-3-0FEPCH.P1, UNIT-TEST-P2P-MANAGER-3-0FEPCH.P2, UNIT-TEST-P2P-MANAGER-3-0FEPCH.P3
- `blacklists and disconnects every peer in a bulk penalty`: UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P26
- `uses profile fallback, deduplicates addresses, and omits unknown peers`: UNIT-TEST-P2P-MANAGER-3-0FEPCH.P4
- `reports each change of the connection set with its transport types, leaves out a peerless transport, and reports nothing for a repeated add or close`: REQ-SDK-ARCH-7-H64K87.T1.P1, REQ-SDK-ARCH-7-H64K87.T1.P2, REQ-SDK-ARCH-7-H64K87.T1.P3, REQ-SDK-ARCH-7-H64K87.T1.P4, REQ-SDK-ARCH-7-H64K87.T1.P6, REQ-SDK-ARCH-7-H64K87.T1.P8, UNIT-TEST-P2PMANAGER-32-RX8SQP.P2, UNIT-TEST-P2PMANAGER-32-RX8SQP.P3
- `ignores a completed handshake with no registered transport`: UNIT-TEST-HANDSHAKE-ROUTING-1-XAEYM2.P10, REQ-AUTH-5-BQG9AG.T1.P10
- `does not promote a transport that closed before handshake dispatch`: UNIT-TEST-HANDSHAKE-ROUTING-1-XAEYM2.P7, REQ-AUTH-5-BQG9AG.T1.P7
- `does not promote a late handshake after manager disposal`: UNIT-TEST-HANDSHAKE-ROUTING-1-XAEYM2.P8, REQ-AUTH-5-BQG9AG.T1.P8
- `closes a Holepunch connection and a WebRTC channel arriving after the network cut, which send and dispatch nothing (worker)`: UNIT-TEST-PROFILE-DISPOSAL-1-HPXAWA.P3
- `creates no Holepunch swarm and joins no topic for a discovery join after the network cut (worker)`: REQ-RUNTIME-3-VQXW59.T1.P99
- `creates no Holepunch swarm when the network cut lands while the first join loads the swarm module (worker)`: REQ-RUNTIME-3-VQXW59.T1.P101
- `retires a replaced handshake transport and keeps one live connection`: UNIT-TEST-HANDSHAKE-ROUTING-1-XAEYM2.P9, REQ-AUTH-5-BQG9AG.T1.P9
- `emits profile loss only after the last live transport closes`: UNIT-TEST-PROFILE-MANAGER-1-PTVSZ5.P7, REQ-LOBBY-8-31BE0F.T1.P1, REQ-LOBBY-8-31BE0F.T1.P2, REQ-LOBBY-8-31BE0F.T1.P4
- `initial handshake starts one channel-load sync and reaches SYNCED`: none
- `normal post-open discovery reaches channel participants`: none
- `provider open event switches targeted matching to raw channel discovery`: none
- `unopened target without autoOpen leaves raw and matching discovery untouched`: INV-TJOIN-1-R3K75D.T1.P1
- `autoOpen of an unopened negotiated ID returns false without matching`: REQ-TJOIN-1-5VGR1F.T1.P9
- `targeted matching keeps the selected channel without entering DISCOVERING`: INV-TJOIN-1-R3K75D.T1.P4
- `targeted matching probe settles after the derived topic is joined`: none
- `a cancel during the target's opened-status read ends the connect before matching starts`: UNIT-TEST-LOCAL-P2P-SIGNER-3-3XWPRV.P1, REQ-TJOIN-1-5VGR1F.T1.P8
- `unsigned targeted failure retains the target and blacklists neither peer`: UNIT-TEST-LOCAL-P2P-SIGNER-1-Q80VPW.P1, REQ-TJOIN-5-Q795M7.T1.P11
- `explicit same-ID retry creates a fresh matcher and negotiation attempt`: UNIT-TEST-LOCAL-P2P-SIGNER-1-Q80VPW.P2, REQ-TJOIN-5-Q795M7.T1.P2
- `fatal initial sync closes its root and rejects later same-channel client calls`: UNIT-TEST-LOCAL-P2P-SIGNER-1-Q80VPW.P3, REQ-TJOIN-5-Q795M7.T1.P4
- `observer initial sync request to a participant that never answers times out after two agreement windows and fails the initial sync at once, with no other participant asked`: UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P42, REQ-TJOIN-3-DCZKS6.T1.P18
- `observer asks its only, still-syncing participant again one agreement time after each answer and aborts at its one deadline of two agreement times, that participant kept`: UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P1
- `a synced observer that loses a participant's connection and gets it back starts no second initial sync`: UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P2
- `no peer connects to an observer of an open channel within two agreement times → it aborts once, with no sync deadline started and nobody blacklisted`: REQ-SYNC-10-J8A5X2.T1.P22
- `the first peer connects to an observer of an open channel before its connection deadline → that deadline is cancelled, a fresh sync deadline of two agreement times starts once, and the observer syncs before it`: REQ-SYNC-10-J8A5X2.T1.P17
- `a second peer connects to an observer whose first peer is still checked → the deadline of the first connection stays the only one; it passes, the first peer's check ends, and the observer aborts without a check of the second`: REQ-SYNC-10-J8A5X2.T1.P18
- `a peer connected before the observer sees the channel open → the deadline starts at the opening, before its discovery join ends`: REQ-SYNC-10-J8A5X2.T1.P19
- `the initial-sync deadline passes while a participant check runs → the check ends first; its answer starts no sync and the observer aborts`: REQ-TJOIN-3-DCZKS6.T1.P19, UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P3
- `the initial-sync deadline passes while a sync runs and the sync is verified after it → the observer is SYNCED and does not abort`: REQ-SYNC-10-J8A5X2.T1.P20
- `the initial-sync deadline passes while a sync runs and its participant answers it is still syncing → the observer aborts without another ask`: REQ-SYNC-10-J8A5X2.T1.P7
- `observer checks and asks one participant at a time: the second participant's check starts only after the first one's ended, and then it syncs`: UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P4
- `observer does not ask a participant whose connection closed during its check; with nobody left it aborts at its deadline`: REQ-SYNC-10-J8A5X2.T1.P6, UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P5
- `observer connect resolves true when chain genesis lands before any participant handshake`: UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P29, REQ-TJOIN-3-DCZKS6.T1.P7
- `observer cancels the initial deadline when chain genesis settles the wait and stays synced if it still runs`: UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P32
- `chain genesis syncs an observer before any peer connects → its connection deadline is cancelled, a late run of it does not abort, and connect succeeds`: UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P29
- `observer ignores a late failed sync result once chain genesis already synced it`: UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P30, REQ-TJOIN-3-DCZKS6.T1.P8
- `observer connect rejects with RootDisposedError when the runtime aborts while the initial wait is armed`: UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P31
- `observer connect rejects with RootDisposedError when the runtime is disposed while the initial wait is armed, and the frozen connect does not hold the disposal`: UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P49, REQ-RUNTIME-3-VQXW59.T1.P93
- `observer connect rejects with RootDisposedError when the runtime aborts during the discovery join`: UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P35
- `observer connect rejects with RootDisposedError when the runtime is disposed during the discovery join, and the join that resumes after the cut does not hold the disposal`: REQ-RUNTIME-3-VQXW59.T1.P98
- `observer connect rejects with RootDisposedError when the runtime aborts during the pre-join chain read`: UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P36
- `a late sync success after the abort changes nothing`: UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P33
- `a late sync failure after the abort changes nothing`: UNIT-TEST-P2P-MANAGER-1-9DNSRZ.P34
- `reports a failed participant read after an OPENED handshake to the runtime's top-level error handling, with no connection hook`: REQ-AUTH-5-BQG9AG.T2.P1, UNIT-TEST-HANDSHAKE-ROUTING-1-XAEYM2.P11
- `a participant read that fails after the initial sync's deadline passed → its failure is reported, then the initial sync aborts, with no connection hook`: REQ-SYNC-10-J8A5X2.T1.P21, UNIT-TEST-INITIAL-SYNC-1-MCFDHB.P26
- `reports a throwing sync after an OPENED handshake to the runtime's top-level error handling, with no connection hook`: REQ-AUTH-5-BQG9AG.T2.P2, UNIT-TEST-HANDSHAKE-ROUTING-1-XAEYM2.P12
- `drops a participant read that fails during runtime teardown: no error, no connection hook`: REQ-AUTH-5-BQG9AG.T2.P3, UNIT-TEST-HANDSHAKE-ROUTING-1-XAEYM2.P13
