# Open Audit Findings

> **Status:** Current unresolved findings. Agent-authored; engineer disposition pending.
> This is a current register, not a change-history log. Existing `DEF-*` IDs are preserved;
> new findings use `FIND-<AREA>-<n>`.

Known defects belong here rather than in an open-question register. A finding links its owning
specification, implementation mirror, and verification plan as those owners are populated.

## Bootstrap transport in browsers

<a id="find-upg-relay-1-vsa12h"></a>

### FIND-UPG-RELAY-1-VSA12H

**Current defect:** _Resolved (2026-10-12)._ The `@hyperswarm/dht-relay` relay server threw an
uncaught `uint must be positive` whenever a relayed peer's inbound (server-side) stream errored:
`lib/server-proxy.js` `onServerConnection` sent `destroy` without `paired: true`. The fix
(holepunchto/hyperswarm-dht-relay#27) is merged upstream but not released on npm. The SDK depends on
the peer3 fork commit `d9f00e9` (`peer3to/hyperswarm-dht-relay`): upstream commit `5036c4b`, the
newest upstream commit (its library code equals the #27 merge plus a lint fix), plus one commit with
the client stream fixes of [`FIND-UPG-GLARE-1-98VA3A`](open-findings.md#find-upg-glare-1-98va3a).
The browser Holepunch gate serves its local relays from that same dependency.

**Disposition:** Resolved by the engineer's decision to depend on the fork commit. Exit: return to
upstream when holepunchto/hyperswarm-dht-relay#29 (from
`peer3to:fix/stream-keepalive-and-pending-destroy`) merges, then to npm when a release after 0.4.3
exists.

<a id="find-upg-glare-1-98va3a"></a>

### FIND-UPG-GLARE-1-98VA3A

**Current defect:** _Resolved (2026-10-13)._ Crossing dials between one pair must leave one working
connection. Hyperswarm 4.17.2 keeps one of two crossing connections by a key tie-break; both peers
look up their topics again when a fallback ban is released. Relayed (dht-relay) streams broke it in
two ways. (1) They lacked `sendKeepAlive()`, `rawBytesRead` and `rawBytesWritten`: when the
tie-break kept the existing connection, `Hyperswarm._handleServerConnection` threw
`TypeError: existing.sendKeepAlive is not a function`. (2) Destroying a relayed client stream before
it opened sent nothing to the relay, so the remote kept a connection whose local end was gone and
refused every new dial as a duplicate. The SDK now depends on the peer3 dht-relay fork commit
`d9f00e9`: upstream `5036c4b` plus public `sendKeepAlive()`, both byte counters, and a pending
connect cancelled on destroy. The browser gates pass with the fork. Crossing-dial evidence is
tracked by the crossing-dial permutation of the transport-upgrade discovery test plan, not by this
finding.

**Disposition:** Resolved by fork commit `d9f00e9`. Residual risk: the SDK depends on a fork until
holepunchto/hyperswarm-dht-relay#29 merges.

<a id="find-upg-relay-2-0tvhj4"></a>

### FIND-UPG-RELAY-2-0TVHJ4

**Current defect:** A relayed (browser) peer that leaves a topic stays announced. Hyperswarm 4.17
unannounces on leave only through the closest nodes of its last query, and a dht-relay query has no
`closestNodes`, so the unannounce is skipped (Hyperswarm 4.3.5 always unannounced). A smoke on a
local testnet finds the relayed peer by lookup after its leave; a plain peer is gone. Other peers
keep finding and dialing the left peer until the announcement expires on the DHT. Relates to
[`REQ-UPG-6-BC60XD` (Discovery topic leave is byte-exact and durable)](../specification/peer-communication/transport-upgrade.md#req-upg-6-bc60xd);
its relayed case
[`REQ-UPG-6-BC60XD.T1.P8`](../specification/peer-communication/transport-upgrade.md#req-upg-6-bc60xd.t1.p8)
stays untested until this is fixed.

**Disposition:** Open; medium. Needs a dht-relay change (relay query exposes the closest nodes, or
the relay node unannounces without them) or a Hyperswarm change; engineer decision.

<a id="find-sync-observer-1-yf6cja"></a>

### FIND-SYNC-OBSERVER-1-YF6CJA

**Current defect:** _Resolved (2026-10-12; fix replaced 2026-10-26)._ An observer whose first completed handshake on a
channel topic is a participant that is still syncing itself aborts:
`P2PManager.onHandshakeCompleted` starts the initial sync with the first peer that the chain lists
as a participant, that peer's `SpectateService` answers "No genesis snapshot found for fork", and
`syncConnectedParticipant` aborts the runtime. Seen in the local-relay browser gate with three peers
connecting at once. Relates to
[`INV-SYNC-3-A7A2ED` (Fail-closed with caller-owned consequence)](../specification/peer-communication/synchronization.md#inv-sync-3-a7a2ed).
Fix: a responder whose own initial sync is in flight answers at once that it is not synced yet, and
the requester does not count that as a failed sync (block intake excepted since 2026-10-29: a block's source that
answers so takes one counted close per answer, see the implementation assessment): it syncs from another participant instead, asks
the syncing one again, and aborts only when no participant serves before its initial-sync deadline. A
real sync failure still aborts at once
([`REQ-SPC-3-AZBKR1` (No permanent exclusion for can't-prove-yet)](../specification/peer-communication/synchronization.md#req-spc-3-azbkr1),
[`REQ-AUTH-5-BQG9AG` (Post-authentication engagement follows the local lifecycle)](../specification/peer-communication/synchronization.md#req-auth-5-bqg9ag));
tested by
[`REQ-SPC-3-AZBKR1.T1.P4`](../specification/peer-communication/synchronization.md#req-spc-3-azbkr1.t1.p4),
[`REQ-SPC-3-AZBKR1.T1.P5`](../specification/peer-communication/synchronization.md#req-spc-3-azbkr1.t1.p5),
[`REQ-SPC-3-AZBKR1.T1.P6`](../specification/peer-communication/synchronization.md#req-spc-3-azbkr1.t1.p6),
[`REQ-AUTH-5-BQG9AG.T3.P5`](../specification/peer-communication/synchronization.md#req-auth-5-bqg9ag.t3.p5)
and
[`REQ-AUTH-5-BQG9AG.T3.P6`](../specification/peer-communication/synchronization.md#req-auth-5-bqg9ag.t3.p6).

**Disposition:** Resolved by the engineer's decision (2026-10-26, option a): a peer still in its own
initial sync answers a sync request at once with "not synced yet" and does not wait; the requester
syncs from another table member. This replaces the 2026-10-12 decision that a responder delays its
answer until it is synced itself: a requester that asked such a responder timed out and aborted.

## WebRTC link loss after upgrade

<a id="find-upg-drop-1-ety2ps"></a>

### FIND-UPG-DROP-1-ETY2PS

**Current defect:** After a Holepunch → WebRTC upgrade, the SDK retires the Holepunch transport once
the upgrade grace period ends (one agreement window, 4 s in that deployment) and keeps no fallback. A
WebRTC link that drops later (its UDP path is lost) is detected by ICE consent checks only after several
seconds. During that time the data channel's `readyState` stays `open` and sends are lost, so the link
swallows requests and replies until ICE reports `disconnected`. Seen between a Mac and an Android phone
on one LAN: every new link dropped 2–10 s after it opened. Two threshold members' join-signature replies
were lost this way, and the join failed (the join outcome is now an abort, not a fatal error; see the
"First-join collection failure aborts instead of escaping" entry in
[implementation.md](implementation.md)). The Holepunch fallback is banned while the WebRTC
transport is current and comes back only after it closes
([`REQ-UPG-4-M2XDBA` (Fallback ban and explicit exclusion)](../specification/peer-communication/transport-upgrade.md#req-upg-4-m2xdba),
[`REQ-UPG-8-06HTCM` (Fallback is re-established within one agreement window)](../specification/peer-communication/transport-upgrade.md#req-upg-8-06htcm)), so
a silent link has no fallback until ICE reports it; requests sent meanwhile settle only by timeout
([`REQ-RPC-2-SZDTTM` (Request lifecycle)](../specification/peer-communication/rpc.md#req-rpc-2-szdttm)). The root cause of
the drops is not proven; it needs a `chrome://webrtc-internals` capture of a dropping link.

**Status:** Open. Engineer decision (Luka, 2026-10-26): record it. Directions, none chosen: (1) keep
Holepunch longer after the upgrade; (2) fall back to Holepunch when a WebRTC link drops; (3) a keepalive
that detects a silent link sooner than ICE consent.

**Update (2026-10-27):** A WebRTC transport now stays open while its path is down and closes only if
the path is still down after a 5 s grace
([`REQ-UPG-9-60XCXK` (A direct connection survives a short path loss)](../specification/peer-communication/transport-upgrade.md#req-upg-9-60xcxk)),
so a short drop no longer costs a reconnect. Each state change is logged with the selected path's
statistics (round-trip time, connectivity checks sent and answered, time since the last packet each
way), so the logs of a dropped link show where the drop comes from.

<a id="find-upg-stale-report-1-phpj5h"></a>

### FIND-UPG-STALE-REPORT-1-PHPJ5H

**Current defect:** In the browser, the SDK runs in a worker and the `RTCPeerConnection` lives on the
page's main thread. The main-thread factory drops every state report of a connection that is closed or
replaced, but a report it sent just before can still be in flight to the worker. The worker routes
state reports by peer address only (`WorkerBridgeWebRTCConnectionFactory.state`), to the callbacks
registered last. So when the peer's next connection registers its callbacks in that window, the old
connection's report reaches the new connection: a stale `failed` or `closed` closes the new transport
at once, and a stale `disconnected` starts a grace that closes it if the new connection does not report
`connected` within 5 s. This breaks the rule that a closed or replaced connection reports no more state
changes ([`REQ-UPG-9-60XCXK` (A direct connection survives a short path loss)](../specification/peer-communication/transport-upgrade.md#req-upg-9-60xcxk)).
The window is a few milliseconds, only during a replacement while the old connection is still active.
Since `WebRTCSetupService.handleConnectionStateChange` closes a connection that reports `failed` or
`closed` before it has a transport, a stale `failed` also closes the new connection while it is still
being set up; the cost is one extra reconnect.

**Status:** Open. Engineer decision (Luka, 2026-10-27, confirmed 2026-10-28): record it, no fix now
(deferred). Proposed direction: tag each connection with a number set on the main thread when the
connection is created, return it with the offer or answer, send it with every state report, and drop
reports whose number is not the peer's current one in the worker.

## Runtime host worker teardown

<a id="find-worker-drain-1-ekyjqv"></a>

### FIND-WORKER-DRAIN-1-EKYJQV

**Current defect:** A disposed Node.js runtime-host worker acknowledged its disposal but never
exited, and the parent waited for its exit forever. The 2026-10-14 bot recurrence (no drain warning,
one referenced `Timeout`, no listed handle) shows the worker stopped before the drain bound was
armed. Cause found: `closeRootWorker` closed the listed handles in one `forEach`; a UDP socket its
owner was already closing (werift's WebRTC ICE sockets in Node) throws on a second `close()`, the
throw rejected `closeRootWorker` before the remaining closes and the deadline, and the disposing
host root swallowed the report. `closeHandle` now absorbs that refusal, and the drain bound of
[`REQ-RUNTIME-7-A2VAR0` (Bounded isolated-context teardown)](../specification/runtime/execution.md#req-runtime-7-a2var0)
is now armed before any handle closes, with an unconditional exit. The bots' WebRTC use at the bust
is inferred, not confirmed; the leaked referenced timer that then held the loop (likely werift's) is
not removed and now ends at the drain bound with a warning.

**Status:** _Resolved (2026-10-27)._ The hang is fixed and covered by
[`REQ-RUNTIME-7-A2VAR0.T1.P1`](../specification/runtime/execution.md#req-runtime-7-a2var0.t1.p1)
to [`.P4`](../specification/runtime/execution.md#req-runtime-7-a2var0.t1.p4) and
[`.P7`](../specification/runtime/execution.md#req-runtime-7-a2var0.t1.p7) to
[`.P10`](../specification/runtime/execution.md#req-runtime-7-a2var0.t1.p10). A disposal now ends
within the drain bound even when a timer leaks. Residual: the leaked timer (likely werift's) is
not identified, so each affected disposal waits out the drain bound and logs the warning that names
it; the bot recheck was dropped.

## Browser WebAssembly failures

<a id="find-runtime-3-nwsn74"></a>

### FIND-RUNTIME-3-NWSN74

**Defect:** _Open (2026-10-26)._ Observed on a phone: a poker page stopped fatally with
`RuntimeError: unreachable` in the prover's WebAssembly `__wbindgen_malloc`: an allocation in the
prover's memory failed and the Rust code trapped. The root cause is not proven. The likely cause is
WebAssembly address space or memory of the browser process: a 64-bit browser reserves about 10 GiB
of address space for each 32-bit WebAssembly memory, from one pool for the whole renderer process,
and a 32-bit browser must move a memory to grow it. Real memory pressure on the device and a defect
in the prover are not ruled out.

The SDK now records what it can
([threadResources.ts](../implementation/source/src/utils/threadResources.ts.md)): a WebAssembly
failure carries `wasmDiagnostics` (the thread's live and created instance and memory counts, its
workers, its JavaScript heap, a one-time memory probe, and the device from client hints), taken in
the thread that failed and kept across worker hops. These facts have limits: the counts are the
failing thread's only, never the process total, and other threads and other tabs in the same
renderer process share the pool unseen; the probe runs once per thread, after the failed
allocation, and does not repeat that allocation, so a working probe does not rule out an
out-of-memory failure. Relates to [`REQ-RUN-14-YAHYR4` (Mid-range mobile browser envelope)](../specification/runtime/execution.md#req-run-14-yahyr4)
and [`OQ-38-EY27T5` (Runtime budgets, scheduling determinism, and test isolation)](../specification/open-questions.md#oq-38-ey27t5).

**Disposition:** Open. Luka decided on 2026-10-26: add these diagnostics only; no change to the slot
count, self-matching, or the number of instances. Exit: read the diagnostics of the next
recurrence across all threads in its uploaded logs, then decide the fix.

## Distributed test runner pool

<a id="find-runner-pool-1-yk1ep9"></a>

### FIND-RUNNER-POOL-1-YK1EP9

**Current defect:** Intermittent: `test/scripts/e2eParallelMixedProtocolPool.test.ts` "waits out the
discovery window for a 14 host that connects after the 13 host has finished its tasks" failed once
in two full gates after the Hyperswarm 4.3.5 → 4.17.2 / hyperdht 6.34.1 upgrade of the runner
transport (`scripts/e2e-parallel/distributed/poolTransport.js`). The late protocol-14 test worker
opened a connection to the orchestrator twice, and on neither did it answer with `AUTH_CHALLENGE`,
so it got no tasks. Not reproduced in about 140 stressed local runs; a slow announcement flush
before the worker serves its connections was ruled out by timing (`createPool` resolves in about 5
ms). That failure predates the worker rollout: the remote distributed workers then still ran their
own runner checkout on Hyperswarm 4.3.5, while the orchestrator side ran 4.17.2. After the workers
were updated to Hyperswarm 4.17 / hyperdht, one full gate passed all 3739 tests, this test included.
Why the worker did not answer stays unexplained.

**Status:** Open; low, for the unexplained missing `AUTH_CHALLENGE` only. Engineer decision (Luka,
2026-10-12): left for now; recheck if it recurs on same-version workers.

## Test harness controls

<a id="find-harness-hold-1-9b480c"></a>

### FIND-HARNESS-HOLD-1-9B480C

**Current defect:** The join-signature hold control (`holdJoinSignatureResponses` in the stub
harness service) is not released when the harness disposes. A test that holds a responder's answers
and fails before its own release leaves that responder's join-signature handler wrapped and its held
requests pending. The tests that use it release it in `finally`.

**Status:** Open; low, test harness only. Direction: release every held join-signature answer and
restore the real handler on harness disposal.

## Turn notifications during synchronization

<a id="find-sync-turn-1-770m18"></a>

### FIND-SYNC-TURN-1-770M18

**Current defect:** `onTurn` can fire for heights replayed during a sync: the installed base and
each replayed tail block go through the commit path, which notifies the turn. With in-memory storage
a resync replays history, so a runtime can be told of a turn it already played or that the replay
fills; its submission then gets a stale coordinate and is dropped quietly. Relates to
[`REQ-SYNC-3-1P5ZHT` (Suffix through the standard pipeline)](../specification/peer-communication/synchronization.md#req-sync-3-1p5zht).
Engineer decision (Luka, 2026-10-12): left as is. With persisted storage a resync finishes early,
and a turn notification means this runtime is next and has not produced that block yet; revisit when
persistence is implemented.

**Status:** Open; low.

## Logical join retry lifetime

<a id="find-join-retry-lifetime-1-447rde"></a>

### FIND-JOIN-RETRY-LIFETIME-1-447RDE

**Current defect:** _Implemented (2026-10-11)._ `ChannelJoinService.runJoin` marks the refused
submission's record retrying before it reads whether a retry applies and keeps it so while the fresh
collection runs (its timer is cancelled), and, after the collection, submits nothing when the
runtime is disposed or the record is no longer current. Every join check re-reads that its record is
current and not retrying after each awaited read, before it drops the membership, records an
observation or arms a timer, so a check already past its entry guard also retires (review 8 RO1).
Before, the refused attempt's deadline could end the join and emit `onLeftChannel` before a new
funded submission. See
[the owner report](../implementation/source/src/stateManager/membership/ChannelJoinService.ts.md)
and
[`REQ-JOINSIG-1-8X1A4V` (Pinned-state authorization)](../specification/peer-communication/join-authorization.md#req-joinsig-1-8x1a4v).

**Disposition:** Luka resolved XO1 on 2026-10-11 (one logical join). The mapped cases
[`UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P74`](../implementation/source/src/stateManager/membership/ChannelJoinService.ts.md#unit-test-channel-join-service-1-bjkheb)–`.P77`
and
[`REQ-JOINSIG-1-8X1A4V.T1.P8`](../specification/peer-communication/join-authorization.md#req-joinsig-1-8x1a4v.t1.p8)–`.P11`
passed in the recorded full SDK gate. The RO1 retirement of already-running checks is implemented;
its interleaving case is added in this pass, and its verification is pending the next gate. Review
six FR1 is implemented separately (`checkJoinDropped`).

## Reduction transaction size

<a id="find-reduction-2-vr8r8h"></a>

### FIND-REDUCTION-2-VR8R8H

**Current defect:** The reduce transaction carries every dispute of the window in full, and nothing
bounds its size. A chain node refuses a transaction above its size limit (Besu
`--tx-pool-max-tx-bytes`, default 131,072 bytes; Ethereum clients use the same 128 KiB), so the
window cannot be reduced and the fork stays disputed. Relates to
[`REQ-DIS-4-6J6YYG` (Reduction runs only after the kill period expires and consumes exactly the…)](../specification/disputes/disputes.md#req-dis-4-6j6yyg).

Observed 2026-11-02 on peer3-testnet, poker table `game1`
(`0xd016dfa328a2eb2c94537d1fc92db2b4bdba9998666f7655036ff009f5ec281a`, three bot participants):

- One participant timed out at block 17798. Each of the three remaining participants uploaded its
  own dispute for it (block 259293): 40,864, 41,024 and 40,864 bytes.
- Each dispute's state proof is about 40 KB: four milestones with five signed blocks, four of them
  8.3–9.1 KB each. Each of those four blocks holds one poker `applyOrderedContribution`
  transaction whose proof argument is 7,776 bytes.
- The biggest cause: the three disputes repeat the same four contribution proofs, so twelve
  7,776-byte proofs (93,312 bytes) make up 68 % of the reduce transaction. The three disputes
  together are about 123 KB of its 136,300 bytes.
- The `multicall([reduceAndFinalize(...)])` with the three disputes, the latest snapshot, the
  encoded state and the inbound blocks was 136,300 bytes. Besu refused it: `-32000 Transaction
size exceeds the maximum allowed size`.
- The refusal reached `ReductionExecutor.submitDetached` as an unclassified error and ended every
  participant's runtime fatally at once. With no participant left, no newcomer could pass the
  initial sync, so the table stayed dead.

The size grows with the number of disputes in the window (up to one per participant for the same
fault), with the milestones per state proof, and with the application's block size. The local
Hardhat chain has no size limit, so no test reaches this.

**Status:** Open; high. Engineer decision pending on the direction.

## State proof size and finality liveness

<a id="find-proof-size-1-hmvk6n"></a>

### FIND-PROOF-SIZE-1-HMVK6N

**Current defect:** Nothing bounds the size of a state proof. `StateProofModule.tryBuildStateProof`
([StateProofModule.ts](../implementation/source/src/stateProof/StateProofModule.ts.md)) falls
back to one run of every block from the anchor (block 0 at the fork genesis) when it finds no later
final point. The run grows with each block. No rule posts a snapshot to move the anchor up when the
proof gets too big. The local check `verifyMilestonesFromTrustedStart` then runs out of gas, and no
peer can sync. The dispute upload cap `maxDisputeUploadBytes` of PR #627 covers dispute uploads
only, not the sync proof.

Observed 2026-11-27/29 on peer3-testnet, poker table `game2`
(`0x85f0759eb971229e10aaffd03eafefb1dcaa25f486b943c2ae772d0f24077626`):

- A timeout reduction at 21:03 UTC made fork `0xde8c524a…`. Its genesis lists one participant
  (`0x7Bb4E29C…`), and its inbound head is the JOIN block (`0x1c51…`, height 10) of the joiner that
  timed out (`0x48aEF9c9…`). The genesis was posted on-chain at height 0, and no later snapshot was
  posted.
- The lone participant wrote about 13,000 blocks with no chain event and no inbound message. Each
  block logged `didntSign: []`.
- Every spectate request from 06:38 on failed with "Local EVM execution failed: out of gas" in
  `completeStateProof`. The first failure came at about 4,000 blocks (about 3 MB of input against
  the `0xffffff` gas cap), and each later failure took longer. So the proof carried every block.
- Root cause unknown. With one signer, the fallback needs a required signer that the lone
  participant's signatures never match. `didntSign` uses the checksum-normalized snapshot union,
  so the extra address must come from `getMilestoneThresholdSigners`: a consumed joiner, or its raw
  (not normalized) address comparison. Neither is proven.
- Not reproduced: four scenarios built a one-block proof on the deployed and the current SDK: a
  lone survivor of a timeout, a lone participant whose joiner times out before its first block, a
  timeout after a consumed JOIN and a snapshot post, and "a lone survivor of a timeout keeps
  writing" in poker-contracts `timeout-eviction.spec.ts`.
- Diagnostic: "No final point in a long block run", once per fork, with the required, collected
  and missing signers. The bots deployed on 2026-11-29 log it at 100 or more blocks; the SDK in
  this tree logs it at 32 or more (`UNPROVEN_RUN_WARNING_LENGTH`). It has no test: no known
  scenario leaves a required signer unsigned while the others write, so it stays a diagnostic
  until the root cause is found.

**Proposed direction (Luka, 2026-11-29):** give a state proof a maximum size. When the next proof
would pass it, post a state snapshot so the anchor moves up and the history below is pruned.

**Status:** Open; root cause unknown, direction to confirm against the pruning work in PR #627.

<a id="find-finality-stall-1-f8rkbb"></a>

### FIND-FINALITY-STALL-1-F8RKBB

**Current defect:** No rule acts when finality stops advancing. A timeout
(`ParticipantTimeoutService`, [ParticipantTimeoutService.ts](../implementation/source/src/stateManager/chainFallback/ParticipantTimeoutService.ts.md))
fires only when the next writer writes no block in time. A participant that writes no block but is
never the next writer, or a required signer that never signs (for example a consumed joiner that
left), is never disputed. Blocks keep coming, none becomes final, and the proof grows without end
([`FIND-PROOF-SIZE-1-HMVK6N`](open-findings.md#find-proof-size-1-hmvk6n)).

In the `game2` case such a rule would not have fired even if it had existed in its likely form:
the per-block check (`didEveryoneSignBlock`, logged as `didntSign`) said every block was signed by
all. The rule has to use the same required-signer set as the proof builder, or the two disagree.

**Proposed direction (Luka, 2026-11-29):** when no block becomes final within K blocks, with K the
maximum number of participants, start an exit on-chain (a dispute that removes the non-signers).

**Status:** Open; engineer decision needed on the trigger and on which signers the exit removes.

<a id="find-sync-outbound-1-h5nk7j"></a>

### FIND-SYNC-OUTBOUND-1-H5NK7J

**Current defect:** Step 2.10 of `SpectateService.applySyncResponse`
([SpectateService.ts](../implementation/source/src/rpc/network/services/spectate/SpectateService.ts.md))
checks the served latest-fork outbound run up to the replay base. `getReplayBase` can return the
requester's own finalized state. The server serves the run only up to its own final point. When the
requester's own final point is above the server's with an exit between them, the honest run is
"too short". The requester rejects it as "latest-fork outbound blocks invalid" and blacklists the
server.

Observed 2026-11-20 on peer3-testnet, poker table `game3` (fork `0xf2e6eb79…`):

- A temporary opener (`0x4CDa…`) and `0x2b33…` reopened the channel. The bot's real key
  (`0x2cDC…`) joined as a pending participant and synced once without problems.
- Block 6 was the temporary opener's exit. The real key applied it with every required signature,
  so its own final point was h6 with one exit. The servers' final point was h4, with no exit.
- Blocks from its sources then made the real key check them through `syncBlockSource` (the intake
  path for a source no longer seated, or `probeSource`). Both honest answers (proof to h4, empty
  run) were rejected in the same second, and both servers were blacklisted.

The blacklist itself stays (Luka, 2026-11-29); only the check is wrong.

**Proposed direction:** plan `temp/plan/40-sync-outbound-check-to-proven-point`. Judge the served
run only up to its own top block, and reach an own-state base through the requester's stored
outbound blocks.

**Status:** Open; plan written, not implemented.

## Transaction size limit

<a id="find-calldata-1-sz02tk"></a>

### FIND-CALLDATA-1-SZ02TK

**Current defect:** The SDK does not keep its chain transactions under the size Ethereum execution
clients accept. Geth and Besu refuse a transaction above 128 KiB (131,072 bytes) into their
transaction pool (Besu `--tx-pool-max-tx-bytes`), so an oversized transaction is never mined.
Nothing in the protocol or the SDK bounds the calldata of the transactions it sends to the channel
manager: block calldata posts, snapshot posts, dispute uploads (with or without block calldata),
fraud-proof applications, the kill and dispute multicalls, and the reduce multicall. Their size
grows with application block size, state proof length, the number of disputes and the number of
participants. The local Hardhat chain accepts any size, so the test suite never checks this limit.
A first observed failure is
[`FIND-REDUCTION-2-VR8R8H`](open-findings.md#find-reduction-2-vr8r8h).

**Required:** every transaction the SDK sends MUST stay within 128 KiB of encoded size for any
reachable protocol state, by design and not by chance: each submission path needs a stated bound
that holds for the worst case it can reach, and a test chain that enforces the limit.

**Dispute uploads (2026-11-26):** the chain refuses a dispute upload whose encoded dispute is above
`maxDisputeUploadBytes` (`ErrorDisputeUploadTooLarge`). The cap is a deploy parameter of the
manager, read like the dispute gas limit, so a new value needs no ABI change; 0 at deploy selects
the default of 30,720 bytes. The default is derived from measured sizes at 32 participants: an
encoded dispute grows by 5,696 bytes per hop, a final proof by 7,552 bytes per hop on about 864
fixed bytes, and the kill's fixed part is 1,956 bytes, so a dispute at the cap plus a final proof
of 4 hops fits one 64 KiB kill (about 1.8 KB to spare). An honest dispute at the cap holds 5 hops of
31 signers. `DisputeBuilder` reads the cap and builds no dispute above it: when the latest dispute
does not fit, it uploads the highest lower dispute that fits, never one below this peer's own
latest signed block (that one is killable as not latest), and none when no such height fits.
The stored proof is bounded by a snapshot update: once its hops encode to more than half of the cap,
each participant whose record is due posts the final point, one post lands, and every peer
re-roots there ([`REQ-PROOFSTORE-11-JKK01Y` (A snapshot update when the stored proof grows)](../specification/storage/proof-store.md#req-proofstore-11-jkk01y); the posting rule decided by the design owner on 2026-12-04, the bound an implementation choice). An honest
dispute is then built from a record near half of the cap, not from one that grew without limit.
Residual: the update is not sent while the fork has a dispute window or while an inbound block
waits on chain. Colluders who keep a window open or an
inbound block pending can still grow F past 4 hops, and then the kill exceeds
64 KiB. The auditor then sends no kill: its audit goes on, and it stores the unsendable counter only
when no other counter applies, while its own dispute still lands
([`REQ-FP-7-4DD0D7.T11.P23`](../specification/disputes/fraud-proofs.md#req-fp-7-4dd0d7.t11.p23),
[`REQ-FP-7-4DD0D7.T11.P24`](../specification/disputes/fraud-proofs.md#req-fp-7-4dd0d7.t11.p24)). An honest history that refuses snapshot updates can also grow its own dispute past the
cap.

**Accepted residual (decided 2026-11-26):** with the 30,720-byte cap, an honest dispute above the
cap (more than 5 hops at 32 participants) builds no dispute. This is accepted: channels are not
expected to reach 32 participants, and the size-triggered snapshot update keeps an honest history
near half of the cap.

**Status:** Open; high. The dispute-upload residual above is accepted; the other submission paths
still need their bounds.

## Membership-read ownership consolidation

<a id="find-membership-read-owner-1-8826as"></a>

### FIND-MEMBERSHIP-READ-OWNER-1-8826AS

**Current gap:** _Resolved for implementation (2026-10-11)._ The accepted consolidation under
[`REQ-SDK-ARCH-1-7H14H6` (Explicit ownership)](../specification/runtime/sdk.md#req-sdk-arch-1-7h14h6)
is implemented:
[MembershipService](../implementation/source/src/stateManager/membership/MembershipService.ts.md)
owns `isSignerPendingInMirror` (local-only pending observation for the force-join counters),
`isSignerPendingOnChain` (local-first pending lookup with chain confirmation on absence) and
`isSignerOnChain` (direct-chain seated-plus-pending lookup).
[ChannelJoinService](../implementation/source/src/stateManager/membership/ChannelJoinService.ts.md)
and [EventHandler](../implementation/source/src/eventHandlers/EventHandler.ts.md) call them; the
three policies stay distinct.

**Disposition:** Luka accepted CY1 on 2026-10-11. No policy collapse, new caching or outage
fallback. The callers' existing join, leave and event-handler cases passed in the recorded full SDK
gate. The caller-boundary cases
[`UNIT-TEST-MEMBERSHIP-SERVICE-1-EDFKZF.P70`](../implementation/source/src/stateManager/membership/MembershipService.ts.md#unit-test-membership-service-1-edfkzf)–`.P77`
had no assigned evidence in that gate (review 7 TY1, review 8 DY1/TY7): `.P71`–`.P73` and `.P77` are
now mapped to existing tests and `.P70`, `.P74`–`.P76` have new `MembershipService` cases;
verification is pending the next gate.

## Exit-post error classification

<a id="find-exit-post-1-aqzzvf"></a>

### FIND-EXIT-POST-1-AQZZVF

**Current defect:** _Implemented (2026-10-11)._ `LeaveChannelService.postExitSnapshot` now splits
exit-post errors: a chain refusal listed in `EXIT_POST_REFUSALS` is logged through the internal
logger and the next finalized block posts again; any other error is rethrown as an unhandled
rejection and is fatal for the runtime. The post stays tracked by its scheduled task, so disposal
bounds its wait. Before, every error reached `TimeoutManager`, which used `console.error` and
swallowed it, contrary to
[`REQ-LIF-10-QR8NQ9` (Terminal runtime departure)](../specification/settlement/lifecycle.md#req-lif-10-qr8nq9);
see the
[file report](../implementation/source/src/stateManager/membership/LeaveChannelService.ts.md).

**Disposition:** Luka accepted review 5 FO1 on 2026-10-11. Verified:
[`REQ-LIF-10-QR8NQ9.T1.P24`](../specification/settlement/lifecycle.md#req-lif-10-qr8nq9.t1.p24) and
[`REQ-LIF-10-QR8NQ9.T1.P25`](../specification/settlement/lifecycle.md#req-lif-10-qr8nq9.t1.p25) are
mapped to the refused and fatal exit-post cases, which passed in the recorded full SDK gate.

## Sync reduction gas and failure attribution

<a id="find-sync-reduction-gas-1-aje985"></a>

### FIND-SYNC-REDUCTION-GAS-1-AJE985

**Current defect:** A local sync reduction out-of-gas is classified as invalid served evidence and
can blacklist its responder; end-to-end reduction gas sufficiency is not established by that
classification.

**Disposition:** Open; high. Luka explicitly deferred all remediation and related coverage outside
PR #520 on 2026-10-07.

**Confirmed by code inspection.** [SpectateService’s reduction catch](../../../src/rpc/network/services/spectate/SpectateService.ts#L363-L368)
calls `rejectSync` for errors recognized by [isLocalEvmExecutionFailure](../../../src/utils/evmErrorHandler.ts#L90).
That classifier accepts the same prefix which [ContractExecutor](../../../src/evm/contractExecutor/ContractExecutor.ts#L192)
uses for EVM out-of-gas. The consequence is a peer accusation for a local execution failure.
The [local gas grant](../../../src/evm/contractExecutor/ContractExecutor.ts#L43) is finite and funds each whole call;
its transition replay requirement does not establish a bound on all reduction work, proof checks and state restoration.
A local failure on a window the chain has not reduced is no verdict since
[`REQ-SYNC-4-AWHFPA` (No verdict for a dispute window the chain has not reduced)](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa); the verdict on a reduced window
and the gas bound stay open.
The local-mirror failure rule ([`REQ-MIRROR-4-H9C4YS` (Local-first evaluation, adverse answer confirmed)](../specification/enforcement/local-mirror.md#req-mirror-4-h9c4ys)) forbids turning local resource failures into verdicts.
The sync failure rule ([`INV-SYNC-3-A7A2ED` (Fail-closed with caller-owned consequence)](../specification/peer-communication/synchronization.md#inv-sync-3-a7a2ed)) separates invalid evidence from internal failures.

**Evidence limit.** No valid served reduction was reproduced exhausting its local grant in this assessment,
and no valid reduction was demonstrated to exceed an on-chain block gas limit. Local out-of-gas does not
prove on-chain impossibility: the chain transaction can receive a different gas grant. Conversely, increasing
the local grant or rethrowing the exception is not proof of successful on-chain replay. Existing
[local EVM gas tests](../verification/tests/test/evm/InvalidStateTransitionError.test.ts.md) concern transition/call-frame
failures, not a complete reduction admission-to-settlement guarantee.

**Engineer disposition (Luka, 2026-10-07).** Address this later, not in PR #520. A valid reduction must be
able to replay successfully on-chain; the follow-up must investigate the complete gas/liveness boundary,
not merely change the blacklist catch. This is a scope deferral, not a claim that the risk is fixed or safe.
No production behavior or gas configuration is changed for this finding in this PR.

**Follow-up obligations.** Establish supported reduction/input bounds and measure the real reduction path
against local execution grants and chain block/transaction limits. Reproduce local exhaustion with valid
served evidence; verify failure without blaming an honest responder and recovery with sufficient gas.
Demonstrate successful submission and settlement on-chain for the supported worst-case reduction, including
proof verification and state restoration. If supported inputs cannot fit, have the engineer decide the
protocol/admission remedy. Keep genuine invalid-evidence and executor/transport failure oracles distinct.
The [SpectateService report](../implementation/source/src/rpc/network/services/spectate/SpectateService.ts.md)
remains subject to this finding; the gas/liveness evidence is outstanding.

## Retained proof evidence and installed history

<a id="find-proof-persistence-1-hyc9ds"></a>

### FIND-PROOF-PERSISTENCE-1-HYC9DS

**Current defect:** _Audit path resolved (2026-11-27); sync path open for installed proofs only._
Unexecuted retained support can still contaminate installed history through the persistence of a
sync that installs and produce unsupported replay accusations. An audit no longer writes it, and
neither does a sync that keeps a proof out.

**Disposition:** Audit path resolved by the proof-evidence store (2026-11-25, evidence-store
details 2026-11-27). Since 2026-12-02 the evidence store is deleted, and `DisputeStorage` keeps only
each audit's audit result (Decided (2026-12-04): implementation choice under the design owner's §3
of 2026-12-02: "we keep the blocks of a dispute audit replay for one reason only: if that reality
wins, we can reduce to it"). Sync path narrowed (2026-11-27): a proof that verifies only from
a start below the requester's own final point is not installed
([`REQ-SYNC-5-M7W6JX` (Install only from where the requester stands)](../specification/peer-communication/synchronization.md#req-sync-5-m7w6jx)); it writes nothing to
block history or the stored proof, and nothing of it is kept (changed 2026-12-02: a side chain is no
longer kept as sync evidence). A proof that installs seeds the stored proof alone, with no block outside it. Details, the resolution and the remaining regressions below.

**Resolution (audit path, 2026-11-27).** Block history holds only executed or proven blocks.
"Executed" includes the blocks an audit replays from a dispute's last-milestone tail: they are
judged from the block before them and stored by coordinate, first write wins, without moving the
view. What the walk verifies but does not execute is not written to block history and not as change
points. Hash-keyed inbound and outbound runs stay in their stores.

**Update (2026-12-02), from the design owner's decisions** (review of 2026-11-30: "persisting
evidence because I may see something later is not needed"; review of 2026-12-02: "Drop the
evidence store"). The proof-evidence store is deleted. An audit keeps
only its audit result in the dispute store: the dispute's fork, its latest snapshot and, when held,
its encoded latest state; a hop that conflicts with a held block keeps nothing
([`REQ-SP-10-JMVHTB` (After successful synchronization, persist the verified start and retained…)](../specification/disputes/state-proofs.md#req-sp-10-jmvhtb)). Reduce data and the final-dispute genesis read
held data first, else the audit result. The tail replay base is the held state, else the posted
state. The final-history conflict search uses the stored proof only. A sync keeps nothing of a
proof it does not install. A fork's audit results are dropped when the fork is released
([`REQ-PROOFSTORE-8-R38KY5` (History pruning)](../specification/storage/proof-store.md#req-proofstore-8-r38ky5)). Evidence:
[unexecuted support and readers](../verification/tests/test/unit/DisputeReplayPersistence.test.ts.md) and
[sync replay base](../verification/tests/test/unit/SpectateServiceReplayBase.test.ts.md).

**Update (2026-12-01).** A node's own executed blocks are in its stored proof only. The block store
holds only the blocks that a dispute replay executed, until their fork is left; nothing there is
agreed history or says what the next block is ([`REQ-PROOFSTORE-9-H50Z18` (The tail and the head)](../specification/storage/proof-store.md#req-proofstore-9-h50z18)). Since 2026-12-02 the block store is deleted: a dispute replay stores nothing.

**Residual (audit path).** Resolved (2026-12-02). Decided (2026-12-04): implementation choice under
the design owner's rules. A
dispute replay stores no block, snapshot or state: it keeps each replayed point in memory for the
next block's predecessor and passes the latest one to the audit's further checks and its audit
result. A side dispute's replay therefore leaves nothing a later replay or a live block meets at its
height, and live validation compares an incoming block only with the stored proof's blocks. The design
owner on the exception it needed: "live validation should compare an incoming block only with canonical
blocks (the stored proof), never with replayed blocks… Remove it". Accepted loss: a double signature
visible only across two audits (a side copy in one, the honest block in the other) is no longer
proven by the auditor. Evidence:
[replayed tail of another dispute](../verification/tests/test/unit/DisputeReplayPersistence.test.ts.md).

**Open; high, with a potential honest-auditor slash. Engineer disposition (2026-10-06): defer the
implementation and regression tests to a follow-up PR.** Luka requested that PR #519's SR1
finding and its TO1/TO2 coverage gaps remain recorded here. This deferral does not resolve the
finding, select a remedy, approve the remaining risk, or establish that the slash was executed.

**Scope decision: all SR1 work is outside PR #519.** This includes the proposed replay-conflict
guard, block-counter preflight, installed-head bound, evidence storage, proof rejection rules,
and every related unit/E2E regression. Atomic sync persistence is resolved separately under
[`FIND-STATE-1-0K7XMY`](open-findings.md#find-state-1-0k7xmy). Suggestions described as independent
corrections are also deferred. The acceptance-rule decision belongs to the follow-up PR; it is
not a pending question for this PR. See the [renewed SR1 review](https://github.com/peer3to/state-channels-plus/pull/519#discussion_r4192952809).

Sources: [SR1](https://github.com/peer3to/state-channels-plus/pull/519#discussion_r4192733246),
[audit coverage TO1](https://github.com/peer3to/state-channels-plus/pull/519#issuecomment-6011676218),
and [sync coverage TO2](https://github.com/peer3to/state-channels-plus/pull/519#discussion_r4192733261).
Static inspection of commit `fd35d7b983af52874c751bdd39079a67ea0b4ebd` supports the storage and
counter path below. The complete adversarial audit, slash and responder-blacklist workflows
have not been executed for this finding.

**Mechanism.** A milestone's supporting blocks are checked for decoding, channel/fork, linkage,
height and signatures; they are not executed by that walk. Only its first point is proven final,
and only the last milestone's tail is replayed. Milestone first heights are ordered, but the
runs do not have a cross-milestone identity check. An earlier anchored run can contain honest
blocks 60–70 plus author-signed 71′, while a later milestone begins at the real final block 71.
Both identities can therefore occur in a proof accepted by the current walk.

[AgreementManager persistence](../../../src/agreementManager/AgreementManager.ts#L422) puts
retained support into the coordinate block store. It compares candidates with existing storage,
not with each other. Tail exclusion is by hash, so it covers identical repeated blocks only.
The block store (deleted 2026-12-02) kept the first different block at a
coordinate and refused the second. This could preserve 71′ while losing the real final 71.

**Audit path.** Auditor A's view ends at v. Dispute X carries an earlier retained run with
v+1′, signed by participant E rather than submitter D, and a later final point at or below v.
X must otherwise satisfy admission and auditing checks, for example by contributing to an
existing window. After X persists, honest Y replays the real v+1 by a different author W.
[Conflict validation](../../../src/stateManager/ingest/ValidationService.ts#L449) can treat the
stored, unexecuted v+1′ as proof that W's linked block is an invalid transition.
[DisputeValidationStrategy](../../../src/stateManager/validationStrategy/DisputeValidationStrategy.ts#L95)
then stores a wrapped block counter without preflighting its validity on chain.
[The apply handler](../../../contracts/V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol#L33-L34)
can slash the eligible sender when that counter fails. Reproduce all prerequisites and the
actual chain verdict before claiming a demonstrated slash.

**Sync path.** [Sync persistence precedes tail replay](../../../src/rpc/network/services/spectate/SpectateService.ts#L556).
Retained support may advance the installed view, including when an earlier run extends beyond
the last run. A later rejection does not roll back prior persistence. A subsequent honest
response can collide with the stored support, producing `payload persistence aborted` and
blacklisting its responder. The pending-participant path also reaches live conflict handling.

**Owning requirements and implementation.** This affects
[`REQ-SP-10-JMVHTB` (After successful synchronization, persist the verified start and retained…)](../specification/disputes/state-proofs.md#req-sp-10-jmvhtb),
[AgreementManager](../implementation/source/src/agreementManager/AgreementManager.ts.md),
[dispute validation](../implementation/source/src/stateManager/dispute/DisputeValidationService.ts.md),
and [spectating](../implementation/source/src/rpc/network/services/spectate/SpectateService.ts.md).
Retaining reconstruction evidence must not by itself establish executed history or an invalid
transition. The current reports and passing suite do not certify that separation.

**Follow-up direction, not an accepted design.** Keep retained evidence separate from executed
history, preserve signatures needed for reconstruction, bound the installed head by the proven
endpoint, and verify block counters before an auditor can submit them. Decide whether a
contract-valid proof with different signed identities at one height is rejected by sync or
accepted with separate evidence storage; the current plan does not select that extra rejection
rule. Sync now detects proof conflicts before any write and stores its history in the same synchronous
step as its install ([`FIND-STATE-1-0K7XMY`](open-findings.md#find-state-1-0k7xmy)); a later tail-replay failure
still keeps that history, so all-or-nothing persistence across replay stays a proposal. Evaluate it
against incremental replay and existing evidence retention before choosing the implementation. No contract validity change or rollback policy is selected here.

**Required follow-up regressions (not implemented or credited):**

- Through `validateDispute`, audit X then honest Y at the chain tier with a view ending at v.
  Require Y to remain valid, no unsupported counter for Y, and no unexecuted conflicting block
  occupying Y's executed-history coordinate. Include both audit persistence orders where relevant.
- In one real dispute window with a lagging auditor, require no false kill against Y and no
  auditor slash. Verify actual submitted counters and chain outcomes.
- Supply one walk-valid proof containing different, validly signed blocks at one height.
  Apply the chosen acceptance rule without first-wins history poisoning; if rejecting, write neither.
- Sync an earlier support run extending beyond the last run; the installed head must equal the
  proven endpoint. Retained evidence must still allow required reconstruction.
- Apply a poisoned sync response, then an honest response from a different responder. The
  honest response must succeed without blacklisting that responder because of poisoned storage.
- Keep controls for identical overlapping blocks with complementary signatures, virtual finality,
  membership-change reconstruction, genuine invalid transitions and existing finalized conflicts.

[U63](../../../test/unit/DisputeReplayPersistence.test.ts#L323) repeats an identical failing tail;
[U123](../../../test/unit/SyncReconstruction.test.ts#L573) tampers bytes under the same author's
signature; [FR1](../../../test/unit/DisputeAuditTiers.test.ts#L47) tests conflicting final points.
These do not cover the distinct authenticated, unexecuted-support cases above. The first
regression above is covered by U135 (both orders) and U143; the others stay open. Closing the sync path requires the source fix, exact unit/E2E evidence, and
updated specification and mappings.

<a id="find-block-pipe-2-3pn059"></a>

### FIND-BLOCK-PIPE-2-3PN059 — A side block in a gap below the head is treated as agreed history

**Current defect:** _Resolved (2026-11-28)._ The conflict check now treats as agreed history only a
stored block on the hash-linked run that ends at the executed head, found by walking down from the
head on the conflict path only (since 2026-12-01 the executed blocks of the stored proof; Decided (2026-12-04): implementation choice under the design owner's §3 live-validation rule;
[`REQ-BLOCK-PIPE-2-PCXNT6` (Complete pre-execution validation)](../specification/block-progression/block-processing.md#req-block-pipe-2-pcxnt6), test
[`REQ-BLOCK-PIPE-2-PCXNT6.T2.P15`](../specification/block-progression/block-processing.md#req-block-pipe-2-pcxnt6.t2.p15) control; its gap test is deleted with the side block it staged). A side block a replay stored in a
gap below the head is off that run and gets no linked-conflict verdict. Residual, accepted: a
conflict inside a real gap, where no block of the run is held, is not detected. The record below
describes the defect as found.

A dispute replay stores each block it executes by coordinate without moving the head (first write
wins). The conflict check treats a stored block as agreed history when it is at or below the
executed head ([`REQ-BLOCK-PIPE-2-PCXNT6` (Complete pre-execution validation)](../specification/block-progression/block-processing.md#req-block-pipe-2-pcxnt6)). A head does not prove that every height below it
holds an executed block: after a compact sync the node holds no blocks below its installed point,
and history pruning removes blocks below the anchor. A side dispute's replay can
then store another author's valid block in such a gap. An honest block at that height linked to
the stored block before it then yields invalid-transition evidence against its honest author
(`ValidationService.checkConflictingBlock` → `strategy.invalidStateTransitionDetected`): the chain
rejects that proof and slashes the submitter. Code-traced, not executed.

Above the head there is no live defect. The conflict check raises no conflict there, and the
disputed-fork gate that follows it (`ValidationService.validateBlockConfirmation`, every live
strategy) discards the honest block: a side block exists only after a dispute on that fork was
mirrored, and the fork stays disputed until the dispute's resolution ends it. The block is not
executed and the head does not move on that fork, by design. A dispute replay's refused store is
harmless: replay chains by block object and snapshot hash, not by the stored coordinate.

**Update (2026-12-01).** No height of the stored proof above its final point can be missing: an append
takes the next height only, and a synchronization installs its tail without a gap. Tested
([`REQ-PROOFSTORE-8-R38KY5.T1.P23`](../specification/storage/proof-store.md#req-proofstore-8-r38ky5.t1.p23)). Below the final point only the blocks of the hop runs are compared.

**Update (2026-12-02). Decided (2026-12-04): implementation choice under the design owner's §3
live-validation rule.** A dispute replay stores no block, so
no side block can sit in a gap or above the head, and live validation compares an incoming block only
with the stored proof's blocks ([`REQ-BLOCK-PIPE-2-PCXNT6` (Complete pre-execution validation)](../specification/block-progression/block-processing.md#req-block-pipe-2-pcxnt6)). The tests that stored a
side block by hand are deleted with the cases they staged.

**Status:** _Resolved (2026-11-28)._

## Stored proof re-root without the restart state

<a id="find-store-reroot-1-cr2qvd"></a>

### FIND-STORE-REROOT-1-CR2QVD — A re-root that cannot restart keeps an anchor below the chain's

`StateProofModule.tryReRootStoredProof` first re-roots the record's own hops above the new chain
anchor, in their minimal form and else as they are; that path needs no state at the anchor, and it passes for own hops
(test [`REQ-PROOFSTORE-4-XB8Z9W.T1.P3`](../specification/storage/proof-store.md#req-proofstore-4-xb8z9w.t1.p3)). When those hops do not verify from the new
anchor, the fallback restarts the record at the anchor and needs the state there, which only the
final point and the points above it have. When that state
is not held, the record is kept unchanged with its older anchor
below the chain's ([`REQ-PROOFSTORE-4-XB8Z9W` (Re-rooting on a chain anchor advance)](../specification/storage/proof-store.md#req-proofstore-4-xb8z9w)). A synchronization to a final point
equal to the record's does not replace it, so a node with no later final point can keep that
older anchor. The kept record is unit-tested
([`REQ-PROOFSTORE-4-XB8Z9W.T1.P4`](../specification/storage/proof-store.md#req-proofstore-4-xb8z9w.t1.p4)); the sync case is code-traced, not executed.

**Status:** Open (2026-11-28); low. Decided (2026-12-04): implementation choice under the design
owner's rule: no extra retention for the fallback; keep the record. Later fix, not selected for scheduling: a synchronization installs
an equal final point when the record's anchor is below the chain anchor.

## Block 0 that keeps the genesis snapshot data

<a id="find-genesis-like-1-cp58jb"></a>

### FIND-GENESIS-LIKE-1-CP58JB — Places that still read a block 0 with the genesis data as the genesis

`StateSnapshot.isGenesis` (`src/models/StateSnapshot.ts:106`) is true when `forkID ===
snapshotDataHash`. A block 0 that leaves the state unchanged keeps the genesis snapshot data, so
the check is also true for that block's snapshot. Commit `b9cfadd50` fixed the stored proof's view
for that case (`StateProofModule.toView` now reads the next height from the stored record, and
`isLinkedToHead` no longer asks `isGenesis`), with unit tests ("block 0 keeps the genesis snapshot
data …", [`REQ-PROOFSTORE-9-H50Z18.T1.P33`](../specification/storage/proof-store.md#req-proofstore-9-h50z18.t1.p33) and
[`REQ-PROOFSTORE-9-H50Z18.T1.P34`](../specification/storage/proof-store.md#req-proofstore-9-h50z18.t1.p34)).

The same check still decides in these places, and none has a test with such a block 0, so their
behaviour there is unverified:

- `StateProofModule.knowsPoint` (`src/stateProof/StateProofModule.ts:852`).
- `StateProofModule.getHeldHopStartBelow` (`src/stateProof/StateProofModule.ts:944`).
- The final height of a received final point, `finalized.isGenesis ? -1 : …`, in
  `StateProofModule.unsafeMergeReceived` (`src/stateProof/StateProofModule.ts:1500`).
- The prune keep-set, `StateSnapshot.from(stored.anchorSnapshot).isGenesis`, in
  `StateProofModule.prune` (`src/stateProof/StateProofModule.ts:2644`).
- `StateProofModule.getHeadAbove` (`src/stateProof/StateProofModule.ts:2738`).
- `StateProofModule.isLaterSnapshot` (`src/stateProof/StateProofModule.ts:3060-3061`).
- `selectReceivedHops` (`src/stateProof/proofHelpers.ts:63`).
- Also: `StateProofModule.resetStoredProof` (`src/stateProof/StateProofModule.ts:1319`) and
  `StateProofModule.stageReceivedProof` (`src/stateProof/StateProofModule.ts:1585` and `:1595`).

The affected requirements are [`REQ-PROOFSTORE-8-R38KY5` (History pruning)](../specification/storage/proof-store.md#req-proofstore-8-r38ky5),
[`REQ-PROOFSTORE-9-H50Z18` (The tail and the head)](../specification/storage/proof-store.md#req-proofstore-9-h50z18) and
[`REQ-PROOFSTORE-10-0TA996` (The verdict on a received proof)](../specification/storage/proof-store.md#req-proofstore-10-0ta996). Not proven wrong, not proven right.

**Open for the design owner:** separately, `StateSnapshotStorage.storeStateSnapshot`
(`src/storage/StateSnapshotStorage.ts:32-33`) indexes any snapshot whose `isGenesis` is true as
the fork's genesis, so such a block 0's snapshot replaces the genesis snapshot under its fork. This
is unchanged from the base branch.

**Status:** Open (2026-12-05); known limit. To be closed outside this change, with a failing test
per place first.

## Wrong posted finalized-state bytes

<a id="find-audit-posted-state-1-0j61v1"></a>

### FIND-AUDIT-POSTED-STATE-1-0J61V1 — Wrong posted finalized-state bytes blind an auditor without that state

A dispute that posts its auditing data carries `latestFinalizedStateStateMachineState`, the full
state of the proof's final point, for auditors that do not hold it. The chain never checks those
bytes against the final point's state hash: the field is committed only through
`disputeAuditingDataHash` (`DisputeTypes.sol` `DisputeAuditingData`), and no contract reads it. The
auditor uses the bytes only when they hash to that state (`DisputeValidationService.getReplayBase`).
Other bytes are no evidence, so an auditor that does not hold the state, for example a pending
joiner, does not judge the tail ([`REQ-SP-9-RNXP56` (Both synchronization and dispute audit try the peer's latest finalized state,…)](../specification/disputes/state-proofs.md#req-sp-9-rnxp56); test
[`REQ-SP-9-RNXP56.T7.P9`](../specification/disputes/state-proofs.md#req-sp-9-rnxp56.t7.p9)). A disputer can therefore post other bytes and keep such an auditor from
countering a forged tail. This is no regression: the audit used to throw for such a dispute,
and no counter for wrong posted bytes exists. An auditor that holds the state uses its own, and a final-history
counter runs before any replay. Pre-existing; code-traced.

**Status:** Open (2026-11-28); a fix is a design change (an on-chain check of the posted bytes, or
a counter for them), not selected.

## Pruned history and the persisted head fork

<a id="find-store-prune-1-c47mrr"></a>

### FIND-STORE-PRUNE-1-C47MRR — A reopen refuses the gaps that pruning between hops leaves

Pruning is always on (2026-12-01): after every write of the stored proof the node holds, of the
executed history of its fork, only what that proof and its tail hold
([`REQ-PROOFSTORE-8-R38KY5` (History pruning)](../specification/storage/proof-store.md#req-proofstore-8-r38ky5)). Below the final point that is the anchor, the hops and their runs; the block
store holds no executed block at all. The persistence layer under review (not on this branch) checks the
head fork on reopen with `Storage.verifyHeadFork`, which throws "misses block" for any gap above
the lowest stored block (its test "refuses a gap in the head fork's stored blocks"). That check fails
closed on every reopen now. The persistence work must handle the missing history: persist the stored
proof, rebuild the points of the tail by replay from the final state, and drop the gap check. Reported
from the review of that persistence layer; not traced in this tree.

**Status:** Open (2026-11-28); for the persistence owner. Direction: the reopen check
accepts the gaps below the stored proof's final point, since their absence is never evidence.

## Pruned milestone snapshots of an omitted-data dispute

<a id="find-prune-milestone-1-5e7x27"></a>

### FIND-PRUNE-MILESTONE-1-5E7X27 — The omitted-data counter needs a snapshot only the disputer may hold

A dispute that omits its auditing data is countered with the snapshot that the first block of each of
its milestones commits. When such a milestone starts below an auditor's own final point, that snapshot
is pruned at the auditor, so the final-point regression counter cannot be built there
([`REQ-SP-9-RNXP56` (Both synchronization and dispute audit try the peer's latest finalized state,…)](../specification/disputes/state-proofs.md#req-sp-9-rnxp56)).
The design owner rejected posting milestone snapshots with an omitting dispute (2026-12-02). A dispute
that omits its auditing data now carries only its last milestone
([`REQ-DA-1-NVV85Z` (Block data whose calldata commitment is posted MUST be recoverable from the…)](../specification/security/data-availability.md#req-da-1-nvv85z)). An auditor that
holds no block of that milestone it kept and agreed on cannot judge the proof; when the disputer signed
a later block, the auditor kills the dispute as `DisputeNotLatestState`. Decided (2026-12-04):
implementation choice under the design owner's rule: the replay from the own final point may store the
invalid-block counter, since the chain checks that counter itself; done. A disputer that signed no
later block is accepted and the auditor uploads its newer view for reduction to choose, decided by
the design owner on 2026-12-04
([`OQ-SPEC-NOTLATEST-1-HFXNSJ` (A disputer that signed no block above its dispute)](../specification/open-questions.md#oq-spec-notlatest-1-hfxnsj)).
A last milestone that spans the auditor's final point Y's height is compared at Y: a match is audited
forward from Y, and a block X at Y's height that commits another snapshot is killed by
`DisputeConflictsWithFinalState` at Y (design owner, review of 2026-12-04, point 2)
([`OQ-SPEC-OMIT-1-78TWZY` (The one-milestone omitted-data dispute)](../specification/open-questions.md#oq-spec-omit-1-78twzy)).
That conflict also names an agreed block B of the last milestone with its snapshot, and the chain
refuses it when the inbound B consumed above Y's inbound head holds a JOIN of an address outside Y's
participants ([fraud-proofs.md §3](../specification/disputes/fraud-proofs.md)).

Decided (design owner, 2026-12-02), review §3 point 5: "That block and its snapshot are known to us,
so we know its inbound height. G is at or below that block, so G's inbound height is ≤ that
snapshot's inbound height. We use that snapshot for the inbound comparison of the kill." The
design owner's review of 2026-12-04, point 2, supersedes that upper bound: "Prove B itself final
using the threshold and virtual voting, then use that final point in the comparison with F. A
matching snapshot alone is not enough." Built 2026-12-04: the regression names an agreed block B of
the last milestone by its index, with its snapshot, and the chain proves B final by the walk of that
milestone cut to start at B ([fraud-proofs.md §3](../specification/disputes/fraud-proofs.md)). The
`uploadDispute` and `DisputeCommitted` ABIs are unchanged. A B the chain cannot prove final is
refused; the auditor pairs each final point with the lowest agreed block above it.

Built 2026-12-04, conflict: the conflict names its block X by milestone and block index and names
B, the lowest agreed block of the last milestone, with its snapshot. The check reads B's snapshot,
not X's. The sender may not hold X's snapshot, since X is on the other history. Only a check from G
or B refuses the case where the conflict is at an early hop while G consumed a later JOIN
(`test_FR2_sideChainFinalPointBelowTheJoinCannotKillTheHonestDisputeThroughAConflict`).

Residual of point 2. An auditor that keeps no snapshot of any block of the dispute's last milestone
(it keeps its anchor, hops, final point, head and tail) still offers one conflict at Y. Its stored
evidence fills the missing first-block snapshot with the fork genesis, so `selectAgreedBlock` falls
back to index 0 with that snapshot. Block 1 does not commit it, so the chain refuses the conflict
(unknown B). Measured: an omitted-data dispute whose one milestone starts at block 1, below Y, and
ends in a forged block at Y's height is accepted by that auditor (true, no counter), and the forged
block at Y's height is not replayed. So the same-height conflict of point 2 is not built for that
auditor. A JOIN consumed between G and X is not covered either: the lowest B is named, so a JOIN
after B and at or below X does not refuse the conflict. Evidence: the `DisputeAuditTiers` case "an
omitted-data dispute whose one milestone starts at block 1, below the auditor's final point Y, and
ends in a forged block at Y's height, while the auditor holds the snapshot of no block of that
milestone".

**Status:** Open (2026-12-04), for the design owner.

## Forks left without an anchor

<a id="find-left-fork-1-5kn298"></a>

### FIND-LEFT-FORK-1-5KN298 — A fork that never held the chain anchor is not released

A left fork is released when the chain anchor leaves it and the node no longer executes it
([`REQ-PROOFSTORE-8-R38KY5` (History pruning)](../specification/storage/proof-store.md#req-proofstore-8-r38ky5)). A fork between two reductions that never held the chain anchor gets no such event, so
its genesis, the blocks and snapshots it executed, and the audit results of its disputes stay until
the node stops. A dispute replay stores no block (since 2026-12-02), so no replayed block stays. Its
stored proof is gone with the next fork's. Memory only; no verdict reads them. Code-traced.

**Status:** Open (2026-12-01); known limit.

## Atomic state updates across the VM and storage

<a id="find-state-2-4bh3y1"></a>

### FIND-STATE-2-4BH3Y1

**Current defect:** A state update is not atomic across the local VM and storage. Tasks outside the
state mutex can read the new VM state together with the old fork.

**Disposition:** Open (2026-10-08). Luka deferred the design; no remedy is selected.

**Confirmed by code inspection.** [StateApplicationService.prepare](../../../src/stateManager/snapshotUpdate/StateApplicationService.ts#L128)
writes the new state into the VM ([L132](../../../src/stateManager/snapshotUpdate/StateApplicationService.ts#L132)) and then awaits
VM reads and two chain reads ([L134](../../../src/stateManager/snapshotUpdate/StateApplicationService.ts#L134),
[L136](../../../src/stateManager/snapshotUpdate/StateApplicationService.ts#L136)). Storage, `forkId` and status change only later, in the
synchronous [commit](../../../src/stateManager/snapshotUpdate/StateApplicationService.ts#L151). The state mutex orders the writers,
and the synchronous commit makes storage, fork and status change together. Neither covers the VM. In that window, readers that do not hold
the mutex check the old fork and then read the new VM state:
[ParticipantTimeoutService](../../../src/stateManager/chainFallback/ParticipantTimeoutService.ts#L61-L66),
[EventHandler.onChainSlashed](../../../src/eventHandlers/EventHandler.ts#L678-L690),
[LeaveChannelService.startCommittedLeave](../../../src/stateManager/membership/LeaveChannelService.ts#L232) and
[MembershipService.armForceJoinDeadline](../../../src/stateManager/membership/MembershipService.ts#L435-L436).
When `persistHistory` refuses the install, the VM is restored, but those readers may already have acted on a state that was never installed.
Block commit has the same order: the VM holds the block's result before
[BlockCommitService](../../../src/stateManager/block/BlockCommitService.ts#L49-L87) stores its snapshot and block.
The [doc comment of unsafeSetLatestState](../../../src/stateManager/snapshotUpdate/StateApplicationService.ts#L40-L50) now says
that the VM already holds the new state during prepare, while storage, fork and status do not change yet.

**Relation to [`FIND-STATE-1-0K7XMY`](open-findings.md#find-state-1-0k7xmy).** Its resolved sync part makes storage, fork and status
change together. It does not make the VM change together with them.

**Async storage.** The current atomicity of storage, fork and status depends on synchronous storage: `persistHistory()` and `commit()` run
with no await between them. Once storage becomes async, that step can interleave with other tasks, and a crash can leave part of the
writes persisted.

**Engineer disposition (Luka, 2026-10-08).** Record the defect and defer the design. Concurrency must be kept: making the readers
take the state mutex is rejected.

**Follow-up obligations.** Define one way to update state atomically across the VM and storage. It must support async storage, and it must
keep reads concurrent. A task that meets an update in progress must wait until the update resolves, then see either the whole old state or
the whole new state. A refused or failed update must not be observable. Persisted writes of one update must be atomic on crash. Cover state
install, reduction genesis and block commit. Prove each with a regression in which a reader runs during the update and during its rollback.

## Codex Security reassessment

The [current Codex Security reassessment](./codex-security-triage.md) checks the 7 protocol findings of the supplied scan against `dispute` at `9dc243769`: **6 confirmed, 1 fixed**. Five of the confirmed findings have since been fixed: [`FIND-SECURITY-1-6SAJ4E`](open-findings.md#find-security-1-6saj4e), [`FIND-SECURITY-2-J3J60V`](open-findings.md#find-security-2-j3j60v), [`FIND-SECURITY-3-REDPJW`](open-findings.md#find-security-3-redpjw), [`FIND-SECURITY-4-02DYWZ`](open-findings.md#find-security-4-02dywz) and [`FIND-SECURITY-5-1KP5YX`](open-findings.md#find-security-5-1kp5yx); [`FIND-SECURITY-6-884TAJ`](open-findings.md#find-security-6-884taj) remains confirmed. This is static evidence, not runtime validation or engineer approval. The report includes exact paths, preconditions, counterevidence and proposed fix/test handoffs. The scan's 5 developer-tooling findings are tracked in the tooling's own documentation, as the report lists.

**Engineer decision (2026-09-30):** publish this assessment now, with no fixes in the change that adds it. Each finding below stays open until its fix and regression test land.

<a id="find-security-1-6saj4e"></a>

### FIND-SECURITY-1-6SAJ4E

**Current defect:** **Resolved (2026-10-02); high.** A zero proof target let outsiders kill honest
disputes.

**Proposed direction and handoff:** [Evidence and fix](./codex-security-triage.md#zero-verdict).
Done: `applyDisputeFraudProofs` kills only on a nonzero verdict equal to the declared participant
([DisputeFraudProofFacet.sol](../implementation/source/contracts/V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol.md)
decision 3); a zero-target failing proof leaves the dispute committed and slashes an eligible
submitter. Regressions:
[`REQ-DIS-3-C4KYSF.T1.P22`](../specification/disputes/disputes.md#req-dis-3-c4kysf.t1.p22) (Forge),
[`REQ-DIS-3-C4KYSF.T1.P19`](../specification/disputes/disputes.md#req-dis-3-c4kysf.t1.p19) (E2E).

<a id="find-security-2-j3j60v"></a>

### FIND-SECURITY-2-J3J60V

**Current defect:** **Resolved (2026-10-02); high.** Unlinked previous-state input could falsely
slash an honest signer. `_handleBlockInvalidStateTransition` now binds the previous snapshot to the
signed block before it judges the snapshot's fork
([FraudProofFacet.sol](../implementation/source/contracts/V1/StateChannelDiamondProxy/FraudProofFacet.sol.md)
decision 4); an unlinked snapshot is an invalid proof that slashes only an eligible submitter, and a
linked snapshot on another fork still slashes the signer. The replay also rebuilds the snapshot as
clients do (parent `originForkId`, first block at height 0, decision 5), so genuine predecessor data
never slashes an honest signer either. Regression:
[`INV-ENFFP-1-BGVZN4.T1.P12`](../specification/enforcement/fraud-slashing.md#inv-enffp-1-bgvzn4.t1.p12),
[`INV-ENFFP-1-BGVZN4.T1.P13`](../specification/enforcement/fraud-slashing.md#inv-enffp-1-bgvzn4.t1.p13),
[`INV-ENFFP-1-BGVZN4.T1.P15`](../specification/enforcement/fraud-slashing.md#inv-enffp-1-bgvzn4.t1.p15),
[`INV-ENFFP-1-BGVZN4.T1.P16`](../specification/enforcement/fraud-slashing.md#inv-enffp-1-bgvzn4.t1.p16).

**Proposed direction and handoff:** [Evidence and fix](./codex-security-triage.md#unbound-snapshot).

<a id="find-security-3-redpjw"></a>

### FIND-SECURITY-3-REDPJW

**Current defect:** **Resolved (2026-10-02); high.** Pruned genuine inbound history could falsely
slash honest authors.

**Proposed direction and handoff:** Done: a forged-inbound proof at or below the snapshot's inbound
head now reverts `RaceConditionBlockHeightTooOld` and slashes nobody; the SDK detector reads the
chain's predicate through `isUncommittedInboundMessageBlock`; dispute construction skips proofs the
chain no longer judges, and `dispute()` retries once after a race; `reduce` keeps the snapshot's
inbound height after a prune ([fix record](./codex-security-triage.md#pruned-inbound)). Mapped
regressions: [`INV-ENFFP-1-BGVZN4.T1.P14`](../specification/enforcement/fraud-slashing.md#inv-enffp-1-bgvzn4.t1.p14),
[`INV-ENFFP-1-BGVZN4.T1.P18`](../specification/enforcement/fraud-slashing.md#inv-enffp-1-bgvzn4.t1.p18),
[`INV-ENFFP-1-BGVZN4.T1.P19`](../specification/enforcement/fraud-slashing.md#inv-enffp-1-bgvzn4.t1.p19).

<a id="find-security-4-02dywz"></a>

### FIND-SECURITY-4-02DYWZ

**Current defect:** **Resolved (2026-10-05); medium.** Expired opening signatures could still
authorize channel creation.

**Proposed direction and handoff:** [Evidence and fix](./codex-security-triage.md#open-deadline).
Done: `open` rejects terms past their deadline (valid up to and including it, the join boundary)
with `RaceConditionOpenChannelExpired`, before any deposit or state change, per the engineer
decision on
[`OQ-SPEC-OPEN-1-12RH7A` (On-chain enforcement of the opening deadline)](../specification/open-questions.md#oq-spec-open-1-12rh7a)
and requirement
[`REQ-ENFADM-4-2NN96F` (Opening terms expire at their deadline)](../specification/enforcement/admission-and-funds.md#req-enfadm-4-2nn96f).
Regressions:
[`REQ-ENFADM-4-2NN96F.T1.P1`](../specification/enforcement/admission-and-funds.md#req-enfadm-4-2nn96f.t1.p1)–[`REQ-ENFADM-4-2NN96F.T1.P3`](../specification/enforcement/admission-and-funds.md#req-enfadm-4-2nn96f.t1.p3)
direct open,
[`REQ-ENFADM-4-2NN96F.T1.P4`](../specification/enforcement/admission-and-funds.md#req-enfadm-4-2nn96f.t1.p4)
retained signatures after SDK expiry. Engineer review pending.

<a id="find-security-5-1kp5yx"></a>

### FIND-SECURITY-5-1KP5YX

**Current defect:** **Resolved (2026-10-05); high.** Peer sync could make an honest node sign
fabricated inbound data.

**Proposed direction and handoff:** [Evidence and fix](./codex-security-triage.md#sync-inbound).
Done: `applySyncResponse` persists a dispute window's inbound blocks only when that sync's own local
`reduceAndFinalize` call executed the reduction. No other window persists the list: one final on
chain at the finality read persists none of its reduction inputs, and one reduced on chain between
that read and the window fetch, or one a concurrent sync already reduced locally, persists an empty
list. The genuine blocks arrive through chain events and chain-log recovery. The same change rejects
a window whose disputes name another fork or channel, which let the local reduce return early and
the sync adopt an unchecked successor fork
([`INV-SYNC-1-XCQZ28.T1.P15`](../specification/peer-communication/synchronization.md#inv-sync-1-xcqz28.t1.p15)).
The other reduction inputs followed under [`FIND-SYNC-4-KGP4KF`](open-findings.md#find-sync-4-kgp4kf). Engineer review
pending. Mapped regressions:
[`INV-SYNC-1-XCQZ28.T1.P11`](../specification/peer-communication/synchronization.md#inv-sync-1-xcqz28.t1.p11),
[`INV-SYNC-1-XCQZ28.T1.P14`](../specification/peer-communication/synchronization.md#inv-sync-1-xcqz28.t1.p14).

<a id="find-security-6-884taj"></a>

### FIND-SECURITY-6-884TAJ

**Current defect:** **Resolved (2026-10-03, window path 2026-10-30); high.** `applySyncResponse` binds the
genesis timestamp before persistence, to the step-1 chain genesis on the same fork and to the
origin window's chain-expired kill-period end for a successor fork; a mismatch rejects as "genesis
timestamp mismatch". Past genesis on chain no value authenticates it: sync keeps a held genesis, and the chain no
longer judges that fork's block 0 ([`FIND-FRAUD-1-TRWDPS`](open-findings.md#find-fraud-1-trwdps)). The same timestamp could also arrive as
the `latestStateSnapshot` of a genesis-case window (its disputes carry no block) that the sync
reduces itself, whose reduction pins only the snapshot data (handed over from
[`FIND-SYNC-4-KGP4KF`](open-findings.md#find-sync-4-kgp4kf)): that snapshot must now hash to the
`latestStateSnapshotHash` every committed dispute of the window signed, trusted once the chain
reports the window's kill period ended (Luke, 2026-10-30: no extra chain read, the flag comes
from the existing finality multicall).

**Proposed direction and handoff:**
[Evidence and fix](./codex-security-triage.md#sync-genesis-time). Mapped regressions:
[`INV-SYNC-1-XCQZ28.T1.P12`](../specification/peer-communication/synchronization.md#inv-sync-1-xcqz28.t1.p12),
[`INV-SYNC-1-XCQZ28.T1.P13`](../specification/peer-communication/synchronization.md#inv-sync-1-xcqz28.t1.p13),
[`INV-SYNC-1-XCQZ28.T1.P23`](../specification/peer-communication/synchronization.md#inv-sync-1-xcqz28.t1.p23).

## No relayer or RPC node available

<a id="find-no-endpoint-1-jfsvs6"></a>

### FIND-NO-ENDPOINT-1-JFSVS6

**Defect:** _Open (2026-10-28, engineer decision recorded; not implemented)._ When no endpoint of a
kind is available, the SDK only logs and waits. Relay: when every Holepunch relayer failed since the
last success, `RelayerPool.scheduleRetryAfterExhaustion`
([RelayerPool.ts](../implementation/source/src/transport/relay/RelayerPool.ts.md)) warns "All
holepunch relayers failed, retrying pool after backoff", clears the exclusions and retries after a
jittered exponential backoff (1 s base, 30 s cap) without end; with no relayer configured,
`HolepunchRelay.connectToRelayer` warns once and stays idle. RPC: when every node lost its socket,
`MultiRpcProvider.onNodeLost`
([MultiRpcProvider.ts](../implementation/source/src/evm/p2pRuntime/rpcNodes/MultiRpcProvider.ts.md))
warns once per outage, and every request waits in `waitForConnectedNode` for the first node to
reconnect; `forward` throws ("no RPC node is connected and none reconnects") only after
`stopReconnecting` or `destroy`. Relates to
[`REQ-UPG-5-YQV7MJ` (Relay retries converge without stale work)](../specification/peer-communication/transport-upgrade.md#req-upg-5-yqv7mj)
and [`REQ-CHAINOBS-2-2NCSQ3` (One endpoint per request, with failover)](../specification/runtime/chain-observation.md#req-chainobs-2-2ncsq3).

**Engineer decision (Luka, 2026-10-28):** when no Holepunch relayer is available (the pool is
exhausted, every relayer failed) and when no RPC node is available in `MultiRpcProvider` (every node
down), the SDK throws a fatal error instead of only logging and retrying or waiting.

**Open design point:** a transient outage of every endpoint, for example right after a mobile
resume while the sockets reopen, would then be fatal. The exact trigger is not decided: an empty
configuration only, an endpoint set that never reconnects, a time bound on the outage, or at once on
exhaustion. The specification requirements above change with the chosen trigger.

**Logging until then:** the components should log every relevant fact (URL, reason, attempt count,
backoff). Gaps seen in the code:

1. `RelayerPool.onFailure` logs the URL, the reason and the excluded count, but not the retry delay
   it schedules (failover jitter) or the current backoff attempt.
2. `RelayerPool.scheduleRetryAfterExhaustion` logs the delay, the capped backoff and the URLs, but
   not the backoff attempt number and not the failure reason of each relayer in the round.
3. `MultiRpcProvider.onNodeLost` logs only the node hosts: not the last failure reason of each
   node, the number of requests that wait, or when the outage started. Nothing logs the outage
   end or its duration at the provider level (each node logs only its own reconnect).
4. `RpcNodeProvider.logFailedAttempt` logs the host, the attempt count and the error, but not the
   delay of the next attempt that `scheduleReconnect` picks; later attempts are logged at most once a
   minute at warn level, the rest at debug level.

**Disposition:** Open; engineer decision on the trigger needed before implementation.

## Sync rejection blacklist

<a id="find-sync-blacklist-1-63namv"></a>

### FIND-SYNC-BLACKLIST-1-63NAMV

**Defect:** _Open (2026-10-31, engineer reassessment requested; not implemented)._ Every rejected
sync payload blacklists its responder for the rest of the runtime's life.
`SpectateService.rejectSync`
([SpectateService.ts](../implementation/source/src/rpc/network/services/spectate/SpectateService.ts.md))
calls `P2PManager.disconnectAndBlacklistPeerByEvmAddress` for each rejection reason, and nothing
outside tests calls `ProfileManager.unblacklistPeer`
([ProfileManager.ts](../implementation/source/src/ProfileManager.ts.md)). Every later handshake
from that address fails with "response signer is blacklisted", including the handshakes of a new
runtime of the same identity that joins again. So one false rejection of an honest responder locks
it out until the rejecting runtime is disposed.

**Observed (2026-10-31, liquidity table game1):** a runtime that joined right after the table was
reopened rejected a seated peer's payload as "latest-fork outbound blocks invalid" in the same
second the temporary opener posted a state snapshot. The responder went bust later, and every
rejoin of the same identity failed for about 3 hours (about 400 attempts, "the join confirmation
could not be collected") until the rejecting bot was restarted. The rejection itself is most likely
the outbound-run anchor race (the responder trims the latest fork's outbound blocks at its own
anchor while the requester checks them from its older chain anchor); that defect is tracked and
fixed separately.

**Engineer note (Luka, 2026-10-31):** a permanent blacklist is probably too harsh; take it easier
and reassess whether blacklisting on a rejected sync is a good idea at all. No change now.

**Open design point:** which rejections prove misbehavior (a payload that cannot be honest from any
point of view) and which can follow from a timing difference between two honest views (anchors,
snapshot posts, RPC node lag); whether a timing-dependent rejection should only disconnect, or
blacklist for a bounded time; and whether a new runtime of the same identity should start clean.

**Disposition:** Open; engineer decision needed before implementation.

## Implementation defects with a proposed direction

Distinct from open questions: for these, the finding is verified in code and a reasonable
direction exists, but the direction still needs engineer confirmation before implementation.
Each should become a normal fix + test once confirmed.

<a id="find-fraud-1-trwdps"></a>

### FIND-FRAUD-1-TRWDPS

**Defect:** _Resolved (2026-10-30)._ An honest peer filed a WrongGenesis proof that cannot succeed, and is slashed for it, when a block 0 is judged on a fork whose on-chain snapshot is already past genesis. `_handleWrongGenesis` returns invalid for that fork (contracts/V1/StateChannelDiamondProxy/FraudProofFacet.sol:295-297) and `applyFraudProofs` slashes the submitter of an invalid proof (FraudProofFacet.sol:19-25). A block 0 still reaches validation after a sync that persisted only history above the anchor: the queue lets stored heights through for double-sign detection, and `isLinked` then compares it with the stored genesis (src/stateManager/ingest/ValidationService.ts:412-418). Triggers: a genuinely wrong late block 0, or an honest block 0 judged against a genesis whose timestamp a sync responder altered while the chain was past genesis (the residual of [`FIND-SECURITY-6-884TAJ`](open-findings.md#find-security-6-884taj)). Code-traced, not executed. The unverified block-timestamp floor in `BlockProductionService.adjustTimestampIfNeeded` is tracked separately as [`FIND-BLOCK-TIMESTAMP-1-5NNFAZ`](open-findings.md#find-block-timestamp-1-5nnfaz).

**Fix:** Engineer decision (Luke, 2026-10-30): the chain is the source of truth, and a proof the chain can no longer judge reverts and never slashes the prover. `_handleWrongGenesis` reverts `RaceConditionBlockHeightTooOld(snapshotHeight, 0)` once the fork's on-chain snapshot is past its genesis, so neither the prover nor the author is slashed. `BlockValidationStrategy.wrongGenesisDetected` reads the chain snapshot (not the local diamond, which can lag) and files no proof there: another author's block 0 against the stored one disconnects its sources and author, an unlinked block 0 with none stored is dropped with no verdict (the node's own genesis may be the wrong one). `DisputeBuilder.constructDispute` leaves out a stored WrongGenesis proof the chain no longer judges, read from the chain, next to the forged-inbound skip, so a stale proof cannot revert the dispute multicall; a refusal that still lands makes `dispute()` rebuild, and the rebuild reads the chain with the contract's own genesis predicate and leaves the proof out, and `killDispute` treats it as a no-op. A third "no verdict" outcome that lets the batch continue was rejected: the dispute counts a bundled proof's slash in its `onChainSlashes`, so an ignored proof would leave an honest dispute that auditors kill. Regressions: [`INV-ENFFP-1-BGVZN4.T1.P21`](../specification/enforcement/fraud-slashing.md#inv-enffp-1-bgvzn4.t1.p21), [`INV-ENFFP-1-BGVZN4.T1.P22`](../specification/enforcement/fraud-slashing.md#inv-enffp-1-bgvzn4.t1.p22).

<a id="find-block-timestamp-1-5nnfaz"></a>

### FIND-BLOCK-TIMESTAMP-1-5NNFAZ

**Defect:** _Open (2026-10-30), unverified._ `BlockProductionService.adjustTimestampIfNeeded` may use a genesis
timestamp a sync responder altered, while the chain was past genesis, as the block-timestamp floor of a fork that
has no stored block yet. Split out of [`FIND-FRAUD-1-TRWDPS`](open-findings.md#find-fraud-1-trwdps), which this
residual did not close. Code-traced, not executed.

**Proposed direction:** Confirm whether the floor can come from an unchecked genesis timestamp at all; if it can,
read the floor from a value the chain authenticates.

<a id="find-contract-devlog-1-s97s2h"></a>

### FIND-CONTRACT-DEVLOG-1-S97S2H

**Defect:** `DisputeVerificationFacet` (eight calls in `verifyBalanceInvariantCheckSnapshot`) and
the `MathStateMachine` example (`leaveChannel`) import the development console library and keep live
logging calls, so a production build carries a precompile interaction the equivalence rules forbid
and dead bytecode against the module size limit
([`REQ-CONTRACT-SIZE-1-881Q6E` (Deployment size enforcement)](../specification/enforcement/contracts.md#req-contract-size-1-881q6e)).
`LocalDiamond` is local-only and exempt; `DoubleLinkedList` has its import and call commented out.

**Proposed direction:** Remove the imports and calls; have the production build reject the
development console import.

<a id="find-root-disposal-1-1zdqaw"></a>

### FIND-ROOT-DISPOSAL-1-1ZDQAW

**Defect:** _Resolved (2026-10-31)._ Disposal is now one host root dispose: a synchronous cut, one flat release list, then the children ([`REQ-RUNTIME-3-VQXW59` (Lifecycle convergence)](../specification/runtime/execution.md#req-runtime-3-vqxw59), permutations T1.P87 to T1.P96). What follows describes the state before that change. Root disposal, the cascade to child roots, and
the races around them are handled piecemeal in each component instead of in one place, so every
component that owns or uses child roots has to reason about lifecycle ordering itself. Current
instances:
[`AInternalRpcRoot.disposeRoot`](../implementation/source/src/rpc/internal/AInternalRpcRoot.ts.md)
orders an optional `prepare` step, child disposal and local cleanup.
[`ContractExecutorService`](../implementation/source/src/rpc/internal/services/contractExecutor/ContractExecutorService.ts.md)
adds its own admission gate, a per-caller settle-once latch and a bounded drain (`ADMISSION_DRAIN_MS`), plugged in through `prepare`, because its in-flight EVM work can call into its own
children (custom precompile roots).
[`createRoot`](../implementation/source/src/rpc/internal/createRoot.ts.md) chains hidden-parent
cleanup after child cleanup for parentless workers. `StateManager.stop` orders custom-RPC disposal,
the event-listener stop, the block-queue drain and the timeout-manager drain by hand
([StateManager.ts](../../../src/stateManager/StateManager.ts#L362-L378)); the sync timeout bounds
only a probe's request.
[`BlockQueueManager.dispose`](../implementation/source/src/stateManager/ingest/BlockQueueManager.ts.md)
drains its own work
([BlockQueueManager.ts](../../../src/stateManager/ingest/BlockQueueManager.ts#L632-L644)): it waits
for every in-flight probe and recovery with `Promise.allSettled`, clears the queues and the recovery
state only after all settle, and rethrows the first rejection, so a probe failure rejects `stop()`;
a fork recovery scheduled after stop never runs.
[`SpectateService`](../implementation/source/src/rpc/network/services/spectate/SpectateService.ts.md)
returns early once disposed: `applySyncResponse` returns false
([L173](../../../src/rpc/network/services/spectate/SpectateService.ts#L173)), a persistence abort
while disposed returns false without `rejectSync`
([L576](../../../src/rpc/network/services/spectate/SpectateService.ts#L576)), `persistSyncPayload`
aborts at mutex entry
([L1042](../../../src/rpc/network/services/spectate/SpectateService.ts#L1042)), and the
`persistHistory` commit callback returns false so the VM is restored
([L1056](../../../src/rpc/network/services/spectate/SpectateService.ts#L1056)). `ReductionExecutor`
checks disposal once before the reduce send and only skips the adoption after it; a reduce send
released after a full host teardown never settles (the destroyed ethers `WebSocketProvider` hangs at
populate or estimate), so its detached promise stays pending until
`DetachedPromises.awaitAllAndClear` times out (open, no code change). Also,
[`InitHandshakeService`](../implementation/source/src/rpc/network/services/initHandshake/InitHandshakeService.ts.md)
settles its own waits at shutdown. Consumers repeat the same pattern: poker's `PokerAutomation`,
`PokerProofService` and `HardhatVerifierOwner` each memoize a disposal promise, await an in-flight
child creation, catch its failure and dispose the handle. Each piece is correct and tested, but the
rules (stop new work, drain what uses children, bound the wait, dispose children, share one
completion, tolerate a creation still in flight) are spread across components and re-implemented per
owner.

**Proposed direction:** Centralize root lifecycle in the root infrastructure so components do not
coordinate it themselves. A root or service declares which work may use its children, and the
infrastructure alone owns: admission closing, draining admitted work before child disposal with one
bound, rejecting callers still waiting at the bound, creations still in flight during disposal, the
cascade and its error propagation, and shared repeated-disposal completion. Remove the per-component
copies (the executor admission latch, the consumer creation and disposal promises) once the central
mechanism covers them. Needs its own plan; no behavior change is intended, so the existing lifecycle
tests are the regression suite.

**Update (2026-10-30, dispose cut-off):** host disposal now starts with one synchronous cut-off in
[`P2pRuntimeHostRoot`](../implementation/source/src/rpc/internal/roots/P2pRuntimeHostRoot.ts.md):
the network (`P2PManager.dispose` closes every transport in the call, a later transport neither
sends nor hears), chain sends ([`HostNonceManager`](../implementation/source/src/evm/signer/HostNonceManager.ts.md)
`cut()`: a later or queued send never settles) and the parent event bus. `BlockQueueManager.dispose`
and its drain, the `TimeoutManager` running-task wait and the `StateChannelEventListener` stop drain
are deleted, so `StateManager.stop` no longer drains the block queue or running timer tasks, and a
reduce send frozen at the cut no longer holds disposal.

**Update (2026-10-31, dispose cut-off slice 2):** the per-component disposal guards behind the cut are
deleted (block queue, reduction manager and executor, channel join, dispute manager, spectate, the
P2P manager's handshake and initial-sync terms, the handshake guards, the negotiation and lobby status
writes); `ReductionManager`, `ReductionExecutor`, `ChannelJoinService` and `LeaveChannelService` lose
their `dispose`, and `StateManager.stop` is the one memoized producer stop. Their tests now dispose
through the root and assert what leaves the runtime (no frame, no transaction). Still open: the
executor admission latch and the consumer creation and disposal promises stay.

**Update (2026-10-31, dispose during setup, Luke: a dispose at any time ends disposed):** a runtime
build that completes after the cut cuts and disposes the runtime it built and fails the setup
([`REQ-RUNTIME-3-VQXW59.T1.P90`](../specification/runtime/execution.md#req-runtime-3-vqxw59.t1.p90),
[`REQ-RUNTIME-3-VQXW59.T1.P91`](../specification/runtime/execution.md#req-runtime-3-vqxw59.t1.p91)). A
host still starting is never disposed during its start: its parent's disposal ends it once the start
returns ([`REQ-RUNTIME-3-VQXW59.T1.P88`](../specification/runtime/execution.md#req-runtime-3-vqxw59.t1.p88),
[`REQ-RUNTIME-3-VQXW59.T1.P89`](../specification/runtime/execution.md#req-runtime-3-vqxw59.t1.p89)), so
that disposal is bounded by the start's own chain reads. A disposing runtime's warnings and errors are
logged at info ([`REQ-LOG-1-H2VQ8X` (Logging cleanup preserves surviving owners)](../specification/runtime/log-collection.md#req-log-1-h2vq8x)).

**Update (2026-10-31, late transports, Luke):** a wire transport that connects after the cut closes at
registration ([`ProfileManager`](../implementation/source/src/ProfileManager.ts.md) `setBannablePeerInfo`
for Holepunch and local discovery links, the `WebRTCTransport` constructor for a late channel), so its
socket closes and it sends and hears nothing ([`UNIT-TEST-PROFILE-DISPOSAL-1-HPXAWA.P3`](../implementation/source/src/ProfileManager.ts.md#unit-test-profile-disposal-1-hpxawa)). The per-send cut
predicate, its loopback exemption and the local discovery checks that only guarded transport creation
are deleted.

**Update (2026-10-31, dispose cut-off slice 3, Luke: one dispose that makes the runtime implode):**
[`P2pRuntimeHostRoot`](../implementation/source/src/rpc/internal/roots/P2pRuntimeHostRoot.ts.md)
`dispose` is the one disposal: the cut, then each edge of the runtime that outlives it released
once from the root (the custom RPC hook, the negotiation and lobby answers, the handshake barrier,
the spectate chain-head waits, the timeout manager, the event listener's node subscriptions, the
abort flush before the children; the gas report, the provider and the network close after them).
`StateManager.stop`/`dispose`, `StateChannelEventListener.stop`, `EventSyncService.stop`, the
gas recorder's and diamond's `dispose`, the executor service's `dispose` and the base
`MainRpcService.dispose` body are deleted, and the SDK services are no longer reached through the
consumer hook.

**Update (2026-10-31, dispose cut-off slices 4-5, Luke: as few sites as possible know about disposal):**
the custom RPC hook, the negotiation and lobby answers, P2PManager's network-cut promise and the
connect race are deleted; the application's pending channel calls reject with the runtime-disposed
error when the connection closes and no longer hold the parent reply drain. An abort ends in the same
root dispose. The root's release now also leaves every local discovery session of the manager, closes
watched peer connections (one still negotiating included) and removes the listeners left on a provider
the Clock keeps. The block-production, block-ingest and block-queue stop guards and the discovery
handshake-result check are deleted.
Still open: a request already parked on the state mutex at an abort can finish in memory after the cut
and answer the application before the connection closes, and a peer connection created after the
release closes only when its data channel arrives or ICE fails.

**Update (2026-11-02, late discovery joins, Luke: one line at admission):** a discovery join that
starts after the cut used to open a session that nobody released: the root's release had already left
every local discovery session, so a connect handler still running after the cut opened a new listener
and registry socket, and the worker did not drain within its bound (a 1-in-6 flake of the observer
dispose test). The joins are now refused where they register: `connectToPeers` in the Node and browser
[`LocalDiscoveryServer`](../implementation/source/src/utils/node/LocalDiscoveryServer.ts.md)
([browser](../implementation/source/src/utils/browser/LocalDiscoveryServer.ts.md)) and
[`Holepunch`](../implementation/source/src/Holepunch.ts.md) `join`, which also checks again after it loads
the swarm module, so a cut during the load creates no swarm. Evidence: [`REQ-RUNTIME-3-VQXW59.T1.P97`](../specification/runtime/execution.md#req-runtime-3-vqxw59.t1.p97), [`REQ-RUNTIME-3-VQXW59.T1.P98`](../specification/runtime/execution.md#req-runtime-3-vqxw59.t1.p98),
[`REQ-RUNTIME-3-VQXW59.T1.P99`](../specification/runtime/execution.md#req-runtime-3-vqxw59.t1.p99), [`REQ-RUNTIME-3-VQXW59.T1.P100`](../specification/runtime/execution.md#req-runtime-3-vqxw59.t1.p100), [`REQ-RUNTIME-3-VQXW59.T1.P101`](../specification/runtime/execution.md#req-runtime-3-vqxw59.t1.p101).

**Update (2026-10-31, dispose cut-off slice 6, Luke):** the parent reply drain is deleted for every
root: a request whose handler has not answered when the connection closes rejects with the
runtime-disposed error, and only the disposal's own acknowledgement still leaves. The root flushes its
logs before the connection closes, so the disposal-time gas report reaches the upload in worker mode.
Inline mode is marked deprecated; the disposal tests deleted as inline-only run in worker mode, except
the three that need inline mode's shared realm.

**Update (2026-10-31, executor admission drain, Luke: deleted):** the contract executor no longer waits
for admitted work. `ContractExecutorService.closeAdmission` closes admission and rejects every admitted
caller at once with the disposal rejection; each operation's later outcome is dropped, and
`ADMISSION_DRAIN_MS` and the settle-once latch are deleted.

**Update (2026-11-01, nothing left open, Luke):** each earlier "Still open" item is settled. The executor admission latch is deleted (the update above), and so is the consumer disposal hook (`MainRpcService.dispose`, slice 4). A request already parked on the state mutex may still answer the application between the cut and the connection close; [`REQ-RUNTIME-3-VQXW59` (Lifecycle convergence)](../specification/runtime/execution.md#req-runtime-3-vqxw59) allows that answer. Luke accepted the peer connection that the factory creates after the release: it closes on its own when its data channel arrives or ICE fails, so it is not tracked as a separate finding.

<a id="find-join-2-ek5dww"></a>

### FIND-JOIN-2-EK5DWW

**Defect:** _Open (2026-10-15, engineer: deferred)._ Concurrent first joins (and top-ups) to one channel are not coordinated: each joiner collects and submits on its own, so every join that lands first refuses the others' in-flight submissions (`ErrorJoinChannelConfirmationNotThresholdSigned`), and each refused joiner collects again and pays gas for another submission. [`ChannelJoinService.runJoin`](../implementation/source/src/stateManager/membership/ChannelJoinService.ts.md) and `runTopUp` mitigate it with the recursive retry, capped at the channel's maximum participant count ([`REQ-JOINSIG-1-8X1A4V` (Pinned-state authorization)](../specification/peer-communication/join-authorization.md#req-joinsig-1-8x1a4v)), so the joins still land within the retry cap (snapshot-move refusals share it), but with N concurrent joiners the last one can need up to N collections and N funded submissions, most of them refused.

**Proposed direction:** Coordinate concurrent join attempts in `JoinChannelService` (for example, joiners learn of each other's in-flight joins through the countersignature requests and sequence or combine their collections), so fewer joins race on chain and fewer refused submissions burn gas. Deferred by Luka on 2026-10-15; the recursive retry stays the current mitigation.

<a id="find-bqm-2-4b5b7q"></a>

### FIND-BQM-2-4B5B7Q

**Defect:** _Open (2026-10-15, engineer: deferred)._ A confirmation of a block the node already stored can still get its honest sender blacklisted. [`BlockQueueManager.ingestBlockConfirmation`](../implementation/source/src/stateManager/ingest/BlockQueueManager.ts.md) runs the network-source eligibility gate (`resolveSourceEligibility`; on `ABSENT`, `spectateService.sync` from the sender, then `disconnectAndBlacklistPeerByEvmAddress` when the cached eligibility is still not `ELIGIBLE`) before the stored-block check (`isPastBlock` / `isBlockStored`), and it judges eligibility by current membership, not by the block's own participant set. [`REQ-GOSSIP-4-J5Z4DF` (Eligible transport contribution)](../specification/peer-communication/block-gossip.md#req-gossip-4-j5z4df) requires this order ("Apply this gate to stored duplicates too"), so the code conforms and the gap is in the requirement. Scenario: Alice leaves with block N; Bob gets N from Charlie and commits it, so the off-chain eligibility published after N ([`BlockCommitService`](../implementation/source/src/stateManager/block/BlockCommitService.ts.md), `publishOffChainEligibility`) excludes Alice; Alice posts the exit snapshot and Bob observes it, so the on-chain eligibility excludes her too; Alice's own late copy of N then reaches Bob, resolves `ABSENT`, and Bob syncs from Alice and blacklists her, although N is already stored and her signature on it was valid. Luka judges it highly theoretical: posting the snapshot and observing it both take time, so N is normally gossiped from Alice first.

**Proposed direction:** Settle a confirmation of an already-stored block before the eligibility gate (a cheap hash lookup), or judge eligibility against the block's own participant set; either way amend [`REQ-GOSSIP-4-J5Z4DF` (Eligible transport contribution)](../specification/peer-communication/block-gossip.md#req-gossip-4-j5z4df) first. Deferred by Luka on 2026-10-15.

<a id="find-runtime-2-4b0d0q"></a>

### FIND-RUNTIME-2-4B0D0Q

**Defect:** _Open (2026-10-15); the disposal half resolved 2026-10-31._ Disposal is now a clean cut-off ([`FIND-ROOT-DISPOSAL-1-1ZDQAW`](open-findings.md#find-root-disposal-1-1zdqaw)); the sender blame below stays open. Runtime disposal was not a clean cut-off, and block ingest blames the sender for a local failure. Observed 2026-10-15 on a live poker bot: bot Bob busted and posted his exit snapshot. The chain's `ChannelStorageCleared` made [`EventHandler.onChannelStorageCleared`](../implementation/source/src/eventHandlers/EventHandler.ts.md) reset Bob's eligibility cache. Alice's block confirmation arrived in that gap, so [`BlockQueueManager.ingestBlockConfirmation`](../implementation/source/src/stateManager/ingest/BlockQueueManager.ts.md) started the eligibility refresh (chain reads and local EVM calls through [`MembershipService.resolveSourceEligibility`](../implementation/source/src/stateManager/membership/MembershipService.ts.md) → `refreshOnChainEligibility` → [`EventSyncService.synchronizeChainMembership`](../implementation/source/src/stateManager/eventSync/EventSyncService.ts.md)). Bob's leave completed and the poker client disposed the runtime. [`StateManager.stop`](../implementation/source/src/stateManager/StateManager.ts.md) → `BlockQueueManager.dispose` drains only `inFlight` (filled by `track`), and `ingestBlockConfirmation` is not tracked, so the root ([`AInternalRpcRoot.disposeRoot`](../implementation/source/src/rpc/internal/AInternalRpcRoot.ts.md), [`P2pRuntimeHostRoot`](../implementation/source/src/rpc/internal/roots/P2pRuntimeHostRoot.ts.md)) disposed the VM child under the running refresh → "Local contract transaction failed: Runtime child disposed". (2) The catch-all in `ingestBlockConfirmation` (`catch (error) { logger.error(...); return false; }`) turned that local failure into a sender verdict, and [`StateTransitionRpcMethods`](../implementation/source/src/rpc/network/services/stateTransition/StateTransitionRpcMethods.ts.md) blacklisted the honest Alice. The same catch-all blames the sender for any local failure (chain read, local EVM), contrary to [`REQ-GOSSIP-4-J5Z4DF.T1.P40`](../specification/peer-communication/block-gossip.md#req-gossip-4-j5z4df.t1.p40) (a local mirror failure during the refresh is fatal) and the rule that internal failures are fatal; see also [`DEF-9-724SXP`](open-findings.md#def-9-724sxp) and [`FIND-ROOT-DISPOSAL-1-1ZDQAW`](open-findings.md#find-root-disposal-1-1zdqaw). Impact today: low. The blacklist lives only in memory and is not persisted, so Bob's next session starts with nobody blacklisted.

**Proposed direction:** Design disposal as a hard cut-off of the process: first make sure persisted storage cannot be corrupted during disposal, then cut the network and RPC/chain connections, then shut the runtime down. After the cut-off nothing has lasting consequences, so internal components may fail as they stop; the part to design carefully is that unhandled and detached work (`DetachedPromises`, timeout tasks, in-flight ingest) cannot crash the top-level host process. Removing the ingest catch-all (local failures fatal, peer verdicts only from validation results, [`REQ-GOSSIP-4-J5Z4DF` (Eligible transport contribution)](../specification/peer-communication/block-gossip.md#req-gossip-4-j5z4df)) is part of the same design and is deferred with it. Deferred by Luka on 2026-10-15.

**Update (2026-10-16, PR #556):** Part (2) — blaming the sender — is fixed: the ingest catch now
logs the local failure and returns the accepting verdict, so no local failure blacklists, suspends
or strikes the sender ([`DEF-9-724SXP`](open-findings.md#def-9-724sxp)). **Engineer decision
(2026-10-16): the loose policy is adopted for block intake** — every ingest failure is tolerated
(logged, copy dropped, session kept) rather than surfaced as fatal, because an unaccounted honest
failure must never blacklist an honest node; the general rate limit (planned) is the spam bound,
and invalid inputs keep their explicit blacklisting verdicts. The ingest half of the
surface-vs-tolerate question is therefore closed; the disposal design above remains deferred on
its own. The swallow remains a recorded divergence from
[`REQ-GOSSIP-4-J5Z4DF` (Eligible transport contribution)](../specification/peer-communication/block-gossip.md#req-gossip-4-j5z4df)'s
refresh-is-fatal rule, recorded on the
[`BlockQueueManager` report](../implementation/source/src/stateManager/ingest/BlockQueueManager.ts.md).

**Update (2026-10-30, dispose cut-off):** `BlockQueueManager.dispose`, `track` and the `inFlight`
drain this entry cites are deleted; host disposal begins with a synchronous cut of the network,
chain sends and the parent bus (see [`FIND-ROOT-DISPOSAL-1-1ZDQAW`](open-findings.md#find-root-disposal-1-1zdqaw)),
so nothing the imploding runtime does after the cut leaves it as a frame or a transaction. The
VM child is still disposed under a refresh that is still running; that local failure is tolerated
by the ingest catch since PR #556.

**Side-effect audit of tolerating more (2026-10-16).** (1) No partial queue state: ingest's
mutations before a throw point are the pre-mutation block clone, one synchronous queue set/merge
(a mid-merge throw would leave only valid merged signatures), and the disputed fork's queue clear,
which the success path performs identically; the post-queue scheduling calls return a dummy handle
after disposal instead of throwing. (2) No liveness loss for the non-network callers (all ignore
the return value, as they did with `false`): calldata is stored before ingest is attempted, the
participant-timeout check ingests recovered calldata itself on each re-armed check, and later
validation reads the stored calldata — a fault-dropped validation is delayed, not lost. (3) Log
cost is one error line per swallowed network fault (two on the sync-application loop), bounded by
the accepted frame rate until the general rate limit lands; no state grows. The one attacker-shaped
cost remains the absent-sender sync-application loop, bounded by per-peer in-flight sync coalescing
until rate limiting; a crafted payload that throws there is not demonstrated.

<a id="find-runtime-4-5zzd5t"></a>

### FIND-RUNTIME-4-5ZZD5T

**Defect:** _Open (2026-10-30, engineer: deferred)._ A seated peer whose runtime was paused, with
no event handling, cannot catch up with a whole dispute cycle it missed and fails fatally. Example:
a background tab or a frozen process. Sequence, while the peer is away:

1. Other peers dispute the current fork (for example a timeout of another participant), reduce it,
   and post the state snapshot update of the new fork.
2. That update deletes the dispute windows and prunes the old inbound message blocks
   (`_clearStorage` in `StateSnapshotFacet.sol`).
3. On return, [`EventHandler`](../implementation/source/src/eventHandlers/EventHandler.ts.md)
   handles the missed events in order:
    - the old disputes are ignored, because their windows are gone (`getRelevantWindow`);
    - the reduction event's challenge period reads as not expired, because the window is gone. Its
      validation passes, and `tryReduce` stands down on the missing window;
    - `onStateSnapshotUpdated` then meets a snapshot it does not know. The peer is still listed
      (`signerRemoved` is false), so it throws "unknown snapshot while participant/pending, fatal".

The same holds for a missed final dispute. Before `getRelevantWindow`, its event still ran
`completeWithGenesis`, which could rebuild the new fork from the event's auditing data. It is now
ignored like the others (engineer decision 2026-10-30: same deferral).

This failure of a seated peer is derived from the code, not observed. A peer that the update
removed leaves: `LeaveChannelService.dropIfRemovedWhileAway` ends its membership when a snapshot
update it never installed removed it and the chain no longer lists it. `checkLeft` alone cannot,
because it reads the participants of the stale local fork, which still lists the peer (fixed
2026-10-30). After that drop the stale fork still runs locally: the participant-timeout check reads
the local participants, not the status, and a committed block of that fork can set the status back
to participating. Deferred with this finding. Seen 2026-10-30 on the poker web app:
the phone was the removed peer, on channel
`0xba7b073a1a062661814979c9968eb4bf2cdc07033bce1ac06ebf29e0b4bb7675`. Before
`getRelevantWindow`, it failed earlier: it audited the old disputes against the pruned chain, tried
to kill them, and failed to build its own state proof. The resume hook of
[`OQ-AUDIT-RUNTIME-2-BC6Q5G` (Resume after a frozen page or process)](open-questions.md#oq-audit-runtime-2-bc6q5g) does not solve this
alone: a peer that missed the cycle has no local data for the new fork.

**Proposed direction:** Luka (2026-10-30): solve it later with persistence. The peer rebuilds the
new fork from the state it already has and the on-chain snapshot, instead of failing. Deferred until
then.

<a id="find-inbound-gas-1-2bz8de"></a>

### FIND-INBOUND-GAS-1-2BZ8DE

**Defect:** _Open (2026-10-16, engineer: requirement decided, implementation deferred)._ [`REQ-SM-12-J6QD9B` (Every chain-accepted inbound message MUST be processed successfully)](../specification/protocol-model/state-machines.md#req-sm-12-j6qd9b) allows inbound consumption in a transition to fail only by running out of gas, and then the transition must carry fewer pending inbound blocks and be retried. Nothing implements that retry. [`BlockProductionService.playTransaction`](../implementation/source/src/stateManager/block/BlockProductionService.ts.md) carries the whole pending run (`getPendingInboundMessageBlocks`) with no size bound. [`SnapshotAssemblyService.assembleFromTransaction`](../implementation/source/src/stateManager/block/SnapshotAssemblyService.ts.md) applies every message of that run and throws `Failed to process inbound message` on any refusal; it does not tell an out-of-gas failure apart from a refusal. On chain, `_applyInboundMessages` reverts with `ErrorDisputeStateMachineInboundProcessingFailed`. So a pending run whose consumption exceeds the gas budget fails every transition that carries it. The author's transition throws on each turn (the VM is restored, so the author keeps its turn) until a participant timeout ends the turn. A refusal of a chain-accepted message is non-conforming state-machine behavior under the same requirement; it was observed on a live poker table (2026-10-16), where the state machine rejected a JOIN.

**Proposed direction:** When inbound consumption runs out of gas, retry the transition with a shorter prefix of the pending run, and leave the rest pending for a later transition. Validators already accept any prefix that chains from the previous snapshot tip ([`REQ-MSG-3-YY569F` (Packaged inbound blocks MUST chain from the previous snapshot tip and exist…)](../specification/settlement/cross-layer-messages.md#req-msg-3-yy569f)). Define the gas budget for inbound consumption and how an out-of-gas failure is told apart from a refusal; a refusal stays a non-conforming state machine. Cover it with [`REQ-SM-12-J6QD9B.T1.P5`](../specification/protocol-model/state-machines.md#req-sm-12-j6qd9b.t1.p5) and [`REQ-SM-12-J6QD9B.T1.P6`](../specification/protocol-model/state-machines.md#req-sm-12-j6qd9b.t1.p6). Deferred by Luka on 2026-10-16.

<a id="def-1-92ntag"></a>

### DEF-1-92NTAG

**Defect:** _Withdrawn (2026-10-26)._ Not a defect: `open()` still takes parallel `participants` and
`balances` arrays without a length or zero-address check
([`StateChannelManagerProxy.sol`](../../../contracts/V1/StateChannelDiamondProxy/StateChannelManagerProxy.sol)),
but no input harms anyone beyond the submitter's gas. Fewer balances than participants reads out of
bounds and reverts the whole open. Extra balances are never read, and every listed participant signs
the same `encodedOpenChannel` (unanimous `verifyThresholdSigned`), so each join uses the balance its
participant signed. An `address(0)` participant can never sign: OpenZeppelin `ECDSA.recover` reverts
rather than return `address(0)`, so the unanimous check fails. Was: the missing checks were read as
out-of-bounds or silently ignored extras and an accepted `address(0)` participant.

**Proposed direction:** No change.

<a id="def-2-shqr0a"></a>

### DEF-2-SHQR0A

**Defect:** _Resolved (2026-10-26)._ Not a defect for the SDK: `WithdrawalsUpdated` carries the
final total in the same transaction, emitted by
[`StateSnapshotFacet`](../implementation/source/contracts/V1/StateChannelDiamondProxy/StateSnapshotFacet.sol.md)
even with no outbound blocks, and the SDK dispatches it; the unused `OutboundMessagesProcessed`
event was removed. Engineer decision (Luke, 2026-10-26).

**Proposed direction:** No further action.

<a id="def-3-1xwq30"></a>

### DEF-3-1XWQ30

**Defect:** _Resolved (2026-08-23, PR #451)._ `LocalDiamond.onChannelOpened` once built the genesis
inbound message block in memory and never persisted it. Now the production `open` stores that block
through `_appendInboundMessages` → `_persistInboundMessageBlock`, which emits
`InboundMessagesProcessed`; the SDK dispatches it and `LocalDiamond.onInboundMessagesProcessed`
persists the same block. `onChannelOpened` records the genesis snapshot and its balance fields but
stores no inbound block.

**Proposed direction:** None — fixed; covered by
`test_openReplay_eitherOrder_storesTheGenesisInboundBlockOnlyThroughTheInboundEvent`
([`UNIT-TEST-LOCAL-DIAMOND-1-PJE47M.P3`](../implementation/source/contracts/V1/StateChannelDiamondProxy/LocalDiamond.sol.md#unit-test-local-diamond-1-pje47m)).

<a id="def-4-qb3kqm"></a>

### DEF-4-QB3KQM

**Defect:** _Withdrawn (2026-08-10)._ The original claim — that the deploy helper's `?? 0` produces
zero-length dispute windows — was false: the proxy constructor
([`StateChannelManagerProxy.sol`](../../../contracts/V1/StateChannelDiamondProxy/StateChannelManagerProxy.sol)
L54–58) maps every `0` argument to a nonzero default (15/5/30/30 s), so `0` is a deliberate "use
default" sentinel ([enforcement/contracts.md](../specification/enforcement/contracts.md)). The real
residual concern is tracked in
[`OQ-8-PEYAAQ` (Clock-skew and bias values)](../specification/open-questions.md#oq-8-peyaaq): those
defaults are unvalidated development values still needing target-chain analysis before production.
No deploy-time change is warranted.

<a id="def-5-e8tp9n"></a>

### DEF-5-E8TP9N

**Defect:** _Accepted disposition (2026-08-31)._ Initial observer sync is now an explicit
one-selected-peer channel-cooperation precondition. Silence, disconnect, timeout, invalid data, or
protocol-breaking data blacklists that selected peer locally, aborts and disposes the uncommitted
runtime, and never probes a fallback. One valid response is enough to establish enforceable local
state; probing another peer cannot prove later threshold cooperation. Pending and participating
runtimes instead preserve channel attachment and punish only the offending peer. _Scope note
(2026-09-02):_ the lobby accepted-lease exclusion approved under
[`REQ-SEC-3-NPPJN5` (The review MUST separate objective slashable violations from non-Byzantine…)](security-assessment.md#req-sec-3-nppjn5)
is outside this finding; other availability or local-fault blacklist paths stay open except sync
timeout and transport-failure liability, retained by the owner on 2026-09-07 under the assumption
that honest peers observe the same reality within agreementTime. This is a protocol assumption, not
a measured universal execution bound. _Scope note (2026-09-16):_ the explicit disconnect-policy pass
narrowed this family on the negotiation side — a burned opening window, a match into an already open
channel, and a failed opening receipt no longer exclude the peer. _Scope note (2026-09-18):_ the
owner moved the two retained timeout sites (sync request failure and dispute-acknowledgement silence
or refusal) onto the counted close of the disconnect ladder: one strike per failure against one
per-peer bound, suspension for the session at the bound, and never a recorded verdict. The handshake
exchange still excludes an anonymous transport on malformed input, an invalid signature, or a
duplicate acknowledgement, and the suspension reached at the bound still conflates a persistently
unavailable honest peer with a refusing one, so that part of the finding stays open.

**Proposed direction:** No further implementation change in this scope. Keep the accepted
availability classification and possible asymmetric or mutual local blacklisting explicit in
synchronization and targeted-join evidence.

<a id="def-6-b4zn7s"></a>

### DEF-6-B4ZN7S

**Defect:** _Resolved (2026-08-31)._ `MembershipService.joinChannel` now waits for a successful
transaction receipt before setting `PENDING_PARTICIPANT`; a reverted uncommitted receipt aborts and
disposes rather than leaving false pending state. Later block inclusion promotes pending to
participating but does not gate the completed connect result.

**Proposed direction:** No further action for the pre-transaction promotion defect. Reorg is
pending on the chain-finality assumption
([`FIND-EVENTS-1-3JF8FM`](open-findings.md#find-events-1-3jf8fm)); forced-inclusion and later exit
policy remain under their existing settlement owners.

<a id="def-7-pk564b"></a>

### DEF-7-PK564B

**Defect:** _Resolved (2026-08-17)._ RPC dispatch previously accepted every callable
prototype-inherited name.
[`ANetworkRpcService`](../implementation/source/src/rpc/network/ANetworkRpcService.ts.md) now
resolves function-valued own data properties only before `ANetworkRpcMethods.prototype` or
`Object.prototype`, preserving application endpoint inheritance while rejecting RPC-base/Object-base
names, accessors, non-functions, and `constructor`; authorization captures the function before
invocation.

**Proposed direction:** No further action. The component and authenticated-peer E2E suites cover
valid inherited application endpoints, rejected base names with and without the local RPC base,
accessor non-execution, capture-once behavior, disconnect, and bystander isolation.

<a id="def-8-hwj10n"></a>

### DEF-8-HWJ10N

**Defect:** _Resolved (2026-08-17)._ `ANetworkRpcService` now separates handler evaluation from
response delivery. Handler and guard responses make one guarded send attempt; a send failure is
logged and disconnects the transport without a second send or unhandled rejection
([peer-communication/rpc.md](../specification/peer-communication/rpc.md)).

**Proposed direction:** No further action. Exact component cases cover handler-response and
guard-rejection send failure, including one attempt, one disconnect, and no unhandled rejection.

<a id="def-9-724sxp"></a>

### DEF-9-724SXP

**Defect:** _Resolved (2026-10-16) for block ingest._ Block ingest wrapped everything in try/catch →
`false` → disconnect+blacklist the sender, so a _local_ chain-provider failure (kill-period read in
`maybeScheduleForkRecovery`) blacklisted an honest gossiper for our own infrastructure fault
([peer-communication/block-gossip.md](../specification/peer-communication/block-gossip.md)). _Scope
note (2026-09-02):_ the lobby accepted-lease exclusion approved under
[`REQ-SEC-3-NPPJN5` (The review MUST separate objective slashable violations from non-Byzantine…)](security-assessment.md#req-sec-3-nppjn5)
is outside this finding; other availability or local-fault blacklist paths stay open except sync
timeout and transport-failure liability, retained by the owner on 2026-09-07 under the assumption
that honest peers observe the same reality within agreementTime. This is a protocol assumption, not
a measured universal execution bound. _Scope note (2026-09-16):_ one instance closed: an ordinary
opening receipt that fails on this node's own chain provider no longer blacklists the counterparty;
it closes with reconnect allowed and no strike. _Scope note (2026-09-18):_ a sync request that fails
and a dispute acknowledgement that never arrives now take a counted close rather than a verdict, so
a local outage during those requests costs the peer one retry, not its identity.

**Resolution:** `BlockQueueManager.ingestBlockConfirmation` now logs an ingest exception and
returns the accepting verdict instead of the rejecting one, so a local fault drops the copy and
keeps the sender's session; only its explicit verdicts reject the sender (failed authentication
through the validation strategy, a wrong-channel network copy, and a sender still absent after an
eligibility sync that succeeded — a failed sync ends intake without that verdict, see
[`FIND-BQM-3-182X91`](open-findings.md#find-bqm-3-182x91)). Rethrowing was rejected: on the fire-and-forget gossip path it would
make the RPC layer drop the sender's session for our own failure. Regression:
`a local disputed-fork check failure during ingest does not blacklist the honest sender`
([`REQ-GOSSIP-2-9PMMNH.T2.P1`](../specification/peer-communication/block-gossip.md#req-gossip-2-9pmmnh.t2.p1)).

<a id="def-10-199c7f"></a>

### DEF-10-199C7F

**Defect:** _Resolved (2026-10-27); partially resolved 2026-08-31._ An `OPENED` responder that has not applied
genesis/state now retains one initial-load request per authenticated address behind
`DeferredAdmissionGuard`, waits up to two local agreement windows for `onSetState`, and then uses
the ordinary payload path. A duplicate from that address is rejected without replacing the first.
Exact block/fork recovery remains a separate already-synced request with the same two-window default and an unprovable
target keeps the existing punishment rule. _Scope note (2026-09-02):_ the lobby accepted-lease
exclusion approved under
[`REQ-SEC-3-NPPJN5` (The review MUST separate objective slashable violations from non-Byzantine…)](security-assessment.md#req-sec-3-nppjn5)
is outside this finding; other availability or local-fault blacklist paths stay open except sync
timeout and transport-failure liability, retained by the owner on 2026-09-07 under the assumption
that honest peers observe the same reality within agreementTime. This is a protocol assumption, not
a measured universal execution bound. A responder behind a dispute window's reduced head (reduce
data not held) fails the request without blacklisting the requester
([`FIND-REDUCE-BEHIND-1-S07637`](open-findings.md#find-reduce-behind-1-s07637)).

_Scope note (2026-10-23):_ narrowed. A responder whose own view lags a disputed window (the window's
disputes, or the inbound run its reduce consumed, not yet locally readable) now fails the request
with an error reply instead of returning no payload, so it no longer blacklists the requester; the
requester takes its ordinary counted close. **Engineer decision (Luke, 2026-10-23):** a blacklist
needs a failed check on the peer's own data; the responder's own lag is not one. A target the
responder cannot prove for another reason (a requested fork other than the derived latest, an
above-latest height) keeps the existing punishment rule.

_Resolution (2026-10-27):_ the remaining refusals that still blacklist the requester are a target
above the responder's latest height and a fork other than its derived latest fork. No honest request
reaches either. A pinned request goes only to the peers that sent that block, and a peer
stores a block before it gossips or relays it, so the target height is always held. A request for a
non-current fork came from the queue's expiry probe, which also asked a block's author about an
unknown fork; a later snapshot clears an old fork's dispute record on chain, so a participant could
replay a genuine old block to a node that synced afterwards and have its honest author blacklist that
node. The probe now asks only the peers that sent the block, not an author that did not send it. A sender stored the
block before sending it, so an honest one can prove it; a replayer cannot, and takes a counted close
([`REQ-BLOCK-PIPE-4-CF52J6` (Recovery without bypass)](../specification/block-progression/block-processing.md#req-block-pipe-4-cf52j6),
[`BlockQueueManager`](../implementation/source/src/stateManager/ingest/BlockQueueManager.ts.md),
[`REQ-BLOCK-PIPE-4-CF52J6.T1.P11`](../specification/block-progression/block-processing.md#req-block-pipe-4-cf52j6.t1.p11)).
Engineer decision (Luke, 2026-10-27).

**Proposed direction:** None.

<a id="find-bqm-3-182x91"></a>

### FIND-BQM-3-182X91

**Defect:** _Resolved (2026-10-23)._ A failed eligibility sync blacklisted an honest joiner.
[`BlockQueueManager.ingestBlockConfirmation`](../implementation/source/src/stateManager/ingest/BlockQueueManager.ts.md)
ignored what the intake-gate `sync` returned and blacklisted an absent sender whenever its cached
eligibility was still not `ELIGIBLE`. A new joiner whose gossip reached a peer that had not yet
applied its insertion, and which answered the admission sync slower than the sync timeout, took the
sync's counted close and then a permanent blacklist for the same timeout.

**Resolution:** Intake keeps the sync result and blacklists only when the sync succeeded and the
sender is still not eligible. A failed sync carries its own consequence: an invalid payload already
excluded the sender, and a failed request already took a counted close. **Engineer decision (Luke,
2026-10-23):** a blacklist needs a failed check on the peer's own data; our own failure drops the
copy and keeps the peer, and the counted close bounds a really silent peer
([`REQ-GOSSIP-4-J5Z4DF.T1.P29`](../specification/peer-communication/block-gossip.md#req-gossip-4-j5z4df.t1.p29),
[`REQ-GOSSIP-4-J5Z4DF.T1.P47`](../specification/peer-communication/block-gossip.md#req-gossip-4-j5z4df.t1.p47)).

<a id="find-dack-1-7c03s9"></a>

### FIND-DACK-1-7C03S9

**Defect:** _Resolved (2026-10-23)._ A dispute acknowledgment on a lagging chain view blacklisted an
honest disputer.
[`IsForkDisputedRpcMethods.onDisputeAcknowledgmentRequest`](../implementation/source/src/rpc/network/services/isForkDisputedService/IsForkDisputedRpcMethods.ts.md)
judged the requester by the responder's own chain view (local diamond, then its provider). The
requester asks only after it has seen the dispute event, so a responder whose provider lags
blacklisted an honest disputer; at a two-player table that cut the pair off.

**Resolution:** A request for a fork the responder does not see as disputed now takes a counted close
of the requester, the same bound the requester side already applies to a refusing responder. A
duplicate request stays a protocol violation and still blacklists. **Engineer decision (Luke,
2026-10-23)**, as in [`FIND-BQM-3-182X91`](open-findings.md#find-bqm-3-182x91)
([`REQ-IFD-2-13862Z` (Acknowledge only verified disputes)](../specification/peer-communication/dispute-acknowledgment.md#req-ifd-2-13862z)).

<a id="def-11-jn8n6h"></a>

### DEF-11-JN8N6H

**Defect:** `WebRTCSetupService` passes attacker-supplied ICE candidates to the stack unfiltered,
letting an authenticated peer induce STUN/connectivity traffic toward arbitrary third-party hosts
(reflection primitive)
([peer-communication/transport-upgrade.md](../specification/peer-communication/transport-upgrade.md)).

**Proposed direction:** Filter candidate targets, or accept as residual under the central rate
limiter ([`OQ-6-4JPNE5` (P2P gossip rate limiting)](../specification/open-questions.md#oq-6-4jpne5))
with rationale.

<a id="def-12-mwvy26"></a>

### DEF-12-MWVY26

**Defect:** _Resolved (2026-08-29)._ Open-channel term exchange now accepts only a non-negative safe
integer amount. Invalid numeric values fail before proposal construction, blacklist the committed
peer as a protocol violation, clear the derived channel ID, and restore discovery.

**Proposed direction:** No further action. The worker-hosted component case covers a non-finite
value through the public service boundary and checks the full cleanup result.

<a id="find-state-1-0k7xmy"></a>

### FIND-STATE-1-0K7XMY

**Defect:** _Resolved (2026-10-08)._ **Sync part resolved:**
[StateApplicationService](../implementation/source/src/stateManager/snapshotUpdate/StateApplicationService.ts.md)
installs in one staged path: prepare (VM write and derived reads, restored on failure) then a commit
with no await.
[SpectateService](../implementation/source/src/rpc/network/services/spectate/SpectateService.ts.md)
checks proof conflicts before the VM write and stores all its verified history inside that commit,
so a queue timeout can no longer see the new fork's history under the old fork and drop its block as
known stale. Reduction preparation retains its abort/cancellation policy. **Peek part resolved:**
[EvmDiamondStateMachine.peekNextToWrite](../implementation/source/src/evm/EvmDiamondStateMachine.ts.md)
is now one simulated call of
[`AStateMachine.getNextToWriteOf`](../implementation/source/contracts/V1/AStateMachine.sol.md): the
executor runs it alone and reverts its state change, so the live state is never replaced and there
is nothing to restore. Before, the peek swapped the shared live state (get, set, read, restore) in
four calls: another audit's replay could write its predecessor state between the peek's install and
read, so an honest auditor stored `TimeoutParticipantNotNext` against a valid timeout dispute,
killed it, and was slashed on chain for the invalid fraud proof; a failed read also left the
supplied state installed. The timeout audit needs no lock and runs concurrently with replays.

**Proposed direction:**
[`UNIT-TEST-DISPUTE-VALIDATION-SERVICE-3-AY91RS.P129`](../implementation/source/src/stateManager/dispute/DisputeValidationService.ts.md#unit-test-dispute-validation-service-3-ay91rs)
(a replay holds the state mutex with the predecessor state installed while the timeout audit peeks)
fails on the four-call peek (`TimeoutParticipantNotNext` stored) and passes with the simulated call,
which settles while the hold is active.
[`UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P102`](../implementation/source/src/rpc/network/services/spectate/SpectateService.ts.md#unit-test-spectate-service-1-sjbyct)
(a failed install read stores nothing) and
[`.P103`](../implementation/source/src/rpc/network/services/spectate/SpectateService.ts.md#unit-test-spectate-service-1-sjbyct.p103)
(a queue timeout inside a held install probes instead of dropping) fail on the previous code and
pass now. They do not establish rollback of tail replay or retract views served during temporary VM
preparation.

<a id="find-leave-3-xzbajq"></a>

### FIND-LEAVE-3-XZBAJQ

**Defect:** _Resolved (2026-09-15)._ In the gap between a dispute window's evidence-period end and
its kill-period end (a late contribution moves the kill period past the evidence period), an exit
post is refused by the disputed-fork refusal
([`REQ-ENFSNAP-4-ESP98F` (Disputed-fork advance rule)](../specification/enforcement/snapshot-adoption.md#req-enfsnap-4-esp98f)),
and the self-removal dispute that the leave watchdog in
[`LeaveChannelService`](../implementation/source/src/stateManager/membership/LeaveChannelService.ts.md)
starts is refused with `RaceConditionDisputeEvidencePeriodExpired`, which the chain raises only for
a window that already holds commitments. `DisputeManager` now logs that refusal as a lost evidence
race and the exit stays open for that window's reduction, as
[`REQ-LIF-10-QR8NQ9.T1.P8`](../specification/settlement/lifecycle.md#req-lif-10-qr8nq9.t1.p8) and
the former unsigned-exit evidence-expired case (retired 2026-10-10: every exit now takes the one
watchdog path,
[`REQ-LIF-10-QR8NQ9.T1.P8`](../specification/settlement/lifecycle.md#req-lif-10-qr8nq9.t1.p8))
specify: the window's reduction resolves the leave when the reduced state drops the leaver (the
status listener emits `onLeftChannel`), or restarts the exit on the successor fork as a requested
leave when the reduced state keeps the leaver. Other dispute errors are fatal for the runtime.
Before, the leave rejected while the window still reduced: the runtime kept the rejected operation,
was never disposed, and join, top-up and lobby work stayed blocked.

**Proposed direction:** None — fixed with runtime-port cases that inject the refusal at the fallback
send: the signed exit settles through a committed self-removal and resolves with the leaver dropped
from the reduced state; the unsigned exit stays awaiting settlement. No test stages the exact gap on
a live chain.

<a id="find-leave-5-7071c7"></a>

### FIND-LEAVE-5-7071C7

**Defect:** _Resolved (2026-10-26)._ A leave watchdog that expired after the remaining
participants' snapshot with the exit landed, but before the leaver's membership check observed it,
started the self-removal dispute anyway. The snapshot event moves the local diamond's anchor first;
the check that drops the leaver runs after the handler and reads the chain. A leaver behind that
snapshot then failed to build its proof (`StateProofModule.buildStateProof`: below its anchor), and
the dispute error was fatal for the runtime although the leave settled, against the watchdog bound
of [`REQ-TJOIN-7-NNGTAY` (Terminal channel leave)](../specification/peer-communication/targeted-channel-join.md#req-tjoin-7-nngtay).
`LeaveChannelService.onWatchdog` now runs the membership check before it disputes: a settled exit
ends there and starts no dispute
([`REQ-LIF-10-QR8NQ9.T1.P37`](../specification/settlement/lifecycle.md#req-lif-10-qr8nq9.t1.p37),
[`UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P53`](../implementation/source/src/stateManager/membership/LeaveChannelService.ts.md#unit-test-leave-channel-service-1-cx6qh9)).
An exit snapshot that lands after that check, while the dispute is built, leaves the leaver's latest
block below its anchor: `StateProofModule.tryBuildStateProof`, which only dispute construction uses,
returns no proof for a view behind the chain, and `DisputeManager.dispute` treats that as it treats `ErrorCantParticipateInDispute` (marker
rolled back, no upload), while the check the snapshot requested settles the leave
([`REQ-LIF-10-QR8NQ9.T1.P38`](../specification/settlement/lifecycle.md#req-lif-10-qr8nq9.t1.p38),
[`UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P56`](../implementation/source/src/stateManager/membership/LeaveChannelService.ts.md#unit-test-leave-channel-service-1-cx6qh9),
[`UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P55`](../implementation/source/src/disputeManager/DisputeManager.ts.md#unit-test-dispute-manager-1-sqv6zd),
[`UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P66`](../implementation/source/src/stateProof/StateProofModule.ts.md#unit-test-agreement-manager-1-kj6q9d)).

**Proposed direction:** None — fixed. With dispute construction switched back to the throwing
`buildStateProof`, the build-race and behind-view cases fail with "below its anchor".

<a id="find-leave-4-wdh0xc"></a>

### FIND-LEAVE-4-WDH0XC

**Defect:** _Resolved (2026-10-11)._ PR #541 removed the leave operation and its `fail` path:
`LeaveChannelService.onWatchdog` awaits `DisputeManager.dispute`, which logs
`RaceConditionDisputeEvidencePeriodExpired` as a lost evidence race, rolls its marker back and
returns the refusal instead of throwing, so the exit stays open for that window's reduction, as the
rewritten
[`REQ-TJOIN-7-NNGTAY.T1.P10`](../specification/peer-communication/targeted-channel-join.md#req-tjoin-7-nngtay.t1.p10),
[`UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P14`](../implementation/source/src/stateManager/membership/LeaveChannelService.ts.md#unit-test-leave-channel-service-1-cx6qh9)
and
[`REQ-LIF-10-QR8NQ9.T1.P8`](../specification/settlement/lifecycle.md#req-lif-10-qr8nq9.t1.p8)
specify. Original finding: the
terminal-leave watchdog's self-removal dispute, refused on chain because the window already held
commitments and its evidence period ended, rejected the leave although the window still reduced.

**Proposed direction:** None — fixed. The runtime-port cases inject the refusal at the watchdog's
dispute send: one keeps the leave pending with no error, the other settles it through the window's
reduction and `onLeftChannel`. No test stages the refusal on a live chain for the leave path.

<a id="find-leave-5-a1xaa4"></a>

### FIND-LEAVE-5-A1XAA4

**Defect:** _Open (2026-10-26), low priority (Luka's decision: record only)._ The leave watchdog can
start a self-removal dispute after the exit already landed. When the remaining participants post
the exit snapshot (it drops the leaver) at about the time the watchdog fires,
`LeaveChannelService.onWatchdog` (src/stateManager/membership/LeaveChannelService.ts) starts the
dispute before the membership check queued by that snapshot finished. The dispute builds a proof at
the leaver's tip, which is now below the local diamond anchor the snapshot moved, so
`StateProofModule.buildStateProof` throws "Cannot build a state proof … below its anchor". The
watchdog's detached promise makes that a fatal error, although the leave then settles normally
("Left the channel"). Seen twice in the unit test "U72: a leaver whose exit the remaining
participants post while it sees no further block settles the leave, and the leave watchdog starts
no self-removal dispute" (2026-10-10 and 2026-10-26; it passed in the other recorded runs). That
test also measures the 15 s watchdog budget from after its staging, while the watchdog is armed
inside staging at `leaveChannel()`.

**Proposed direction:** `onWatchdog` first waits for the pending membership checks and re-reads the
exit; a landed exit returns with no dispute. Fix the test budget to start at `leaveChannel()`, or
hold the watchdog and assert it does nothing once the leave settled. Until then the test runs with a 30 s watchdog (Luka's decision, 2026-10-27), so it does not fire as the exit lands.

<a id="find-leave-2-yvr0tt"></a>

### FIND-LEAVE-2-YVR0TT

**Defect:** _Resolved (2026-09-05)._ The slash came from a signature the leaver added after its
dispute started;
[`REQ-DISPUTE-PIPE-8-BVR8XV` (Dispute admission orders block signatures)](../specification/disputes/dispute-processing.md#req-dispute-pipe-8-bvr8xv)
orders admitted signing and storage before setting the single dispute marker, then closes new
signing, so the fallback dispute stays the leaver's latest state and is accepted (the self-removal
suite covers both a later block and an already-pending incoming signature). The exit is now owned by
[`LeaveChannelService`](../implementation/source/src/stateManager/membership/LeaveChannelService.ts.md):
it posts the latest snapshot on each finalized block after the exit block, so a refused post is
retried by the next block, and only the leave watchdog starts the self-removal dispute. Original
finding: An honest leaver can be slashed by its own exit fallback. The removed exit fallback posted
the leave block's snapshot one agreement window after the leave. When an inbound block lands on
chain between the leave block and that post, the chain refuses the post with
`RaceConditionPendingInboundNotConsumed` (the leave block's snapshot cannot consume an inbound block
that did not exist yet), and the fallback raises a self-removal dispute built on the leave block's
state. The remaining participants have consumed that inbound block by then, so they audit the
dispute as not the latest state, kill it, and the honest leaver is slashed. Seen on the farm when a
forced re-join of the leaver landed before its exit post; the case now orders the two, but the race
is open to any inbound block, not only a re-join.

**Proposed direction:** Decide the fallback for a refused exit post: refresh to the fork's latest
state before disputing, or wait for the remaining participants' next snapshot post, which removes
the leaver without a dispute. Add a unit permutation that lands an inbound block between the leave
block and the exit post and asserts the leaver is not slashed.

<a id="find-leave-1-bzhksq"></a>

### FIND-LEAVE-1-BZHKSQ

**Defect:** _Resolved (2026-09-03)._ The honest peers did reduce to the same view; the divergence
was in block authoring.
[`LocalP2pSigner.sendTransaction`](../implementation/source/src/evm/signer/LocalP2pSigner.ts.md)
stamps the candidate's fork and height from storage before
[`BlockProductionService.playTransaction`](../implementation/source/src/stateManager/block/BlockProductionService.ts.md)
takes the state mutex. In the observed failure the leaver's exit block at height 0 was validated and
applied on the remaining peer between those two steps: the writer check then ran against the
post-exit state (that peer was next) while the transaction still claimed height 0, so the peer
signed a second block at height 0. Every honest peer proved it fraudulent
(`BlockInvalidStateTransition`), the chain slashed the author, and the follow-up reduction carried
the slash. `playTransaction` now drops a candidate whose fork or height no longer matches the
current fork and next stored height (a slot has one author, so such a candidate was never this
peer's; the caller reassesses)
([`INV-BLOCK-PIPE-1-1AB2ME` (Atomic ordered commit)](../specification/block-progression/block-processing.md#inv-block-pipe-1-1ab2me));
the unit permutation
[`INV-BLOCK-PIPE-1-1AB2ME.T1.P10`](../specification/block-progression/block-processing.md#inv-block-pipe-1-1ab2me.t1.p10)
parks another writer's block at the follower's execution boundary and proves no block by the
follower.

**Proposed direction:** None — fixed with test; the E2E case's host-agreement loop stays as harness
hygiene.

<a id="find-dispute-1-ecdwqy"></a>

### FIND-DISPUTE-1-ECDWQY

**Defect:** _Withdrawn (2026-09-03)._ Not a production defect and the proposed one-read-under-mutex
fix does not apply: the two reads were consistent. In the observed run the killed dispute was the
one
[`EventHandler.canConstructMoreEvidence`](../implementation/source/src/eventHandlers/EventHandler.ts.md)
built on the tampering peer in answer to the other auditor's committed timeout dispute, before that
peer's own participant timeout was recorded.
[`DisputeManager.constructDispute`](../implementation/source/src/disputeManager/DisputeManager.ts.md)
therefore carried the empty timeout struct (height 0, zero participant), and the case's tamper hook
wrote a participant into it, turning a non-timeout dispute into a timeout claim that fails linkage
first (`TimeoutNotLinkedToLatestState`) instead of the intended `TimeoutParticipantNotNext`. The
case now tampers only a dispute that carries a recorded timeout.

**Proposed direction:** None — test staging corrected.

<a id="find-bqm-1-frmb60"></a>

### FIND-BQM-1-FRMB60

**Defect:** _Resolved (2026-09-03)._ The staging gap masked a policy gap: at entry-lifetime expiry a
still-future block on the active fork was dropped and its sources probed, but a source whose probe
succeeded without its proven lineage carrying the block was never excluded, so junk cost its
supplier nothing whenever the probe could answer.
[`BlockQueueManager`](../implementation/source/src/stateManager/ingest/BlockQueueManager.ts.md) now
excludes such a source after the probe
([`REQ-BLOCK-PIPE-4-CF52J6` (Recovery without bypass)](../specification/block-progression/block-processing.md#req-block-pipe-4-cf52j6));
a source that cannot prove the height is excluded by the sync failure as before, and a source whose
lineage carries the block stays. The E2E cases keep the blind peer fully connected
(network-delivered confirmations dropped by a harness stub, control-port ingest kept) so the probe
runs over a live transport instead of racing discovery.

**Proposed direction:** None — fixed with tests.

<a id="find-sync-1-nchbp5"></a>

### FIND-SYNC-1-NCHBP5

**Defect:** _Resolved (2026-09-05)._ The executor now stamps every call with the runtime Clock's
estimated chain time
([`REQ-TIME-5-S9NQXK` (Every local contract execution observes the runtime's current estimated chain…)](../specification/protocol-model/time.md#req-time-5-s9nqxk),
[`REQ-RUNTIME-6-6F4SSM` (Cross-context clock equivalence)](../specification/runtime/execution.md#req-runtime-6-6f4ssm));
an isolated executor receives the Clock adjustment at initialization. Original finding: The local
mirror evaluates `block.timestamp` as 0:
[`ContractExecutor`](../implementation/source/src/evm/contractExecutor/ContractExecutor.ts.md)
passes no block to the EVM's `runCall`, so every mirror view runs at time zero.
[`SpectateService.applySyncResponse`](../implementation/source/src/rpc/network/services/spectate/SpectateService.ts.md)
checks each carried dispute window with the mirror's `isKillPeriodExpired`, which therefore never
reports an expired kill period: a sync whose payload carries a dispute window (any sync across a
reduction not yet covered by an on-chain snapshot) is always rejected with `kill period not expired`
and the honest responder is cut. Measured on 2026-09-03 with a probe against a reducible disputed
fork: mirror `{isExpired: false, killPeriodEnd: 1788459448, blockTimestamp: 0}` versus chain
`{isExpired: true, killPeriodEnd: 1788459448, blockTimestamp: 1788459450}`. The repaired clock is
now exercised by successful synchronization to a locally reduced, unposted fork while an ordinary
attempt is held at its dispute read or candidate computation; the attempt resumes without obsolete
writes or scheduling.

**Proposed direction:** Give mirror views a real block time (stamp `runCall` with the protocol
clock, or read the kill period from the chain contract as the executor and event handler already do)
and add a unit permutation that syncs across an unposted reduction; then stage the held-attempt fork
transition through a sync.

<a id="find-lobby-1-5c7z8a"></a>

### FIND-LOBBY-1-5C7Z8A

**Defect:** _Resolved (2026-09-01)._ LocalDiscovery previously remembered an authenticated peer
endpoint permanently and suppressed retry after a completed handshake. A closed eligible transport
therefore could not be recreated while its lobby topic remained observed, unlike the production
Hyperswarm topic lifecycle. Topic sessions now own one canonical active dial and capped-backoff
retry chain, cancel that work before leave, and reject blacklisted endpoints.

**Proposed direction:** No further action. Real loopback component cases prove eligible replacement,
post-leave stop, and blacklist suppression. Three-peer lobby cases prove post-commit replacement is
rejected without promotion or punishment until both `completeLobby` and `releaseNegotiationHandoff`
leave the topic.

<a id="find-upg-1-fxm7r1"></a>

### FIND-UPG-1-FXM7R1

**Defect:** _Resolved (2026-09-01)._ `ProfileManager.unblacklistPeer` previously inspected only the
preferred transport before releasing the Holepunch ban. During upgrade grace, selected Holepunch
plus a non-preferred live WebRTC transport could therefore reopen duplicate discovery. Policy
release now clears the explicit exclusion but keeps Holepunch banned while any live WebRTC transport
remains.

**Proposed direction:** No further action. Direct ProfileManager cases cover selected WebRTC,
selected Holepunch with non-preferred live WebRTC, and selected Holepunch after the final WebRTC
transport closes.

<a id="find-storage-2-nk2xbf"></a>

### FIND-STORAGE-2-NK2XBF

**Defect:** _Resolved (2026-10-13): specification corrected._ `MessageBlockStorage.store` moves the
tip on height (`>=`), so the tip can sit above a gap and an equal-height block replaces it;
`storeVerifiedRun` moves it only when the run extends the current head exactly. That is now what
[`REQ-MSGSTORE-1-6ME9D7` (Content-addressed store with tip tracking)](../specification/storage/message-blocks.md#req-msgstore-1-6me9d7)
requires
([MessageBlockStorage.ts.md](../implementation/source/src/storage/MessageBlockStorage.ts.md)). The
range-read part was resolved earlier: tolerant reads return the linked suffix with
`missingBlockHash`, including when zero is reached before a requested nonzero lower boundary, and
strict reads reject every incomplete range.

**Proposed direction:** Decided (engineer review, 2026-10-13): the spec was wrong; amend it to the
gap-tolerant tip the code is built on, with no production change to tip behavior. This reverses the
earlier decision "the spec is the intent" (replace height-based tip movement with exact extension).
Reasons: exact extension broke two designed flows that rely on a tip above a gap. (1) Block
production: `BlockProductionService` carries no inbound blocks while its head sits above an inbound
log it never received and starts no recovery; the missing log arrives live or is recovered by the
next path that needs the run. (2) Dispute construction
([DisputeAuditOlderDispute report](../verification/tests/test/unit/DisputeAuditOlderDispute.test.ts.md),
U113/U114): a late auditor misses a pending JOIN, its first live block links to that missed block,
so a strict tip is never seeded; `DisputeBuilder` would name the snapshot head and the chain rejects
it with `RaceConditionDisputeInboundNotLatest`. With the height tip, the tip is the chain's latest
inbound head and `loadSynchronizedInboundRun` recovers the gap. Safety holds at the read layer:
range reads check linkage and report the first missing block (`tryGetMessageBlocksInRange` →
`missingBlockHash`,
[`REQ-MSGSTORE-2-8RDXPZ` (Linked backward range reads)](../specification/storage/message-blocks.md#req-msgstore-2-8rdxpz)),
and consumers recover the run first, skip it, or fail; `MembershipService.publishOnChainSnapshot`
uses the linked part only for additive JOIN eligibility, whose missing part
`refreshOnChainEligibility` recovers on demand. Inbound blocks reach a tip-moving store from three
sources: the chain event feed (including logs `EventSyncService.recoverInboundRun` re-reads after a
missed delivery; they take the same tip-moving `StateManager.onInboundMessage` path), stored without
a check because the base-layer feed is a trust boundary (a wrong block there means a reorg or forged
log: [`FIND-EVENTS-1-3JF8FM`](open-findings.md#find-events-1-3jf8fm),
[`FIND-RPC-1-E5ZHAR`](open-findings.md#find-rpc-1-e5zhar)), a chain-verified run carried by a
committed block (`BlockIngestService` → `storeVerifiedRun`), and the inbound list of a window this
node reduced itself during sync (`SpectateService`) — the last two are checked before they are
stored; no `src/` code reads the outbound tip. The equal-height (`>=`) case matters only on a reorg
and is pending on the chain-finality assumption under
[`FIND-EVENTS-1-3JF8FM`](open-findings.md#find-events-1-3jf8fm). Rejected: strict
exact extension with forward catch-up and a snapshot-anchor seed (broke U113/U114); `DisputeBuilder`
reading the chain head; a non-extending store triggering `recoverInboundRun`; another
late-subscriber seed. Each rebuilds what the height tip already provides and adds machinery to
dispute and event-sync code. Evidence:
[JoinChannelBlockStorage report](../verification/tests/test/storage/JoinChannelBlockStorage.test.ts.md),
[ExitChannelBlockStorage report](../verification/tests/test/storage/ExitChannelBlockStorage.test.ts.md),
[BlockIngestService report](../verification/tests/test/unit/BlockIngestService.test.ts.md).

<a id="find-join-1-m289v4"></a>

### FIND-JOIN-1-M289V4

**Defect:** _Resolved (2026-08-19)._ `JoinChannelFacet._processJoinChannel` keeps membership checks
on the full snapshot ∪ pending union, rejects an on-chain-slashed member from the top-up branch, and
verifies countersignatures against `getOnChainThresholdSet`;
`MembershipService.getOnChainThresholdSet` delegates to that same contract helper, and both
collector and responder consume it
([JoinChannelFacet.sol.md](../implementation/source/contracts/V1/StateChannelDiamondProxy/JoinChannelFacet.sol.md),
[JoinChannelService.ts.md](../implementation/source/src/rpc/network/services/joinChannel/JoinChannelService.ts.md)).

**Proposed direction:** No further action. Direct facet tests prove a later join succeeds with only
the unslashed participant's countersignature and a slashed participant's top-up reverts before
deposit; the live SDK collector test proves the collected signer set excludes that participant.

<a id="find-storage-3-gyr34m"></a>

### FIND-STORAGE-3-GYR34M

**Defect:** _Resolved (2026-10-27)._ `Storage.getPreviousBlockOrSnapshot` returns explicit absence:
its non-null assertions are compile-time only, so an absent predecessor comes back with neither
`block` nor `stateSnapshot` set, and its timeout and dispute-audit callers check for that
([`ParticipantTimeoutService`](../implementation/source/src/stateManager/chainFallback/ParticipantTimeoutService.ts.md),
[`DisputeValidationService`](../implementation/source/src/stateManager/dispute/DisputeValidationService.ts.md)).
`getPreviousRelevantTimestamp` returns undefined when the block below is not held (history
pruning deletes it below the final-point and anchor blocks,
[`REQ-PROOFSTORE-8-R38KY5` (History pruning)](../specification/storage/proof-store.md#req-proofstore-8-r38ky5)),
and its one caller,
[`CalldataPostingService`](../implementation/source/src/stateManager/chainFallback/CalldataPostingService.ts.md),
then posts nothing (2026-11-28; before, that read threw on a pruned block below).
[`BlockProductionService.createBlock`](../implementation/source/src/stateManager/block/BlockProductionService.ts.md)
presumes the predecessor exists, as
[`REQ-SNAPSTORE-2-Q7E6TQ` (Derived reads fail explicitly)](../specification/storage/snapshots-and-states.md#req-snapstore-2-q7e6tq)
allows for a read whose join links the pipeline maintains: the producer builds on its own stored
head, which the stored proof holds. Was: both reads were
taken to throw an unclassified error on an absent predecessor
([Storage.ts.md](../implementation/source/src/storage/Storage.ts.md)).

**Proposed direction:** No change.

<a id="find-storage-4-mfd7rz"></a>

### FIND-STORAGE-4-MFD7RZ

**Defect:** _Resolved (2026-09-02)._ `FraudProofStorage.storeFraudProof` now returns the existing
hash when the `encodedProof` hash is already stored, before writing the proof or the participant
index (src/storage/FraudProofStorage.ts, ca92f7f18), so it is first-write-wins and the participant
index holds exactly the stored proofs, satisfying
[`REQ-DSTORE-3-ZNXSTM` (Content-addressed proofs with stable indexes)](../specification/storage/dispute-evidence.md#req-dstore-3-znxstm).
Was: a re-store of the same `encodedProof` with a different `participant` replaced the stored proof
and left a stale participant index entry.

**Proposed direction:** Covered by
[`REQ-DSTORE-3-ZNXSTM.T1.P3`](../specification/storage/dispute-evidence.md#req-dstore-3-znxstm.t1.p3).

<a id="find-storage-5-t301z1"></a>

### FIND-STORAGE-5-T301Z1

**Defect:** `StateSnapshotStorage` never refuses a conflicting genesis registration, violating
[`REQ-SNAPSTORE-1-AJW0HJ` (Genesis index consistency)](../specification/storage/snapshots-and-states.md#req-snapstore-1-ajw0hj):
`storeStateSnapshot` sets the genesis-by-fork index unconditionally
(src/storage/StateSnapshotStorage.ts:30-34). The audited persistence path is safe — snapshots that
pass `verifyStateProof` are pinned by signed-block full-struct hashes, outer fields included. The
live vector is the expired-dispute persistence path (EventHandler.ts:508 ->
`persistDisputeDataWithoutAudit`), which stores a byzantine dispute's posted auditing data
unverified: a genesis-shaped snapshot (real `snapshotData`, so `forkId == hash(snapshotData)` holds,
with attacker-chosen `timestamp`/`blockHeight` — outer fields sit outside `snapshotData`,
DataTypes.sol:133-140) silently replaces the stored genesis. Impact is local-only (the chain re-pins
via the first-block full-snapshot hash, FraudProofFacet.sol:231-237) but poisons local timing
verdicts: `getPreviousRelevantTimestamp`, timeout scheduling, and local `InvalidTimestamp`
judgments.

**Proposed direction:** Decided (engineer review): the spec is the intent — refuse a registration
for an existing fork id whose outer fields differ (compare-and-refuse). Closes when that lands.

<a id="find-storage-6-mt9z2d"></a>

### FIND-STORAGE-6-MT9Z2D

**Defect:** _Resolved (2026-10-14)._ `deepCopyProxy` now wraps a generator result in a generator
that deep-copies each value as it is yielded (src/utils/DeepCopyProxy.ts, `copyYieldedValues`), so
`BlockStorage.getIterator` behind the `Storage` facade hands out copies, stays lazy, and closes the
wrapped generator when the caller stops early, satisfying
[`REQ-STOR-6-SKP0KM` (Value semantics at the store boundary)](../specification/storage/durability.md#req-stor-6-skp0km).
`MessageBlockStorage` no longer has a generator read; `BlockStorage.getIterator` was the only
generator behind the proxy. No consumer mutated a yielded block or compared it by identity with
stored state (`AgreementManager.getLatestSignedBlockByParticipant` and test fixtures only read it),
so no consumer needed repointing. Since 2026-12-01 `getIterator` is gone with the block history; no store
yields its results now, and the proxy keeps the behavior. Was: the proxy returned generator results unwrapped, so a caller
that mutated a block yielded by `blocks.getIterator` changed what `blocks.getBlock` read back.

**Proposed direction:** Covered by
[`REQ-STOR-6-SKP0KM.T1.P4`](../specification/storage/durability.md#req-stor-6-skp0km.t1.p4),
[`UNIT-TEST-DEEP-COPY-PROXY-1-WWX3NZ.P5`](../implementation/source/src/utils/DeepCopyProxy.ts.md#unit-test-deep-copy-proxy-1-wwx3nz),
[`UNIT-TEST-DEEP-COPY-PROXY-1-WWX3NZ.P6`](../implementation/source/src/utils/DeepCopyProxy.ts.md#unit-test-deep-copy-proxy-1-wwx3nz),
[`UNIT-TEST-DEEP-COPY-PROXY-1-WWX3NZ.P7`](../implementation/source/src/utils/DeepCopyProxy.ts.md#unit-test-deep-copy-proxy-1-wwx3nz)
and
[`UNIT-TEST-DEEP-COPY-PROXY-1-WWX3NZ.P8`](../implementation/source/src/utils/DeepCopyProxy.ts.md#unit-test-deep-copy-proxy-1-wwx3nz).

<a id="find-storage-7-gk913e"></a>

### FIND-STORAGE-7-GK913E

**Defect:** _Resolved (2026-10-14): method removed._ `MessageBlockStorage.getLatestMessageBlocks`
walked back from the tip and returned only the linked blocks it reached: at a gap it stopped and
dropped the missing hash, so a caller received a truncated run as if it were complete. That violated
the explicit incomplete result of
[`REQ-MSGSTORE-2-8RDXPZ` (Linked backward range reads)](../specification/storage/message-blocks.md#req-msgstore-2-8rdxpz)
([MessageBlockStorage.ts.md](../implementation/source/src/storage/MessageBlockStorage.ts.md)). No
`src/` code called it; only tests did. Because the tip may sit above a gap
([`REQ-MSGSTORE-1-6ME9D7` (Content-addressed store with tip tracking)](../specification/storage/message-blocks.md#req-msgstore-1-6me9d7)),
a future production caller would have read a silently truncated run.

**Proposed direction:** Proposed, for the design owner's decision (2026-10-14): remove the method. `getLatestMessageBlocks` is
deleted; its only test caller that observed a stored run now reads `tryGetMessageBlocksInRange`,
which reports `missingBlockHash`, and the tests of the method itself are deleted. Rejected: changing
it to return a `MessageBlockRun`, which would keep a second walk-from-tip read with no production
caller.

<a id="find-runtime-1-gapy72"></a>

### FIND-RUNTIME-1-GAPY72

**Defect:** _Resolved (2026-09-13)._ `setupP2pRuntime` (src/evm/p2pRuntime/setupP2pRuntime.ts, the
construction behind `p2pSetup`) now runs both `deployStateMachine` calls and `deployComplete` inside
the `try` that owns runtime teardown; its `catch` disposes the instance, or the client root when no
instance exists yet, before rethrowing (906316b0f). Was: the two deploys ran outside that `try`, so
a deploy rejection left the partly built runtime running for the life of the process.

**Proposed direction:** No further change. Regression: [RootCreation report](../verification/tests/test/rpc/RootCreation.test.ts.md), first- and second-deployment failure cases.

<a id="find-gas-1-m26tmb"></a>

### FIND-GAS-1-M26TMB

**Defect:** Accepted known limit (2026-09-24). A mined transaction can be left out of the gas usage
report, which violates
[`REQ-SDK-ARCH-6-8DE4ER` (Chain spending is observable)](../specification/runtime/sdk.md#req-sdk-arch-6-8de4er).
The recorder's receipt wait makes its first receipt and block-number reads at once, and
`resolveReceipt` treats any error other than `CALL_EXCEPTION` as "not mined", so a transient RPC
error at that moment drops the observation for good
([GasUsageRecorder.ts](../implementation/source/src/evm/gasUsage/GasUsageRecorder.ts.md)). Known
trigger: a broadcast whose own block-number read failed while the node accepted the transaction; the
provider's request cache returns that failure for up to 250 ms, and the observation starts inside
that window. Only the report is affected; the send's result and nonce are not.

**Proposed direction:** Retry the receipt wait on a transient error until the transaction mines, is
replaced, or the recorder is disposed; treat only `CALL_EXCEPTION`, `TRANSACTION_REPLACED`, and a
destroyed provider as final. Then add a test where a real proxy fails the first receipt read and the
mined transaction is still counted.

<a id="find-discovery-1-dmy46s"></a>

### FIND-DISCOVERY-1-DMY46S

**Defect:** **Resolved (2026-09-05).** Repeated same-topic local discovery joins created another
listener and replaced the active session, cancelling ownership of in-flight peer dials.

**Proposed direction:** Concurrent starts share one pending join and completed starts reuse one
session. Leave waits for an in-flight listener startup before removing it.
[Source report](../implementation/source/src/utils/node/LocalDiscoveryServer.ts.md),
[`REQ-LOBBY-9-N894C0.T1.P17`](../specification/peer-communication/lobby-matching.md#req-lobby-9-n894c0.t1.p17).

<a id="find-discovery-2-0fp84c"></a>

### FIND-DISCOVERY-2-0FP84C

**Defect:** **Resolved (2026-10-10).** LocalDiscovery kept its pending-dial marks per runtime and
cleared a mark only on the dial socket's `close` event. A leave, transport close and immediate
rejoin (a lobby rematch) could receive the rejoined topic's announcement before the left dial's
socket finished closing; the stale mark skipped the dial without a log and nothing redialed, so the
rematch never connected (U130 CI timeout).

**Proposed direction:** Pending-dial marks belong to the topic session, so a leave drops them with
the session and a late close only touches its own session's marks. Cross-topic deduplication spans
the currently joined sessions.
[Source report](../implementation/source/src/utils/node/LocalDiscoveryServer.ts.md),
[`UNIT-TEST-LOCAL-DISCOVERY-SERVER-1-1W1GY5.P17`](../implementation/source/src/utils/node/LocalDiscoveryServer.ts.md#unit-test-local-discovery-server-1-1w1gy5).

<a id="find-reduction-1-7fe1yw"></a>

### FIND-REDUCTION-1-7FE1YW

**Defect:** **Resolved (2026-09-05).** Verified synchronization used to leave the previous fork's
pending reduction operation registered, so later chain events could await it indefinitely.

**Proposed direction:** The sync installation now settles all pending callers with `undefined`,
cancels the old timer, and removes the pending operation; completed results remain intact. Held
reads cannot recreate it. Regression coverage:
[`REQ-DISPUTE-PIPE-4-3YVDSA.T1.P10`](../specification/disputes/dispute-processing.md#req-dispute-pipe-4-3yvdsa.t1.p10),
[`.P11`](../specification/disputes/dispute-processing.md#req-dispute-pipe-4-3yvdsa.t1.p11),
[`.P12`](../specification/disputes/dispute-processing.md#req-dispute-pipe-4-3yvdsa.t1.p12).

<a id="find-settle-1-g2cpv6"></a>

### FIND-SETTLE-1-G2CPV6

**Defect:** Open. Generic consumer-returned genesis, snapshot adoption and historical proof unions
still do not universally enforce the configured maximum. The
[reference math insertion](../implementation/source/contracts/V1/examples/MathStateMachine/MathStateMachine.sol.md)
now bounds its own roster growth, but `_setState` and other consumers remain separate producers.

**Proposed direction:** Enforce and test every authoritative adoption boundary. Queue
N-source/N-value limits now hold independently of eligible-set cardinality; they do not promise
space for every identity in an oversized or changing set. Do not mark this aggregate finding closed.

<a id="find-qstore-3-1hf4v6"></a>

### FIND-QSTORE-3-1HF4V6

**Defect:** Resolved in the current implementation:
[QueueStorage](../implementation/source/src/storage/QueueStorage.ts.md) charges at most N distinct
values per admitted source in a queued entry. One sender's alternate valid signatures cannot occupy
another source's allowance. The union is bounded by N² even when membership is oversized.

**Proposed direction:** Exact quota and real-network alternate-signature cases are mapped under
[`REQ-QSTORE-2-VYWJAQ` (Independent source allowances)](../specification/storage/queue.md#req-qstore-2-vywjaq)
and [block-progression/block-processing.md](../specification/block-progression/block-processing.md).
This resolves shared-slot monopolization, not total hashes, connections, later lifetimes or source
churn. Engineer verification remains pending.

<a id="find-qstore-2-evm8t9"></a>

### FIND-QSTORE-2-EVM8T9

**Defect:** _Resolved (2026-09-16)._ The participant maximum is no longer a constant restated in two
languages. It is channel configuration: `StateChannelManagerProxy` takes it as a constructor
argument, stores it, and exposes it through `UtilityFacet.getMaxChannelParticipants`; both
enforcement sites read that value, and the client reads it from the contract at startup and injects
`maxChannelParticipants` into the production queue for its N-source/N-value quotas. Standalone queue
construction retains an explicit default.

**Proposed direction:** No further action for the drift defect. A facet exercised outside a
constructed proxy sees the storage slot unset and rejects every union, so harnesses that stand in
for a proxy must seed it; no production path reaches a facet without the constructor having run.

<a id="find-timeout-1-3kh429"></a>

### FIND-TIMEOUT-1-3KH429

**Defect:** _Resolved (2026-09-17)._ A timeout dispute that loses the calldata race is no longer
abandoned. The upload handler set now classifies `RaceConditionDisputeTimeoutCalldataPosted`: it
drops the stored candidate by identity and, once the signing marker is released, hands the posted
block for that slot back to the block pipeline exactly once
([`REQ-DISPUTE-PIPE-11-HRGJ43` (Release a timeout refused for posted calldata)](../specification/disputes/dispute-processing.md#req-dispute-pipe-11-hrgj43),
[DisputeManager](../implementation/source/src/disputeManager/DisputeManager.ts.md),
[TimeoutStorage](../implementation/source/src/storage/TimeoutStorage.ts.md)). The response to junk
no longer depends on re-arming a check: the chain-committed validation context asks for one forced
check when it rejects the posted block for a fault it cannot prove on chain, and a plain check that
meets a posted commitment hands the calldata back instead of forcing
([`REQ-DISPUTE-PIPE-12-F85KF2` (Force a timeout only over a rejected posted block)](../specification/disputes/dispute-processing.md#req-dispute-pipe-12-f85kf2),
[ParticipantTimeoutService](../implementation/source/src/stateManager/chainFallback/ParticipantTimeoutService.ts.md),
[CalldataCommittedStrategy](../implementation/source/src/stateManager/validationStrategy/CalldataCommittedStrategy.ts.md)).
A chain-committed copy keeps that context through queue merges and restores
([`REQ-BLOCK-PIPE-3-WW2SB7` (Strategy-complete deviations)](../specification/block-progression/block-processing.md#req-block-pipe-3-ww2sb7)),
so the unlinked-junk case reaches the same response, and provable junk needs no timeout at all: its
fraud-proof dispute lands once the stale candidate is gone. The stale entry no longer poisons later
disputes on the fork
([`REQ-TOSTORE-2-WX7VMH` (Drop a refused candidate by identity)](../specification/storage/calldata-and-timeouts.md#req-tostore-2-wx7vmh)).
Evidence: end-to-end junk, unlinked, future-turn and valid-calldata races in
[E2E-Timeouts](../verification/tests/test/e2e/E2E-Timeouts.test.ts.md), plus the component cases in
[DisputeManager](../verification/tests/test/unit/DisputeManager.test.ts.md),
[ParticipantTimeoutService](../verification/tests/test/unit/ParticipantTimeoutService.test.ts.md),
[BlockQueueManager](../verification/tests/test/unit/BlockQueueManager.test.ts.md) and
[TimeoutStorage](../verification/tests/test/unit/TimeoutStorage.test.ts.md). The on-chain exposure
of a forced timeout, a writer refuting it with its own unauthenticated calldata, is resolved in
[`FIND-TIMEOUT-2-J7S0TS`](open-findings.md#find-timeout-2-j7s0ts); a non-canonical encoding of the
posted block was tracked in [`FIND-DECODE-1-FD1V6V`](open-findings.md#find-decode-1-fd1v6v) and is
resolved there, and the sibling previous-producer refusal, resolved in
[`FIND-TIMEOUT-3-H1RTAH`](open-findings.md#find-timeout-3-h1rtah).

**Proposed direction:** None — resolved; the residual items have their own findings.

<a id="find-timeout-2-j7s0ts"></a>

### FIND-TIMEOUT-2-J7S0TS

**Defect:** _Resolved (2026-10-12)._ **Linkage fixed:** `_validateTimeoutCalldataPostedProof`
([DisputeFraudProofFacet.sol](../implementation/source/contracts/V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol.md)
decision 6,
[L652-L660](../../../contracts/V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol#L652-L660))
now requires, before the replay, that the proof's latest state snapshot is linked to the dispute's
latest proved block (or the fork's genesis) through `_isSnapshotLinkedToLatestBlock`, that the
snapshot's `stateMachineStateHash` equals the hash of the presented machine state, and that the
posted block's `previousBlockHash` is the hash of the latest proved block (or of the genesis
snapshot). Before this, the blamed author could post a block built on a made-up pre-state, name that
pre-state in the proof, replay it successfully and refute an honest timeout dispute, which slashed
the honest disputer
([`REQ-DIS-10-SAHJBN` (Timeout claims MUST satisfy the deadline, linkage, schedule, and existence…)](../specification/disputes/disputes.md#req-dis-10-sahjbn)
§6.3 existence links; regression:
[`REQ-DIS-10-SAHJBN.T1.P17`](../specification/disputes/disputes.md#req-dis-10-sahjbn.t1.p17)–P19). **Author
signature fixed (2026-10-12):** `_validateTimeoutCalldataPostedProof` now rejects a posted block
unless `retrieveSignerAddress` recovers a valid signature over the posted signed bytes from the
block's author, which the proof already requires to be the timeout target. A writer that posts
in-time, linked, state-transition-consistent calldata with a bad signature no longer refutes an
honest forced timeout: the failed refutation slashes its submitter and the committed timeout
survives
([DisputeFraudProofFacet.sol](../implementation/source/contracts/V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol.md)).
Evidence: wrong-key, unrecoverable-signature and missing-signature Forge refutations and the
authentic funded refutation
([AStateMachineStipend.t.sol](../verification/tests/test/V1/AStateMachineStipend.t.sol.md)), and the
bad-signature forced-timeout flow end to end
([timeout.test.ts](../verification/tests/test/e2e/disputeValidation/disputeInputFields/timeout.test.ts.md)).
This is exactly the calldata the off-chain side may only answer with a forced timeout
([`REQ-DISPUTE-PIPE-12-F85KF2` (Force a timeout only over a rejected posted block)](../specification/disputes/dispute-processing.md#req-dispute-pipe-12-f85kf2)),
and [`disputes.md` §6.3](../specification/disputes/disputes.md#63-timeout-validity-conditions)
already requires the posted calldata to be _valid_ for the existence check to defeat a timeout.
Pre-existing and unchanged by the detection fix: the previous behavior forced over any unaccepted
commitment, a strict superset of what is forced now.

**Proposed direction:** Done for linkage (2026-09-27): the latest state and the posted block's
`previousBlockHash` are linked to the dispute input as proposed. Done for the author signature
(2026-10-12): the on-chain proof requires the posted block authentic with its signer equal to
`timeout.participant`; no dedicated fraud proof was needed.

<a id="find-timeout-3-h1rtah"></a>

### FIND-TIMEOUT-3-H1RTAH

**Defect:** _Resolved (2026-10-06)._
`RaceConditionDisputeTimeoutPreviousBlockProducerPostedCalldataMismatch` now has a handler in the
dispute upload path
([DisputeManager](../implementation/source/src/disputeManager/DisputeManager.ts.md)): the selected
existing timeout owner re-arms through `ParticipantTimeoutService.scheduleCheck` as the
not-min-timestamp refusal does. Either boolean direction drops the refused claim from timeout
storage while the mutex is held (so no later dispute on the fork carries it), sets the shared fixed
one-second delay under its distinct reason, rolls back the marker, releases the mutex and schedules
once after rollback; a submission with no nonzero timeout participant schedules nothing. The rebuilt
claim reads the previous producer's posting state from the chain, so a local view that disagrees
with the chain cannot make the recheck rebuild a refused claim
([`REQ-DISPUTE-PIPE-10-BT8YAR` (Recheck an early timeout submission)](../specification/disputes/dispute-processing.md#req-dispute-pipe-10-bt8yar),
[ParticipantTimeoutService](../implementation/source/src/stateManager/chainFallback/ParticipantTimeoutService.ts.md)).
Evidence: the send, local-only posted state, receipt, consecutive, disposal, block-before (with the
refused claim gone) and validation-retry delay cases in
[ParticipantTimeoutService](../verification/tests/test/unit/ParticipantTimeoutService.test.ts.md),
the ZeroAddress no-rearm case in
[DisputeManager](../verification/tests/test/unit/DisputeManager.test.ts.md), and real races in
[E2E-Timeouts](../verification/tests/test/e2e/E2E-Timeouts.test.ts.md): a predecessor post refusing
the first upload, a post that moves the writer's deadline, a post landing during timeout
construction, and a dispute window opened before the moved deadline.

**Proposed direction:** None — resolved; the residual items have their own findings.

<a id="find-timeout-4-5ynpt3"></a>

### FIND-TIMEOUT-4-5YNPT3

**Defect:** _Resolved (2026-10-16)._ The `TimeoutCalldataPosted` replay in
`_validateTimeoutCalldataPostedProof`
([DisputeFraudProofFacet.sol](../implementation/source/contracts/V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol.md))
kept its own copy of the snapshot rebuild, and that copy drifted from clients: it numbered a first
block's snapshot `latestStateSnapshot.blockHeight + 1` where clients use 0, and it never applied the
block's inbound `messageBlocks`, so the inbound head, `totalDeposits`, state hash and participants
stayed at the previous values. An honest posted block in either case failed the hash compare, so
any participant could time out an honest author whose block it had withheld acks for, and the
author could not refute it. The auditor's local-mirror preflight dropped the refutation silently.
The invalid-transition replay had been fixed for the same drift
([`FIND-SECURITY-2-J3J60V`](open-findings.md#find-security-2-j3j60v)); the Forge staging that
recomputed the expected snapshot copied the contract's rule, so its tests confirmed the drift.

**Fix:** one replay. `FraudProofFacet.isBlockReplayValid` rebuilds the snapshot as clients do and
is used by `_handleBlockInvalidStateTransition` and, by delegatecall, by the timeout refutation.
Regressions run client-built blocks:
[`REQ-DIS-10-SAHJBN.T1.P20`](../specification/disputes/disputes.md#req-dis-10-sahjbn.t1.p20) (first
block) and
[`REQ-DIS-10-SAHJBN.T1.P27`](../specification/disputes/disputes.md#req-dis-10-sahjbn.t1.p27)
(inbound message blocks).

<a id="find-tostore-1-3bq7ee"></a>

### FIND-TOSTORE-1-3BQ7EE

**Defect:** _Resolved (2026-10-07)._ A stored timeout candidate for a passed height no longer blocks
the next timeout on its fork. The node stores a candidate only at the next unfilled height of its
latest local state, under the state mutex
([`REQ-DISPUTE-PIPE-13-R2QJZN` (Time out only the next height)](../specification/disputes/dispute-processing.md#req-dispute-pipe-13-r2qjzn),
[ParticipantTimeoutService](../implementation/source/src/stateManager/chainFallback/ParticipantTimeoutService.ts.md)),
so a retained lower candidate names a height the node already passed. `storeTimeout` now always
adopts the incoming candidate
([`REQ-TOSTORE-3-H0MH84` (Newest timeout candidate)](../specification/storage/calldata-and-timeouts.md#req-tostore-3-h0mh84),
[TimeoutStorage](../implementation/source/src/storage/TimeoutStorage.ts.md)); the identity-matched
drop of a refused candidate is unchanged
([`REQ-TOSTORE-2-WX7VMH` (Drop a refused candidate by identity)](../specification/storage/calldata-and-timeouts.md#req-tostore-2-wx7vmh)).
The on-chain lowest-timed-out-height precedence
([`INV-DIS-8-1GY6Q5` (A fork applies at most one timeout, targeting the participant at the lowest…)](../specification/disputes/disputes.md#inv-dis-8-1gy6q5))
still holds: the chain applies it across committed disputes, and the node attaches a claim only at
its proof's latest height + 1, the lowest height its own state has not filled. Evidence: the
newest-store cases in [TimeoutStorage](../verification/tests/test/unit/TimeoutStorage.test.ts.md),
and the end-to-end case in
[ParticipantTimeoutService](../verification/tests/test/unit/ParticipantTimeoutService.test.ts.md): a
candidate for a passed height is left stored, the next height times out, and the recorded dispute
carries the next-height claim; with the old lowest-height store the same dispute carried the stale
lower claim.

**Proposed direction:** None — resolved.

<a id="find-dispute-2-1nnndd"></a>

### FIND-DISPUTE-2-1NNNDD

**Defect:** _Resolved (2026-09-15, reworked 2026-09-26)._ The required-everyone auditing-data
omission read judges a committed dispute against the chain's snapshot participants plus the joiners
at or below the dispute's committed inbound anchor, minus the slashes it lists
([`REQ-FIN-7-RTZWQZ` (The threshold is unanimous over the _relevant participant set_)](../specification/protocol-model/finality.md#req-fin-7-rtzwqz)).
It uses only data the chain holds: a set taken from the dispute's own latest state was withdrawn
because a disputer could forge it (PR #503 review SR1/SR2). The chain set cannot move while a proof
can land: a successor-fork update may only target the latest undisputed fork, a disputed fork
advances only by reduction, and joins and top-ups are refused on a disputed fork. Upload admits only
a dispute anchored exactly at the chain's inbound head, hash and height
([`REQ-DIS-2-PKVZ7E` (Upload is limited to eligible disputers)](../specification/disputes/disputes.md#req-dis-2-pkvz7e));
a dispute anchored behind it is refused by the contract. The SDK loads an advanced head, rebuilds
and retries without a fixed cap; missing load, repeated head or head equal to its own anchor is
fatal. Both adoption rules are
[`REQ-ENFSNAP-4-ESP98F` (Disputed-fork advance rule)](../specification/enforcement/snapshot-adoption.md#req-enfsnap-4-esp98f).
The disputer commits the slash list, over-listing is provable as `DisputeOnChainSlashesNotSubset`,
and an unlisted slash only makes the threshold stricter. Original finding: the omission read
evaluated a dispute's last-milestone finality against the chain's live snapshot participant set at
call time (the omission read is now `_isAuditingDataOmissionAllowed`,
[DisputeFraudProofFacet.sol L845-L857](../../../contracts/V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol#L850-L862)),
contradicting
[`REQ-FIN-7-RTZWQZ` (The threshold is unanimous over the _relevant participant set_)](../specification/protocol-model/finality.md#req-fin-7-rtzwqz),
which bounds the milestone expected set by the two snapshots and their committed inbound interval,
not the live set. A JOIN above the disputer's inbound anchor, consumed by
`updateStateSnapshotSameFork`
([StateSnapshotFacet.sol L54-L91](../../../contracts/V1/StateChannelDiamondProxy/StateSnapshotFacet.sol#L54-L91),
which then had no dispute-window guard) inside the kill period, adds a member the milestone signers
could not have included and flips the read from final to not final. The disputer set
`postedAuditingData = false` from the same predicate at construction
([DisputeManager.ts L904-L915](../../../src/disputeManager/DisputeManager.ts#L904-L915)), so
`_handleDisputeLastMilestoneNotFinalAndNoAuditingData`
([DisputeFraudProofFacet.sol L234-L244](../../../contracts/V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol#L234-L244))
slashes an honest disputer, and honest validators build that proof on their own
([DisputeValidationService.ts L88-L92](../../../src/stateManager/dispute/DisputeValidationService.ts#L88-L92)).
Foundry probes drive the real `applyDisputeFraudProofs` entry and show the slash; a slash landing
after construction only shrinks the set and cannot flip it. The full snapshot-post ordering is
asserted from code, not yet executed end to end.

**Proposed direction:** None — fixed with tests: the Foundry predicate cases (joins above the
anchor, committed slashes, a forged self-signed milestone with a self-serving or withheld latest
state still kills the disputer), the Foundry successor-fork adoption cases, the Foundry and E2E
below-head upload refusals, the E2E disputed-fork top-up refusal, and the self-removal E2E cases. A
leave that meets the disputed-fork refusal after the evidence period ends is tracked separately as
[`FIND-LEAVE-3-XZBAJQ`](open-findings.md#find-leave-3-xzbajq).

<a id="find-dispute-3-vk3xgv"></a>

### FIND-DISPUTE-3-VK3XGV

**Defect:** _Resolved (2026-09-25, reworked 2026-09-26)._ `updateStateSnapshotFork` checked only the
target fork's own dispute window, not the kill periods of forks the target was later reduced into.
With the chain on E, E reduced to F, F reduced to G and G's kill period open, adopting the expired F
changed the live participant set the finality read used, and an honest challenger's
`DisputeLastMilestoneNotFinalAndNoAuditingData` proof slashed the challenger (PR #493 review R4XO1,
reproduced through real reductions). A successor-fork update may only target the latest undisputed
fork, so the intermediate F is refused outright and the chain set the finality read uses
([`REQ-FIN-7-RTZWQZ` (The threshold is unanimous over the _relevant participant set_)](../specification/protocol-model/finality.md#req-fin-7-rtzwqz))
cannot change under G's dispute
([`REQ-ENFSNAP-4-ESP98F` (Disputed-fork advance rule)](../specification/enforcement/snapshot-adoption.md#req-enfsnap-4-esp98f)).

**Proposed direction:** Done: the latest-undisputed-fork adoption rule
([StateSnapshotFacet](../implementation/source/contracts/V1/StateChannelDiamondProxy/StateSnapshotFacet.sol.md));
the seeded E→F→G diamond case asserts the adoption of F is refused and the challenger is not slashed
([`REQ-ENFSNAP-4-ESP98F.T1.P19`](../specification/enforcement/snapshot-adoption.md#req-enfsnap-4-esp98f.t1.p19));
the real-flow E2E asserts the reduce lands alone and the latest undisputed fork is adopted once the
disputed fork reduces
([`REQ-ENFSNAP-4-ESP98F.T1.P20`](../specification/enforcement/snapshot-adoption.md#req-enfsnap-4-esp98f.t1.p20)).

<a id="find-milestone-1-dagax5"></a>

### FIND-MILESTONE-1-DAGAX5

**Defect:** Resolved with separate walk and target binding. The original all-skipped path permitted
a forged newer adoption without authenticating its claimed snapshot. The current walk may succeed
when the anchor is beyond every supplied block, but returns the trusted final start. Adoption must
equal the walk's finalized snapshot and be strictly newer; a stale dispute is separately countered
by the below-anchor predicate. Empty proof still claims genesis only.

**Proposed direction:** Snapshot target cases are mapped under
[`INV-ENFSNAP-1-9VZ2HE.T2`](../specification/enforcement/snapshot-adoption.md#inv-enfsnap-1-9vz2he.t2).
All-skipped walk success alone is not evidence of a valid newer adoption.

<a id="find-sync-2-vv16k8"></a>

### FIND-SYNC-2-VV16K8

**Defect:** _Resolved (2026-10-16)._ A spectating sync cut an honest responder when a dispute
landed on the tip fork mid-sync: `generateSyncPayload` stopped its walk at a fork the chain then
reported undisputed, the requester re-read the final fork's window in step 2.8.1 of
`applySyncResponse` and rejected with "latest fork is disputed", and `rejectSync` blacklisted the
responder for a chain change it did not cause.

**Fix:** step 2.8.1 reads the final fork's window from the chain. A window the chain has not reduced
fails the sync with no verdict, and the sync waits for the reduction and asks the same peer again;
served, it would fail step 2.2 the same way, so omitting it gains a responder nothing. A reduced
window missing from the payload stays a verification failure ([`REQ-SYNC-4-AWHFPA` (No verdict for a dispute window the chain has not reduced)](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa)).
That verdict does not separate omission from staleness: an honest payload served before the dispute
and verified after the reduction is still blacklisted, the stale-response case left open in
[`OQ-SPEC-SYNC-STALE-1-CJTJ6S` (Too-old sync and fork-adoption blacklist policy)](../specification/open-questions.md#oq-spec-sync-stale-1-cjtj6s).
Regressions: [`REQ-SYNC-4-AWHFPA.T1.P3`](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa.t1.p3),
[`REQ-SYNC-4-AWHFPA.T1.P4`](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa.t1.p4), [`REQ-SYNC-4-AWHFPA.T1.P17`](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa.t1.p17).

<a id="find-sync-3-hpyce2"></a>

### FIND-SYNC-3-HPYCE2

**Defect:** _Resolved (2026-10-16)._ For the whole kill period of a dispute, every honest requester
cut an honest responder: `generateSyncPayload` walks every disputed fork without a kill-period
check, and step 2.2 of `applySyncResponse` rejected an unexpired window with "kill period not
expired" and blacklisted the responder through `rejectSync`. Reproduced end to end with a
participant's source probe inside an open kill period.

**Fix:** step 2.2 splits the two cases. A window the chain has not reduced that the requester
cannot recompute locally fails the sync with no verdict and no close. A served window the requester's own chain view does not hold stays a
verification failure, now "dispute window not on chain": the requester fetches the served windows
from its chain view into its local diamond before the check, so only a lagging provider can make an
honest window absent, and the requester now waits for its view to reach the payload's chain block
first ([`FIND-SYNC-5-7W9TWW`](open-findings.md#find-sync-5-7w9tww)). The responder keeps serving open windows: a refusal makes `onSpectateRequest`
blacklist the requester instead
([`REQ-SYNC-4-AWHFPA` (No verdict for a dispute window the chain has not reduced)](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa)).
`SpectateService.sync` then waits for the chain to record the window's reduction and asks the same
peer again, so the initial load does not abort and a queue probe still judges a junk supplier that
answers through the unreduced window; the runtime's stop ends the wait. Regressions:
[`REQ-SYNC-4-AWHFPA.T1.P1`](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa.t1.p1),
[`REQ-SYNC-4-AWHFPA.T1.P2`](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa.t1.p2),
[`REQ-SYNC-4-AWHFPA.T1.P6`](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa.t1.p6),
[`REQ-SYNC-4-AWHFPA.T1.P5`](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa.t1.p5),
[`REQ-SYNC-4-AWHFPA.T1.P7`](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa.t1.p7),
[`REQ-SYNC-4-AWHFPA.T1.P8`](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa.t1.p8), [`REQ-SYNC-4-AWHFPA.T1.P10`](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa.t1.p10), [`REQ-SYNC-4-AWHFPA.T1.P11`](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa.t1.p11), [`REQ-SYNC-4-AWHFPA.T1.P12`](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa.t1.p12), [`REQ-SYNC-4-AWHFPA.T1.P13`](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa.t1.p13), [`REQ-SYNC-4-AWHFPA.T1.P14`](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa.t1.p14), [`REQ-SYNC-4-AWHFPA.T1.P18`](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa.t1.p18), [`REQ-SYNC-4-AWHFPA.T1.P19`](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa.t1.p19), [`REQ-SYNC-4-AWHFPA.T1.P20`](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa.t1.p20), [`REQ-SYNC-4-AWHFPA.T1.P21`](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa.t1.p21), [`REQ-SYNC-4-AWHFPA.T1.P22`](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa.t1.p22).

<a id="find-sync-6-89ratm"></a>

### FIND-SYNC-6-89RATM

**Defect:** _Resolved (2026-10-16)._ A fresh joiner blacklisted an honest responder and aborted when
it synced across a dispute window whose kill period was over but which the chain had not reduced
yet. The local diamond seeds the channel's inbound head only from the live `ChannelOpened` and
`InboundMessagesProcessed` logs, so a runtime that subscribed later holds a zero inbound head. Its
local recomputation of the served window then derived a zero inbound head, the served inbound list
failed `ErrorDisputeInboundMessageBlocksInvalid`, and `applySyncResponse` rejected the payload as
"served reduction reverts". The chain's own reduction usually lands within seconds of the kill
period's end, which hid it; the PR's earlier retry at that moment reproduced it in most runs.
Seeding the local channel balance from the chain was not chosen: the late-subscriber seed family
was rejected before ([`FIND-STORAGE-2-NK2XBF`](open-findings.md#find-storage-2-nk2xbf)).

**Fix:** a local recomputation that reverts on a window the chain has not reduced is no verdict; the
sync waits for the chain's reduction, after which the recomputation returns the chain's result and
nothing depends on the local inbound head ([`REQ-SYNC-4-AWHFPA` (No verdict for a dispute window the chain has not reduced)](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa)). Regressions: [`REQ-SYNC-4-AWHFPA.T1.P9`](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa.t1.p9), [`REQ-SYNC-4-AWHFPA.T1.P15`](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa.t1.p15), [`REQ-SYNC-4-AWHFPA.T1.P16`](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa.t1.p16).

<a id="find-sync-4-kgp4kf"></a>

### FIND-SYNC-4-KGP4KF

**Defect:** _Resolved (2026-10-20)._ A sync window whose reduction the requester did not execute
itself persisted the responder's unchecked `disputeConfirmations`, and in some cases its
`latestStateSnapshot`. A window chain-final at the finality read skipped `reduceAndFinalize` but
still stored its confirmations; a window reduced on chain after that read, or already reduced in
the local EVM, made `reduceAndFinalize` return early before it checked either input, and both were
stored. A dispute's commitment pins only its encoded dispute, so a responder could add signatures
to a genuine confirmation, store a confirmation of a dispute the chain never committed, or replace
the window snapshot (a genesis-shaped one would land in `genesisSnapshotByForkId` with an
unverified timestamp). The requester treated a stored confirmation as present and never recovered
the genuine one from the chain, and it served the forged signatures to its own sync requesters. No
signature or penalty consequence was shown.

**Fix:** `persistSyncPayload` never stores a window's dispute confirmations, since no reduction
checks their signatures, and stores a window's latest snapshot, state and inbound blocks only for a
window this sync reduced itself. Disputes are recovered from the chain's dispute logs when a reader
needs them (`loadSynchronizedWindowCommitments`); the recovery stores the chain's copy of any
dispute its handler left unstored (a fork the node already left, or a dispute its audit rejected), so
a stored confirmation no longer always means an accepted audit. Inbound blocks arrive through chain events.
Residual: until the chain adopts a window reduced on chain after the finality read, the requester
lacks that window's reduction input and refuses to serve it, as it already did for a chain-final
window. A genesis-shaped snapshot of a self-reduced window is checked against its disputes' signed hash;
that case is resolved in [`FIND-SECURITY-6-884TAJ`](open-findings.md#find-security-6-884taj).
Regressions:
[`INV-SYNC-1-XCQZ28.T1.P18`](../specification/peer-communication/synchronization.md#inv-sync-1-xcqz28.t1.p18),
[`INV-SYNC-1-XCQZ28.T1.P19`](../specification/peer-communication/synchronization.md#inv-sync-1-xcqz28.t1.p19),
[`INV-SYNC-1-XCQZ28.T1.P20`](../specification/peer-communication/synchronization.md#inv-sync-1-xcqz28.t1.p20).

<a id="find-sync-5-7w9tww"></a>

### FIND-SYNC-5-7W9TWW

**Defect:** _Resolved (2026-10-21)._ The sync server cut the latest-fork outbound run at its own
local-diamond anchor (`generateSyncPayload` in
[SpectateService.ts](../implementation/source/src/rpc/network/services/spectate/SpectateService.ts.md)),
while the requester verified the run from the anchor its own provider returned
(`applySyncResponse`). A requester whose provider lagged the server's (for example one block behind
just after a snapshot post) held an older anchor, no served block linked to it, and the requester
rejected the honest server with "latest-fork outbound blocks invalid" and blacklisted it. The same
lag hit served dispute windows: a requester whose provider had not yet seen the responder's dispute
commit rejected with "dispute window not on chain". The snapshot case is reproduced in a unit case
and end to end; the window case passes through the same wait, which precedes every chain read.

**Engineer decision (Luke, 2026-10-21).** One pattern for this race class instead of a fix per check:
the payload names the chain block it was built against, and the requester judges only once its own
chain view has reached that block. Rejected: the requester sending its anchor in the request (the
server's local diamond keeps no history, so serving as of an older anchor needs server-side chain
reads, and a requester that has not seen a dispute has nothing to send for the window case). The
wait is bounded by one `agreementTime`; a view still behind then is no verdict and no blacklist,
because a lagging provider and a server naming a future block look the same.

**Fix:** `generateSyncPayload` sets `chainBlock` to its chain head read after its last chain read,
or a later block whose logs another RPC node already streamed into its local diamond.
`applySyncResponse` first waits (`EventSyncService.waitForChainHead`) until its own chain head
reaches `chainBlock`, for at most one agreement window, then runs every chain-derived check; a view
that does not get there returns not synced with no verdict. A server behind the requester was
already handled by the existing paths. Regressions:
[`INV-SYNC-2-AT3RXE.T1.P4`](../specification/peer-communication/synchronization.md#inv-sync-2-at3rxe.t1.p4),
[`INV-SYNC-2-AT3RXE.T1.P6`](../specification/peer-communication/synchronization.md#inv-sync-2-at3rxe.t1.p6),
[`INV-SYNC-3-A7A2ED.T1.P34`](../specification/peer-communication/synchronization.md#inv-sync-3-a7a2ed.t1.p34).
Residual: a Byzantine responder naming a future block delays one request by up to one agreement
window. The requester re-reads its head only at announced blocks (no polling), so a provider that
catches up without a new block, or a read node lagging the node that announced, is seen at the next
block; with none inside one agreement window the sync ends with no verdict. The same race class (a judgment against chain state made from a view behind the evidence)
exists outside sync and is not addressed here.

<a id="find-sync-7-sht5k7"></a>

### FIND-SYNC-7-SHT5K7

**Defect:** Open (2026-10-26), revisit later (Luka). The sync requester can blacklist an honest
responder whose proof met the requested height when it was served. `applySyncResponse` in
[SpectateService.ts](../implementation/source/src/rpc/network/services/spectate/SpectateService.ts.md)
rejects a valid proof that ends below the requester's own finalized point ("proof ends below the
finalized state", step 2.9) and blacklists the responder through `rejectSync`. That point is read when
the answer is verified, not when the request was sent. When the requester's own finalized point moves
past the proof while the answer travels and is verified, the honest responder is cut. The check runs
before `persistSyncPayload` reaches the path that keeps the local state with no verdict because the
local state already holds the installed point or a later one. The two-agreement-window default of
`SpectateService.sync` gives a late answer more time to arrive, so this case is reached more often.
Same class as the stale-response case of
[`OQ-SPEC-SYNC-STALE-1-CJTJ6S` (Too-old sync and fork-adoption blacklist policy)](../specification/open-questions.md#oq-spec-sync-stale-1-cjtj6s);
related: [`INV-SYNC-3-A7A2ED` (Fail-closed with caller-owned consequence)](../specification/peer-communication/synchronization.md#inv-sync-3-a7a2ed).
Code-traced, not executed.

**Disposition:** Recorded as an open finding; not addressed now. No fix is selected.

**Update (2026-12-02; decided 2026-12-04):** under the rule in
[`OQ-SPEC-SYNC-STALE-1-CJTJ6S` (Too-old sync and fork-adoption blacklist policy)](../specification/open-questions.md#oq-spec-sync-stale-1-cjtj6s), a valid proof that ends below the requester's own final point
and shows no conflict is not installed and costs the responder nothing: no rejection, no blacklist
([`REQ-SYNC-5-M7W6JX` (Install only from where the requester stands)](../specification/peer-communication/synchronization.md#req-sync-5-m7w6jx)). The code does this now, so the race above no longer cuts the
honest responder. Decided (2026-12-04): implementation choice under the design owner's rule. The
finding stays open for the fork-adoption race, which that rule does not cover.

<a id="find-sync-8-e9k3yp"></a>

### FIND-SYNC-8-E9K3YP

**Defect:** Open (2026-10-28). A spectator can blacklist an honest sync sender when the chain moves
during verification. `applySyncResponse` in
[SpectateService.ts](../implementation/source/src/rpc/network/services/spectate/SpectateService.ts.md)
reads the on-chain snapshot in step 1 (`fetchAndPersistOnChainSnapshot`), and its later chain reads
(window finality, dispute windows, the chain proof tier, and the balance invariant check
`verifyBalanceInvariantCheckSnapshot` in step 2.11) read at `latest`. A block can land between these
reads. When it closes the channel (`StateSnapshotFacet._updateStateSnapshot` deletes the snapshot
and the inbound blocks once no participant is left) or posts a newer exit snapshot, an honest
payload fails "balance invariant failed", or "proof ends below the finalized state" through the
local-mirror tiers, and `rejectSync` blacklists the sender. (Since 2026-12-02 a valid proof that ends
below the local final point and shows no conflict costs nothing, under the rule decided on
2026-12-04 as an implementation choice under the design owner's rule; the balance-invariant case is
unchanged.) Seen in poker bot E2E runs when
background spectators sync while the seated members' exit posts close the channel. Block intake adds
to this: `queueBlock` in
[BlockQueueManager.ts](../implementation/source/src/stateManager/ingest/BlockQueueManager.ts.md)
blacklists an `ABSENT` sender after any sync that does not make it eligible, whatever the sync's
outcome. Related:
[`INV-SYNC-3-A7A2ED` (Fail-closed with caller-owned consequence)](../specification/peer-communication/synchronization.md#inv-sync-3-a7a2ed),
[`FIND-SYNC-7-SHT5K7`](open-findings.md#find-sync-7-sht5k7), open question
[`OQ-SPEC-SYNC-STALE-1-CJTJ6S` (Too-old sync and fork-adoption blacklist policy)](../specification/open-questions.md#oq-spec-sync-stale-1-cjtj6s).

**Fixed variant (2026-10-31):** a lagging RPC node moved the requester's local anchor back. Chain
logs reach a peer from every node, but a read goes to one node, which can be behind a snapshot log
already applied. `fetchAndPersistOnChainSnapshot` and `StateManager.refreshOpenedStatusFromChain`
wrote their reads to the local diamond as `(0, 0)`, which `LocalDiamond` applies without ordering, so
the older answer replaced the newer anchor. The responder had served the latest-fork outbound run
above that newer anchor, the check from the older one failed "latest-fork outbound blocks invalid",
and the honest responder was blacklisted (seen on liquidity table game1; the lockout itself is
[`FIND-SYNC-BLACKLIST-1-63NAMV`](open-findings.md#find-sync-blacklist-1-63namv)). Both reads now go
through `EventSyncService.readAtHead`, pinned to one chain block, and are applied as that block's last
log (`END_OF_BLOCK_LOG_INDEX`), so an older answer loses the event ordering and the local diamond
never moves back. The sync still checks from the fetched onChainSnapshot, after it waits until its
node reaches the responder's `chainBlock`
([`FIND-SYNC-5-7W9TWW`](open-findings.md#find-sync-5-7w9tww)): a lagging node ends the sync with no
verdict. `LocalDiamond` no longer applies a `(0, 0)` coordinate unconditionally: no caller is left.
Tests: [`UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P130`](../implementation/source/src/rpc/network/services/spectate/SpectateService.ts.md#unit-test-spectate-service-1-sjbyct)
(the sync) and [`UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P131`](../implementation/source/src/rpc/network/services/spectate/SpectateService.ts.md#unit-test-spectate-service-1-sjbyct) (the opened-status refresh).

**Remaining variants (code-traced, not executed):**

1. A pinned read whose node fails over between the block-number read and the read reaches a node
   behind that block, and the read fails: the sync throws, and the opened-status refresh keeps its
   status (its catch). `readPinnedChainMembership` already takes the same risk.
2. The ordering is per event family: a `ChannelStorageCleared` log does not move the snapshot family's
   coordinate, so a pinned read from a node behind the clear block, but after the last snapshot log,
   writes back the cleared snapshot. Not new: the old `(0, 0)` write did the same.

**Candidate directions (not chosen; the fix must stay simple):**

1. Read the whole verification at one chain block. Tried and reverted (2026-10-28): it threaded a
   block parameter through many layers and needed a multi-provider rule for nodes that lag the
   pinned block.
2. Re-read the on-chain snapshot before a verdict, and end the sync with no verdict when it changed
   or the channel closed.

**Disposition:** Recorded as an open finding; not addressed now. No fix is selected.

<a id="find-sync-9-364jc0"></a>

### FIND-SYNC-9-364JC0

**Defect:** Open (2026-10-28). A stale `SYNCED` spectator has no resync path, and its failed reduction
can still end its runtime fatally. Seen on the testnet: a phone browser spectated a lobby table, the
tab was suspended for about 43 minutes, and in that time a participant timed out and the fork was
disputed and reduced. On wake, the chain catch-up delivered the dispute, the reduction-final event
and the new fork's snapshots in one burst. The spectator had none of the blocks it missed. The local
reduction needs the dispute's latest state snapshot, and `AgreementManager.getReduceData`
([AgreementManager.ts](../implementation/source/src/agreementManager/AgreementManager.ts.md)) threw
an untyped `Missing latestStateSnapshot for reducedOutput in storage for syncing`.
`ReductionManager.failCompletion`
([ReductionManager.ts](../implementation/source/src/stateManager/reduction/ReductionManager.ts.md))
aborted the runtime, which the poker client reported as a planned table abort. But the same error
also reached the reduction's awaiters: the reduction-final branch of `EventHandler`
([EventHandler.ts](../implementation/source/src/eventHandlers/EventHandler.ts.md)) awaits
`reductionManager.tryReduce` without the non-participant catch-and-abort that the dispute-genesis and
reduction-validation branches have. The rejection failed the contract event pipeline, surfaced as an
unhandled rejection, and the poker client failed fatally.

An unknown on-chain snapshot is not a staleness signal. A stopgap that aborted a `SYNCED` runtime
on an unknown snapshot in `processStateSnapshotUpdated` (the TODO there) was tried and reverted
(2026-10-28): healthy spectators that are up to date receive such snapshots, and six gate tests
aborted a healthy spectator or sync-only observer (E2E-Spectate, E2E-MilestoneSyncReconstruction
E09, E2E-JoinChannelRaceConditions U115, E2E-DisputeConflictsWithFinalState control,
SpectateService same-fork target, SpectateSyncProofStart U28). Since 2026-12-04 a spectator aborts
the channel on a conflict re-root verdict, as the design owner's rule (2026-11-30) requires ("in the
cases where you are spectating, the system should know to abort the channel")
([`REQ-PROOFSTORE-4-XB8Z9W` (Re-rooting on a chain anchor advance)](../specification/storage/proof-store.md#req-proofstore-4-xb8z9w)).
That condition is narrower than the reverted stopgap: a snapshot the re-root knows, or one it is
behind, does not abort, and neither does a snapshot of another fork, or one whose fork the
spectator left or reached after the snapshot arrived. In the full gate of 2026-12-04,
only E2E-JoinChannelRaceConditions U115 of the six failed on a spectator abort: its byzantine peers
post a forged snapshot on the spectator's own fork, so the abort is the A4 action there, and the
test now expects it.
The failure observed here is unchanged: it needs the resync or the typed staleness error below.

**Proposed direction:**

1. A spectator whose reduction or validation lacks local inputs (state snapshot, state machine state,
   inbound blocks) is stale, not broken. Report this with a typed error that the reduction owner
   turns into a planned abort for a non-participant, and keep it fatal for a participant.
2. Give the reduction-final branch of `EventHandler` the same non-participant rule as its two
   sibling branches, so no rejection reaches the event pipeline after a planned abort.
3. Replace the planned abort of point 1 with a resync: a stale `SYNCED` spectator drops its runtime state and syncs
   again from a responder (initial-sync rules apply: a failed resync aborts, see
   [`INV-SYNC-3-A7A2ED` (Fail-closed with caller-owned consequence)](../specification/peer-communication/synchronization.md#inv-sync-3-a7a2ed)).
   Staleness is decided where the inputs are missing (point 1), not from an unknown snapshot.
4. Verification: an e2e case that suspends a spectator's chain events and transport across a
   dispute and its reduction, then resumes them in both event orders. The spectator ends with a
   planned abort (or a resync, after 3) and never with a fatal runtime error.

**Disposition:** Open; not started. No stopgap in tree.

<a id="find-stipend-1-9ysnwb"></a>

### FIND-STIPEND-1-9YSNWB

**Defect:** **Resolved in tree (2026-09-08), engineer review pending.** An under-funded fraud-proof
replay handed the transition less than its `gasLimit` stipend (EIP-150 forwards 63/64 silently), the
transition ran out of gas, and both fraud-proof facets read the failed call as an invalid
transition: the gas attached to a transaction could decide a verdict
([`REQ-ENFSM-1-DKJCY2` (Injected context, bounded gas)](../specification/enforcement/execution-and-consumer.md#req-enfsm-1-dkjcy2)).
The local mirror ran calls with the ethereumjs default of about 16.7M gas, at the dispute-execution
budget.

**Proposed direction:** Done, revised 2026-09-26 (engineer decision: fraud-proof replay is funded
upfront): [AStateMachine.sol](../implementation/source/contracts/V1/AStateMachine.sol.md) refuses
with `ErrorInsufficientGasForStateTransition` before the transition runs unless it can grant the
full `gasLimit` ([L189-L193](../../../contracts/V1/AStateMachine.sol#L189-L193)), because a
transition can catch an inner out-of-gas and still succeed or fail with its own error;
`getStateTransitionGasRequirement` publishes the gas the machine frame needs.
[UtilityFacet.sol](../implementation/source/contracts/V1/StateChannelDiamondProxy/UtilityFacet.sol.md)
`getStateTransitionReplayGas` adds the 1/64 kept at each of five enclosing calls (multicall, facet delegatecall, `FraudProofFacet` delegatecall, `executeStateTransition`, state machine);
[StateChannelManagerProxy.sol](../implementation/source/contracts/V1/StateChannelDiamondProxy/StateChannelManagerProxy.sol.md)
routes it, re-raises the refusal and rejects empty-returndata machine frames;
[DisputeManager.ts](../implementation/source/src/disputeManager/DisputeManager.ts.md) sends the
fraud-proof multicall and `applyDisputeFraudProofs`, when a proof replays a transition, with the
estimate without headroom plus that requirement, capped at `MAX_TRANSACTION_GAS` and the block gas
limit (Luke, 2026-11-21, superseding the 2026-09-27 decision to add the requirement to the signer
estimate with its headroom: an estimator that reports gas spent misses the
unused budget that must be free when the replay starts and the work before the replay, which
exceeded a fixed 30% margin on a poker dispute; with a searching estimator the sum declares more
than needed, about 2 × the requirement, which changes no verdict but must still fit a
block; open as [`FIND-GASEST-2-94YFZ6`](open-findings.md#find-gasest-2-94yfz6));
[ContractExecutor.ts](../implementation/source/src/evm/contractExecutor/ContractExecutor.ts.md)
funds each local EVM call with the larger of the EVM default, the dispute-execution budget and the
replay requirement (1e9 removed). The machine copies the call input and reads the budget before its
gas check and then CALLs with only fixed opcodes in between, so a large input cannot shrink the
stipend after the check; it deletes the previous transition's outbound messages before the input
copy and the check, so the caller pays for the deletion outside the budget and the transition writes
into empty slots (review 6, FO3, engineer decision). Regression coverage:
[`UNIT-TEST-ASTATE-MACHINE-2-Z2XXMF`](../implementation/source/contracts/V1/AStateMachine.sol.md#unit-test-astate-machine-2-z2xxmf),
[`UNIT-TEST-MANAGER-PROXY-3-C3NY4X`](../implementation/source/contracts/V1/StateChannelDiamondProxy/StateChannelManagerProxy.sol.md#unit-test-manager-proxy-3-c3ny4x),
[`REQ-ENFSM-1-DKJCY2` (Injected context, bounded gas)](../specification/enforcement/execution-and-consumer.md#req-enfsm-1-dkjcy2)
P5–P10. Assessment:
[implementation.md](./implementation.md#dispute-gas-estimation-and-the-transition-stipend--2026-09-08).

<a id="find-gasest-1-28j88d"></a>

### FIND-GASEST-1-28J88D

**Defect:** _Resolved (2026-09-09), node side._
[DisputeManager.ts](../implementation/source/src/disputeManager/DisputeManager.ts.md) sends
`applyDisputeFraudProofs` and the batched dispute multicall without a gas limit, so the node
estimates gas. On the runner's hardhat that costs about 11.5 replays of the disputed transition per
send (bisection after a failed exact-gas probe; the chain time of the re-mined pending block
advances meanwhile), which exceeded the 5 s kill period in the poker consumer's fixtures and
surfaced as `RaceConditionDisputeKillPeriodExpired` from `eth_estimateGas`
([`REQ-FP-7-4DD0D7` (A valid dispute fraud proof applied within the kill period kills the committed…)](../specification/disputes/fraud-proofs.md#req-fp-7-4dd0d7)).
`uploadDispute` already pins a gas limit and took under a second on the same node.

**Proposed direction:** Chosen resolution: the runner's node was fixed, not the send path. The peer3
hardhat fork (release `precompile-v2`) now tries Geth's `(spent + refund) * 64/63` probe before
bisecting, which only converges because the post-hoc stipend rule keeps the gas a replay needs close
to what it uses; measured 2.7 executions per estimate instead of 11.5, and dispute sends on the
poker farm dropped from 13–15 s to about 1 s. Production nodes (geth, anvil) already estimate this
way. Metering in the local mirror was rejected because the mirror has no guarantee of matching chain
state, and a fixed high gas limit was rejected because blocks are packed by declared limit.
`eth_estimateGas` stays the send path. Follow-up (2026-09-09): the batched dispute `multicall` still
failed the one-boundary probe (its extra delegatecall frames retain more than 1/64) and fell into a
nine-round bisection, 5 to 11 s per estimate on the farm while holding the node's single request
mutex. The fork now runs the transaction once and returns the gas it needed before refunds plus 30%,
capped at the block gas limit; every estimate is one execution. Since 2026-09-26 the transition
stipend is funded upfront ([`FIND-STIPEND-1-9YSNWB`](open-findings.md#find-stipend-1-9ysnwb)): the
estimate still runs once, and the two replay sends use it plus the manager's
`getStateTransitionReplayGas` (engineer decision 2026-09-27), so the fork's estimator never searches
for the stipend.

<a id="find-auth-1-c1zhbj"></a>

### FIND-AUTH-1-C1ZHBJ

**Defect:** _Resolved (2026-09-26), engineer decision._ Block author authenticity at intake
([BlockQueueManager.ts](../implementation/source/src/stateManager/ingest/BlockQueueManager.ts.md),
[BlockIngestService.ts](../implementation/source/src/stateManager/ingest/BlockIngestService.ts.md))
moved from `LocalDiamond.isBlockAuthentic` to TypeScript (`Block.isAuthentic`) without a
specification decision, against the letter of
[`INV-MIRROR-1-VAF778` (Single implementation)](../specification/enforcement/local-mirror.md#inv-mirror-1-vaf778)
and block-processing stage 1. Review then showed a real acceptance difference beyond ABI decoding:
ethers recovery accepted 64-byte compact signatures and normalized `v` values 0/1 and EIP-155 values
that OpenZeppelin `ECDSA.tryRecover(bytes32, bytes)` rejects, so a Byzantine author could re-encode
its own signature and have a block accepted locally that every on-chain proof check refuses.
Motivation for the TypeScript path: the EVM path recovered the author twice per received block on
the contract-executor thread, the busiest thread in the six-player poker profile.

**Proposed direction:** Decision (Luka, 2026-09-26): keep TypeScript and caching, with exact parity
to the contracts' acceptance rule; author and confirmation signatures are the same signatures and
follow one rule. Specification:
[`INV-MIRROR-1-VAF778` (Single implementation)](../specification/enforcement/local-mirror.md#inv-mirror-1-vaf778)
gains the pure-check carve-out and block-processing stage 1 names the contracts' acceptance rule.
Code: [SignerRecoveryCache.ts](../implementation/source/src/cache/SignerRecoveryCache.ts.md)
`isContractAcceptedSignature` ([L120](../../../src/cache/SignerRecoveryCache.ts#L120)) refuses every
encoding the bytes overload rejects (not exactly 65 bytes, `v` not 27/28, `r` outside `(0, n)`, `s`
outside `(0, n/2]`) before any recovery, and every protocol recovery goes through `recoverSigner`
([L135](../../../src/cache/SignerRecoveryCache.ts#L135));
[BlockQueueManager.ts](../implementation/source/src/stateManager/ingest/BlockQueueManager.ts.md)
decodes each confirmation once with `Block.tryFromBlockConfirmation` and checks `Block.isAuthentic`
([L81-L90](../../../src/stateManager/ingest/BlockQueueManager.ts#L81-L90)); the public
`UtilityFacet.isBlockAuthentic` route and interface declaration were removed as dead surface. The
carve-out covers signatures only: block decoding stays `Codec`, and decoding parity with the
contracts is the separate finding
[`FIND-DECODE-1-FD1V6V`](open-findings.md#find-decode-1-fd1v6v) (engineer decision 2026-09-27; the
contract-decode path of 2026-09-26 was removed; resolved 2026-10-15 on the narrowed boundary). Evidence:
[`INV-MIRROR-1-VAF778.T1`](../specification/enforcement/local-mirror.md#inv-mirror-1-vaf778.t1) P7,
P9 and P10, mapped in the signer-recovery, validation-service and queue-manager verification
reports.

<a id="find-decode-1-fd1v6v"></a>

### FIND-DECODE-1-FD1V6V

**Defect:** _Resolved (2026-10-15)._ Client and contract decoders once accepted different byte
strings for the same logical values, including a signed block encoding with trailing or otherwise
non-canonical bytes. A Byzantine author could post such a block encoding as calldata and use it to
refute an honest timeout while peers had never accepted that block; signed bytes, not merely
decoded fields, also form block identity. The block boundary was resolved on 2026-10-12:
`UtilityFacet.decodeBlock` and `Codec.decode` for `Type.Block` enforce the canonical round trip
with `ErrorNonCanonicalEncoding`, and `postBlockCalldata` decodes through `decodeBlock`. On
2026-10-14 `Codec.decode` became universal for every client type, and both dispute uploads began
requiring the recorded commitment to equal the hash of the submitted dispute bytes after the race
checks and before the commitment is recorded. Evidence:
[UtilityFacet.t.sol](../verification/tests/test/V1/StateChannelDiamondProxy/UtilityFacet.t.sol.md),
[StateChannelManagerProxyRegistration.t.sol](../verification/tests/test/V1/StateChannelDiamondProxy/StateChannelManagerProxyRegistration.t.sol.md),
[Codec.test.ts](../verification/tests/test/utils/Codec.test.ts.md),
[DisputeWindowAdmission.t.sol](../verification/tests/test/V1/StateChannelDiamondProxy/DisputeWindowAdmission.t.sol.md), and
[E2E-FraudProofsBlockConfirmation.test.ts](../verification/tests/test/e2e/E2E-FraudProofsBlockConfirmation.test.ts.md).
On 2026-10-15 the engineer narrowed the remaining scope: canonicality is required where bytes
become an identity, commitment, stored or emitted chain data, posted calldata, or data decoded by
clients from chain data. Signature-bound open and join inputs are exempt because their exact bytes
are signature-verified and only their decoded fields are used afterward; transient fraud-proof
payloads are exempt because they are never hashed, committed, or stored and their verdicts use
decoded fields alone, while nested signed blocks remain governed by the block boundary where their
bytes are identity-bearing; inbound JOIN message data is produced by the chain as the canonical
encoding of each admitted join; execution-internal decodes of contract-produced bytes,
delegatecall results, and `Codec.decodeEvmResult` over trusted local contract results are likewise
outside the defect scope. A future change that hashes, stores, emits, or has clients decode an
exempt input must restore a canonical check at that boundary.

**Proposed direction:** Decision (Luka, 2026-09-27): `Codec` stays the only client decoder and
`ValidationService` has no decoding logic; the original planned resolution was identical contract
and TypeScript acceptance for every input. Engineer decision (2026-10-15): that parity rule is
narrowed to the identity, commitment, storage, emission, posted-calldata, and
client-decoded-chain-data boundary recorded in
[`REQ-DATA-1-1KNRQS` (Decoders reject malformed, truncated, trailing, out-of-range, wrong-tag, and…)](../specification/protocol-model/data-types.md#req-data-1-1knrqs).
Signature-bound and transient proof inputs are exempt for the reasons in the finding. On that
boundary the 2026-10-12 and 2026-10-14 resolutions close this finding; reopen it if an exempt
input crosses the boundary. The same pass amended the decoding clause of
[`INV-MIRROR-1-VAF778` (Single implementation)](../specification/enforcement/local-mirror.md#inv-mirror-1-vaf778) to this
boundary, so no normative statement requires identical acceptance of exempt envelopes.

<a id="find-gasest-2-94yfz6"></a>

### FIND-GASEST-2-94YFZ6

**Defect:** _Open (2026-09-27); single-replay sends fixed 2026-11-21, bundled replays open._ The
peer3 parachain rejects a transaction above 17,916,000 gas (its runtime's `MAX_TX_GAS`); its block
gas limit is 75M. Fraud-proof replay sends
([DisputeManager.ts](../implementation/source/src/disputeManager/DisputeManager.ts.md)) declared the
signer estimate with its 50% headroom ([gas.ts](../implementation/source/src/utils/gas.ts.md)) plus the
manager's replay requirement `getStateTransitionReplayGas`
([`REQ-ENFSM-1-DKJCY2` (Injected context, bounded gas)](../specification/enforcement/execution-and-consumer.md#req-enfsm-1-dkjcy2)),
capped only at the block gas limit. The parachain's estimator searches, so its estimate already
contains the requirement, and the declared limit counted it about 2.5 times: measured on a local
parachain node with poker's 6.5M transition budget, a single-replay `TimeoutCalldataPosted` kill
estimated 12,242,374 with headroom (8,161,583 without), the requirement was 7,382,510, and the
declared 19,624,884 was rejected ("exceeds transaction gas limit cap"), so a false timeout claim
against an honest player stayed committed. **Resolved (2026-11-21):** `fraudProofGasLimit` declares,
for a send whose proof replays a transition (`BlockInvalidStateTransition`, a `TimeoutCalldataPosted`
refutation, `DisputeInvalidBlockInStateProofApplyFraudProof`), the chain's estimate without the
signer's headroom plus the requirement, capped at the configured `MAX_TRANSACTION_GAS` (default
17,916,000) and the latest block's gas limit; a send whose proofs replay nothing declares the
estimate with the headroom and no requirement. Runtime startup refuses a deployment whose
requirement exceeds `MAX_TRANSACTION_GAS`; the check is necessary, not sufficient, since the
fixed work around a replay (about 0.8M measured at poker's budget) must fit too. The poker-sized kill above now declares about 15.5M and
lands. **Still open:** `DisputeManager.dispute` bundles every fraud proof into one multicall; each
replay before the last can burn a full transition budget, so a dispute with several replays needs
about `(n−1)·G + R(G)` plus the upload and exceeds the cap at poker's budget from about three replays. Such a send is
declared at the cap, so the parachain admits it and it fails on-chain, charged to the sender, where
the uncapped limit was refused at submission; the retry after the mined revert preflights and
resends at the same capped limit, so a reproduced failure sends no second transaction and any
resend stays within the cap; splitting replays removes the case. The
reviewed design that splits replays across transactions, the parachain filter shape it needs, the
64 KiB calldata check and the reduction-boundary race are follow-ups:
[peer3to/state-channels-plus#608](https://github.com/peer3to/state-channels-plus/issues/608).
History: review 3 (FR1 🔴, TO1) and review 4 (FR1 🔴, TO2) flagged the double count on searching
estimators; review 5 (FO1, TY3) proposed an estimator-model switch `GAS_ESTIMATOR_MODEL`; review 6
(XO5, TO25) asked for a real send against a searching node; the block-gas-limit cap landed
2026-10-15.

**Proposed direction:** Engineer decision (Luke, 2026-11-21, confirmed in PR #609 after an
independent review of the four rules; the target chain is the peer3 parachain, not Ethereum): one configuration
field `MAX_TRANSACTION_GAS` caps replay sends, with the parachain runtime's `MAX_TX_GAS` as the
default for every chain, Hardhat included; replay sends drop the headroom and add the requirement,
which a spent-gas estimator needs and which covers the concurrent-dispute race the headroom was for;
whether a send replays is decided by the proof type alone; no estimator-model switch. This
supersedes Luka's 2026-09-27 decision (review 5 FO1) to keep the signer estimate plus the
requirement for replay sends. The 64 KiB calldata startup check is deferred to the replay split,
whose split decides the worst-case calldata. Remaining work: split replays across transactions
(#608 steps 1–2).

<a id="find-dispute-5-mzpttc"></a>

### FIND-DISPUTE-5-MZPTTC

**Defect:** _Open (2026-10-08); mitigated 2026-10-15, budget unconfirmed._ Under load, the honest audit-and-kill pipeline takes longer than
`evidenceTime`, so an honest kill can miss the kill period and an invalid dispute can survive. **Measurement**
(poker six-player gate on one shared Hardhat node, 1 s block interval, test time configuration
`evidenceTime` 10 s and `agreementTime` 3 s): the window opened and all 6 runtimes received
`DisputeCommitted` with no event lag. (1) **Audit**
([Stage 4](../specification/disputes/dispute-processing.md#stage-4--audit-auditor-role);
[`EventHandler.handleDisputeCommitted`](../implementation/source/src/eventHandlers/EventHandler.ts.md) →
[`DisputeValidationService.validateDispute`](../implementation/source/src/stateManager/dispute/DisputeValidationService.ts.md)
[L68](../../../src/stateManager/dispute/DisputeValidationService.ts#L68)) took about 4 s. It is
CPU-bound in each runtime's local EVM: the
[ContractExecutorRoot](../implementation/source/src/rpc/internal/roots/ContractExecutorRoot.ts.md)
workers ran at 0.6–0.85 utilization and event-loop delay reached about 490 ms; each audit also made
about 5 chain `eth_call`s. (2) **Dispute construction**
([Stage 2](../specification/disputes/dispute-processing.md#stage-2--construction-and-submission-disputer-role))
took 1–3 s. (3) **Gas estimation** of the kill-and-dispute multicall
([DisputeManager.ts](../implementation/source/src/disputeManager/DisputeManager.ts.md)
`fraudProofGasLimit` around `estimateBestEffortMulticall`; 2.4–3.1M gas each) took 2–4 s,
because the single Hardhat node ran the five estimates one after another. (4) **Block inclusion**
took 1–3 s; the node mined 7 blocks in 12 s at a 1 s interval (chain time behind wall time, see
[`OQ-SPEC-CLOCK-1-Z8TBFE` (Keeping runtime clocks in agreement over a session)](../specification/open-questions.md#oq-spec-clock-1-z8tbfe)).
Total: about 12 s, more than the 10 s evidence time. All 5 honest kill-and-dispute multicalls landed
after the evidence end. The invalid dispute was killed only because its own disputer killed it.
Without that, the honest kills would have reverted with `RaceConditionDisputeKillPeriodExpired` and
the invalid dispute would have survived: a safety risk under load. **Already in place:** the
kill-and-dispute upload is best effort, so the kill lands even when the upload is refused; a lost
evidence race is a no-op inside `DisputeManager.dispute`
([DisputeManager.ts](../implementation/source/src/disputeManager/DisputeManager.ts.md) decision 14;
[`REQ-DISPUTE-PIPE-6-6FZB9M` (Minimal intervention and convergence)](../specification/disputes/dispute-processing.md#req-dispute-pipe-6-6fzb9m);
[`OQ-SPEC-EVIDENCE-RACE-1-TKNWBJ` (Interpreting a lost evidence race)](../specification/open-questions.md#oq-spec-evidence-race-1-tknwbj));
the audit logs the time left in the evidence and kill periods at its start and with its verdict. **Decision
(Luka, 2026-10-08):** the kill stays atomic with the honest node's own dispute in one multicall; the
node does not send its kill alone first to gain time.

**Mitigation (2026-10-15):** the auditor builds its own state proof while the audit runs
(`EventHandler.handleDisputeCommitted`) and the kill-and-dispute or the evidence comparison reuses it
at an unchanged height; both multicall estimates start together; the declared gas limit is capped at
the block gas limit. `time.md` §3 gives non-normative sizing guidance for `evidenceTime`.
**Residual:** nothing enforces that sizing, the pipeline budget has not been measured after this
change, inclusion delay is unbounded, and the poker gate (`evidenceTime` 10 seconds on 1 second
blocks) leaves little margin for poker's costlier audit; the SDK harness defaults were raised by 4
seconds (Luka, 2026-10-15). **Decision (daiagi, 2026-10-15, PR #551 OO1, revised):** no normative
`evidenceTime` floor or deploy-time check; this finding stays Open until a measurement after this
change sizes the budget.

**Proposed direction:** Remaining, no direction selected (sizing guidance for (d) now exists in
`time.md` §3): (a) **Audit cost.** Measure what
dominates the 4 s (state-transition replay, proof verification, repeated `setState`/`getState` in
the local EVM); cache repeated work; run the cheap invalidity checks first so an invalid dispute
reaches its kill sooner. (b) **Estimation cost.** Estimate the multicall locally on the local
diamond, or declare a precomputed gas bound, instead of a node `estimateGas` (relates to
[`FIND-GASEST-2-94YFZ6`](open-findings.md#find-gasest-2-94yfz6)). (c) **Deadline budget.** Abort or
shorten the pipeline when the remaining kill period is too short for the measured latency. (d) **`evidenceTime`
sizing.** Give guidance that sizes `evidenceTime` against the measured audit, construction,
estimation and inclusion latency under the expected load.

<a id="find-dispute-6-e2yj9x"></a>

### FIND-DISPUTE-6-E2YJ9X

**Defect:** _Resolved (2026-11-23)._ A competing history could bypass a later joiner, and no kill removed it.
The chain anchor is 50 with participants A to E. A later joiner L posts a JOIN on chain. The honest
history X consumes that JOIN in the join hop at 60, signed by A to E and L, and reaches the
threshold-final point F = 100, where L has won 30 from A. A to E build a side chain Y from the
anchor: one hop to 1000', signed by A to E alone, whose inbound head stays below L's JOIN. Y's walk
counts only the joiners inside its own inbound interval, so L's signature is never required
([`REQ-FIN-7-RTZWQZ` (The threshold is unanimous over the _relevant participant set_)](../specification/protocol-model/finality.md#req-fin-7-rtzwqz)).
L disputes with X and A disputes with Y in one window. Y's proof walks valid from the anchor, and Y
holds no block at F's height, so `DisputeConflictsWithFinalState` cannot be built against it
([`REQ-FP-7-4DD0D7` (A valid dispute fraud proof applied within the kill period kills the committed…)](../specification/disputes/fraud-proofs.md#req-fp-7-4dd0d7)). `reduce` then picks Y by
longest chain and rolls back L's final outcomes on X. L's deposit is carried, because the reduction
consumes the pending JOIN.

**Fix:** a `DisputeFinalPointRegression` kill, first proposed in the review of
[PR #560](https://github.com/peer3to/state-channels-plus/pull/560), in the shape the engineer
approved (2026-11-23). F = 100 is final with inbound height 2, while Y's final block 1000' is
above F with inbound height 1, so Y regresses the inbound height of a proved final point. Its proof
carries `finalProof`, which walks F from the chain's start and proves it threshold-final as
`DisputeConflictsWithFinalState` does, and `agreedBlockIndex` with `agreedSnapshot`: an agreed block
B of D's last milestone and the preimage of B's `stateSnapshotHash`. Since 2026-12-04 the chain
proves B final itself, by the walk of D's last milestone cut to start at B (design owner, review of
2026-12-04, point 2: "A matching snapshot alone is not enough."); when that milestone follows
another, the proof also carries `previousSnapshot`, the snapshot the milestone before commits. The
kill holds when F is final, B is proven final and strictly above F, the snapshot hashes to B's
commitment, the inbound height of F is greater than that of B, and the slash set is not empty. Any
consumed inbound block counts, a top-up as much as a JOIN.

Each height is the chain's, never a snapshot's own height field: a stored inbound block reads its
stored height, and the anchor's inbound head reads the anchor's inbound height. Any other head of B
is below the anchor's head (since 2026-12-03); any other head of F reverts the check, so it neither
kills nor slashes. `DisputeConflictsWithFinalState` names the same agreed-block fields: B is the
lowest agreed block of D's last milestone, with its snapshot, and the conflict is refused when the
inbound blocks B consumed above F's inbound head hold a JOIN of an address outside F's participants
(restored 2026-12-04). An honest auditor
builds the kill next to the conflict kill, from its own final point and an agreed block of the
dispute's last milestone whose snapshot it holds, and stores it only when the chain's check agrees
([`REQ-FP-7-4DD0D7.T10`](../specification/disputes/fraud-proofs.md#req-fp-7-4dd0d7.t10)).

An auditor whose latest final point is not below B uses the final points of its stored proof below B
instead, the one with the fewest hops first; it never rebuilds a final proof from block history. The
stored proof keeps only its minimal form
([`REQ-PROOFSTORE-2-DBN7SY` (Advance with own finality)](../specification/storage/proof-store.md#req-proofstore-2-dbn7sy)), so a point that a later hop covers is no such point. A genesis block zero that is not final is not
proven final, so it is no B of the regression; for the conflict, the latest finalized point is then
the fork's start state, so an unfinalized block zero never raises the conflict's inbound check.

**Residual:** when the dispute omits its auditing data, the auditor reads B's snapshot from its
own store, and a node that holds no snapshot of a block of the last milestone builds no regression
kill. Y's upload names the chain's
inbound head, so L is in Y's historic threshold set. A Y whose `onChainSlashes` is a subset of the
chain's slashes therefore gains nothing by omitting its data: its hop is not final over that set,
and omission is killed by `DisputeLastMilestoneNotFinalAndNoAuditingData`. Y can drop L from that
set only by listing L in `onChainSlashes` although the chain never slashed L. The auditor checks
that list against the chain before any walk or snapshot lookup, so such a Y is killed by
`DisputeOnChainSlashesNotSubset` whether or not the auditor holds B's snapshot
([`REQ-FP-7-4DD0D7.T10`](../specification/disputes/fraud-proofs.md#req-fp-7-4dd0d7.t10)).

Conflict JOIN check (restored 2026-12-04). The conflict counts only a JOIN of an address outside
F's participants that B consumed above F's inbound head, in the stored inbound run above F's head up
to B's; a run the chain does not store reverts with `ErrorInboundMessageBlockNotStored`. When G, the
first block of D's last milestone, is at or below the same-fork anchor, the anchor is the latest
finalized point and B is not read. Under a genesis start, block zero counts only when the last
milestone finalizes it. A B snapshot that is unknown or that B does not commit refuses the conflict.
A B head that the chain neither stores nor holds as the anchor's head counts as no extra inbound.

Why the check is needed. Alice and Bob post the anchor. Charlie joins and is seated. The first block
B of his last milestone consumed his JOIN. Alice and Bob sign a side chain from the anchor that never
consumes the JOIN. Its point F, at the height of a block X of Charlie's last milestone, is
threshold-final over F's participants, which do not include Charlie. Without the check, any node
whose final history is that side chain (for example a spectator that synced it) kills Charlie's
honest dispute with the conflict. The fork does not reduce to Charlie's history
([E2E-SyncInstallDecision.test.ts](../verification/tests/test/e2e/E2E-SyncInstallDecision.test.ts.md),
the joiner case). The check refuses that conflict, because B consumed a JOIN of an address outside
F's participants above F's inbound head.

**Proposed, for the design owner (2026-12-04): keeping the conflict's JOIN refusal.** Who is
slashed: a refused conflict slashes only its sender, and only when the sender can take part in
disputes; Charlie's dispute stands and nobody else is slashed. A conflict that holds slashes S, the
signers of F that also signed X or a block linked after it. The sender chooses B: an honest auditor
names the lowest agreed block of the last milestone whose snapshot it holds, and the chain checks
only that B is a block of that milestone and that the snapshot is the one B commits. In the case
above every block of the last milestone is at or above its first block, which consumed the JOIN, so
no choice of B avoids the refusal. Why the regression's mirror case is accepted while the conflict
is refused: in the regression case below (a colluder's JOIN before a pending joiner L's) the kill of
L's honest dispute does not cost L its seat, since the winning dispute still applies L's pending
inbound and the kill slashes only the signers of both histories. In the conflict case the kill
would end Charlie's seated history: the fork would not reduce to it. The design owner's point 2
keeps such a check only when a concrete case requires it; this record is that case, and the
decision to keep the check is his.

The regression needs no such check. A JOIN outside F's participants that B consumed lies above F's
inbound head on one linear inbound chain, so B's inbound height is above F's; the regression requires
B's to be below F's.

Residual, accepted and documented as before: a colluder can post its own JOIN from a fresh address
and consume it in a divergent history above F; the conflict counter against that history is then
refused ([`REQ-FP-7-4DD0D7.T9`](../specification/disputes/fraud-proofs.md#req-fp-7-4dd0d7.t9)).
The check reads B's snapshot, not X's, and B is the lowest agreed block; its limits for an auditor
that holds no snapshot of the last milestone are
[`FIND-PRUNE-MILESTONE-1-5E7X27`](open-findings.md#find-prune-milestone-1-5e7x27).

A colluder C whose JOIN comes before a pending joiner L's can build a side final point F' that
consumes C's JOIN but not L's. B of L's honest forced-inclusion dispute consumed less inbound than F',
so `DisputeFinalPointRegression` kills it. No JOIN is needed (a top-up counts too), and there is no
minimum deposit. A
JOIN consumed in a final block still needs its joiner's signature, so a finalized joiner stays
protected. The harm to L is the submitter's slash (`_killDispute` adds it with
`addOnChainSlashedParticipant`), not the kill: `_generateDisputeOutputState` applies pending inbound
before slashes, so the winning dispute still admits L. Change of 2026-11-23: the kill
spares the submitter and slashes only the addresses that signed both conflicting final points.
The design owner decided (review of 2026-12-04) that the first valid kill wins and its slash set
must not be empty; it need not slash more
([`OQ-SPEC-KILL-SLASH-1-SKT6EY`](../specification/open-questions.md#oq-spec-kill-slash-1-skt6ey)).
Landed (2026-11-26): both final-history kills slash their set S
([fraud-proofs.md §3](../specification/disputes/fraud-proofs.md)), so L's honest dispute killed by
C's side final point slashes only the addresses that signed both F' and B, never L by its
submission alone. The remaining limits of S are
[`FIND-DISPUTE-9-2T8SPQ`](open-findings.md#find-dispute-9-2t8spq),
[`FIND-DISPUTE-10-HS949A`](open-findings.md#find-dispute-10-hs949a) and
[`FIND-DISPUTE-11-2VZK00`](open-findings.md#find-dispute-11-2vzk00)
([`REQ-FP-7-4DD0D7.T10`](../specification/disputes/fraud-proofs.md#req-fp-7-4dd0d7.t10)).

Kill robustness (2026-11-26): a missing inbound block inside the sender's own final proof F, in
either kill, reverts with `ErrorInboundMessageBlockNotStored` and slashes nobody; the dispute's own
walk still answers "not linked". The regression proof names no inbound block between the two heads
and walks no run between them; a hop of B whose consumed inbound run the chain does not store does
not prove B final, so the regression is refused. The conflict walks the stored run above F's head
up to B's. The remaining gas limits are
[`FIND-DISPUTE-7-5XSA8H`](open-findings.md#find-dispute-7-5xsa8h) and
[`FIND-DISPUTE-8-QQK4MA`](open-findings.md#find-dispute-8-qqk4ma).

A padding attacker cannot push the kill past one transaction's calldata: dispute uploads are capped
at `maxDisputeUploadBytes` (a deploy parameter, default 30,720 bytes of encoded dispute), so a D at
the cap plus an F of 4 hops signed by 32 participants fits 64 KiB. The finding is resolved for a
padding attacker only while that cap holds; an F above 4 hops is the residual of
[`FIND-CALLDATA-1-SZ02TK`](open-findings.md#find-calldata-1-sz02tk).

**Evidence:**
[DisputeFinalPointRegression.t.sol](../verification/tests/test/V1/StateChannelDiamondProxy/DisputeFinalPointRegression.t.sol.md)
kills the finding's side chain and keeps L's final history in the reduction, with kill, control,
lookup and cost cases;
[DisputeValidationService.test.ts](../verification/tests/test/unit/DisputeValidationService.test.ts.md)
and
[E2E-DisputeFinalPointRegression.test.ts](../verification/tests/test/e2e/disputeValidation/E2E-DisputeFinalPointRegression.test.ts.md)
cover the auditor and the on-chain kill by the seated joiner's node.
[DisputeWindowAdmission.t.sol](../verification/tests/test/V1/StateChannelDiamondProxy/DisputeWindowAdmission.t.sol.md)
refuses an upload above the cap, and
[uploadSizeCap.test.ts](../verification/tests/test/e2e/disputeValidation/uploadRevert/uploadSizeCap.test.ts.md)
commits an honest dispute at the cap.

<a id="find-dispute-7-5xsa8h"></a>

### FIND-DISPUTE-7-5XSA8H

**Limit:** the `DisputeFinalPointRegression` kill's gas is linear in F's own walk plus the walk of
the dispute's last milestone cut to start at B. Since 2026-12-04 it walks no run between B's and F's
inbound heads. Measured on the forge cost cases (2026-11-26): F's walk costs about 13,051 gas per
inbound block it consumes. A long F still costs its own walk.

**Status:** Open; low. Known limit, recorded with its measured numbers above.

**Evidence:**
[DisputeFinalPointRegression.t.sol](../verification/tests/test/V1/StateChannelDiamondProxy/DisputeFinalPointRegression.t.sol.md)
(`test_regression_largestKillOfOneParticipantSetWithinTheCalldataLimitFitsTheGasLimit`).

<a id="find-dispute-8-qqk4ma"></a>

### FIND-DISPUTE-8-QQK4MA

**Limit:** the `DisputeConflictsWithFinalState` kill keeps its walk of the inbound blocks above F's
inbound head up to B's (the conflict direction has no hint). Measured (2026-11-26):
about 11,751 gas per top-up block, 1,271,558 gas for a full kill over 64 top-ups in a five-party
channel, so about 1,480 top-ups exhaust a 17,916,000-gas transaction. Colluders who consume more
top-ups than that above an honest final point make the conflict kill unsendable.

**Status:** Open; medium. Decided (2026-12-04): implementation choice; no design-owner rule covers
kill gas. No hint, no refusal past a bound and no per-block counter: the conflict kill must prove
that no new joiner's JOIN lies in the walked interval, and a hint can prove only that one exists, so
the walk stays. The measured count is above.

**Evidence:**
[DisputeFinalPointRegression.t.sol](../verification/tests/test/V1/StateChannelDiamondProxy/DisputeFinalPointRegression.t.sol.md)
(`test_conflict_killWalksEveryTopUpAboveTheFinalPointsInbound`).

<a id="find-dispute-9-2t8spq"></a>

### FIND-DISPUTE-9-2T8SPQ

**Limit:** the regression kill's set S is U_F intersected with the signers that the threshold walk
of the dispute counts from its agreed block B (B and the blocks linked after it in B's milestone). U_F
counts the joiners whose JOIN F consumed. A joiner that signed F and also signed a block of that
milestone (for example because it followed the side history before F became visible to it) is in S
and is slashed with the colluders, although it never proposed either history. The rule is the
decided one ([`OQ-SPEC-KILL-SLASH-1-SKT6EY`](../specification/open-questions.md#oq-spec-kill-slash-1-skt6ey)):
signing both conflicting histories is the offense.

**Status:** Open; low. Documented, not fixed: signing both final points is objective
equivocation, and a node that persists its head never signs both.

**Evidence:**
[DisputeFinalPointRegression.t.sol](../verification/tests/test/V1/StateChannelDiamondProxy/DisputeFinalPointRegression.t.sol.md)
(`test_K16_victimsDisputeWithTheSideChainItSyncedIsKilledAndOnlyTheDoubleSignersAreSlashed`),
[DisputeConflictsWithFinalState.t.sol](../verification/tests/test/V1/StateChannelDiamondProxy/DisputeConflictsWithFinalState.t.sol.md)
(`test_case1_honestJoinersDisputeKilledByASideFinalPointSlashesOnlyTheDoubleSigners`).

<a id="find-dispute-10-hs949a"></a>

### FIND-DISPUTE-10-HS949A

**Limit:** a final-history kill slashes only S, and holds only when S is not empty. S has one
rule: F's signers among the signers of the conflicting block X (B for a regression) and of the
blocks linked after it in X's milestone. The kill spares its submitter, anyone can send it, and a later kill of the same dispute is
a no-op. A colluder can therefore send the first kill with a conflicting block of its choice whose S
is small, and the disputer and the other colluders leave the window without a slash, where any other
dispute counter would slash the disputer. The kill still removes the dispute, so it gains no
reduction outcome; it only avoids the slash. A kill whose S is empty is refused and costs its sender.

**Status:** Accepted by the design owner (review of 2026-12-04): "I accept that some other
responsible signers may not be slashed by that first kill, but at least one proven responsible
signer must be slashed: an empty slash set is not sufficient."
([`OQ-SPEC-KILL-SLASH-1-SKT6EY`](../specification/open-questions.md#oq-spec-kill-slash-1-skt6ey)).

**Evidence:**
[DisputeConflictsWithFinalState.t.sol](../verification/tests/test/V1/StateChannelDiamondProxy/DisputeConflictsWithFinalState.t.sol.md)
(`test_slashSet_disputeHopBelowItsThresholdSlashesItsSignersInFinalsSet`,
`test_slashSet_hopSignedOnlyByNewMembersGivesAnEmptySetAndDoesNotKill`,
`test_slashSet_killThatSlashesAfterARefusedEmptySetKillLands`,
`test_slashSet_firstAcceptedCounterSlashesItsSetAndALargerSecondIsANoOp`).

<a id="find-dispute-11-2vzk00"></a>

### FIND-DISPUTE-11-2VZK00

**Limit:** a node that restarts without persistence, synchronizes another branch and signs on it
can sign two conflicting histories without intent. It is then in the set S of a final-history kill
and is slashed.

**Status:** Resolved: out of scope by the design owner's decision (2026-12-02). Restart and
persistence cases are not part of this card's design and do not justify it. The slash set itself
was decided in
[`OQ-SPEC-KILL-SLASH-1-SKT6EY`](../specification/open-questions.md#oq-spec-kill-slash-1-skt6ey).

**Evidence:** S is F's signers among the signers of the conflicting block and of the blocks linked
after it in its milestone ([fraud-proofs.md §3](../specification/disputes/fraud-proofs.md)). A
conflicting block that only one node signed puts that node in S only with the others who built on
that block. A tail block that only one node
signed, with no linked block after it, still puts that node in S alone. `BlockDoubleSign` already
reaches a node that signs a second block at one height, without this kill.

<a id="find-dispute-12-v556w3"></a>

### FIND-DISPUTE-12-V556W3

**Limit:** the chain's `BlockDoubleSign` proof slashes any signer whose two signatures cover two
different blocks at one `(forkId, height)`, author or co-signer. The node detected a double sign only
when both blocks had the same author, so a co-signer of two different blocks at one height (card
case 2, a tail-block conflict) was never reported, although the chain would slash it.

**Status:** Resolved (2026-11-26 and 2026-11-28; off-chain only). Decided (2026-12-04):
implementation choice under the design owner's rule. The block
pipeline proves every signer of both blocks at one coordinate except the node itself
([`REQ-BLOCK-PIPE-2-PCXNT6` (Complete pre-execution validation)](../specification/block-progression/block-processing.md#req-block-pipe-2-pcxnt6)), and a sync proof kept out does the same against the node's own blocks
([`REQ-SYNC-5-M7W6JX` (Install only from where the requester stands)](../specification/peer-communication/synchronization.md#req-sync-5-m7w6jx)): live and forward sync dispute at once, dispute replay's proofs ride
with the auditor's own upload, only-reverse sync only keeps them. Residual: only the node's own
held blocks are compared: below its final point only those of the hop runs are held, so another height
there shows no double sign, and a non-participant only keeps the proofs.

**Evidence:**
[FraudProofFacet.t.sol](../verification/tests/test/V1/StateChannelDiamondProxy/FraudProofFacet.t.sol.md)
(`test_applyFraudProofs_blockDoubleSignByACoSignerSlashesTheCoSignerNotTheAuthor`) shows the chain
side; [ValidationService.test.ts](../verification/tests/test/unit/ValidationService.test.ts.md),
[SpectateSyncProofStart.test.ts](../verification/tests/test/unit/SpectateSyncProofStart.test.ts.md) and
[E2E-FraudProofsBlockConfirmation.test.ts](../verification/tests/test/e2e/E2E-FraudProofsBlockConfirmation.test.ts.md)
show the node side.

<a id="find-dispute-13-1bw4sw"></a>

### FIND-DISPUTE-13-1BW4SW

**Limit:** a `DisputeFinalPointRegression` kill whose final hop's union U_F holds 64 participants
can exceed one transaction's gas. Measured (2026-11-27): two disjoint sets of 32 participants swap
at every hop of F, each hop consumes 32 single-JOIN inbound blocks, so U_F holds 64 addresses; B
skipped every inbound block F consumed, and all 64 sign B. With the most such hops that fit the
64 KiB calldata limit next to the side dispute, the kill records 64 slashes and costs 18,315,525
gas, above the peer3 parachain's 17,916,000. The 32-participant case of
[`REQ-FP-7-4DD0D7.T11.P12`](../specification/disputes/fraud-proofs.md#req-fp-7-4dd0d7.t11.p12)
still fits. The node checks a kill's calldata size, not its gas, before the send
(`DisputeManager.encodeKill`), so such a kill reaches its send and cannot land.

**Status:** Open; low. Known limit (2026-12-04), not a decision: it holds on the expectation that a
channel does not reach 32 participants or more than 3–4 hops in one final proof; no design-owner
rule covers that expectation. No design change; the measuring case is not kept in the suite.

**Evidence:** none in the suite. The kept cost case,
[DisputeFinalPointRegression.t.sol](../verification/tests/test/V1/StateChannelDiamondProxy/DisputeFinalPointRegression.t.sol.md)
(`test_regression_largestKillOfOneParticipantSetWithinTheCalldataLimitFitsTheGasLimit`), covers 32
participants only.

<a id="find-events-1-3jf8fm"></a>

### FIND-EVENTS-1-3JF8FM

**Defect:** **Pending on the chain-finality assumption (2026-10-21, engineer decision).** Not
fixed and not closed: the whole code base treats chain data as final
([chain finality](../specification/runtime/chain-observation.md#assumptions-and-constraints)), so this defect cannot occur under that assumption. The
assumption is known to be wrong on any chain that can reorganize and must be lifted at some point;
this entry is the single place that lists what lifting it must revisit (below).
[EventSyncService.ts](../implementation/source/src/stateManager/eventSync/EventSyncService.ts.md)
applies chain logs delivered by the provider subscription as canonical: a `ChannelOpened` log
installs the genesis, and no path re-checks that the log's block is still on the chain; a later
`removed` delivery is logged and ignored (`EventSyncService.scheduleLog`), so the installed genesis
stays. A node that delivers logs for a block it later drops (hardhat's pending-block
simulation did this on the shared test node until the peer3 fork muted it; a real chain does it on a
reorg) leaves the node on a genesis fork the chain never stored, which breaks spectator
synchronisation and every dispute audit that follows.

The observed instance was a node defect (hardhat) and is fixed there.

**Engineer decision (Luke, 2026-10-21).** Finality is assumed throughout the code base, so a fix
for this one log would not make the node reorg-safe; lifting the assumption is a larger rewrite
than this finding. Record the assumption, acknowledge it is wrong, and park every reorg-dependent
item on it instead of closing or deleting them.

**Lifting the assumption must revisit:**

- this finding: a removed `ChannelOpened` log leaves the installed genesis in place;
- the reorg half of [`OQ-30-2G0Q5M` (Chain-reorg handling and canonical event ordering)](../implementation/open-questions.md#oq-30-2g0q5m): the
  progress marker is a bare block number, with no block hash and no rollback of a removed event's
  effects (local diamond, storage, marker, decisions taken from them);
- the equal-height inbound tip case of
  [`FIND-STORAGE-2-NK2XBF`](open-findings.md#find-storage-2-nk2xbf), which only matters on a reorg;
- [`DEF-6-B4ZN7S`](open-findings.md#def-6-b4zn7s): a pending participant is set from a single
  receipt;
- every transaction wait acts on first inclusion (default one confirmation), and chain reads use
  `latest`, never `safe` or `finalized` (clock, pinned membership read, nonce handling, catch-up
  head);
- the event key carries the block hash, the only reorg-aware piece: a log mined again in another
  block is handled as a new log;
- the runtime clock is synced once per session and never corrects for a reorganization
  ([`OQ-SPEC-CLOCK-1-Z8TBFE` (Keeping runtime clocks in agreement over a session)](../specification/open-questions.md#oq-spec-clock-1-z8tbfe));
- the join candidate rule "promote on the canonical event, roll back on reorg" in
  [`OQ-10-04YNC4` (Spectate/join failure-point details)](../specification/open-questions.md#oq-10-04ync4) has no rollback to call.

<a id="find-mirror-1-yecyeq"></a>

### FIND-MIRROR-1-YECYEQ

**Defect:** Resolved in the current proof tiers. The original defect converted execution/read
failures into invalid-proof verdicts and risked an unsupported self-slashing counter. Local reverts,
executor errors and chain RPC failures now propagate; only completed false results fall through.
Malformed checked peer bytes remain invalid evidence.

**Proposed direction:** Current evidence is mapped under
[`REQ-SP-9-RNXP56.T1`](../specification/disputes/state-proofs.md#req-sp-9-rnxp56.t1), including
executor failure and local revert with no chain walk or stored counter. The removed
tryVerifyStateProof/CALL_EXCEPTION policy is not the current rule.

<a id="find-rpc-1-e5zhar"></a>

### FIND-RPC-1-E5ZHAR

**Defect:** Known limit (2026-10-07), PR #511. Every endpoint listed in `PROVIDER_URLS` is trusted.
A malicious endpoint can forge logs; the participant processes them and moves its completed-block
watermark forward, so real events below it are no longer streamed
([`REQ-CHAINOBS-3-N137ZP` (Per-endpoint observation with reconnect and catch-up)](../specification/runtime/chain-observation.md#req-chainobs-3-n137zp),
[`INV-CHAINOBS-1-ASVKC1` (Exactly-once event processing across endpoints)](../specification/runtime/chain-observation.md#inv-chainobs-1-asvkc1),
[EventSyncService.ts](../implementation/source/src/stateManager/eventSync/EventSyncService.ts.md)).
Cross-checking logs between endpoints is out of scope; the limit is documented in the
[trust model](../specification/security/trust-model.md) (A6) and the
[security assessment](security-assessment.md). A trusted endpoint can also stall the watermark: a
reopened endpoint's catch-up holds it until the read finishes. An endpoint that drops during its
catch-up releases the hold, and a reopened endpoint that fails a window hands the rest to the first
connected endpoint (engineer decision, 2026-10-07). The first connected endpoint (with one endpoint,
that endpoint) can still hold the watermark without end by failing every `eth_getLogs` of the
catch-up, or by staying behind the reopened endpoint's head, while the reopened socket stays open;
the reopened endpoint can hold it the same way by failing every head request on its open socket,
since the catch-up retries that request with the backoff and never falls back to the first connected
endpoint's head (engineer decision, 2026-10-07); as can an honest one that rate-limits or has a
range limit below `LOG_QUERY_MAX_BLOCKS`; meanwhile dedup entries and block states are not pruned
and recovery queries read from the held block.

**Proposed direction:** Keep out of scope for this change. Cross-check logs between endpoints only
if the trust model drops the honest-endpoint assumption.

<a id="find-rpc-2-arncrn"></a>

### FIND-RPC-2-ARNCRN

**Defect:** Known limit (2026-10-07), PR #511. A transaction sent just before its endpoint drops and
then retried on another endpoint can leave a nonce gap: the first endpoint may have taken the nonce
without propagating the transaction, and later transactions through the next endpoint queue behind
it
([`REQ-CHAINOBS-2-2NCSQ3` (One endpoint per request, with failover)](../specification/runtime/chain-observation.md#req-chainobs-2-2ncsq3),
[MultiRpcProvider.ts](../implementation/source/src/evm/p2pRuntime/rpcNodes/MultiRpcProvider.ts.md)).

**Proposed direction:** Fixing it needs a change to
[HostNonceManager](../implementation/source/src/evm/signer/HostNonceManager.ts.md), for example
reconciling the local nonce with the chain after a failover.

<a id="find-rpc-3-fy8yv3"></a>

### FIND-RPC-3-FY8YV3

**Defect:** Known limit (2026-10-07), PR #511. While no endpoint is connected, requests wait without
a time limit, as a dropped single socket did before this change. Shutdown releases them: it rejects
every waiting request
([`REQ-CHAINOBS-2-2NCSQ3` (One endpoint per request, with failover)](../specification/runtime/chain-observation.md#req-chainobs-2-2ncsq3),
[MultiRpcProvider.ts](../implementation/source/src/evm/p2pRuntime/rpcNodes/MultiRpcProvider.ts.md)).

This also holds for the application chain access the SDK now exports (`createRpcNodesProvider`,
[`REQ-CHAINOBS-4-JA3YF8` (Application chain access over the same endpoint set)](../specification/runtime/chain-observation.md#req-chainobs-4-ja3yf8)): after its
start it never throws because every endpoint is down; a request waits. Luka's rule (shared poker client
manager plan, 2026-10-26): every component uses the SDK's provider; the provider decides when to throw,
and no caller handles provider failures at its call sites; once the provider throws, the failure is
fatal for the caller. So a full outage is not reported to the application while it lasts.

**Proposed direction:** None for now; revisit later. A time limit on waiting requests, after which the
provider throws, is a separate design decision.

<a id="find-rpc-4-7h2r11"></a>

### FIND-RPC-4-7H2R11

**Defect:** Known limit (2026-10-26). A contract-log subscription on the application chain access
([`REQ-CHAINOBS-4-JA3YF8` (Application chain access over the same endpoint set)](../specification/runtime/chain-observation.md#req-chainobs-4-ja3yf8),
[MultiRpcProvider.ts](../implementation/source/src/evm/p2pRuntime/rpcNodes/MultiRpcProvider.ts.md)) relays only what the node sockets deliver live. `RpcNodesLogSubscriber`
subscribes again on a reopened socket but does not read the logs that node missed while it was
disconnected. A log emitted while every node was disconnected is never delivered. The runtime's own
event pipeline has the re-read ([`REQ-CHAINOBS-3-N137ZP` (Per-endpoint observation with reconnect and catch-up)](../specification/runtime/chain-observation.md#req-chainobs-3-n137zp)); this subscription
does not.

**Disposition:** Recorded, not addressed now; revisit later (Luka, 2026-10-26).

<a id="find-rpc-5-g4wnx5"></a>

### FIND-RPC-5-G4WNX5

**Defect:** Open (2026-10-26). A node that answers `eth_subscribe` with an error on a live socket
leaves an unhandled rejection: ethers does not handle that answer, and `NodeSocket.send`
([RpcNodeProvider.ts](../implementation/source/src/evm/p2pRuntime/rpcNodes/RpcNodeProvider.ts.md)) settles only an `eth_subscribe` answer that the socket's destroy
cancelled (that one never settles). No test answers `eth_subscribe` with an error on a live socket.
Relates to [`REQ-CHAINOBS-4-JA3YF8` (Application chain access over the same endpoint set)](../specification/runtime/chain-observation.md#req-chainobs-4-ja3yf8).

**Disposition:** Recorded, not addressed now; revisit later.

<a id="find-rpc-6-cz4gcv"></a>

### FIND-RPC-6-CZ4GCV

**Defect:** Known limit (2026-10-26). `on(filter)` on the application chain access never delivers a
reorganization removal: `RpcNodesLogSubscriber` relays every socket log as a new log, keyed by block
hash and log index, and a removed log is not reported as removed. An application that applies logs
keeps the effect of a log the chain removed. The runtime's own pipeline logs and ignores removals
([`INV-CHAINOBS-1-ASVKC1` (Exactly-once event processing across endpoints)](../specification/runtime/chain-observation.md#inv-chainobs-1-asvkc1)).
Relates to [`REQ-CHAINOBS-4-JA3YF8` (Application chain access over the same endpoint set)](../specification/runtime/chain-observation.md#req-chainobs-4-ja3yf8).

**Disposition:** Recorded, not addressed now; revisit later.

<a id="find-rpc-7-8jdkbk"></a>

### FIND-RPC-7-8JDKBK

**Defect:** _Resolved (2026-10-26)._ When a peer retired its old transport after a transport upgrade,
the remote side saw the socket close as unexpected: `NetworkTransport.afterClose` fired
`onDisconnection` (`isExpected=false`) for the peer address
([NetworkTransport.ts](../implementation/source/src/transport/NetworkTransport.ts.md)), although the
peer was still connected over the new transport of the same identity. An application hook that
treated `onDisconnection` as the peer leaving acted on a peer that did not leave. Now `afterClose`
fires `onDisconnection` for an unexpected close only when the peer has no other live transport
(`isPeerStillConnected`); the unexpected close of the last live transport still reports one. Relates
to [`REQ-UPG-2-WH7BC7` (Re-authentication before cutover)](../specification/peer-communication/transport-upgrade.md#req-upg-2-wh7bc7).

**Disposition:** Resolved by Luka's decision to fix it now (2026-10-26). Test: `reports no
disconnection when the remote retires the original transport while the replacement stays live, and
one when the last transport closes`
([`UNIT-TEST-ATRANSPORT-1-7DGX9R.P13`](../implementation/source/src/transport/NetworkTransport.ts.md#unit-test-atransport-1-7dgx9r),
[`REQ-UPG-2-WH7BC7.T1.P6`](../specification/peer-communication/transport-upgrade.md#req-upg-2-wh7bc7.t1.p6)).

<a id="find-rpc-8-59fks6"></a>

### FIND-RPC-8-59FKS6

**Defect:** Open (2026-10-31), narrowed (2026-11-08). The provider failed over only when a node's
socket dropped. A node that answered a request with a JSON-RPC error on a live socket handed that
error to the caller, and no other node was asked
([MultiRpcProvider.ts](../implementation/source/src/evm/p2pRuntime/rpcNodes/MultiRpcProvider.ts.md),
[`REQ-CHAINOBS-2-2NCSQ3` (One endpoint per request, with failover)](../specification/runtime/chain-observation.md#req-chainobs-2-2ncsq3)).
By Luka's provider rule (see
[`FIND-RPC-3-FY8YV3`](open-findings.md#find-rpc-3-fy8yv3)) callers do not handle provider failures,
so one node's transient error is fatal for the runtime.

**Observed (2026-10-31, liquidity table game1, `bot2`):** at block confirmation the block validation
read `getBlockCallDataCommitment` (`eth_call`). The node answered `-32603 Internal error`; ethers
reported it as "missing revert data" (`CALL_EXCEPTION`). The runtime failed fatally and the bot
stopped. Other nodes of the same set were connected.

**Fix (Luka, 2026-11-08, narrow rule):** a read answered with the internal error (code -32603) that
carries no revert data goes to the next connected node; when no other node answers, that error is
the read's answer at once. Revert data is a hex `data` on the error, or a `data` object holding a hex
`data`, `0x` included: Hardhat answers every revert, with or without a reason, as -32603 with such
data, so a revert without a reason string is answered and final, while Besu's internal error carries
none. A transaction answered with the internal error is final and never re-sent, since the node may
have pooled it. Regressions:
[`UNIT-TEST-MULTI-RPC-1-SVGGZ5.P19`](../implementation/source/src/evm/p2pRuntime/rpcNodes/MultiRpcProvider.ts.md#unit-test-multi-rpc-1-svggz5),
[`UNIT-TEST-MULTI-RPC-1-SVGGZ5.P20`](../implementation/source/src/evm/p2pRuntime/rpcNodes/MultiRpcProvider.ts.md#unit-test-multi-rpc-1-svggz5),
[`UNIT-TEST-MULTI-RPC-1-SVGGZ5.P21`](../implementation/source/src/evm/p2pRuntime/rpcNodes/MultiRpcProvider.ts.md#unit-test-multi-rpc-1-svggz5),
[`UNIT-TEST-MULTI-RPC-1-SVGGZ5.P22`](../implementation/source/src/evm/p2pRuntime/rpcNodes/MultiRpcProvider.ts.md#unit-test-multi-rpc-1-svggz5),
[`UNIT-TEST-MULTI-RPC-1-SVGGZ5.P23`](../implementation/source/src/evm/p2pRuntime/rpcNodes/MultiRpcProvider.ts.md#unit-test-multi-rpc-1-svggz5),
[`REQ-CHAINOBS-2-2NCSQ3.T1.P13`](../specification/runtime/chain-observation.md#req-chainobs-2-2ncsq3.t1.p13),
[`REQ-CHAINOBS-2-2NCSQ3.T1.P14`](../specification/runtime/chain-observation.md#req-chainobs-2-2ncsq3.t1.p14),
[`REQ-CHAINOBS-2-2NCSQ3.T1.P15`](../specification/runtime/chain-observation.md#req-chainobs-2-2ncsq3.t1.p15),
[`REQ-CHAINOBS-2-2NCSQ3.T1.P16`](../specification/runtime/chain-observation.md#req-chainobs-2-2ncsq3.t1.p16),
[`REQ-CHAINOBS-2-2NCSQ3.T1.P17`](../specification/runtime/chain-observation.md#req-chainobs-2-2ncsq3.t1.p17).

**Open design point:** which other node errors are node faults that fail over to the next node (rate
limits, a node behind the requested block) and which are answers every node gives (a real revert,
invalid parameters). Until decided, those answers stay final and fatal for the runtime.

**Disposition:** -32603 failover for reads fixed (Luka, 2026-11-08); the remaining design points are
recorded, not addressed now (Luka, 2026-10-31).

<a id="find-integrator-1-5mf8n9"></a>

### FIND-INTEGRATOR-1-5MF8N9

**Defect:** Open (2026-10-08). The state-machine obligations an integrator implements through the
[`AStateMachine`](../implementation/source/contracts/V1/AStateMachine.sol.md) hooks (no ambient
context, canonical serialization and round-trip, complete mapping enumeration, deterministic
transitions, balance algebra, admission and top-up, and routing `getNextToWriteOf(bytes)` through a
state-machine diamond, without which every timeout audit throws) have no generic conformance check.
The protocol trusts every application contract to meet them.

**Proposed direction:** Ship a reusable conformance suite an integrator runs against its own state
machine, or record these as documented integrator obligations with review guidance.

<a id="find-join-unopened-1-bn4qym"></a>

### FIND-JOIN-UNOPENED-1-BN4QYM

**Defect:** Open (2026-11-23), found by reading only, not executed.
[`JoinChannelFacet._processJoinChannel`](../implementation/source/contracts/V1/StateChannelDiamondProxy/JoinChannelFacet.sol.md)
does not check that the channel is open. On a channel that was never opened, or is closed, the
on-chain threshold set is empty and `verifyThresholdSigned` accepts zero signatures
(`count == threshold == 0`), so `joinChannel` takes the deposit with no co-signature. On a channel
that was never opened the appended inbound block has previous hash zero. On a channel that closed with
no pending inbound block it links to the pruned former head and the joiner reads as pending; if the
close left a join pending, that joiner forms the threshold set and the new block links to its block. A later `open` of that channel ID resets
`channelBalances`, so the deposit leaves the channel's accounting.
[`REQ-MSG-10-7JS45Q` (Joining MUST carry the joiner's signature plus the full threshold set's…)](../specification/settlement/cross-layer-messages.md#req-msg-10-7js45q)
is met only vacuously when the threshold set is empty; no requirement states that join and top-up
need an open channel.

**Proposed direction:** Reject `joinChannel` and `topUpBalance` on a channel that is not open,
with a forge case that joins an unopened channel ID.

<a id="find-mirror-dispute-clear-1-sewpkn"></a>

### FIND-MIRROR-DISPUTE-CLEAR-1-SEWPKN

**Defect (2026-11-23):** `_clearDisputeData` deletes the dispute windows of the forks listed in
`disputedForks`, and only `DisputeManagerFacet` pushed to that list.
[`LocalDiamond`](../implementation/source/contracts/V1/StateChannelDiamondProxy/LocalDiamond.sol.md)
`onDisputeCommitted` and `persistDisputeWindow` wrote windows but never recorded the fork, so on
`ChannelStorageCleared` the mirror kept every dispute window the chain deleted, against
[`REQ-MIRROR-1-XCY9CB` (Constrained equivalence)](../specification/enforcement/local-mirror.md#req-mirror-1-xcy9cb).
A fork the chain anchor left then stayed disputed in the mirror and, while the release waited for that, was never
deleted (since 2026-12-01 the release does not wait; [`REQ-PROOFSTORE-8-R38KY5` (History pruning)](../specification/storage/proof-store.md#req-proofstore-8-r38ky5); a four-peer pool run, 2026-11-28).

**Fix (2026-11-29, commit `9d46648bf`):** both mirror writers list the fork in `disputedForks` when
they first create its window, as the facet does. The forge cases
[`UNIT-TEST-LOCAL-DIAMOND-1-PJE47M`](../implementation/source/contracts/V1/StateChannelDiamondProxy/LocalDiamond.sol.md#unit-test-local-diamond-1-pje47m)
P10–P12 clear storage after a mirrored window and find it deleted, and
[`REQ-PROOFSTORE-8-R38KY5.T1.P11`](../specification/storage/proof-store.md#req-proofstore-8-r38ky5.t1.p11) now has its test.

**Status:** _Resolved (2026-11-29)._

<a id="find-deploy-1-t2xfrk"></a>

### FIND-DEPLOY-1-T2XFRK

**Defect:** Open (2026-10-08). The
[`StateChannelManagerProxy`](../implementation/source/contracts/V1/StateChannelDiamondProxy/StateChannelManagerProxy.sol.md)
constructor rejects a codeless route target (`_registerRoute`) but accepts any code-bearing address
as a module, so an incompatible module is not rejected as
[`REQ-CONTRACT-ARCH-4-FZ3CJE` (Upgrade and deployment integrity)](../specification/enforcement/contracts.md#req-contract-arch-4-fz3cje)
requires.

**Proposed direction:** Check each module's identity at construction, or record module compatibility
as a trusted-deployer assumption in the specification.

<a id="find-config-1-wzm0w0"></a>

### FIND-CONFIG-1-WZM0W0

**Defect:** Open (2026-10-08). `createConfig`
([config.ts](../implementation/source/src/utils/config.ts.md)) merges configuration without range
checks, apart from `LOG_QUERY_MAX_BLOCKS` (`assertLogQueryMaxBlocks`), and `coerceEnvValue` silently
drops an unparseable environment value, contrary to
[`REQ-CONFIG-3-J4H12F` (Safe bounds)](../specification/runtime/configuration.md#req-config-3-j4h12f).

**Proposed direction:** Validate every timing, memory, concurrency, payload and retry value in
`createConfig` and reject an unparseable or out-of-range value.

<a id="find-reduce-behind-1-s07637"></a>

### FIND-REDUCE-BEHIND-1-S07637

**Defect:** _Resolved (2026-10-22)._ A node whose local head is behind a dispute window's reduced head
aborted on a fatal reduction error. A new observer accepted a valid successor-genesis-only proof while
the survivors were two blocks ahead on that fork. After its initial sync it starts no catch-up of its
own: a handshake with a participant starts no sync once the initial sync ran, so it waits for the
next live block. The table went quiet, the survivors timed out the writer at block 3 and disputed
the reduced fork. The observer's own reduction of that window named a head block it never received,
`AgreementManager.getReduceData` threw "Missing latestStateSnapshot for reducedOutput in storage for
syncing", and `ReductionManager` treated the throw as fatal and aborted the runtime. Seen once, in a
run of the removed-responder staging that let the writer slot go idle; not yet reproduced on purpose.
Whether other lagging peers hit the same path is unverified.

**Fix:** `getReduceData` treats a non-genesis reduced head whose snapshot or state the node does not
hold like an unavailable inbound run: no reduce data yet, never a throw. Someone else's reduction is
not challenged and a sync responder fails the request for the window with an error reply; its own lag
does not blacklist the requester ([`DEF-10-199C7F`](open-findings.md#def-10-199c7f), Luke, 2026-10-23). At its own reduction a
non-participant without reduce data aborts cleanly; a committed participant retries after
`chainFallbackTime` ([`REQ-DVP-2-RG8QR3` (Reducer reads event-synchronized windows)](../specification/disputes/dispute-processing.md#req-dvp-2-rg8qr3)).

Engineer decision (Luke, 2026-10-23): a behind non-participant aborts cleanly at the reduction
point; a spectator has no stake and can resync later or pick another table. A behind participant is
the offline case covered by the watchtower assumption (A8).

<a id="find-timeout-1-r8ewz5"></a>

### FIND-TIMEOUT-1-R8EWZ5

**Defect:** Open (2026-10-28). `TimeoutManager.scheduleTask`
([TimeoutManager.ts](../implementation/source/src/utils/TimeoutManager.ts.md)) runs every scheduled
task inside a try/catch that only writes the error with `console.error`. An internal failure in a
scheduled task is therefore swallowed: it is not fatal, it does not reach the runtime error funnel,
and its owner never sees it. This includes the WebRTC grace close
(`WebRTCSetupService`), the lobby match timeout and every other timer task. This is contrary to the
rule that internal failures are fatal and are owned by the component that causes them.

**Engineer decision (Luka, 2026-10-28):** remove the try/catch from `scheduleTask`; every caller defines
how it handles its own task's errors.

**Status:** Open, deferred: the change touches every `scheduleTask` caller, so the surface is too big for
now.

<a id="find-lif-1-b36vst"></a>

### FIND-LIF-1-B36VST

**Defect:** _Withdrawn (2026-10-27)._ Luke decided to keep `onDisputeStarted(3 × evidenceTime)`
in `EventHandler.handleDisputeCommitted`
([EventHandler.ts](../implementation/source/src/eventHandlers/EventHandler.ts.md)): the surfaced
value is a conservative ceiling that also covers the reduction transaction landing after the kill
period (measured pipeline latency in [`FIND-DISPUTE-5-MZPTTC`](open-findings.md#find-dispute-5-mzpttc)), while
about `2 × evidenceTime` stays the protocol-side pause. [`REQ-LIF-7-0XZBDM` (A committed dispute suspends off-chain execution on the disputed fork)](../specification/settlement/lifecycle.md#req-lif-7-0xzbdm) now states the
ceiling, so the code no longer departs from it.

## Evidence backlog retained after traceability repair

<a id="find-verify-1-gferdm"></a>

### FIND-VERIFY-1-GFERDM — The host-environment matrix lacks exact evidence

Status: open verification gap, narrowed (2026-10-27) to the host matrix.
[`INV-ENFDIS-1-1K65DT` (Commitment-exact reduction)](../specification/enforcement/dispute-window.md#inv-enfdis-1-1k65dt) and [`REQ-LIF-7-0XZBDM` (A committed dispute suspends off-chain execution on the disputed fork)](../specification/settlement/lifecycle.md#req-lif-7-0xzbdm)
now have exact evidence for every permutation. [`INV-DISPUTE-PIPE-1-BN0K81` (Equivalent audit)](../specification/disputes/dispute-processing.md#inv-dispute-pipe-1-bn0k81) has it
for the valid, invalid, calldata and no-calldata cases. Luke decided the two other audit cases
(2026-10-27):

- The delivery-order permutation is removed. Auditors learn disputes only from chain events, which
  arrive in one canonical (block, log index) order, and a lagging auditor receives the same order
  in a burst, so delivery order is not a variable the system can produce.
- [`INV-DISPUTE-PIPE-1-BN0K81.T1.P4`](../specification/disputes/dispute-processing.md#inv-dispute-pipe-1-bn0k81.t1.p4) (restart) is deferred until persistence exists
  ([`OQ-23-SDBGYB` (SDK restart and recovery semantics)](../implementation/open-questions.md#oq-23-sdbgyb)). Storage is in memory only and a
  restarted peer comes back as a fresh spectator and resyncs, so resuming an audit after a restart
  does not exist yet.

What remains is [`REQ-RUNTIME-5-WJ1XKK` (Required host environments: browser and Node)](../specification/runtime/execution.md#req-runtime-5-wj1xkk): the browser, Node, mixed-host and
worker-less capability matrix is unverified as a whole. The browser gates run transport, executor,
clock and logging scenarios, not the protocol capabilities in a browser host, a mixed
browser/Node channel or browser lifecycle suspension. The runtime setup report identifies the
platform boundary; its code contribution does not supply the missing test evidence.

Keep its generated evidence cells as `none — gap`. Close a permutation only after a test asserts
its full oracle. This is the explicit-gap disposition allowed by the accepted traceability fix.

<a id="find-sync-1-jwy1c8"></a>

### FIND-SYNC-1-JWY1C8 — Recovery from a removed sync responder

Status: _Resolved (2026-10-22)._ The removed-responder test in
[E2E-Spectate](../verification/tests/test/e2e/E2E-Spectate.test.ts.md) owns the permutation: the new
observer recovers to the survivors' state from the next live block's sender, without an abort or a
blacklist. A dispute on the reduced fork while the observer still holds only the successor genesis
makes it abort cleanly at its reduction, as decided in
[`FIND-REDUCE-BEHIND-1-S07637`](open-findings.md#find-reduce-behind-1-s07637).

Original gap: A removed peer can still appear in a held chain snapshot and serve a valid successor-genesis-only proof while surviving participants have advanced. The new observer's subsequent catch-up is not covered by the finalized-window calldata test, which deliberately selects surviving honest responders. Luka approved treating this recovery workflow separately.

Required evidence: [`REQ-SYNC-1-T2589H.T1.P16`](../specification/peer-communication/synchronization.md#req-sync-1-t2589h.t1.p16) must exercise the removed responder, then prove recovery to the surviving participants' state without a missing-snapshot abort. The E2E-Spectate declaration "a self-removed peer still listed by the held chain snapshot serves the successor genesis only → the new observer catches up to the survivors without aborting or blacklisting" owns this permutation.

<a id="find-log-1-659qd2"></a>

### FIND-LOG-1-659QD2 — Folded collection summary has unsupported coverage credit

**Status:** Resolved by the engineer's replacement of distributed flush summaries with local
outcomes and best-effort gossip.

The old queued-exclusion implementation and its unsupported whole-tree coverage credit have been removed. The current [service contract](../implementation/source/src/rpc/internal/services/logger/LoggerService.ts.md) has no per-origin summary. Its [exact tests](../verification/tests/test/utils/logging/LoggerService.test.ts.md) observe local outcomes, generation behavior and receiver arrivals. This disposition does not claim that the former algorithm was correct.

<a id="find-block-pipe-1-papn2b"></a>

### FIND-BLOCK-PIPE-1-PAPN2B — A block deferred for a missing inbound run is retried without a pause

When a counter-signature can be judged only with an earlier consumed inbound run on this node's
own hop that the node lacks after event recovery, the block returns to the queue with no verdict
([`REQ-BLOCK-PIPE-11-DCHAJ2` (Signature admission by participant union)](../specification/block-progression/block-processing.md#req-block-pipe-11-dchaj2)).
The queue drain then takes the same next-height entry again at once. Every retry repeats the chain
log search for the run; a live retry also re-executes the transition. Neither path has a time
limit: the live entry's queue deadline is re-armed on every restore, and a next-height entry is
executed again at its deadline instead of evicted; the stored-block merge settles the restored entry
as a past block, which schedules the merge again. Both retry until the run is stored. A failed
chain read during the retry throws, and the dequeued entry is lost. One stray signature merged
into the next-height entry can therefore stall a node that lacks the run at that height and flood
its RPC provider with log searches.

The honest trigger is removed: both hops end at the block's previous snapshot, so the run a block
carries is never needed, and a run missing only on the hop from the fork genesis strips the
signature without a retry. What remains is a run genuinely missing on the node's own hop. Every
block a node executed stored its run, and a synced node's final point is at or above its installed
point, so an honest node reaches it only when it proves no local final point and its hop from the
chain anchor crosses runs below its installed point.

**Status:** Open. Residual accepted by an engineer decision: no event wake (no existing wait
mechanism fits, and a wake needs a new entry marker). Remaining directions, none chosen: (1) back
off the retry for a deferred entry; (2) bound both retry paths by a fixed queue lifetime; (3) keep
the entry when the chain read fails.

<a id="find-sync-reverse-join-1-rmcaqe"></a>

### FIND-SYNC-REVERSE-JOIN-1-RMCAQE — The reverse regression kill misses a JOIN the requester never stored

A served proof is judged in the reverse direction against the requester's own proof
([`REQ-SYNC-5-M7W6JX` (Install only from where the requester stands)](../specification/peer-communication/synchronization.md#req-sync-5-m7w6jx)).
The regression kill there names the skipped JOIN from the requester's own stored inbound blocks
only. Those blocks come only from the chain events the requester observed; a sync adds only the
inbound blocks of the history it installs. A requester that adopted a side chain by sync, and so
never stored the JOIN that side chain skipped, sees no regression kill. It does not dispute that
fork, and so keeps signing on it, until its inbound store holds the JOIN; the next sync request asks again. The planned test
[`REQ-SYNC-5-M7W6JX.T2.P7`](../specification/peer-communication/synchronization.md#req-sync-5-m7w6jx.t2.p7)
covers only a requester that holds the JOIN. The case without it has no test.

**Status:** Open; narrowed (2026-12-04). The kill is fixed: the regression kill no longer names a
JOIN, the chain proves the agreed block final and compares the inbound heights it stores itself.
The requester looks both inbound heads up in its own store only to skip a chain check it can rule
out, and a head it does not hold goes to the chain. A requester that never stored the JOIN therefore
still sees the kill and asks to dispute; the planned test
[`REQ-SYNC-5-M7W6JX.T2.P11`](../specification/peer-communication/synchronization.md#req-sync-5-m7w6jx.t2.p11)
covers it. Residual, not fixed: the requester's own dispute carries the inbound run up to the
chain's head, which holds the JOIN, and its event recovery searches logs only from its latest
state's timestamp. A side chain built after the JOIN was posted puts the JOIN's log before that
timestamp, so the dispute build throws until the requester holds the JOIN. The test lets the JOIN
arrive before it releases the build.

<a id="find-sync-sidechain-2-c50pxj"></a>

### FIND-SYNC-SIDECHAIN-2-C50PXJ — Divergences the conflicting-final-histories proof does not cover

A participant that detects by sync that a served threshold-final history conflicts with its own
final history sends the proof of the two conflicting final histories with its dispute upload in one
transaction, or the proof alone first when the two do not fit one ([`REQ-FP-10-2FZ8GT` (Two conflicting final histories)](../specification/disputes/fraud-proofs.md#req-fp-10-2fz8gt),
[`REQ-SYNC-5-M7W6JX` (Install only from where the requester stands)](../specification/peer-communication/synchronization.md#req-sync-5-m7w6jx)).
These divergences get no such proof:

- **Re-root conflict.** A conflict found against a history rooted at an earlier chain anchor has
  no chain path: the chain stores only the current anchor, and both walks start from it.
- **Signature-level double signature.** Two signatures by one signer over one message have no
  on-chain proof type; they are punished off chain only (`SignerRecoveryCache`, `P2PManager`).
- **Own history loses only.** When only the reverse kill holds, the node disputes without the
  proof: the reverse kill's set comes from the node's own history, so the received proof is not
  the history H the chain would judge.
- **Pruned inbound head.** A history whose inbound head the chain pruned cannot be proven: the
  judgement reverts with `ErrorInboundMessageBlockNotStored` and the node sends no proof.

Known limits of the built path (2026-12-04, updated 2026-12-05), not decisions: a proof built on a
chain snapshot that then moves reverts the call with `RaceConditionAnchorSnapshotMoved`. Built
(2026-12-05): each dispute build that reads a stored proof whose anchor is no longer the chain's
builds it again on the current snapshot from H, its evidence and its kill
(`DisputeBuilder.rebuildFinalHistoriesProof` calls `proveConflictingFinalHistories`). The rebuilt
proof holds only when the new anchor block lies on H's run and on the run of the kill's final
history, and the kill still holds above it; it is left out, with a warning, when the anchor moved to
or past the divergence, past H's latest block, or onto a block H or the final history does not
hold, or when the kill no longer holds there. A rebuilt proof then follows the delivery rule of the
fraud proofs, so one too large to send alone is not sent. **Proposed, for the design owner (2026-12-05):**
every dispute build rebuilds a stale proof, not only the retry after the refusal, and the rebuilt
proof is not stored; the stored proof stays as received. Each stored proof is judged once per chain
snapshot. A slash set that holds the sending node's own address, which arises only when the
node's own key signed both histories, slashes the sender in the same call and its own upload then
fails.

Checked (2026-12-04):

- **Exit-hop conflict in the unit case.** The unit case where a relay serves a proof that ends below
  the participant's own final point (an exit-hop conflict) never uploaded its dispute. The
  seated-joiner staging suppresses the requester's dispute initiation. This is not a defect. The
  test now restores initiation and asserts the committed dispute, sent as `applyFraudProofs` with
  `uploadDisputeWithCalldata` in one multicall.
- **Oversized fraud proofs with the upload.** Built (2026-12-05) as the kill's delivery rule applied
  to the fraud proofs ([dispute processing](../specification/disputes/dispute-processing.md#stage-2--construction-and-submission-disputer-role)):
  `DisputeManager.planDelivery` measures `[applyFraudProofs, upload]` with `planKillDelivery`. At 32
  participants the proof alone is 40,868 bytes (conflict form) or 43,172 bytes (regression form), so
  with an upload at its 30,720-byte cap the pair passes the 65,536-byte calldata bound; the proof
  then goes alone first and is mined, and the upload lists its slashes. Fraud proofs too large alone
  are not sent, and the upload is built again without them and their slashes. **Proposed, for the
  design owner (2026-12-05):** a lone send refused with `RaceConditionBlockHeightTooOld` or
  `RaceConditionAnchorSnapshotMoved` is handled as the upload's refusal, so the dispute is built
  again; any other failure lets the upload go without the proofs' slashes and is rethrown after the
  upload, its retry and a lone kill's failure. An upload left without the proofs that were its
  only reason asks for an open dispute window, so the chain refuses it while none is open. The
  known limits of this delivery are stated once, in
  [dispute processing](../specification/disputes/dispute-processing.md#stage-2--construction-and-submission-disputer-role) step 6.

**Status:** Open (2026-12-04), for the design owner; known limit, no chain path today.

## Follow-ups from the design owner's review of 2026-12-04

These follow-ups are tracked outside this change. Each record states the current behaviour and what
the follow-up must settle.

<a id="find-sign-marker-1-dz7169"></a>

### FIND-SIGN-MARKER-1-DZ7169 — Signing on a disputed fork after a successful upload retry

**Defect:** the design owner accepts this as a bug (review of 2026-12-04, point 7): when an upload
retry succeeds, the dispute marker of the fork must stay set, so the node neither produces nor
co-signs newer blocks on that fork. The path is traced but not reproduced.

**Status:** Open (2026-12-04), follow-up; needs a reproduction and a fix.

<a id="find-audit-release-1-bp6r9n"></a>

### FIND-AUDIT-RELEASE-1-BP6R9N — Release of audit results

**Limit:** a fork's audit results are dropped only when the fork is released. The design owner asks
that audit results be released once the audit and the reduction are complete (review of 2026-12-04,
point 9).

**Status:** Open (2026-12-04), follow-up.

<a id="find-exited-final-1-189ka1"></a>

### FIND-EXITED-FINAL-1-189KA1 — The finalized-block argument with an exited participant

**Limit:** an exited author that submits an older view and signed nothing later is not killed for
being behind (review of 2026-12-04, point 3). The argument that blocks after the exit become final
without the exited participant's signature, and that no kill follows from that, is not yet verified
against the kills and the omission rule.

**Status:** Open (2026-12-04), follow-up; verification of the argument.

<a id="find-prune-coverage-1-sgpxxp"></a>

### FIND-PRUNE-COVERAGE-1-SGPXXP — Pruning coverage for blocks, snapshots and full states

**Limit:** pruning runs with every write of the stored proof, but no review has checked that every
store of blocks, snapshots and full states is pruned by it, and that the active unfinalized tail is
kept (review of 2026-12-04, point 9).

**Status:** Open (2026-12-04), follow-up; review.

<a id="find-old-fork-prune-1-fe7gs3"></a>

### FIND-OLD-FORK-PRUNE-1-FE7GS3 — Pruning old-fork history at the reduction

**Limit:** the history of a left fork is released only when the chain anchor leaves it, so a fork
that never held the anchor is kept
([`FIND-LEFT-FORK-1-5KN298`](open-findings.md#find-left-fork-1-5kn298)). The design owner asks that
old-fork history be pruned at the reduction transition, also for forks that never became the
anchor, while the active tail needed to continue building is kept (review of 2026-12-04, point 9).

**Status:** Open (2026-12-04), follow-up.

<a id="find-snapshot-post-coord-1-0m4rf9"></a>

### FIND-SNAPSHOT-POST-COORD-1-0M4RF9 — Coordinated size-triggered snapshot posting

**Limit:** every due participant posts the size-triggered snapshot; the chain takes one post and
refuses the others, which costs their gas (review of 2026-12-04, point 6). Coordinating who posts is
future work.

**Status:** Open (2026-12-04), follow-up.

<a id="find-sync-blacklist-1-dttsqs"></a>

### FIND-SYNC-BLACKLIST-1-DTTSQS — Blacklisting an honest responder during unsettled reductions

**Limit:** a requester can reject and blacklist an honest responder whose verifiable proof and data
follow a local reduction that is ahead of the settlement on chain. The design owner accepts the current behaviour for
now (review of 2026-12-04, point 9): the requester should verify the proof and reach the same local
result. The general rejection policy is
[`FIND-SYNC-BLACKLIST-1-63NAMV`](open-findings.md#find-sync-blacklist-1-63namv).

**Status:** Accepted for now by the design owner (2026-12-04); high-priority follow-up.

<a id="find-reduce-data-1-a5dffy"></a>

### FIND-REDUCE-DATA-1-A5DFFY — Reduce data that is not held

**Limit:** reduce data that is not held is no result and is asked again. This is current behaviour
only; it is not accepted. The design owner asks that an honest participant keep what the reduction
needs, and that a missing required winning state be an invariant error, not ordinary deferral
(review of 2026-12-04, point 9).

**Status:** Open (2026-12-04), follow-up; not accepted.
