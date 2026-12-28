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

**Current defect:** _Resolved (2026-10-12; fix replaced 2026-10-26)._ An observer that first met a participant
still in its own initial sync aborted, because that peer had no state to serve. Relates to [`INV-SYNC-3-A7A2ED` (Fail-closed with caller-owned consequence)](../specification/peer-communication/synchronization.md#inv-sync-3-a7a2ed).

**Fix:** a responder that is still in its own initial sync answers at once that it is not synced yet
([`REQ-SPC-3-AZBKR1` ("Still syncing" answer)](../specification/peer-communication/synchronization.md#req-spc-3-azbkr1)). That answer is no failed sync: the requester asks the next participant, asks the same
peer again after one agreement window, and aborts at its initial-sync deadline ([`REQ-SYNC-10-J8A5X2` (Initial sync)](../specification/peer-communication/synchronization.md#req-sync-10-j8a5x2),
[`REQ-AUTH-5-BQG9AG` (Post-authentication engagement follows the local lifecycle)](../specification/peer-communication/synchronization.md#req-auth-5-bqg9ag)). A peer that sent a block and answers so to the request for that block is rejected
([`REQ-GOSSIP-4-J5Z4DF` (Eligible transport contribution)](../specification/peer-communication/block-gossip.md#req-gossip-4-j5z4df)).

**Disposition:** Resolved by the engineer's decision (2026-10-26): the responder does not wait until it is synced itself.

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

**Current defect:** `onTurn` can repeat a turn this runtime already played. A sync's replay notifies no turn; the install
notifies once, for the installed tip. With in-memory storage a runtime that restarted syncs from a peer that may not hold
its latest block, so the installed tip can precede a block it already wrote. Relates to [`REQ-SYNC-3-1P5ZHT` (Tail through the standard pipeline)](../specification/peer-communication/synchronization.md#req-sync-3-1p5zht). Engineer decision
(Luka, 2026-10-12): left as is; revisit when persistence is implemented.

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
[`REQ-JOINSIG-1-D5P6WP` (Pinned-state authorization)](../specification/peer-communication/join-authorization.md#req-joinsig-1-d5p6wp).

**Disposition:** Luka resolved XO1 on 2026-10-11 (one logical join). The mapped cases
[`UNIT-TEST-CHANNEL-JOIN-SERVICE-1-BJKHEB.P74`](../implementation/source/src/stateManager/membership/ChannelJoinService.ts.md#unit-test-channel-join-service-1-bjkheb)–`.P77`
and
[`REQ-JOINSIG-1-D5P6WP.T1.P8`](../specification/peer-communication/join-authorization.md#req-joinsig-1-d5p6wp.t1.p8)–`.P11`
passed in the recorded full SDK gate. The RO1 retirement of already-running checks is implemented;
its interleaving case is added in this pass, and its verification is pending the next gate. Review
six FR1 is implemented separately (`checkJoinDropped`).

## Reduction transaction size

<a id="find-reduction-2-vr8r8h"></a>

### FIND-REDUCTION-2-VR8R8H

**Follow-up:** The chain refuses an upload whose `signedDispute.encodedDispute` is larger than 50,016 bytes
([`REQ-DIS-17-YXP422` (An upload is refused when its encoded dispute is larger than 50,016 bytes,…)](../specification/disputes/disputes.md#req-dis-17-yxp422)). Auditing data and transaction overhead are outside this limit. The cap is provisional, and it
is no aggregate bound: six disputes at the cap exceed the 128 KiB transaction limit before
overhead. Measure poker disputes in the current proof format, including last-milestone-only and
auditing-data cases, and all complete upload, fraud-proof-plus-upload and reduction transaction shapes.
Revisit the cap, the participant-count divisor, the hop threshold, the tail and block sizes and the
actual deployment limit in [Measure poker dispute sizes and revisit the provisional
cap](https://trello.com/c/8XRR9qo0/469-measure-poker-dispute-sizes-and-revisit-provisional-50-kb-cap).
The recorded incident sizes are not an average for the current proof. Neither a larger chain limit nor
a new transaction format has been selected.

**Current defect:** The reduce transaction carries every surviving dispute of the window in full. Each
dispute is bounded, but nothing bounds their sum. A chain node refuses a transaction above its size limit (Besu
`--tx-pool-max-tx-bytes`, default 131,072 bytes; Ethereum clients use the same 128 KiB), so the
window cannot be reduced and the fork stays disputed. Relates to
[`REQ-DIS-4-6J6YYG` (Reduction runs only from the kill-period end on and consumes exactly the…)](../specification/disputes/disputes.md#req-dis-4-6j6yyg).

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
  initial sync, so the table stayed dead. Since 2026-12-04 such a refusal is logged and the reduction sent again
  instead of being fatal ([`FIND-CALLDATA-1-SZ02TK`](open-findings.md#find-calldata-1-sz02tk)); the
  size bound remains an open engineer decision.

The size grows with the number of disputes in the window (up to one per participant for the same
fault) and with the size of each dispute, up to the cap. The local
Hardhat chain has no size limit, so no test reaches this.

**Status:** Open; high. Engineer decision pending on the direction.

## State proof size and finality liveness

<a id="find-payload-size-1-7mfhn2"></a>

### FIND-PAYLOAD-SIZE-1-7MFHN2

**Defect:** Open (2026-12-23). The [block size limit](../specification/peer-communication/block-gossip.md#req-gossip-6-79b0pe)
bounds one received block and the start snapshot of a sync answer, and the
[answer size limit](../specification/peer-communication/synchronization.md#req-sync-7-c4nhg9) bounds a whole sync answer (default
524,288 bytes) before it is decoded. Decoding first checks every offset and count of the answer, so
an answer that names the same bytes many times, or claims entries it does not hold, is refused before any of its values is decoded. These peer inputs are bounded only by the 16 MiB RPC frame:

- a block posted on chain, which every peer processes and which has no network sender to exclude;
- the block frames a peer retains until its initial sync ends;
- the confirmation signatures of a block, which are normalized before their count is cut.

An answer within the size limit still blocks the requester's thread while it is decoded, and the decoding time grows
faster than the size. Measured on the test servers: 0.31 to 0.39 MB take 1.5 to 1.9 seconds and 0.61 MB takes 4 seconds, so
an answer at the limit (0.52 MB) takes about 3 seconds (estimated). One cause is ethers: it copies the whole input each time it
reads a value. Any
peer that sends a block can be asked for such an answer, an outsider included. An honest responder whose answer is above the limit answers "still syncing"; for a requested height the
requester rejects and blacklists it.

Pending inbound blocks also have no limit in an authored block: when they alone exceed the block size limit, no
participant can write, and their joins stay pending. This comes from reading the code and is not reproduced.

**Proposed direction:** Decode a sync answer in time proportional to its size, bound the retained frames per peer, and let an author take only the pending inbound blocks that fit.

**Follow-up:** [decode time and the remaining bounds](https://trello.com/c/HeaXQnMP), [pending inbound blocks](https://trello.com/c/tnUE8qvj).

<a id="find-proof-size-2-mnb0th"></a>

### FIND-PROOF-SIZE-2-MNB0TH

**Defect:** Open (2026-12-23); it must be solved before a poker release. The size limits do not fit together:

- One honest poker block can be larger than a dispute may be. After an eviction with five players left, a block with
  four batched card proofs has 60,864 bytes, and the chain refuses an encoded dispute above 50,016 bytes
  ([`REQ-DIS-17-YXP422` (An upload is refused when its encoded dispute is larger than 50,016 bytes,…)](../specification/disputes/disputes.md#req-dis-17-yxp422)). With four players left, one such
  block already passes the 40,000-byte threshold of the poker tests, so all honest players start their exit before its
  signatures arrive, and the dispute that follows is refused.
- The [block size limit](../specification/peer-communication/block-gossip.md#req-gossip-6-79b0pe) is by default the
  whole dispute limit, but a dispute also carries the rest of its proof. A block just below the limit is accepted, and
  an honest dispute that contains it is refused. A participant can write such a block on purpose and then stop: the
  others can neither dispute the timeout nor leave by force.
- A block between 24,001 and 50,016 bytes does not fit in a sync answer at the default settings: the
  responder answers that it is still syncing until that block has left its proof. A peer that asked for a
  specific height treats this answer as a failure, so honest peers blacklist each other.
- `MAX_BLOCK_BYTES` can be set above the dispute limit. The poker clients set it to 65,536 bytes for now.

**Proposed direction:** Make the poker proofs smaller, then derive the block limit from the dispute limit minus the
room for the rest of a dispute.

**Follow-up:** [dispute size](https://trello.com/c/CBpXJ6Ec) in the SDK and [proof size](https://trello.com/c/wtDacd5V) in poker.

<a id="find-proof-size-1-hmvk6n"></a>

### FIND-PROOF-SIZE-1-HMVK6N

**Current defect:** _Size part resolved (2026-12-22); the root cause of the incident is open._ Nothing bounded the size of a state proof. Observed 2026-11-27/29 on
peer3-testnet, poker table `game2` (`0x85f0759eb971229e10aaffd03eafefb1dcaa25f486b943c2ae772d0f24077626`): a lone
participant wrote about 13,000 blocks, the proof carried every one from the fork genesis, its local check ran
out of gas, and no peer could sync.

**Fix:** [StateProofModule](../implementation/source/src/stateProof/StateProofModule.ts.md) maintains one compacted proof and bounds it
([`REQ-SP-8-FBJVPV` (Each peer maintains one minimal proof per fork while the fork progresses)](../specification/disputes/state-proofs.md#req-sp-8-fbjvpv), [`REQ-SP-13-HDX4ZE` (A milestone holds at most 32 blocks, its first block included)](../specification/disputes/state-proofs.md#req-sp-13-hdx4ze)):

- At 16,000 bytes the node posts its final snapshot, so the anchor moves up and the history below is pruned.
  With no final point to post, it starts its forced exit.
- A milestone holds at most 32 blocks. At that bound the node takes no further block and starts its forced exit.
- A requester rejects a larger incoming proof before any other check ([`REQ-SYNC-7-C4NHG9` (Incoming-proof limits)](../specification/peer-communication/synchronization.md#req-sync-7-c4nhg9)), and the chain refuses
  an oversized upload ([`REQ-DIS-17-YXP422` (An upload is refused when its encoded dispute is larger than 50,016 bytes,…)](../specification/disputes/disputes.md#req-dis-17-yxp422)).

**Open:** the root cause of the `game2` incident is unknown: with one signer every block should have been
final, so a required signer did not match. A recurrence cannot grow the proof without end; it ends in the forced
exit. [Follow-up](https://trello.com/c/yIKXkyM7).

<a id="find-finality-stall-1-f8rkbb"></a>

### FIND-FINALITY-STALL-1-F8RKBB

**Current defect:** _Resolved (2026-12-22)._ No rule acted when finality stopped advancing. A timeout covers only a
next writer that writes no block in time; a required signer that is never the next writer and never signs was
never disputed, and the proof grew without end ([`FIND-PROOF-SIZE-1-HMVK6N`](open-findings.md#find-proof-size-1-hmvk6n)).

**Fix:** the growth bounds of the maintained proof act on lagging finality, with the required signers of the proof
itself ([`REQ-SP-13-HDX4ZE` (A milestone holds at most 32 blocks, its first block included)](../specification/disputes/state-proofs.md#req-sp-13-hdx4ze)). At the block bound of the last milestone, or at the byte threshold with no final point to
post, `forceExit` of [LeaveChannelService](../implementation/source/src/stateManager/membership/LeaveChannelService.ts.md) starts the member's own
self-removal dispute.

**Residual:** the exit removes the member that observes the lag; each honest member leaves on its own. Nothing
removes the silent signer itself.

<a id="find-sync-outbound-1-h5nk7j"></a>

### FIND-SYNC-OUTBOUND-1-H5NK7J

**Current defect:** _Resolved (2026-12-22)._ The requester required the served latest-fork outbound run up to
its own final point. An honest server with a lower final point serves the run only up to that lower point, so with an exit
between the two the requester rejected the run and blacklisted the server. Observed 2026-11-20 on peer3-testnet, poker
table `game3`: the requester's final point was block 6 with one exit, the servers' was block 4 with none, and
both servers were blacklisted.

**Fix:** a replay that starts at the requester's own final point needs no served run, because the
requester holds its own ([SyncPayloadVerifier](../implementation/source/src/rpc/network/services/spectate/SyncPayloadVerifier.ts.md)).
Regressions: [SpectateSyncProofStart](../verification/tests/test/unit/SpectateSyncProofStart.test.ts.md).

## Transaction size limit

<a id="find-calldata-1-sz02tk"></a>

### FIND-CALLDATA-1-SZ02TK

**Open question within this finding:** How does auditing data affect calldata posting and the
size of complete upload and combined transactions? The upload cap ([`REQ-DIS-17-YXP422` (An upload is refused when its encoded dispute is larger than 50,016 bytes,…)](../specification/disputes/disputes.md#req-dis-17-yxp422)) is 50,016 bytes of
`signedDispute.encodedDispute` alone; it excludes the separate auditing data and transaction overhead.
Measure the auditing contribution and determine any required bound or posting change in the poker
sizing follow-up. No additional bound or posting change is decided.

**Follow-up:** The provisional cap bounds one dispute, not a transaction. The measurements and the
decisions to revisit are those of [`FIND-REDUCTION-2-VR8R8H`](open-findings.md#find-reduction-2-vr8r8h), tracked in [Measure poker dispute sizes and revisit the
provisional cap](https://trello.com/c/8XRR9qo0/469-measure-poker-dispute-sizes-and-revisit-provisional-50-kb-cap).

**Current defect:** The SDK does not keep its chain transactions under the size Ethereum execution
clients accept. Geth and Besu refuse a transaction above 128 KiB (131,072 bytes) into their
transaction pool (Besu `--tx-pool-max-tx-bytes`), so an oversized transaction is never mined.
The encoded dispute of one upload is bounded. Nothing bounds the complete calldata of the transactions
the SDK sends to the channel manager: block calldata posts, snapshot posts, dispute uploads with
auditing data, fraud-proof applications, the bundles of proofs, a kill and an upload, and the reduce
multicall. Their size grows with application block size, auditing data, the number of disputes and
the number of participants. The local Hardhat chain accepts any size, so the test suite never checks this limit.
A first observed failure is
[`FIND-REDUCTION-2-VR8R8H`](open-findings.md#find-reduction-2-vr8r8h).

**Required:** every transaction the SDK sends MUST stay within 128 KiB of encoded size for any
reachable protocol state, by design and not by chance: each submission path needs a stated bound
that holds for the worst case it can reach, and a test chain that enforces the limit.

**Update (2026-12-04):** a reduction, dispute upload, kill, lone fraud proof or fork adoption post
that the node refuses at submission (its pool does not admit the transaction and does not hold it:
`HostNonceManager` marks it, `isRefusedSubmission`) is logged and sent again on the next block,
instead of being fatal. Not after `chainFallbackTime`: by default it equals `evidenceTime`, so a
resent kill or evidence upload would always miss its period; a resent kill whose kill period ends
first is logged as an error while anything of it is outstanding. On the public testnet a seated player's timeout produced a 67,204-byte
reduction above the chain's free-lane calldata cap; the node refused it as paid, and each refusal
ended a bot. The retry does not bound transaction size: a transaction the node never admits is
refused on every attempt. The size bound remains an open engineer decision. Mapped:
[`REQ-DISPUTE-PIPE-4-3YVDSA.T1.P17`](../specification/disputes/dispute-processing.md#req-dispute-pipe-4-3yvdsa.t1.p17)–`.P20`
and `.P22`–`.P25`,
[`UNIT-TEST-REDUCTION-EXECUTOR-1-DGAD37`](../implementation/source/src/stateManager/reduction/ReductionExecutor.ts.md#unit-test-reduction-executor-1-dgad37)
`.P37`–`.P40`,
[`UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD`](../implementation/source/src/disputeManager/DisputeManager.ts.md#unit-test-dispute-manager-1-sqv6zd)
`.P83`–`.P86` and
[`UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB`](../implementation/source/src/disputeManager/DisputeManager.ts.md#unit-test-dispute-manager-4-hc8zrb)
`.P27`–`.P32`; passed in focused runs only, the full gate is pending.

**Decision (Luke, 2026-12-27):** the refused uploads of one fork share one waiting resend, and so do
its refused lone fraud proofs; a later attempt joins it. A resent evidence upload checks the evidence
period again and uploads nothing once it closed: the multicall's independent calls would admit it. A
resent kill with nothing outstanding logs no error, also after its kill period. A proof-growth
snapshot post refused at submission is logged and left to the next growth check, for either caller
of a post it shares with an exit post. **Decision (Luke, 2026-12-28):** every upload without a kill
checks the evidence period from the window event sync holds; once it closed, the upload is dropped
under the missed-deadline rule and the remaining fraud proofs go alone. A missed deadline is quiet
for force joins only when every joined attempt is one. Declined as outside this PR: making the event handler schedule
the reduction before a refused required upload or kill settles, and releasing the reduction
executor's attempt mutex while one waits; until the sender can pay, both wait for it. Mapped:
[`REQ-DISPUTE-PIPE-4-3YVDSA.T1.P26`](../specification/disputes/dispute-processing.md#req-dispute-pipe-4-3yvdsa.t1.p26)–`.P30`,
[`REQ-DISPUTE-PIPE-17-F8JXF8.T1.P22`](../specification/disputes/dispute-processing.md#req-dispute-pipe-17-f8jxf8.t1.p22),
[`REQ-LIF-14-A6EXF8.T1.P6`](../specification/settlement/lifecycle.md#req-lif-14-a6exf8.t1.p6),
`.P7`,
[`UNIT-TEST-DISPUTE-MANAGER-4-HC8ZRB`](../implementation/source/src/disputeManager/DisputeManager.ts.md#unit-test-dispute-manager-4-hc8zrb)
`.P33` and
[`UNIT-TEST-SNAPSHOT-UPDATE-SERVICE-1-A4B38N`](../implementation/source/src/stateManager/snapshotUpdate/SnapshotUpdateService.ts.md#unit-test-snapshot-update-service-1-a4b38n)
`.P35`–`.P36`; passed in focused runs only, the full gate is pending.

**Status:** Open; high. Engineer decision pending on the direction.

## Membership-read ownership consolidation

<a id="find-membership-read-owner-1-8826as"></a>

### FIND-MEMBERSHIP-READ-OWNER-1-8826AS

**Current gap:** _Resolved for implementation (2026-10-11)._ The accepted consolidation under
[`REQ-SDK-ARCH-1-RB8R22` (Explicit ownership)](../specification/runtime/sdk.md#req-sdk-arch-1-rb8r22)
is implemented:
[MembershipService](../implementation/source/src/stateManager/membership/MembershipService.ts.md)
owns `isSignerPendingInHandledInbound` (the pending observation for the force-join counters: the chain's pending set lists the signer and this node handled every inbound batch up to the chain's head),
`isSignerPendingOnChain` (chain pending-set lookup; a failed read rejects the caller) and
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

**Amended (2026-12-04, Luke):** a node's refusal of the exit post at submission (the pool does not
admit it: `HostNonceManager` rethrows the broadcast error of a transaction the node does not hold,
`isRefusedSubmission`) is logged and posted again like the listed chain refusals, not fatal. On the
public testnet bots whose free allowance ran out could not pay the post's fee, and each such refusal
killed the bot. Mapped:
[`REQ-LIF-10-QR8NQ9.T1.P53`](../specification/settlement/lifecycle.md#req-lif-10-qr8nq9.t1.p53) and
[`UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P73`](../implementation/source/src/stateManager/membership/LeaveChannelService.ts.md#unit-test-leave-channel-service-1-cx6qh9);
passed in focused runs only, the full gate is pending.

**Decision (Luke, 2026-12-27):** the post of a state that leaves no participant (the last member's exit block, or an installed reduction that left none), refused at
submission with no post queued behind it, is posted again one block later until the node admits it:
the leave's membership check is scheduled one block span later through the `TimeoutManager`. No
member is left to finalize a block, so without it nothing posts again and the channel stays open.
Rejected alternative: leaving it to the leave watchdog's single check. Mapped:
[`REQ-LIF-10-QR8NQ9.T1.P54`](../specification/settlement/lifecycle.md#req-lif-10-qr8nq9.t1.p54),
[`UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P74`](../implementation/source/src/stateManager/membership/LeaveChannelService.ts.md#unit-test-leave-channel-service-1-cx6qh9)
and `.P75`; passed in focused runs only, the full gate is pending.

## Sync reduction gas and failure attribution

<a id="find-sync-reduction-gas-1-aje985"></a>

### FIND-SYNC-REDUCTION-GAS-1-AJE985

**Current defect:** The spectator reduces through a chain `eth_call`, which passes no gas limit, so the
endpoint's call gas cap decides whether a valid reduction succeeds. If that cap makes a valid reduction fail,
the requester's sync fails internally, or an honest responder takes a counted close when the failure reads as a
revert. End-to-end reduction gas sufficiency is not established.

**Disposition:** Open; high. Luka explicitly deferred all remediation and related coverage outside
PR #520 on 2026-10-07.

**Confirmed by code inspection.** [SyncWindowLineage](../implementation/source/src/rpc/network/services/spectate/SyncWindowLineage.ts.md) runs the
served reduction as one `eth_call` with no gas limit. Its outcome:

- a revert while the window's kill period is open: no verdict ([`REQ-SYNC-4-AWHFPA` (No rejection for a dispute window the chain has not resolved)](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa));
- a revert after the kill period: a failed request with one counted close, no rejection and no blacklist;
- a failure that is no revert, out of gas without revert data included: an internal failure of the requester, no
  verdict on the responder ([`REQ-MIRROR-4-YFM94G` (Local evaluation is funded and fails loudly)](../specification/enforcement/local-mirror.md#req-mirror-4-yfm94g), [`INV-SYNC-3-A7A2ED` (Fail-closed with caller-owned consequence)](../specification/peer-communication/synchronization.md#inv-sync-3-a7a2ed)).

The peer3 node reports out of gas as the internal error (-32603) with the message "out of gas" and no revert data
([`REQ-CHAINOBS-2-2NCSQ3.T1.P26`](../specification/runtime/chain-observation.md#req-chainobs-2-2ncsq3.t1.p26)). Whether a valid reduction can exhaust the endpoint's call gas cap, and the
end-to-end gas bound, cannot be settled from the source.

**Evidence limit.** No valid served reduction was reproduced exhausting its local grant in this assessment,
and no valid reduction was demonstrated to exceed an on-chain block gas limit. Local out-of-gas does not
prove on-chain impossibility: the chain transaction can receive a different gas grant. Conversely, increasing
the local grant or rethrowing the exception is not proof of successful on-chain replay. Existing
[local EVM gas tests](../verification/tests/test/evm/EvmDiamondStateMachineVerdicts.test.ts.md) concern transition/call-frame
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
The [SyncWindowLineage report](../implementation/source/src/rpc/network/services/spectate/SyncWindowLineage.ts.md)
remains subject to this finding; the gas/liveness evidence is outstanding.

## Retained proof evidence and installed history

<a id="find-proof-persistence-1-hyc9ds"></a>

### FIND-PROOF-PERSISTENCE-1-HYC9DS

**Defect:** _Resolved._ A served proof that held two different blocks at one height passed verification and then
stopped the requester with an internal failure: the milestone walk does not compare blocks of different milestones, and storing the second block at
a height throws. A peer whose sync answer the node judged could stop that node without a verdict.

**Fix:** the requester compares all blocks of a served proof before it reads the chain for the proof or stores anything
([IncomingProofs](../implementation/source/src/stateProof/IncomingProofs.ts.md), `findConflictingBlocks`). Two different blocks at one
height of one fork reject the whole proof and blacklist the responder once
([SyncPayloadVerifier](../implementation/source/src/rpc/network/services/spectate/SyncPayloadVerifier.ts.md)). A participant or pending participant that signed both is
handled as a double signer; the responder is not one because it relayed the proof. A participant or pending participant continues and disputes. A spectator
aborts only when such a double signer is proven
([`REQ-SYNC-13-REKZQ3` (Conflict inside one proof)](../specification/peer-communication/synchronization.md#req-sync-13-rekzq3)).

**Verification:** the tests in the [SpectateService](../verification/tests/test/unit/SpectateService.test.ts.md) and
[SyncReconstruction](../verification/tests/test/unit/SyncReconstruction.test.ts.md) reports cover a common author, a common confirmer in two milestones, no common
signer, a milestone below the chain anchor, a changed copy of a shared block, and a spectator with and without a member that signed both blocks. They use real served proofs. The case without a common signer then
syncs from an honest participant. Copies of one block with different signatures are accepted. No test sends such a proof as the answer
to a block-source probe; that path uses the same verifier.

**Residual, code reading only.** A retained supporting block that was never executed can sit at a height between two
final points. A later honest proof with the real block at that height then conflicts with it. Without a proof of
fraud the requester abstains and penalizes nobody ([`REQ-SYNC-11-79QHQY` (Conflict with retained history)](../specification/peer-communication/synchronization.md#req-sync-11-79qhqy)), so it cannot use that honest proof until
compaction prunes the unexecuted block. No test covers this case.

**Disposition:** Resolved by the engineer's decision: rejection before storage, one blacklisting of the responder, double-sign proofs against proven double signers, and a spectator abort only for a proven member double signer.

## Evidence deadline found before the upload

<a id="find-dispute-evidence-deadline-1-mrsg1n"></a>

### FIND-DISPUTE-EVIDENCE-DEADLINE-1-MRSG1N

**Defect:** _Resolved._ A node that found the evidence period already closed before it sent its own view ended quietly, also when no surviving
dispute covered that view. A reduction could then drop a higher state that this node held, and the node did not report it.

**Fix:** when an audit ends after the evidence period, the upload attempt in
[DisputeManager](../implementation/source/src/disputeManager/DisputeManager.ts.md) finds the period closed from the event-synced window, sends nothing but the fraud proofs and makes the same check as after a refused upload.
A missing view is fatal before any upload; it ends quietly when the surviving disputes carry the view
([`REQ-DISPUTE-PIPE-17-F8JXF8` (Independent submission results and retries)](../specification/disputes/dispute-processing.md#req-dispute-pipe-17-f8jxf8)).

**Verification:** two tests in the [DisputeKillAndDispute](../verification/tests/test/unit/DisputeKillAndDispute.test.ts.md) report hold the audit until the
evidence period closed, one for each end.

**Residual:** the check still ends quietly in two undecided cases: the node's own reduction installs the successor during the check, or the comparison
evidence is unavailable. [`OQ-SPEC-EVIDENCE-RACE-1-TKNWBJ` (Interpreting a lost evidence race)](../specification/open-questions.md#oq-spec-evidence-race-1-tknwbj) owns both. No test covers them.

**Disposition:** Resolved by the engineer's decision for the decided rule; the residual cases stay open in the question.

## Atomic state updates across the VM and storage

<a id="find-state-2-4bh3y1"></a>

### FIND-STATE-2-4BH3Y1

**Current defect:** A state update is not atomic across the local VM and storage. Tasks outside the
state mutex can read the new VM state together with the old fork.

**Disposition:** Open (2026-10-08). Luka deferred the design; no remedy is selected.

**Confirmed by code inspection.** `prepare` of
[StateApplicationService](../implementation/source/src/stateManager/snapshotUpdate/StateApplicationService.ts.md) writes the new state into the VM and then
awaits VM reads and, when the state does not list this signer, a chain read. The proof, `forkId` and status change only
later, in the synchronous commit. The state mutex orders the writers. It does not cover readers outside it, which can take the old fork
and then the new VM state: `EventHandler.disputeIfSlashedParticipant`, `LeaveChannelService.checkLeft` and
`MembershipService.isSignerInLocalState`. When the install no longer applies at the commit, the VM is restored, but those
readers may already have acted on a state that was never installed. Block commit has the same order: the VM holds the
block's result before [BlockCommitService](../implementation/source/src/stateManager/block/BlockCommitService.ts.md) appends the block to the proof.
A sync's replay does not have this gap: it runs on a detached proof and state machine.

**Relation to [`FIND-STATE-1-0K7XMY`](open-findings.md#find-state-1-0k7xmy).** Its resolved sync part makes storage, fork and status
change together. It does not make the VM change together with them.

**Async storage.** The current atomicity of storage, fork and status depends on synchronous storage: the install check and the commit run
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
decision (2026-10-04) and requirement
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
Done: the sync persists a dispute window's inbound blocks only when that sync's own local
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

**Current defect:** **Resolved (2026-10-03, window path 2026-10-30); high.** the sync binds the
genesis timestamp before it stores anything, to the step-1 chain genesis on the same fork and to the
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

**Defect:** _Open (2026-10-31, engineer reassessment requested; not implemented)._ A rejected sync proof
blacklists its responder for the rest of the runtime's life
(`onRejected` in [SpectateService](../implementation/source/src/rpc/network/services/spectate/SpectateService.ts.md), [`REQ-SYNC-8-6GN10G` (Verdict consequences)](../specification/peer-communication/synchronization.md#req-sync-8-6gn10g)). Nothing outside tests calls
`ProfileManager.unblacklistPeer` ([ProfileManager](../implementation/source/src/ProfileManager.ts.md)). Every later handshake from that address
fails with "response signer is blacklisted", also for a new runtime of the same identity that joins again. So one
false rejection of an honest responder locks it out until the rejecting runtime is disposed.

**Observed (2026-10-31, liquidity table game1):** a runtime that joined right after the table was
reopened rejected a seated peer's payload as "latest-fork outbound blocks invalid" in the same
second the temporary opener posted a state snapshot. The responder went bust later, and every
rejoin of the same identity failed for about 3 hours (about 400 attempts, "the join confirmation
could not be collected") until the rejecting bot was restarted.

**Engineer note (Luka, 2026-10-31):** a permanent blacklist is probably too harsh; take it easier
and reassess whether blacklisting on a rejected sync is a good idea at all. No change now.

**Narrowed:** a timing difference between two honest views is no rejection. Such a proof ends as an abstention with no
consequence, or as a failed request with a counted close, and a failed check is judged again when the chain's
snapshot moved meanwhile ([`REQ-SYNC-4-AWHFPA` (No rejection for a dispute window the chain has not resolved)](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa), [`REQ-SYNC-5-YRPESM` (Detached verification with one verdict)](../specification/peer-communication/synchronization.md#req-sync-5-yrpesm)).

**Open design point:** whether a rejection should blacklist for a bounded time, and whether a new runtime of the
same identity should start clean.

**Disposition:** Open; engineer decision needed before implementation.

## Implementation defects with a proposed direction

Distinct from open questions: for these, the finding is verified in code and a reasonable
direction exists, but the direction still needs engineer confirmation before implementation.
Each should become a normal fix + test once confirmed.

<a id="find-fraud-1-trwdps"></a>

### FIND-FRAUD-1-TRWDPS

**Defect:** _Resolved (2026-10-30)._ An honest peer filed a WrongGenesis proof that cannot succeed, and is slashed for it, when a block 0 is judged on a fork whose on-chain snapshot is already past genesis. `_handleWrongGenesis` returns invalid for that fork (contracts/V1/StateChannelDiamondProxy/FraudProofFacet.sol:295-297) and `applyFraudProofs` slashes the submitter of an invalid proof (FraudProofFacet.sol:19-25). A block 0 still reaches validation after a sync that persisted only history above the anchor: the queue lets stored heights through for double-sign detection, and `isLinked` then compares it with the stored genesis (`ValidationService`). Triggers: a genuinely wrong late block 0, or an honest block 0 judged against a genesis whose timestamp a sync responder altered while the chain was past genesis (the residual of [`FIND-SECURITY-6-884TAJ`](open-findings.md#find-security-6-884taj)). Code-traced, not executed. The unverified block-timestamp floor in `BlockProductionService.adjustTimestampIfNeeded` is tracked separately as [`FIND-BLOCK-TIMESTAMP-1-5NNFAZ`](open-findings.md#find-block-timestamp-1-5nnfaz).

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

**Defect:** `DisputeVerificationFacet` (eight calls in `_isBalanceInvariantValid`) and
the `MathStateMachine` example (`leaveChannel`) import the development console library and keep live
logging calls, so a production build carries a precompile interaction the equivalence rules forbid
and dead bytecode against the module size limit
([`REQ-CONTRACT-SIZE-1-881Q6E` (Deployment size enforcement)](../specification/enforcement/contracts.md#req-contract-size-1-881q6e)).
`DoubleLinkedList` has its import and call commented out.

**Proposed direction:** Remove the imports and calls; have the production build reject the
development console import.

<a id="find-root-disposal-1-1zdqaw"></a>

### FIND-ROOT-DISPOSAL-1-1ZDQAW

**Defect:** _Resolved (2026-10-31)._ Root disposal, the cascade to child roots and the races around them were handled in each
component, so every component that owns or uses child roots had to order its own lifecycle.

**Fix:** disposal is one host root dispose: a synchronous cut, one flat release list, then the children
([`REQ-RUNTIME-3-VQXW59` (Lifecycle convergence)](../specification/runtime/execution.md#req-runtime-3-vqxw59), permutations T1.P87 to T1.P96).

**Accepted residuals (Luke, 2026-11-01):** a request already parked on the state mutex may still answer the application
between the cut and the connection close, which [`REQ-RUNTIME-3-VQXW59` (Lifecycle convergence)](../specification/runtime/execution.md#req-runtime-3-vqxw59) allows. The peer connection that the factory
creates after the release closes on its own when its data channel arrives or ICE fails.

<a id="find-join-2-ek5dww"></a>

### FIND-JOIN-2-EK5DWW

**Defect:** _Open (2026-10-15, engineer: deferred)._ Concurrent first joins (and top-ups) to one channel are not coordinated: each joiner collects and submits on its own, so every join that lands first refuses the others' in-flight submissions (`ErrorJoinChannelConfirmationNotThresholdSigned`), and each refused joiner collects again and pays gas for another submission. [`ChannelJoinService.runJoin`](../implementation/source/src/stateManager/membership/ChannelJoinService.ts.md) and `runTopUp` mitigate it with the recursive retry, capped at the channel's maximum participant count ([`REQ-JOINSIG-1-D5P6WP` (Pinned-state authorization)](../specification/peer-communication/join-authorization.md#req-joinsig-1-d5p6wp)), so the joins still land within the retry cap (snapshot-move refusals share it), but with N concurrent joiners the last one can need up to N collections and N funded submissions, most of them refused.

**Proposed direction:** Coordinate concurrent join attempts in `JoinChannelService` (for example, joiners learn of each other's in-flight joins through the countersignature requests and sequence or combine their collections), so fewer joins race on chain and fewer refused submissions burn gas. Deferred by Luka on 2026-10-15; the recursive retry stays the current mitigation.

<a id="find-bqm-2-4b5b7q"></a>

### FIND-BQM-2-4B5B7Q

**Defect:** _Resolved (2026-12-22)._ A late confirmation of a block the node already stored could blacklist its honest sender:
intake checked the sender's current membership, and the synchronization that follows an absent sender, before it looked
for the stored block. Example: Alice leaves with block N, her exit reaches the chain, and her own late copy of N
then arrives.

**Fix:** [BlockQueueManager](../implementation/source/src/stateManager/ingest/BlockQueueManager.ts.md) settles a block at or below its local height before
an absent sender must prove anything. A stored block merges, and its relay is judged by the participants of that block, which
include Alice ([`REQ-BLOCK-PIPE-17-TY6VV2` (Relay admission per block)](../specification/block-progression/block-processing.md#req-block-pipe-17-ty6vv2)). A block that compaction pruned is dropped without a penalty.

<a id="find-runtime-2-4b0d0q"></a>

### FIND-RUNTIME-2-4B0D0Q

**Defect:** _Open (2026-10-15); the disposal half resolved 2026-10-31._ Disposal is now a clean cut-off ([`FIND-ROOT-DISPOSAL-1-1ZDQAW`](open-findings.md#find-root-disposal-1-1zdqaw)); the sender blame below stays open. Runtime disposal was not a clean cut-off, and block ingest blames the sender for a local failure. Observed 2026-10-15 on a live poker bot: bot Bob busted and posted his exit snapshot. The chain's `ChannelStorageCleared` made [`EventHandler.onChannelStorageCleared`](../implementation/source/src/eventHandlers/EventHandler.ts.md) reset Bob's eligibility cache. Alice's block confirmation arrived in that gap, so [`BlockQueueManager.ingestBlockConfirmation`](../implementation/source/src/stateManager/ingest/BlockQueueManager.ts.md) started the eligibility refresh (chain reads and local EVM calls through [`MembershipService.resolveSourceEligibility`](../implementation/source/src/stateManager/membership/MembershipService.ts.md) → `refreshOnChainEligibility` → [`EventSyncService.synchronizeChainMembership`](../implementation/source/src/stateManager/eventSync/EventSyncService.ts.md)). Bob's leave completed and the poker client disposed the runtime. [`StateManager.stop`](../implementation/source/src/stateManager/StateManager.ts.md) → `BlockQueueManager.dispose` drains only `inFlight` (filled by `track`), and `ingestBlockConfirmation` is not tracked, so the root ([`AInternalRpcRoot.disposeRoot`](../implementation/source/src/rpc/internal/AInternalRpcRoot.ts.md), [`P2pRuntimeHostRoot`](../implementation/source/src/rpc/internal/roots/P2pRuntimeHostRoot.ts.md)) disposed the VM child under the running refresh → "Local contract transaction failed: Runtime child disposed". (2) The catch-all in `ingestBlockConfirmation` (`catch (error) { logger.error(...); return false; }`) turned that local failure into a sender verdict, and [`StateTransitionRpcMethods`](../implementation/source/src/rpc/network/services/stateTransition/StateTransitionRpcMethods.ts.md) blacklisted the honest Alice. The same catch-all blames the sender for any local failure (chain read, local EVM), contrary to the rule that a local mirror failure during the refresh is fatal (GOSSIP-4 P40, retired 2026-11-27 with the mirror; [`REQ-GOSSIP-4-J5Z4DF.T1.P46`](../specification/peer-communication/block-gossip.md#req-gossip-4-j5z4df.t1.p46) keeps the rule for a recovered log) and the rule that internal failures are fatal; see also [`DEF-9-724SXP`](open-findings.md#def-9-724sxp) and [`FIND-ROOT-DISPOSAL-1-1ZDQAW`](open-findings.md#find-root-disposal-1-1zdqaw). Impact today: low. The blacklist lives only in memory and is not persisted, so Bob's next session starts with nobody blacklisted.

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

**Update (2026-12-22): the loose policy is replaced.** The engineer decided that every unexpected intake failure is
fatal, so it is observed and fixed, and that a malformed block must not break a peer. The intake catch now reports
the failure as fatal and gives no verdict on the sender
([`REQ-GOSSIP-2-9PMMNH` (Verdict-mapped consequences)](../specification/peer-communication/block-gossip.md#req-gossip-2-9pmmnh)). A failure that the
runtime's own disposal causes is not reported.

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

**Defect:** _Open (2026-10-30, engineer: deferred)._ A seated participant whose runtime was paused, with no event
handling, cannot catch up with a whole dispute cycle it missed and fails fatally. Example: a background tab or a frozen
process. Sequence, while the participant is away:

1. Other participants dispute the current fork, reduce it, and post the snapshot of the new fork.
2. That post deletes the dispute windows and prunes the old inbound message blocks (`StateSnapshotFacet`).
3. On return, [EventHandler](../implementation/source/src/eventHandlers/EventHandler.ts.md) handles the missed events in order:
    - the old disputes, a final one included, are ignored, because their windows are gone (`getRelevantWindow`);
    - the reduction of the current fork ends with nothing installed, because its window is gone;
    - the new snapshot is unknown. The chain still lists the participant, so it fails with "unknown snapshot while
      participant/pending, fatal" ([`REQ-LIF-17-9A230C` (Following chain snapshots)](../specification/settlement/lifecycle.md#req-lif-17-9a230c)).

The failure is derived from the code, not observed. A participant that the update removed leaves instead
(`LeaveChannelService.dropIfRemovedWhileAway`). The resume hook of
[`OQ-AUDIT-RUNTIME-2-BC6Q5G` (Resume after a frozen page or process)](open-questions.md#oq-audit-runtime-2-bc6q5g) does not solve this alone: a participant that missed
the cycle has no local data for the new fork.

**Proposed direction:** Luka (2026-10-30): solve it later with persistence. The participant rebuilds the new fork from the state it
has and the on-chain snapshot, instead of failing. Deferred until then.

<a id="find-inbound-gas-1-2bz8de"></a>

### FIND-INBOUND-GAS-1-2BZ8DE

**Defect:** _Open (2026-10-16, engineer: requirement decided, implementation deferred)._ [`REQ-SM-12-J6QD9B` (Every chain-accepted inbound message MUST be processed successfully)](../specification/protocol-model/state-machines.md#req-sm-12-j6qd9b) allows inbound consumption in a transition to fail only by running out of gas, and then the transition must carry fewer pending inbound blocks and be retried. Nothing implements that retry. [`BlockProductionService.playTransaction`](../implementation/source/src/stateManager/block/BlockProductionService.ts.md) carries the whole pending run (`getPendingInboundMessageBlocks`) with no size bound. [`SnapshotAssemblyService.assembleFromTransaction`](../implementation/source/src/stateManager/block/SnapshotAssemblyService.ts.md) applies every message of that run and throws `Failed to process inbound message` on any refusal; it does not tell an out-of-gas failure apart from a refusal. On chain, `_applyInboundMessages` reverts with `ErrorDisputeStateMachineInboundProcessingFailed`. So a pending run whose consumption exceeds the gas budget fails every transition that carries it. The author's transition throws on each turn (the VM is restored, so the author keeps its turn) until a participant timeout ends the turn. A refusal of a chain-accepted message is non-conforming state-machine behavior under the same requirement; it was observed on a live poker table (2026-10-16), where the state machine rejected a JOIN.

**Proposed direction:** When inbound consumption runs out of gas, retry the transition with a shorter prefix of the pending run, and leave the rest pending for a later transition. Validators already accept any prefix that chains from the previous snapshot tip ([`REQ-MSG-3-YY569F` (Packaged inbound blocks MUST chain from the previous snapshot tip and exist…)](../specification/settlement/cross-layer-messages.md#req-msg-3-yy569f)). Define the gas budget for inbound consumption and how an out-of-gas failure is told apart from a refusal; a refusal stays a non-conforming state machine. Cover it with [`REQ-SM-12-J6QD9B.T1.P5`](../specification/protocol-model/state-machines.md#req-sm-12-j6qd9b.t1.p5) and [`REQ-SM-12-J6QD9B.T1.P6`](../specification/protocol-model/state-machines.md#req-sm-12-j6qd9b.t1.p6). Deferred by Luka on 2026-10-16.

<a id="find-zero-participant-1-ym9rj6"></a>

### FIND-ZERO-PARTICIPANT-1-YM9RJ6

**Defect:** _Open (2026-12-07, engineer: integrator-owned for now)._ The contracts refuse the zero
address as a participant at open, join and top-up
([`REQ-ENFADM-5-4BC624` (Open, join and top-up refuse the zero address as a participant)](../specification/enforcement/admission-and-funds.md#req-enfadm-5-4bc624)), but not in a participant set the
state machine produces. A consumer's off-chain insertion
([`REQ-SM-11-VVP01C` (Application-defined participant insertion)](../specification/protocol-model/state-machines.md#req-sm-11-vvp01c)) that admits the zero address can seat it
through a dispute reduction, which stores the state machine's participants as they are; every later
join, top-up and threshold-proven snapshot post then fails. Refusing it there is the integrator's
obligation by Luke's decision (2026-12-07); it is one of the unchecked integrator obligations of
[`FIND-INTEGRATOR-1-5MF8N9`](open-findings.md#find-integrator-1-5mf8n9).

**Proposed direction:** Planned follow-up: treat a transition whose resulting participants contain
the zero address as an invalid state transition, checked at the transition output, so honest peers
refuse to sign it and the invalid-transition fraud proof slashes its author.

<a id="def-1-92ntag"></a>

### DEF-1-92NTAG

**Defect:** _Withdrawn (2026-10-26)._ Not a defect: `open()` still takes parallel `participants` and
`balances` arrays without a length check
([`StateChannelManagerProxy.sol`](../../../contracts/V1/StateChannelDiamondProxy/StateChannelManagerProxy.sol)),
but no input harms anyone beyond the submitter's gas. Fewer balances than participants reads out of
bounds and reverts the whole open. Extra balances are never read, and every listed participant signs
the same `encodedOpenChannel` (unanimous `verifyThresholdSigned`), so each join uses the balance its
participant signed. An `address(0)` participant can never sign: OpenZeppelin `ECDSA.recover` reverts
rather than return `address(0)`, so the unanimous check fails; since 2026-12-06 `open()` refuses an
`address(0)` participant by name before that check
([`REQ-ENFADM-5-4BC624` (Open, join and top-up refuse the zero address as a participant)](../specification/enforcement/admission-and-funds.md#req-enfadm-5-4bc624)). Was: the missing checks were read as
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
(the mirror replication test, retired 2026-11-27 with the mirror).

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
`false` → disconnect+blacklist the sender, so a _local_ chain-provider failure (the disputed-fork check) blacklisted an honest gossiper for our own infrastructure fault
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

**Update (2026-12-22):** An unexpected ingest failure is now fatal for the receiver and still never blacklists the
sender; see [`FIND-RUNTIME-2-4B0D0Q`](open-findings.md#find-runtime-2-4b0d0q). The text below describes the earlier fix.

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
[`REQ-BLOCK-PIPE-4-CF52J6.T1.P10`](../specification/block-progression/block-processing.md#req-block-pipe-4-cf52j6.t1.p10)).
Engineer decision (Luke, 2026-10-27). Revised 2026-11-27: since the disputed-fork check reads the chain, a replayed block
of a fork the chain still shows as disputed is dropped at ingest without a probe
([`REQ-BLOCK-PIPE-4-CF52J6.T1.P12`](../specification/block-progression/block-processing.md#req-block-pipe-4-cf52j6.t1.p12));
the probe above still runs once a later snapshot cleared the fork's dispute record.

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
A sync verifies and replays on a detached proof, checks conflicts before the VM write and installs its verified history inside that commit,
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
[`UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P102`](../implementation/source/src/rpc/network/services/spectate/SyncPayloadVerifier.ts.md#unit-test-spectate-service-1-sjbyct)
(a failed install read stores nothing) and
[`.P103`](../implementation/source/src/rpc/network/services/spectate/SpectateService.ts.md#unit-test-spectate-service-1-sjbyct.p103)
(a queue timeout inside a held install probes instead of dropping) fail on the previous code and
pass now. They do not retract views served during temporary VM preparation
([`FIND-STATE-2-4BH3Y1`](open-findings.md#find-state-2-4bh3y1)).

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

**Defect:** _Resolved (2026-10-26)._ A leave watchdog that expired after the remaining participants' exit snapshot landed, but
before the leaver observed it, started the self-removal dispute anyway. The leaver's view was then behind the chain's
anchor, and the failed construction was fatal although the leave had settled ([`REQ-TJOIN-7-NNGTAY` (Terminal channel leave)](../specification/peer-communication/targeted-channel-join.md#req-tjoin-7-nngtay)).

**Fix:** `LeaveChannelService.onWatchdog` runs the membership check before it disputes, so a settled exit starts no dispute
([`REQ-LIF-10-QR8NQ9.T1.P37`](../specification/settlement/lifecycle.md#req-lif-10-qr8nq9.t1.p37)). When the exit snapshot lands after that check, dispute construction finds the view behind the
anchor and uploads nothing ([`REQ-LIF-10-QR8NQ9.T1.P38`](../specification/settlement/lifecycle.md#req-lif-10-qr8nq9.t1.p38), [`UNIT-TEST-LEAVE-CHANNEL-SERVICE-1-CX6QH9.P56`](../implementation/source/src/stateManager/membership/LeaveChannelService.ts.md#unit-test-leave-channel-service-1-cx6qh9),
[`UNIT-TEST-DISPUTE-MANAGER-1-SQV6ZD.P55`](../implementation/source/src/disputeManager/DisputeManager.ts.md#unit-test-dispute-manager-1-sqv6zd)).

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

**Defect:** _Resolved (2026-12-22)._ The leave watchdog could start a self-removal dispute after the exit landed, and the failed
construction was fatal. `LeaveChannelService.onWatchdog` waits for the pending membership checks and stops when they
ended the exit, and `DisputeBuilder` returns no dispute for a view behind the chain's anchor
([`FIND-LEAVE-5-7071C7`](open-findings.md#find-leave-5-7071c7)).

**Residual:** the test of an exit posted by the remaining participants still uses a 30 s watchdog, so it does not exercise a
watchdog that fires as the exit lands; the cases of [`FIND-LEAVE-5-7071C7`](open-findings.md#find-leave-5-7071c7) do.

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
[`EventHandler`](../implementation/source/src/eventHandlers/EventHandler.ts.md)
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
a verified run moves it only when the run extends the current head exactly. That is now what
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
committed block (`BlockIngestService`), and the inbound list of a window this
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

**Defect:** _Resolved (2026-10-27)._ Reads of an absent predecessor were taken to throw an unclassified error. The timeout check
reads the predecessor from the state proof, which answers undefined for a block it does not hold, and the check then stands down
([ParticipantTimeoutService](../implementation/source/src/stateManager/chainFallback/ParticipantTimeoutService.ts.md), [`REQ-SNAPSTORE-2-Q7E6TQ` (Derived reads fail explicitly)](../specification/storage/snapshots-and-states.md#req-snapstore-2-q7e6tq)).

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

**Defect:** `StateSnapshotStorage` never refuses a conflicting genesis registration, violating [`REQ-SNAPSTORE-1-AJW0HJ` (Genesis index consistency)](../specification/storage/snapshots-and-states.md#req-snapstore-1-ajw0hj):
`storeStateSnapshot` sets the genesis-by-fork index unconditionally
([StateSnapshotStorage](../implementation/source/src/storage/StateSnapshotStorage.ts.md)). A genesis-shaped snapshot with real `snapshotData` has a valid
`forkId`, but its `timestamp` is outside `snapshotData`, so a second registration with another timestamp would replace the stored
genesis and poison local timing verdicts. No current caller is known to register an unverified one: disputes are
stored only after their audit or at a threshold-final result, and a sync keeps a genesis it already holds.

**Proposed direction:** Decided (engineer review): the spec is the intent. Refuse a registration for an existing fork ID whose
outer fields differ. Closes when that lands.

<a id="find-storage-6-mt9z2d"></a>

### FIND-STORAGE-6-MT9Z2D

**Defect:** _Resolved (2026-10-14)._ `deepCopyProxy` returned generator results unwrapped, so a caller could change stored blocks
through yielded values. No store behind the proxy has a generator read, so every value that leaves a store is a
copy ([`REQ-STOR-6-SKP0KM` (Value semantics at the store boundary)](../specification/storage/durability.md#req-stor-6-skp0km)).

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

**Proposed direction:** Decided (Ljuba, 2026-10-14): remove the method. `getLatestMessageBlocks` is
deleted; its only test caller that observed a stored run now reads `tryGetMessageBlocksInRange`,
which reports `missingBlockHash`, and the tests of the method itself are deleted. Rejected: changing
its result type, which would keep a second walk-from-tip read with no production caller.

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
decision 6)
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
([`INV-DIS-8-1GY6Q5` (A fork applies at most one timeout)](../specification/disputes/disputes.md#inv-dis-8-1gy6q5))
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
The disputer commits the slash list, the upload refuses over-listing (`RaceConditionOnChainSlashes`),
and an unlisted slash only makes the threshold stricter. Original finding: the omission read
evaluated a dispute's last-milestone finality against the chain's live snapshot participant set at
call time (the omission read is now `_isAuditingDataOmissionAllowed`,
[DisputeFraudProofFacet.sol](../implementation/source/contracts/V1/StateChannelDiamondProxy/DisputeFraudProofFacet.sol.md)),
contradicting
[`REQ-FIN-7-RTZWQZ` (The threshold is unanimous over the _relevant participant set_)](../specification/protocol-model/finality.md#req-fin-7-rtzwqz),
which bounds the milestone expected set by the two snapshots and their committed inbound interval,
not the live set. A JOIN above the disputer's inbound anchor, consumed by
`updateStateSnapshotSameFork`
([StateSnapshotFacet.sol](../implementation/source/contracts/V1/StateChannelDiamondProxy/StateSnapshotFacet.sol.md),
which then had no dispute-window guard) inside the kill period, adds a member the milestone signers
could not have included and flips the read from final to not final. The disputer set
`postedAuditingData = false` from the same predicate at construction, so
`_handleDisputeLastMilestoneNotFinalAndNoAuditingData`
slashed an honest disputer, and honest validators built that proof on their own.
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
by the below-anchor predicate. A proof is never empty: at the fork genesis it holds block zero ([`REQ-SP-4-NCSEX4` (Every fork has one deterministic genesis block at height zero)](../specification/disputes/state-proofs.md#req-sp-4-ncsex4)).

**Proposed direction:** Snapshot target cases are mapped under
[`INV-ENFSNAP-1-9VZ2HE.T2`](../specification/enforcement/snapshot-adoption.md#inv-enfsnap-1-9vz2he.t2).
All-skipped walk success alone is not evidence of a valid newer adoption.

<a id="find-sync-2-vv16k8"></a>

### FIND-SYNC-2-VV16K8

**Defect:** _Resolved (2026-10-16)._ A dispute that landed on the latest fork after a payload was served made the requester
reject and blacklist an honest responder.

**Fix:** a latest fork that is disputed on chain gives no verdict on the responder ([`REQ-SYNC-4-AWHFPA` (No rejection for a dispute window the chain has not resolved)](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa)). A spectator aborts
([`REQ-SYNC-9-NGJ447` (Spectator that cannot follow the chain)](../specification/peer-communication/synchronization.md#req-sync-9-ngj447)); a participant abstains. A payload older than the fork's reduction gives no verdict either.
Regressions: [`REQ-SYNC-4-AWHFPA.T1.P3`](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa.t1.p3), [`REQ-SYNC-4-AWHFPA.T1.P4`](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa.t1.p4), [`REQ-SYNC-4-AWHFPA.T1.P17`](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa.t1.p17).

<a id="find-sync-3-hpyce2"></a>

### FIND-SYNC-3-HPYCE2

**Defect:** _Resolved (2026-10-16)._ For the whole kill period of a dispute, every honest requester blacklisted an honest
responder that served the open window.

**Fix:** a served window whose kill period is open gives no verdict. A served window the chain does not hold is rejected; the requester
first waits until its chain view reaches the payload's chain block ([`FIND-SYNC-5-7W9TWW`](open-findings.md#find-sync-5-7w9tww)), so a lagging node cannot make
an honest window look absent ([`REQ-SYNC-4-AWHFPA` (No rejection for a dispute window the chain has not resolved)](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa)). Regressions: [`REQ-SYNC-4-AWHFPA.T1.P1`](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa.t1.p1), [`REQ-SYNC-4-AWHFPA.T1.P2`](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa.t1.p2),
[`REQ-SYNC-4-AWHFPA.T1.P6`](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa.t1.p6).

<a id="find-sync-6-89ratm"></a>

### FIND-SYNC-6-89RATM

**Defect:** _Resolved (2026-10-16)._ A fresh joiner blacklisted an honest responder when it synced across a dispute window past its
kill period that the chain had not reduced: its local recomputation had no inbound head and reverted.

**Fix:** the recomputation is an `eth_call` of the chain's own `reduceAndFinalize`, which reads the chain's inbound head, so the
joiner syncs with one request ([`REQ-MIRROR-6-0WSB4V` (Replicated channel state is read from the chain, proven when the light client…)](../specification/enforcement/local-mirror.md#req-mirror-6-0wsb4v)). A revert past the kill period is one counted close and no blacklist
([`REQ-SYNC-4-AWHFPA` (No rejection for a dispute window the chain has not resolved)](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa)). Regressions: [`REQ-SYNC-4-AWHFPA.T1.P15`](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa.t1.p15), [`REQ-SYNC-4-AWHFPA.T1.P16`](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa.t1.p16), [`REQ-SYNC-4-AWHFPA.T1.P23`](../specification/peer-communication/synchronization.md#req-sync-4-awhfpa.t1.p23).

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

**Fix:** a sync never stores a window's dispute confirmations, since no reduction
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
chain anchor, while the requester verified the run from the anchor its own provider returned. A requester whose provider lagged the server's (for example one block behind
just after a snapshot post) held an older anchor, no served block linked to it, and the requester
rejected the honest server with "latest-fork outbound blocks invalid" and blacklisted it. The same
lag hit served dispute windows: a requester whose provider had not yet seen the responder's dispute
commit rejected with "dispute window not on chain". The snapshot case is reproduced in a unit case
and end to end; the window case passes through the same wait, which precedes every chain read.

**Engineer decision (Luke, 2026-10-21).** One pattern for this race class instead of a fix per check:
the payload names the chain block it was built against, and the requester judges only once its own
chain view has reached that block. Rejected: the requester sending its anchor in the request (serving as of an older anchor needs historical chain reads, and a requester that has not seen a dispute has nothing to send for the window case). The
wait is bounded by one `agreementTime`; a view still behind then is no verdict and no blacklist,
because a lagging provider and a server naming a future block look the same.

**Fix:** the payload names its `chainBlock`. The requester first waits (`EventSyncService.waitForChainHead`) until its own chain head
reaches it, for at most one agreement window, then runs every chain-derived check. A view
that does not get there gives no rejection; the responder takes one counted close. Regressions:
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

**Defect:** _Resolved (2026-12-22)._ The requester blacklisted an honest responder when its own final point moved past the proof while the
answer travelled.

**Fix:** a proof older than the requester's own view is no fault. The merge keeps the stronger local final point
([`REQ-SYNC-6-0SX5EG` (Canonical merge)](../specification/peer-communication/synchronization.md#req-sync-6-0sx5eg)), and a proof below the chain's anchor is an abstention ([`REQ-SYNC-9-NGJ447` (Spectator that cannot follow the chain)](../specification/peer-communication/synchronization.md#req-sync-9-ngj447)). Only a proof below the
requested height is rejected ([SyncPayloadVerifier](../implementation/source/src/rpc/network/services/spectate/SyncPayloadVerifier.ts.md)).

<a id="find-sync-8-e9k3yp"></a>

### FIND-SYNC-8-E9K3YP

**Defect:** _Resolved (2026-12-22)._ A block that landed between the requester's chain reads made it reject and blacklist an honest
responder: an exit post failed the balance invariant, a closed channel had no snapshot, or a lagging node returned an older anchor.

**Fix:** [SyncPayloadVerifier](../implementation/source/src/rpc/network/services/spectate/SyncPayloadVerifier.ts.md) reads the chain's snapshot and the
dispute windows in one call. After a failed check it reads the snapshot again: when it moved, the checks run again from the
new snapshot, so a rejection always names the snapshot it was judged against. The balance check after a replay follows the same rule
and abstains when the snapshot moved. A closed channel gives no verdict ([`REQ-SYNC-9-NGJ447` (Spectator that cannot follow the chain)](../specification/peer-communication/synchronization.md#req-sync-9-ngj447)). Block intake drops a block without a penalty when
the sync of its absent sender ends without a verdict ([`REQ-GOSSIP-4-J5Z4DF` (Eligible transport contribution)](../specification/peer-communication/block-gossip.md#req-gossip-4-j5z4df)).

**Residual:** reads at the latest block have no order across nodes ([`FIND-RPC-11-D0JDDD`](open-findings.md#find-rpc-11-d0jddd)).

<a id="find-sync-9-364jc0"></a>

### FIND-SYNC-9-364JC0

**Defect:** _Resolved (2026-12-22)._ A spectator that missed a dispute cycle failed fatally instead of ending its session. Seen on the testnet:
a suspended phone browser woke after a dispute and its reduction, its local reduction lacked the reduced state, and the error reached the
contract event pipeline as an unhandled rejection.

**Fix:** a spectator that cannot follow the chain aborts, which is a planned end and no failure:

- an active dispute of the fork aborts it when its event arrives ([`REQ-SYNC-9-NGJ447` (Spectator that cannot follow the chain)](../specification/peer-communication/synchronization.md#req-sync-9-ngj447));
- a reduction whose inputs it does not hold aborts it, and the reduction settles with nothing installed
  ([ReductionExecutor](../implementation/source/src/stateManager/reduction/ReductionExecutor.ts.md), [`REQ-DVP-2-RG8QR3` (Reducer reads event-synchronized windows)](../specification/disputes/dispute-processing.md#req-dvp-2-rg8qr3));
- a chain snapshot it cannot account for aborts it ([`REQ-LIF-17-9A230C` (Following chain snapshots)](../specification/settlement/lifecycle.md#req-lif-17-9a230c)).

The application starts a new runtime to follow the channel again; there is no resync inside the aborted one.

**Residual:** no end-to-end case suspends a spectator's chain events and transport across a dispute and its reduction.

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
[DisputeBundleSender.ts](../implementation/source/src/disputeManager/DisputeBundleSender.ts.md) sends every
transaction whose proof replays a transition with the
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
surfaced as a kill-period refusal from `eth_estimateGas`
([`REQ-FP-7-4DD0D7` (A valid dispute fraud proof applied before the kill-period end marks the…)](../specification/disputes/fraud-proofs.md#req-fp-7-4dd0d7)).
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
`isContractAcceptedSignature` refuses every
encoding the bytes overload rejects (not exactly 65 bytes, `v` not 27/28, `r` outside `(0, n)`, `s`
outside `(0, n/2]`) before any recovery, and every protocol recovery goes through `recoverSigner`;
[BlockQueueManager.ts](../implementation/source/src/stateManager/ingest/BlockQueueManager.ts.md)
decodes each confirmation once with `Block.tryFromBlockConfirmation` and checks `Block.isAuthentic`; the public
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
declared the
signer estimate with its headroom ([gas.ts](../implementation/source/src/utils/gas.ts.md)) plus the
manager's replay requirement `getStateTransitionReplayGas`
([`REQ-ENFSM-1-DKJCY2` (Injected context, bounded gas)](../specification/enforcement/execution-and-consumer.md#req-enfsm-1-dkjcy2)),
capped only at the block gas limit. The parachain's estimator searches, so its estimate already
contains the requirement, and the declared limit counted it about 2.5 times: measured on a local
parachain node with poker's 6.5M transition budget, a single-replay `TimeoutCalldataPosted` kill
estimated 12,242,374 with headroom (8,161,583 without), the requirement was 7,382,510, and the
declared 19,624,884 was rejected ("exceeds transaction gas limit cap"), so a false timeout claim
against an honest player stayed committed. **Resolved (2026-11-21):** `gasLimitFor` of [DisputeBundleSender](../implementation/source/src/disputeManager/DisputeBundleSender.ts.md) declares,
for a send whose proof replays a transition (`BlockInvalidStateTransition`, a `TimeoutCalldataPosted`
refutation, `DisputeInvalidBlockInStateProofApplyFraudProof`), the chain's estimate without the
signer's headroom plus the requirement, capped at the configured `MAX_TRANSACTION_GAS` (default
17,916,000) and the latest block's gas limit; a send whose proofs replay nothing declares the
estimate with the headroom and no requirement. Runtime startup refuses a deployment whose
requirement exceeds `MAX_TRANSACTION_GAS`; the check is necessary, not sufficient, since the
fixed work around a replay (about 0.8M measured at poker's budget) must fit too. The poker-sized kill above now declares about 15.5M and
lands. **Still open:** `DisputeManager.dispute` bundles every fraud proof, the kill and the upload into one `multicallIndependent`; each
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
[`DisputeValidationService.validateDispute`](../implementation/source/src/stateManager/dispute/DisputeValidationService.ts.md)) took about 4 s. It is
CPU-bound in each runtime's local EVM: the
[ContractExecutorRoot](../implementation/source/src/rpc/internal/roots/ContractExecutorRoot.ts.md)
workers ran at 0.6–0.85 utilization and event-loop delay reached about 490 ms; each audit also made
about 5 chain `eth_call`s. (2) **Dispute construction**
([Stage 2](../specification/disputes/dispute-processing.md#stage-2--construction-and-submission-disputer-role))
took 1–3 s. (3) **Gas estimation** of the kill-and-dispute multicall
([DisputeBundleSender.ts](../implementation/source/src/disputeManager/DisputeBundleSender.ts.md); 2.4–3.1M gas each) took 2–4 s,
because the single Hardhat node ran the five estimates one after another. (4) **Block inclusion**
took 1–3 s; the node mined 7 blocks in 12 s at a 1 s interval (chain time behind wall time, see
[`OQ-SPEC-CLOCK-1-Z8TBFE` (Keeping runtime clocks in agreement over a session)](../specification/open-questions.md#oq-spec-clock-1-z8tbfe)).
Total: about 12 s, more than the 10 s evidence time. All 5 honest kill-and-dispute multicalls landed
after the evidence end. The invalid dispute was killed only because its own disputer killed it.
Without that, the honest kills would have had no effect after the kill period and
the invalid dispute would have survived: a safety risk under load. **Already in place:** the
kill and the upload are independent calls of one transaction, so the kill lands even when the upload is refused; a lost
evidence race with a kill in front ends quietly inside `DisputeManager.dispute`
([DisputeManager.ts](../implementation/source/src/disputeManager/DisputeManager.ts.md);
[`REQ-DISPUTE-PIPE-17-F8JXF8` (Independent submission results and retries)](../specification/disputes/dispute-processing.md#req-dispute-pipe-17-f8jxf8));
the audit logs the time left in the evidence and kill periods at its start and with its verdict. **Decision
(Luka, 2026-10-08):** the kill stays atomic with the honest node's own dispute in one multicall; the
node does not send its kill alone first to gain time.

**Mitigation:** every node maintains its state proof while the fork progresses ([`REQ-SP-8-FBJVPV` (Each peer maintains one minimal proof per fork while the fork progresses)](../specification/disputes/state-proofs.md#req-sp-8-fbjvpv)), so its own dispute needs
no proof construction at audit time. The declared gas limit is capped at the block gas limit. `time.md` §3 gives
non-normative sizing guidance for `evidenceTime`.
**Residual:** nothing enforces that sizing, the pipeline budget has not been measured with
the maintained proof, inclusion delay is unbounded, and the poker gate (`evidenceTime` 10 seconds on 1 second
blocks) leaves little margin for poker's costlier audit; the SDK harness defaults were raised by 4
seconds (Luka, 2026-10-15). **Decision (daiagi, 2026-10-15, PR #551 OO1, revised):** no normative
`evidenceTime` floor or deploy-time check; this finding stays Open until a measurement after this
change sizes the budget.

**Proposed direction:** Remaining, no direction selected (sizing guidance for (d) now exists in
`time.md` §3): (a) **Audit cost.** Measure what
dominates the 4 s (state-transition replay, proof verification, repeated `setState`/`getState` in
the local EVM); cache repeated work; run the cheap invalidity checks first so an invalid dispute
reaches its kill sooner. (b) **Estimation cost.** Declare a precomputed gas bound instead of a node `estimateGas` (relates to
[`FIND-GASEST-2-94YFZ6`](open-findings.md#find-gasest-2-94yfz6)). (c) **Deadline budget.** Abort or
shorten the pipeline when the remaining kill period is too short for the measured latency. (d) **`evidenceTime`
sizing.** Give guidance that sizes `evidenceTime` against the measured audit, construction,
estimation and inclusion latency under the expected load.

<a id="find-dispute-6-e2yj9x"></a>

### FIND-DISPUTE-6-E2YJ9X

**Defect:** _Resolved (2026-12-22)._ A competing history could bypass a later joiner. L's JOIN is pending on chain. The honest history X consumes it
and reaches a final point at height 100, where L has won. The other participants build a longer side chain Y that never consumes the
JOIN, so its walk never needs L's signature. The reduction picked Y by its length and rolled back L's final outcomes.

**Fix:** reduction ranks the views by their highest final block in `(inboundHeight, height)` order, then by the tip in the same
order ([`REQ-DIS-18-46V55N` (Reduction ranks the surviving views by the highest final block, then by the…)](../specification/disputes/disputes.md#req-dis-18-46v55n)). X consumed more inbound messages, so it wins over a longer Y, in either order of the
disputes. No separate fraud proof is needed.

**Evidence:** `test_K1_sideChainBypassingALaterJoinerLosesTheReductionToTheJoinersFinalHistory` in
[DisputeFinalPointRegression.t.sol](../verification/tests/test/V1/StateChannelDiamondProxy/DisputeFinalPointRegression.t.sol.md).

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
  effects (storage, marker, decisions taken from them);
- the equal-height inbound tip case of
  [`FIND-STORAGE-2-NK2XBF`](open-findings.md#find-storage-2-nk2xbf), which only matters on a reorg;
- [`DEF-6-B4ZN7S`](open-findings.md#def-6-b4zn7s): a pending participant is set from a single
  receipt;
- every transaction wait acts on first inclusion (default one confirmation), and chain reads use
  `latest`, never `safe` or `finalized` (clock, pinned membership read, nonce handling, catch-up
  head);
- the event key carries the block hash, the only reorg-aware piece: a log mined again in another
  block is handled as a new log;
- the runtime clock moves forward onto new blocks and never corrects for a reorganization
  ([`OQ-SPEC-CLOCK-1-Z8TBFE` (Keeping runtime clocks in agreement over a session)](../specification/open-questions.md#oq-spec-clock-1-z8tbfe));
- the join candidate rule "promote on the canonical event, roll back on reorg" in
  [`OQ-10-04YNC4` (Spectate/join failure-point details)](../specification/open-questions.md#oq-10-04ync4) has no rollback to call.

<a id="find-enfsm-gas-1-1pbrmh"></a>

### FIND-ENFSM-GAS-1-1PBRMH

**Defect:** Known limit, accepted by Luke on 2026-12-06, and again by Luka on 2026-12-26 without a caller
guard on the machine (PR #637). A local transition that fails runs again in the replay's shape (set
the state, then run the transition, in one call), but on the local machine's storage, which already
holds the pre-state, so setting it leaves every slot unchanged. On chain the shared machine holds
whatever was stored last: by a replay in any channel, or by any account that calls `setState` or a
transition function directly. Under EIP-2200 the price of a
write depends on what the slot held at the start of the transaction, so the two sides can differ in
both directions:

- a write to a slot that setting the state changed (or cleared) costs 100 on chain, against 2,900,
  or 20,000 from zero, locally: up to about 19,900 gas per slot cheaper on chain;
- a transition that first writes a slot back to the value the shared machine held, and then writes
  it again, pays the second write in full on chain only. Measured with a leftover zero and a slot
  that is cleared and rewritten: 20,119 gas on chain against 3,019 locally.

Consequences:

- a Byzantine author who steers that storage can make every honest peer judge a block invalid
  while the chain's replay passes it; the honest disputer's fraud proof then fails and the disputer
  is slashed;
- a block close enough to its limit that writes a slot twice can pass at every honest peer and run
  out of gas on chain, so a fraud proof replayed over steered storage can slash its honest author;
- a transition that catches an inner out-of-gas can reach a different post-state on chain than locally
  at any distance from its limit, with the same result for an honest author. The plain local run also
  pays more than the replay for the first access to each slot, so this needs no steered storage. The
  double check does not see it, because the plain run passes.

([`REQ-ENFSM-1-DKJCY2` (Injected context, bounded gas)](../specification/enforcement/execution-and-consumer.md#req-enfsm-1-dkjcy2),
[`INV-ENFSM-1-762ACD` (Replay from supplied state only)](../specification/enforcement/execution-and-consumer.md#inv-enfsm-1-762acd),
[EvmDiamondStateMachine.ts](../implementation/source/src/evm/EvmDiamondStateMachine.ts.md),
[execution-and-consumer view](../implementation/views/enforcement/execution-and-consumer.md)).

**Proposed direction:** Accepted residual (Luka, 2026-12-26). The replay-shaped
double check removes the gap that applies to every failing transition (the state's slots being unaccessed);
[`REQ-ENFSM-1-DKJCY2.T1.P3`](../specification/enforcement/execution-and-consumer.md#req-enfsm-1-dkjcy2.t1.p3)
and [`REQ-ENFSM-1-DKJCY2.T1.P30`](../specification/enforcement/execution-and-consumer.md#req-enfsm-1-dkjcy2.t1.p30)
check agreement when both machines hold the same storage. Two ways to close the rest were rejected.
Binding the machine to its manager (Luka, 2026-12-26) needs a guard on every application transition
function and one machine per manager, and still leaves replays in other channels. Running each
replay on a fresh EIP-1167 clone of the machine (Luke, 2026-12-07) costs too much:

- a clone starts with empty storage, so a machine configured in storage, such as poker's
  `PokerDiamond` (its routing, facet addresses and gas limit), cannot run as a clone without a refactor;
- a replay on a clone cost about 7 times as much: 354k gas against 51.6k for MathStateMachine, and an
  estimated few million for poker, as every state slot is written from zero.

<a id="find-mirror-1-yecyeq"></a>

### FIND-MIRROR-1-YECYEQ

**Defect:** Resolved in the current proof tiers. The original defect converted execution/read
failures into invalid-proof verdicts and risked an unsupported self-slashing counter. Local reverts,
executor errors and chain RPC failures now propagate; only completed false results fall through.
Malformed checked peer bytes remain invalid evidence.

**Proposed direction:** Current evidence is mapped under
[`REQ-SP-9-V7XH7J.T1`](../specification/disputes/state-proofs.md#req-sp-9-v7xh7j.t1), including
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

<a id="find-rpc-9-mc24ym"></a>

### FIND-RPC-9-MC24YM

**Defect:** Accepted (2026-12-06). A disposing runtime closes its own chain provider with `close`, which
stops node reconnects and waits at most `CLOSE_ANSWER_TIMEOUT_MS` (5 s) for the requests queued or
sent, then destroys the provider
([MultiRpcProvider.ts](../implementation/source/src/evm/p2pRuntime/rpcNodes/MultiRpcProvider.ts.md),
[`REQ-RUNTIME-3-VQXW59` (Lifecycle convergence)](../specification/runtime/execution.md#req-runtime-3-vqxw59)).
Two requests still fail under it: one waiting for a node, or on a socket that drops during the wait
while no other node is connected, is rejected with `UNSUPPORTED_OPERATION` since no node reconnects; one on a socket that stays silent past
the bound is rejected by the destroy. When that request is the head read of an ethers transaction
wait's listener (the gas-usage recorder's `wait(1)`), ethers leaves the rejection unhandled.
Regressions for the bounded behaviour:
[`UNIT-TEST-MULTI-RPC-1-SVGGZ5.P77`](../implementation/source/src/evm/p2pRuntime/rpcNodes/MultiRpcProvider.ts.md#unit-test-multi-rpc-1-svggz5),
[`UNIT-TEST-MULTI-RPC-1-SVGGZ5.P78`](../implementation/source/src/evm/p2pRuntime/rpcNodes/MultiRpcProvider.ts.md#unit-test-multi-rpc-1-svggz5).

**Disposition:** Closed, accepted (Luke, 2026-12-06): the rejection is a residual of node failure
during the bounded close, stated as an exception in
[`REQ-RUNTIME-3-VQXW59` (Lifecycle convergence)](../specification/runtime/execution.md#req-runtime-3-vqxw59),
consistent with his standing decision that the RPC nodes are trusted. Rejected alternative: leave the
requests the close cancels unsettled, which hangs every caller of such a read and breaks "every
request settles" in the same requirement.

<a id="find-rpc-8-59fks6"></a>

### FIND-RPC-8-59FKS6

**Defect:** _Resolved (2026-12-03)._ Open (2026-10-31), narrowed (2026-11-08). The provider failed over only
when a node's socket dropped. A node that answered a request with a JSON-RPC error on a live socket handed that
error to the caller, and no other node was asked
([MultiRpcProvider.ts](../implementation/source/src/evm/p2pRuntime/rpcNodes/MultiRpcProvider.ts.md),
[`REQ-CHAINOBS-2-2NCSQ3` (One endpoint per request, with failover)](../specification/runtime/chain-observation.md#req-chainobs-2-2ncsq3)).
By Luka's provider rule (see
[`FIND-RPC-3-FY8YV3`](open-findings.md#find-rpc-3-fy8yv3)) callers do not handle provider failures,
so one node's transient error was fatal for the runtime.

**Observed (2026-10-31, liquidity table game1, `bot2`):** at block confirmation the block validation
read `getBlockCallDataCommitment` (`eth_call`). The node answered `-32603 Internal error`; ethers
reported it as "missing revert data" (`CALL_EXCEPTION`). The runtime failed fatally and the bot
stopped. Other nodes of the same set were connected.

**Fix (Luka, 2026-11-08, narrow rule):** a read answered with the internal error (code -32603) that
carries no revert data goes to the next connected node. A transaction answered with the internal error is final and never
re-sent, since the node may have pooled it. Revert data is a hex `data` on the error, or a `data` object holding a hex
`data`, `0x` included: Hardhat answers every revert as -32603 with such data, so a revert is answered and
final, while Besu's internal error carries none.

**Disposition (engineer, 2026-12-03, option P):** resolved by the provider's classification of a node's answer to a
read. A node cannot answer now when it answers with the internal error without revert data that the chain does not
list as a failed execution, with "header not found" (-32000) or an unknown block (4003), or with no block for the
latest block or a block at or below its pushed head; the read goes to the next node, is made again in three
passes one block time apart, and ends in the typed chain-read failure. The chain's answers (a revert with data, and
out of gas, which the peer3 node sends as the internal error without data and which the SDK recognizes by the
node's listed messages) are final. A read pinned to a block number goes only to a node whose own head reached it
([`REQ-CHAINOBS-5-CKK3ZN` (A read pinned to a block number goes to an endpoint whose head reached it)](../specification/runtime/chain-observation.md#req-chainobs-5-ckk3zn)), and a log window is vouched for by a state read at its first
block ([`REQ-CHAINOBS-6-ZFK0BR` (A log window's answer counts only when its first block's state is readable)](../specification/runtime/chain-observation.md#req-chainobs-6-zfk0br)). Regressions:
[`REQ-CHAINOBS-2-2NCSQ3.T1.P13`](../specification/runtime/chain-observation.md#req-chainobs-2-2ncsq3.t1.p13),
[`REQ-CHAINOBS-2-2NCSQ3.T1.P22`](../specification/runtime/chain-observation.md#req-chainobs-2-2ncsq3.t1.p22),
[`REQ-CHAINOBS-2-2NCSQ3.T1.P23`](../specification/runtime/chain-observation.md#req-chainobs-2-2ncsq3.t1.p23),
[`REQ-CHAINOBS-2-2NCSQ3.T1.P24`](../specification/runtime/chain-observation.md#req-chainobs-2-2ncsq3.t1.p24),
[`REQ-CHAINOBS-2-2NCSQ3.T1.P25`](../specification/runtime/chain-observation.md#req-chainobs-2-2ncsq3.t1.p25),
[`REQ-CHAINOBS-2-2NCSQ3.T1.P26`](../specification/runtime/chain-observation.md#req-chainobs-2-2ncsq3.t1.p26).

What stays fatal (decided by the engineer, 2026-12-03): the typed chain-read failure a read ends in after its passes
stays fatal in the event pipeline, as the specification says; the passes and the bounded wait remove the transient
causes (a node behind a block, an endpoint that lacks state it should hold) before it is thrown. An answer the
classification does not name stays final for its request, a node's rate-limit answer included: no case of one was
observed, and which further answers are node faults stays an open design point of the provider rule, not addressed
here. Out of gas, taken as the chain's answer, reaches a caller that rejects served evidence as a revert; see
[`FIND-SYNC-REDUCTION-GAS-1-AJE985`](open-findings.md#find-sync-reduction-gas-1-aje985).

**Narrowed (2026-12-06, Luke, PR #632):** a node whose socket pushed no head yet, answering a block read by number
with no block at or below the highest head another node pushed, lags that node: the read fails over as for a node
behind its own head ([`REQ-CHAINOBS-2-2NCSQ3.T1.P38`](../specification/runtime/chain-observation.md#req-chainobs-2-2ncsq3.t1.p38)).

<a id="find-rpc-9-07zg44"></a>

### FIND-RPC-9-07ZG44

**Defect:** Open (2026-12-03). A calldata post is lost without a retry. `CalldataPostingService.maybePostBlockOnChain`
([CalldataPostingService.ts](../implementation/source/src/stateManager/chainFallback/CalldataPostingService.ts.md))
sends `postBlockCalldata` once for an authored block that not everyone signed, and collects the promise detached. A
failure of the send, or of the wait for its receipt, that `tryHandleEvmError` does not handle is only logged
("Posting block calldata ERROR"), and nothing sends the post again. A send that fails, or a post that never reaches
a receipt, leaves the writer's turn without the provable post, so a peer can time the writer out. A
write, not a read: the provider's passes do not cover it, and a send is never repeated by the provider
([`REQ-CHAINOBS-2-2NCSQ3` (One endpoint per request, with failover)](../specification/runtime/chain-observation.md#req-chainobs-2-2ncsq3)).

**Proposed direction:** Decide whether a failed or lost post is read back from the chain and sent again before
the post's deadline, and which failures count as lost.

**Disposition:** Open; recorded, not built (engineer, 2026-12-03).

<a id="find-rpc-10-cr0qgh"></a>

### FIND-RPC-10-CR0QGH

**Defect:** Open (2026-12-03). A request on a live socket has no timeout. `RpcNodeProvider` waits for the answer of a
request on an open WebSocket until the socket ends
([RpcNodeProvider.ts](../implementation/source/src/evm/p2pRuntime/rpcNodes/RpcNodeProvider.ts.md)). A node that keeps
its connection and its heartbeat answers but never answers one request holds that request, and the read that waits for
it, without end; only a dead socket is ended, by the liveness check after about fifteen seconds
([`REQ-CHAINOBS-3-N137ZP` (Per-endpoint observation with reconnect and catch-up)](../specification/runtime/chain-observation.md#req-chainobs-3-n137zp)). The provider's passes
([`REQ-CHAINOBS-2-2NCSQ3` (One endpoint per request, with failover)](../specification/runtime/chain-observation.md#req-chainobs-2-2ncsq3)) cover answers, not silence.

**Proposed direction:** Bound a request's wait, and treat its end as the node's "cannot answer now".

**Disposition:** Open; recorded, not built (engineer, 2026-12-03).

<a id="find-rpc-11-d0jddd"></a>

### FIND-RPC-11-D0JDDD

**Defect:** Open (2026-12-03). Reads at the latest block have no monotonic guard across nodes. Each unpinned read goes
to the first connected node
([MultiRpcProvider.ts](../implementation/source/src/evm/p2pRuntime/rpcNodes/MultiRpcProvider.ts.md)); after a failover
to a node that is behind, the next read at latest can see an older block than the one before it. Only a read pinned to
a block number is held back for a node that has not reached the block
([`REQ-CHAINOBS-5-CKK3ZN` (A read pinned to a block number goes to an endpoint whose head reached it)](../specification/runtime/chain-observation.md#req-chainobs-5-ckk3zn)); a verdict taken from a read at latest, such as a signer-list
read, can therefore come from a stale head.

**Proposed direction:** Decide whether reads at latest are routed to a node whose head is at least the highest head
the provider has seen answer, as the pinned reads are routed.

**Disposition:** Open; recorded, not built (engineer, 2026-12-03).

<a id="find-leave-1-179xyr"></a>

### FIND-LEAVE-1-179XYR

**Defect:** _Resolved (2026-12-22)._ The finding asked `LeaveChannelService.checkLeft` to try again after a chain read that got no answer, as
another check did. A chain read with no answer after the provider's passes is fatal at every call site
([`REQ-CHAINOBS-8-RD871G` (Exhausted chain read is fatal)](../specification/runtime/chain-observation.md#req-chainobs-8-rd871g), [`REQ-MIRROR-7-W4ADP7` (Only an answer decides a chain read)](../specification/enforcement/local-mirror.md#req-mirror-7-w4adp7)), so the fatal failure of both membership checks is the required behavior.

<a id="find-slash-1-px1b48"></a>

### FIND-SLASH-1-PX1B48

**Defect:** Open (2026-12-03). `recoverSlashes` can report the slash set complete before the handler applied a slash.
`EventSyncService.recoverSlashes`
([EventSyncService.ts](../implementation/source/src/stateManager/eventSync/EventSyncService.ts.md)) compares the
authoritative slashed set with the addresses recorded as handled, and a slash is recorded when it is scheduled, before
its handler (`EventHandler.onChainSlashed`) has run. While a slash handler is still in flight, the recovery sees the
slash as handled and answers that the set is complete, so the caller can go on before the slash took effect. No read
or handler failure is involved: a failed handler stays fatal as decided for the event pipeline, so this is only an
ordering gap. The deduplication map would hand the recovery the in-flight promise if it waited on it.

**Proposed direction:** Make the recovery wait for the in-flight handler of a slash it finds recorded before it
reports the set complete.

**Disposition:** Open; recorded, not fixed.

<a id="find-verify-2-s3vet3"></a>

### FIND-VERIFY-2-S3VET3

**Defect:** Open (2026-12-03). The lag end-to-end test through a joiner is not built. The one test of a peer whose first
RPC node lags its own pushed head ([`REQ-CHAINOBS-5-CKK3ZN.T1.P11`](../specification/runtime/chain-observation.md#req-chainobs-5-ckk3zn.t1.p11)) reads one pinned
block itself, through a control call of the harness, because the runtime reads of a peer in a join flow that is not the
joiner are all at the latest block, so no pinned read happens by itself. Pinned reads occur on the joiner's side (the
pending-set pin), and no end-to-end test lags a joiner's first node through a full join. The wake of a waiting
read by a node that connects ([`REQ-CHAINOBS-5-CKK3ZN.T1.P12`](../specification/runtime/chain-observation.md#req-chainobs-5-ckk3zn.t1.p12)), a non-empty log page
that fails the state check ([`REQ-CHAINOBS-6-ZFK0BR.T1.P7`](../specification/runtime/chain-observation.md#req-chainobs-6-zfk0br.t1.p7)) and the unchecked log
queries by block hash ([`REQ-CHAINOBS-6-ZFK0BR.T1.P8`](../specification/runtime/chain-observation.md#req-chainobs-6-zfk0br.t1.p8)) are now tested as units
(3 Dec 2026); the non-empty page is the real log of a deployed emitter contract, not a fabricated one.

**Proposed direction:** Lag a joiner's first node through the RPC proxy (never by a node-wide mutation) across a full
join.

**Disposition:** Open; evidence gap, not built.

<a id="find-integrator-1-5mf8n9"></a>

### FIND-INTEGRATOR-1-5MF8N9

**Defect:** Open (2026-10-08). The state-machine obligations an integrator implements through the
[`AStateMachine`](../implementation/source/contracts/V1/AStateMachine.sol.md) hooks (no ambient
context, canonical serialization and round-trip, complete mapping enumeration, deterministic
transitions, balance algebra, admission and top-up, refusing the zero address in its own participant
insertion ([`FIND-ZERO-PARTICIPANT-1-YM9RJ6`](open-findings.md#find-zero-participant-1-ym9rj6)), and routing `getNextToWriteOf(bytes)` through a
state-machine diamond, without which every timeout audit throws, and letting an inner out-of-gas fail the
transition ([`FIND-ENFSM-GAS-1-1PBRMH`](open-findings.md#find-enfsm-gas-1-1pbrmh))) have no generic conformance check.
The protocol trusts every application contract to meet them.

**Proposed direction:** Ship a reusable conformance suite an integrator runs against its own state
machine, or record these as documented integrator obligations with review guidance.

<a id="find-consumer-1-wp31n1"></a>

### FIND-CONSUMER-1-WP31N1

**Defect:** Resolved (2026-12-26). Any account could call the consumer adapter's `deposit` and `withdraw`
directly through the manager.
[`StateChannelManagerProxy`](../implementation/source/contracts/V1/StateChannelDiamondProxy/StateChannelManagerProxy.sol.md)
sent every selector it did not route to the consumer facet by `delegatecall`, and
[`AConsumerFacet`](../implementation/source/contracts/V1/StateChannelDiamondProxy/AConsumerFacet.sol.md)
declares both hooks `external` with no `onlySelf`. The protocol's own path, `depositAssetsComposable`
and `withdrawAssetsComposable`, is `onlySelf`; the direct path skipped it, its bookkeeping and its
events.
[`REQ-ENFSM-2-G4HBKG` (Adapter confinement)](../specification/enforcement/execution-and-consumer.md#req-enfsm-2-g4hbkg)
requires direct external access to be refused.

**Resolution:** the proxy fallback refuses both hooks unless the manager itself calls them. The engineer chose the
fallback, and [`OQ-17-6Z5Q0J` (Consumer-facet functions are externally reachable)](../implementation/open-questions.md#oq-17-6z5q0j) records the decision. Evidence:
[`REQ-ENFSM-2-G4HBKG.T1.P1`](../specification/enforcement/execution-and-consumer.md#req-enfsm-2-g4hbkg.t1.p1).

**Residual:** a manager deployed before this change keeps the old routing.

<a id="find-join-unopened-1-bn4qym"></a>

### FIND-JOIN-UNOPENED-1-BN4QYM

**Defect:** Open (2026-11-23), found by reading only, not executed.
[`JoinChannelFacet._processJoinChannel`](../implementation/source/contracts/V1/StateChannelDiamondProxy/JoinChannelFacet.sol.md)
does not check that the channel is open. On a channel that was never opened, or is closed, the
on-chain threshold set is empty and `verifyThresholdSigned` accepts zero signatures
(`count == threshold == 0`), so `joinChannel` takes the deposit with no co-signature. The close
deletes the balance tracker, so on a closed channel, as on one that was never opened, the appended
inbound block has previous hash zero and height 1, and a join left pending by a fork-adoption close no
longer forms the threshold set. The join writes channel state back after
[`REQ-LIF-13-0MH9JW` (A clean close leaves no channel state)](../specification/settlement/lifecycle.md#req-lif-13-0mh9jw)
emptied it. A later `open` of that channel ID resets `channelBalances`, so the deposit leaves the channel's
accounting.
[`REQ-MSG-10-7JS45Q` (Joining MUST carry the joiner's signature plus the full threshold set's…)](../specification/settlement/cross-layer-messages.md#req-msg-10-7js45q)
is met only vacuously when the threshold set is empty; no requirement states that join and top-up
need an open channel.

**Proposed direction:** Reject `joinChannel` and `topUpBalance` on a channel that is not open,
with a forge case that joins an unopened channel ID.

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
checks, apart from `LOG_QUERY_MAX_BLOCKS` (`assertLogQueryMaxBlocks`) and `MAX_BLOCK_BYTES`
(`resolveMaxBlockBytes`), and `coerceEnvValue` silently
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

**Fix:** `getReduceData` answers "no data" for a reduced head whose state or inbound run the node does not hold. Someone
else's reduction is then not challenged. At its own reduction a spectator aborts cleanly. A committed participant must hold that data,
because its own view ranks or it audited the winner, so for it missing data is fatal ([`REQ-DVP-2-RG8QR3` (Reducer reads event-synchronized windows)](../specification/disputes/dispute-processing.md#req-dvp-2-rg8qr3)).

Engineer decision (Luke, 2026-10-23): a behind non-participant aborts cleanly at the reduction
point; a spectator has no stake and can resync later or pick another table. A participant that was offline
is covered by the watchtower assumption (A8).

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

**Current exception:** The tasks of the block queue (expiry, drain and execution) do not depend on that catch.
[BlockQueueManager](../implementation/source/src/stateManager/ingest/BlockQueueManager.ts.md) runs them through `scheduleFatalTask`, which
reports an internal failure as fatal. The engineer's confirmation of this part is pending.

**Status:** Open, deferred: the change touches every `scheduleTask` caller, so the surface is too big for
now.

<a id="find-lif-1-b36vst"></a>

### FIND-LIF-1-B36VST

**Defect:** _Withdrawn (2026-10-27)._ Luke decided to keep `onDisputeStarted(3 × evidenceTime)`
in `EventHandler.handleDisputeCommitted`
([EventHandler.ts](../implementation/source/src/eventHandlers/EventHandler.ts.md)): the surfaced
value is a conservative ceiling that also covers the reduction transaction landing after the kill
period (measured pipeline latency in [`FIND-DISPUTE-5-MZPTTC`](open-findings.md#find-dispute-5-mzpttc)), while
about `2 × evidenceTime` stays the protocol-side pause. [`REQ-LIF-7-0XZBDM` (A committed dispute suspends the processing of received blocks on the disputed…)](../specification/settlement/lifecycle.md#req-lif-7-0xzbdm) now states the
ceiling, so the code no longer departs from it.

## Evidence backlog retained after traceability repair

<a id="find-verify-1-gferdm"></a>

### FIND-VERIFY-1-GFERDM — The host-environment matrix lacks exact evidence

Status: open verification gap, narrowed (2026-10-27) to the host matrix.
[`INV-ENFDIS-1-1K65DT` (Commitment-exact reduction)](../specification/enforcement/dispute-window.md#inv-enfdis-1-1k65dt) and [`REQ-LIF-7-0XZBDM` (A committed dispute suspends the processing of received blocks on the disputed…)](../specification/settlement/lifecycle.md#req-lif-7-0xzbdm)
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

## Early next-fork dispute deadline

<a id="find-dispute-early-fork-1-fae7ya"></a>

### FIND-DISPUTE-EARLY-FORK-1-FAE7YA

**Status:** Open; high-priority follow-up. Engineer deferred the solution decision, not accepted the risk. [Trello follow-up](https://trello.com/c/VLlrVrJz/470-decide-admission-rule-for-early-next-fork-disputes-whose-kill-deadline-expires-before-fork-installation) is in To Do (High Priority).

**Evidence:** Plan 41 Review 14 identifies a gap from code reading and timestamp analysis; no exploit reproduction was run. Upload accepts a named fork without establishing its lineage (`DisputeManagerFacet._uploadDispute`). A future fork’s kill period may expire at or shortly after its origin window’s cutoff. Recovery on installation then starts too late to kill an invalid dispute. The claimed forged reduction and payout consequence remains unverified.

**Reproduction to establish:** Two eligible addresses upload the next-fork dispute and the last origin-window dispute in the same block, in that order; compare both kill deadlines. Also exercise the single-address small-delay case with actual throttle and admission checks. Attempt both reductions and adoption, and observe the result.

**Decision pending:** The reviewer proposes accepting only forks established by snapshot/reduction lineage, bundling predecessor reduction and next dispute atomically. Luka proposed investigating an authenticated genesis/origin link and an expired origin kill period instead. Neither solution is approved. `originForkId` is in genesis snapshot data, not directly in the dispute window; the existing genesis-time helper does not by itself prove canonical lineage. Verify forged-origin, initial/current snapshot and cutoff cases before selecting a solution.

**Affected owners:** [Dispute processing](../specification/disputes/dispute-processing.md), [disputes](../specification/disputes/disputes.md), upload admission, genesis-time lookup, fork installation and dispute recovery. Preserve the accepted immediate recovery on installation, but do not claim it alone closes this timing gap.

**Exit condition:** Establish reachability, obtain the engineer’s solution decision, implement it and supply contract/E2E evidence for both timing variants and honest next-fork submission. This is an unresolved security dependency of the immediate next-fork trigger, not a completed fix.

**Review 16 evidence (code reading only):** Both candidate rules appear to prevent the real successor’s window from opening before its origin cutoff. Under the origin-expiry proposal, authentic genesis data fixes the origin through the fork hash; the current on-chain snapshot fork covers initial/adopted forks; and an upload at the cutoff starts a fresh evidence interval. The reviewer argues that unrelated invented fork IDs cannot enter adoption because adoption follows recorded reduction results. This supports the timing argument, not a general proof of equal safety or an executed reproduction.

**Tradeoffs still to decide:** Origin-expiry admission needs authenticated genesis data at upload, which the plain upload currently lacks, but does not require recording the predecessor reduction first. Recorded-lineage admission requires that transaction ordering but no new genesis argument. Neither option is approved.

**Additional proposed negative test:** Before the real origin cutoff, submit a dispute for the real successor with genesis data naming another closed origin. Require refusal because that data does not hash to the disputed successor ID. Keep the equal-deadline and small-delay reproductions and verify the current-snapshot and cutoff cases; the future solution must not trust a separate unauthenticated origin argument.

## Atomic sync

<a id="find-sync-10-9ef0zk"></a>

### FIND-SYNC-10-9EF0ZK

**Resolved (2026-12-22).** A verified sync was able to install a newer final point and then fail while it replayed the tail behind it, which could
leave a participant with a view it could not submit.

**Fix:** the whole verification and tail replay runs on a detached proof and state machine, and only a proof that passed
completely merges, in one step under the state mutex ([`REQ-SYNC-5-YRPESM` (Detached verification with one verdict)](../specification/peer-communication/synchronization.md#req-sync-5-yrpesm), [`REQ-SYNC-6-0SX5EG` (Canonical merge)](../specification/peer-communication/synchronization.md#req-sync-6-0sx5eg)). A failed replay leaves the
canonical view unchanged, so no rollback is needed. Case: [`REQ-SYNC-5-YRPESM.T1.P2`](../specification/peer-communication/synchronization.md#req-sync-5-yrpesm.t1.p2).

**Residual:** the local VM and the storage of an install do not change together ([`FIND-STATE-2-4BH3Y1`](open-findings.md#find-state-2-4bh3y1)).

## Timeout after a restart

<a id="find-timeout-restart-1-sxks4w"></a>

### FIND-TIMEOUT-RESTART-1-SXKS4W

**Defect:** _Open (2026-12-22); accepted known limitation, deferred to the persistence follow-up._ A node that restarted can be unable to
time out the next writer. Found by code reading, not executed. The writer's deadline depends on the calldata post of the
predecessor block. The chain confirms that the predecessor was posted, but not its time, so the node must recover
the post's log:

- The search covers one span of recent blocks, sized by the timeout wait time, or starts at the last block whose events this
  runtime handled (`recoverBlockCalldataAndScheduleValidation` in
  [EventSyncService](../implementation/source/src/stateManager/eventSync/EventSyncService.ts.md)). Storage is in memory, so a restarted runtime has no such mark
  from before the restart.
- When the post is older than that span, the log is not found. `createTimeOutDispute` in
  [ParticipantTimeoutService](../implementation/source/src/stateManager/chainFallback/ParticipantTimeoutService.ts.md) then does not know the deadline, uploads nothing
  and checks again after a short delay, without end.

**Impact:** this node cannot time out a silent writer. A node that holds the post still can. When every remaining node lost
it, the fork stays stalled until another dispute reason applies. No honest writer is timed out wrongly.

**Disposition:** the search span, the retry and the evidence rules stay as they are. Do not infer the deadline from the age of a missing
post. Persisted posts and progress marks close the gap; cover the case in the persistence recovery tests
([`OQ-23-SDBGYB` (SDK restart and recovery semantics)](../implementation/open-questions.md#oq-23-sdbgyb)).
[Persistence follow-up](https://trello.com/c/hbtPxOEG).

## Channel ID reuse after closure

<a id="find-fp-1-89f10z"></a>

### FIND-FP-1-89F10Z

**Open.** Code review identified a lifetime ambiguity in the forged inbound message check. The [contract handler](../implementation/source/contracts/V1/StateChannelDiamondProxy/FraudProofFacet.sol.md) checks the channel ID and looks up inbound evidence. Closure clears deposit history. A later channel with the same ID and signer may therefore expose an honest signer to wrongful slashing for a valid earlier deposit. The reported outcome has not been reproduced.

Ordinary negotiation uses fresh random challenges. Targeted negotiation accepts a selected channel ID. Under [`REQ-FP-2-CH4DA1` (Every block fraud-proof handler is sound)](../specification/disputes/fraud-proofs.md#req-fp-2-ch4da1), verification must establish a real violation. Extend [`REQ-FP-2-CH4DA1.T1`](../specification/disputes/fraud-proofs.md#req-fp-2-ch4da1.t1) in the follow-up to check isolation across channel lifetimes and valid current evidence.

Luka deferred this in plan 41, answer 178. The current PR leaves behavior unchanged. [High-priority follow-up](https://trello.com/c/5LUzTPm4/478-prevent-wrongful-slashing-when-a-closed-channel-id-is-reused) covers verification and the choice between preventing ID reuse and restricting evidence to the original channel lifetime.

## Block of a channel whose opening attempt ended

<a id="find-opening-1-rzh5ka"></a>

### FIND-OPENING-1-RZH5KA

**Resolved (2026-12-22); medium.** An honest peer could be blacklisted for a block of a channel whose opening attempt already ended on this
node.

**Mechanism.** The guard retained a block that arrived while no channel was selected. The selection of the next channel released it to
[BlockQueueManager](../implementation/source/src/stateManager/ingest/BlockQueueManager.ts.md), which judged it as a block of a wrong channel and
blacklisted its sender.

**Resolution.** [WaitForSyncStatusGuard](../implementation/source/src/rpc/network/guards/WaitForSyncStatusGuard.ts.md) drops a block that
arrives while no channel is selected, with no verdict on its sender
([`REQ-BLOCK-PIPE-14-64VHKK` (Blocks before the observed opening)](../specification/block-progression/block-processing.md#req-block-pipe-14-64vhkk)).
A node selects the channel before it signs the opening, so no honest block of a channel that needs its signature exists earlier.

**Residual:** a dishonest sender of such a block is not punished. The block is neither stored nor run.

## Latest read older than a received event

<a id="find-lc-1-dbv7yv"></a>

### FIND-LC-1-DBV7YV

**Open; low.** A read of the latest state made after a channel event can still answer a block older than that event in two cases:

- **Another endpoint delivered the event first.** Only the serving endpoint's own logs raise the block floor
  ([`REQ-LC-1-JT5PKT` (Reads at the latest block, or at the number of the block they would read, are…)](../specification/runtime/light-client.md#req-lc-1-jt5pkt)).
  The serving endpoint's later copy of the log is a duplicate and starts no new handling.
- **The catch-up after a reconnect read the event.** [EventSyncService](../implementation/source/src/stateManager/eventSync/EventSyncService.ts.md)
  reads those logs from the reopened endpoint itself, and they do not raise the floor.

**Impact:** [ChannelJoinService](../implementation/source/src/stateManager/membership/ChannelJoinService.ts.md) reads once per event whether
its join landed. After an older answer it reads again at the next event or when the join authorization expires, so the force-join deadline
can start late. The join itself is not lost. This was found by reading the code and has not been reproduced.

**Disposition:** undecided. The rule that another endpoint never raises the floor is a decision of the engineer and stays as it is.
[Follow-up](https://trello.com/c/upxpGWfS).

## Late event of a channel no longer selected

<a id="find-chainobs-1-v1fgm7"></a>

### FIND-CHAINOBS-1-V1FGM7

**Open; low.** The catch-up after a reconnect stops waiting for its log read when the channel is cleared or replaced, but the read goes on.
Its logs are then still handled, as events of the earlier channel
([StateChannelEventListener](../implementation/source/src/StateChannelEventListener.ts.md),
[EventSyncService](../implementation/source/src/stateManager/eventSync/EventSyncService.ts.md)). The slash handler takes no channel: a slash
of the earlier channel puts that participant on the blocklist while another channel is selected.

**Impact:** a peer slashed in the earlier channel can be cut from the new one. This was found by reading the code and has not been reproduced.
The behavior is older than the block floor and latest-read changes.

**Disposition:** undecided; no change yet.
[Follow-up](https://trello.com/c/upxpGWfS).

## Base fee a local call reads

<a id="find-lc-2-fzc8g1"></a>

### FIND-LC-2-FZC8G1

**Open; low.** A contract that reads the block's base fee gets 0 from the light client and the chain's paid price floor from the endpoint.
[FrontierChainConstants](../implementation/source/src/evm/p2pRuntime/rpcNodes/lightClient/proof/substrate/FrontierChainConstants.ts.md) fixes
the base fee at 0. Since peer3 revision f174359 the base fee is the floor of the paid lane, which moves with the load, and is 0 only while a
free transaction runs. The answer of the local call then differs from the endpoint's, against
[`REQ-LC-1-JT5PKT` (Reads at the latest block, or at the number of the block they would read, are…)](../specification/runtime/light-client.md#req-lc-1-jt5pkt).

**Evidence:** the test `answers the base fee a call reads as the node's block has it` fails on peer3 revision 00401b3: 0 against
1,000,000,000. The test is skipped until the fix, which must unskip it and map it, with the test of the other block values, to [`REQ-LC-1-JT5PKT.T1.P4`](../specification/runtime/light-client.md#req-lc-1-jt5pkt.t1.p4) and
[`REQ-STPROOF-6-CASBQP.T2.P1`](../specification/runtime/storage-proofs.md#req-stproof-6-casbqp.t2.p1).

**Impact:** no contract of this repository or of the poker application reads the base fee.

**Disposition:** Deferred to a separate PR. See the [high-priority Peer3 SDK card](https://trello.com/c/mpyejONR/481-match-peer3s-variable-block-base-fee-in-light-client-calls). Investigate proving the paid price floor from chain state at the requested block.

## Top-up of a member whose exit is not on chain yet

<a id="find-join-exit-1-re2nnc"></a>

### FIND-JOIN-EXIT-1-RE2NNC

**Accepted as intended by Luka.** The chain can accept a countersigned top-up before it receives the exit snapshot, including when the channel has already finalized the voluntary exit. The original concern was that processing the JOIN could seat the member again. This scenario came from code inspection and was not reproduced.

**Disposition:** Both orders are normal behavior. No special exit classification or change is required. [Original card](https://trello.com/c/KxHcucew).

## Clock of several runtimes in one thread

<a id="find-clock-runtimes-1-pbrgah"></a>

### FIND-CLOCK-RUNTIMES-1-PBRGAH

**Open; low.** Only with `RUN_SDK_IN_THREAD: false` and two or more runtimes in one thread; by default each runtime has its own worker thread and its own
[Clock](../implementation/source/src/Clock.ts.md). Runtimes that share one thread share one Clock. It follows the new blocks of the
provider of the runtime that started last. When that runtime closes, no provider feeds the Clock, and the runtimes still alive in the thread keep
its last adjustment until another runtime starts. For them
[`REQ-TIME-7-P2RMVT` (A runtime's estimated chain time follows the blocks it sees arrive)](../specification/protocol-model/time.md#req-time-7-p2rmvt) does not hold.

**Impact:** only a chain that runs ahead of wall time, or a clock that started on an old head and saw no block since, leaves such a runtime
behind. A thread with one runtime is not affected. Found by reading the code, no test.

**Disposition:** deferred. A fix makes the Clock know the provider of every live runtime in its thread and move to another one.
[Follow-up](https://trello.com/c/3U3B8VhW).
