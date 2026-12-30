# Light client report

This report answers the "Benchmark against the current SDK", "Measure time to verified readiness",
"Estimate concurrent subscriber capacity per RPC node", "Explain state freshness" and "Benchmark
fallback strategies before choosing one" sections of the Light Clients card (Trello 399), and its farm
validation section in Farm validation (2026-11-28).

Status: the calls, readiness and first capacity ramps were measured on farm hosts on 2026-11-22 with a
synthetic workload (see Results). Channel flows of real participants were measured on 2026-11-23 to
2026-11-27, and capacity again on 2026-11-25 to 2026-11-27 with a workload taken from those flows
(Channel flows, Capacity with the flows' workload). The fallback strategy was chosen on 2026-11-26.
On 2026-11-27 the event-built mirror was removed, and the flows were measured again (Channel flows).
On 2026-11-28 PR #3 took PR #8's node (`bebaa76`): keys are pushed as the blocks change them, and a
watched key stays watched until its subscription ends. On 2026-12-03 and 2026-12-04 three more farm
runs measured requests per poker hand (Channel flows, Poker hands), the node's capacity with
receive-only peers (Capacity with receive-only peers) and the node's time per block by stage (Node
cost per block); their summaries are in `docs/bench/` and their per-run results in the bench archive. On 2026-12-04 the gate ran with the light
client on (Farm validation, Run of 2026-12-04), the host thread's event loop was measured again (Worker
placement) and the receive-only ramp ran with 9 peer hosts.

## What is compared

- **Current path:** the SDK with the light client off. Chain reads go to the RPC node. Until
  2026-11-27 the event-built mirror answered the local-first and replicated reads; since its removal
  they go to the node as well (`REQ-MIRROR-6-0WSB4V`).
- **Light client path:** the SDK with the light client on against a peer3 node started with
  `--light-client`. Reads at the latest block are answered from the partitions the node pushes, or
  from proofs fetched at the same block, and replicated reads go to the chain
  (`REQ-MIRROR-6-0WSB4V`).

Both paths replay the same blocks and calls. Every light client answer is also compared with the
node's answer pinned to the same block hash (compare mode, `LIGHT_CLIENT_COMPARE_READS`,
`REQ-LC-11-MTCBF9`). Compare mode is off by default and is set with `BENCH_COMPARE=1`, so only a run
that sets it is a correctness run. The cost and capacity runs below did not set it; the correctness
runs are named as such.

## How it is measured

The SDK needs no extra counters for this. The numbers come from outside it:

| Quantity                                                  | Source                                                                                                                                                                                                       |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| RPC requests per method, and requests removed             | the WebSocket proxy between peer and node (`test/fixtures/node/RpcNodeProxy.ts`), path off against path on                                                                                                   |
| Remote simulations                                        | `eth_call` and `eth_estimateGas` requests the proxy forwarded                                                                                                                                                |
| Fallback round trips and keys per call                    | `state_getReadProof` requests the proxy forwarded between one call's start and end, calls issued one at a time                                                                                               |
| Hit rate per call kind                                    | keys a following light client proved, against the keys a light client that follows nothing proved for the same calls                                                                                         |
| Reconnect time                                            | from dropping the peer's socket at the proxy until the light client holds the node's new sync                                                                                                                |
| Calls served from pushed state, with a fallback, by nodes | the provider's `lightClientCounters`                                                                                                                                                                         |
| Push bytes, values changed, proof nodes refreshed         | each push the proxy delivered, and `newNodes` in the provider's `pushedBlockTimings`                                                                                                                         |
| Stage times                                               | `executedAt`, `builtAt`, `sentAt` from the node, `receivedAt`, `verifiedAt` from the peer                                                                                                                    |
| Node CPU, memory, outbound bytes                          | the node process's `/proc` entries on its host, node started with and without `--light-client`                                                                                                               |
| Peer CPU and memory                                       | per call, the peer process's CPU (`process.cpuUsage`); per push, the time the peer's thread spends verifying and applying it; the peer threads' heap after a full collection, and what each added peer costs |
| Backlog and dropped updates                               | at the peers: `sentAt` drifting behind `executedAt`, gaps in pushed block numbers, resubscriptions                                                                                                           |

Stage times compare clocks of two processes, so node and peers run on one host for the readiness
numbers. Capacity runs put the node on its own host.

The node's own cost is measured per path, each in a run of its own on a fresh node
(`BENCH_PATHS=<path> yarn bench:light-client`): the current path against a node without
`--light-client` (`BENCH_NODE_LIGHT_CLIENT=0`), which is today's node; the current path against a
node with it, which shows what recording the touched keys costs the node when nobody subscribes; and
each light client path. The calls of all paths on the same blocks are compared in one run of all
paths on one node. One call set per round leaves the node mostly producing blocks, so the runs that
measure its cost per path raise the calls with `BENCH_CALL_SETS`, the times each path runs the call
set per round. The sets after the first repeat its calls at the same block, so most of their reads
reuse proofs the first set fetched: those runs describe repeated calls, and the first set is
reported apart.

Development runs use a local dev node. Reported numbers come from farm hosts taken out of the test
pool for the run, with their CPU, memory and network stated next to each result.

No pass or fail targets are set. Capacity is reported as the whole ramp: for each subscriber count,
latency by stage (median and p95), backlog, drops, node CPU, memory and outbound bytes, the first
resource to saturate, and the run's duration. A load level counts as sustained when the backlog does
not grow and no update is dropped. Measured numbers and extrapolated estimates are kept apart. The capacity driver is
`scripts/bench/lightClientCapacity.ts` (`yarn bench:light-client:capacity`). A writer writes a
random share of the channels each block and leaves the rest idle. Each simulated peer has a socket
of its own and takes every push through the SDK's `FrontierPushedPartition`, the code the light
client itself runs, and a set share of the peers also proves one key outside its partition at each
block. Peers run in worker threads, whose busy share is reported so that a saturated harness is not
mistaken for a saturated node. With `BENCH_NODE_URL` the driver attaches to a node on another host,
whose CPU and memory are then measured there.

## Fallback strategies

What the light client does today when a call reads state that no push holds: the call waits while the
value is proven by one `state_getReadProof` at the same block, and goes on. It runs once. This is the
card's strategy 1 (prove each missing value as the call reaches it), chosen on 2026-12-24 (Choice, below).
A call makes at most two such requests for storage slots. One that needs a third is left to the node, which
runs it in one request; the call and the slots are logged (`REQ-LC-9-KWXV43`). A call has no time limit.

The other two:

- **Strategy 2:** run the call with placeholders for the missing state, collect every miss that pass
  found, fetch them in one request, and run the call again from the start. A key that only an earlier
  read reveals costs another pass. The light client did this until 2026-12-24.
- **Strategy 3:** send the call to an RPC node for a remote simulation. The current path does exactly
  this for every call, so its cost per call is measured there. A remote result carries no proof: it
  is a trusted answer, not a verified one. The card sends it to another RPC node. The peer3 dev node
  takes no peers, so a second node cannot follow the first and serve the same blocks. The two costs
  are measured apart in the per-path runs instead: the current path alone on a node of its own gives
  the remote simulation's cost on a node that pushes nothing, and a light client path alone gives the
  serving node's push and proof cost (engineer decision, 2026-11-22). In the run of all paths on one
  node, a remote simulation shares the node with the pushes, so its latency there includes that load.

The driver, `scripts/bench/lightClientCalls.ts` (`yarn bench:light-client`), runs the current path
and the light client over one node, on the same blocks and calls, each behind its own
proxy. In the 22 Nov runs it ran both light client strategies; until 2026-12-24 the light client's path was
named `batchPerPass`, and it is `lightClient` since. The calls cover a slot the followed channel holds, a simulated write, a read of another
contract (one slot, four slots known together, eight slots that each name the next; the runs in this report had no
limit of two slot requests, and with it the calls of four and eight slots go to the node), the same
dependent read repeated at the same block, a call without a sender, a call that writes and reverts
with an error message (added after the 22 Nov runs: a revert is compared as `revert:<data>`, and in
compare mode against the node's), and a balance. After the comparison the losing strategies were
removed (Choice, below).

The driver also measures:

- **Call outcomes.** For each light client path: the share of calls answered entirely from pushed
  state, the share that needed a fallback, and, for those, the spread and histogram of the keys and
  round trips each call proved itself. A call that used a proof an earlier call fetched at the same
  block needed a fallback but proved nothing, so it counts at 0.
- **Hit rate.** A fourth path, `cold`, is a light client that follows nothing, so it proves every key
  a call reads. For each call kind, the hit rate of a following path is 1 minus the keys it proved
  divided by the keys the cold path proved. A key one call proved is held for the later calls at the
  same block, on both paths alike, so a key counts at the first call kind of a round that reads it.
- **Transactions over several channels.** With `BENCH_CHANNELS_PER_TX=k` one transaction writes k
  channels, as the state channel manager's `multicall` can. Every channel such a transaction logs
  gets all the keys it touched, so a run with k > 1 against a run with k = 1 shows what that costs
  the followed partition: keys held (the values of its sync), values and proof nodes per push, and
  push bytes.
- **Reconnects.** Every `BENCH_RECONNECT_EVERY` rounds the proxy drops each following path's socket
  and accepts the reconnect at once. Recorded per drop: the time until the light client holds the
  first push after it, whether that push was a sync, and its size. The node's new sync is part of
  its CPU, so the runs that measure the node's cost per path set `BENCH_RECONNECT_EVERY=0`.

### Choice (2026-12-24, reversing 2026-11-26)

Strategy 1 is used since 2026-12-24 (card 482, engineer decision). In poker games the runs strategy 2
repeated took 44 to 69% of the local EVM's time, and calls ran one at a time. A call now runs once, in
an EVM of its own. The cost is one request for each value no push holds, also for values that do not
depend on each other: 19 ms against 9 ms for the 4 keys below. The poker games were not measured again
with this change yet. The measurements in this report were made with strategy 2 unless they name
strategy 1.

The choice of 2026-11-26 was strategy 2, for these reasons. In the 22 Nov calls, keys known together cost strategy 2 one request (4 keys, 9 ms)
against 4 requests (19 ms) for strategy 1; on a chain of 8 slots that each name the next, strategy 1
was 12% faster and spent 26 against 38 ms of peer CPU, because strategy 2 runs the call again. In the
channel flows a steady-state round needed 0.96 to 1.19 requests to the node with the light client on,
0.07 once received blocks stopped reading their commitment, 1.11 after the mirror was removed, and
3.19 with the light client stack in one pull request (Channel flows), so how a miss is fetched
changes little there. Strategy 1 is removed, with its
configuration and its two tests. Strategy 3, the node's own simulation, stays only for what the table
in "RPC methods" below sends to the node (`REQ-LC-23-SBA62Q`). A failure of the light client is fatal, and
the node's answer does not replace the proven one (`REQ-LC-3-W7RRHM`). Gas estimates and calls with a gas limit were
sent to it when this choice was made (2026-11-26) and are answered locally since 3 December 2026. `OQ-SPEC-LC-2-XQ3PR7` item 7 records the choice.

## RPC methods

Which methods the light client answers from proven state and which go to the node
(`REQ-LC-23-SBA62Q`; `docs/spec/specification/runtime/light-client.md` holds the requirement).

| Method                                                                         | Answered from proven state                                                                                                                                                                                                     | Sent to the node when                                                                                                                                                                                              |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `eth_call`                                                                     | at the latest block and at the number of the block it reads at; with a gas limit, fee fields at zero or value; a revert, or a failure whose error name is known (of the invalid opcodes only `0xfe`), with the node's error    | another block or a pending one, a fee above zero, a chain precompile, modexp, the blob base fee, a third request for storage slots no push holds, a gas need within 5% of the limit, an error without a known name |
| `eth_estimateGas`                                                              | of a call, at the proven block, pending included, from the simulation at the chain's prices (intrinsic gas, the EIP-7623 floor, the chain's opcode and precompile prices, the proof size and storage growth its runner counts) | a revert, a creation, a field the simulation does not know, a `gas` cap, modexp, a failure without revert, a sender short of the value, a third request for storage slots no push holds                            |
| `eth_getStorageAt`, `eth_getBalance`, `eth_getCode`, `eth_getTransactionCount` | at the latest block and at the number of the block it reads at                                                                                                                                                                 | another block, a pending one                                                                                                                                                                                       |
| `eth_getBlockByNumber`                                                         | the latest block's header, without its transactions                                                                                                                                                                            | another block, or a block with its transactions                                                                                                                                                                    |
| `eth_blockNumber`                                                              | the number of the block a read of the latest state would be made at                                                                                                                                                            | never, while the serving endpoint serves the light client                                                                                                                                                          |
| `BLOCKHASH` in a call                                                          | from the chain's map of block hashes, 4,096 blocks back, zero for a later block                                                                                                                                                | more than 256 hashes in one read                                                                                                                                                                                   |
| every other method                                                             | never                                                                                                                                                                                                                          | always                                                                                                                                                                                                             |

Measured on the gas test node (2026-12-03, `~/Dev/lc-bench-results/2026-12-03/gas`): the chain-priced simulation
is 0.957 to 0.98 of the receipt's gas used over 20 matched transactions of the channel flows and a poker fleet,
the node's own estimate 1.04 and more. The signers' headroom is 30%.

## State freshness

This section follows one read through the code, from the request to the answer.

**What "latest" means.** A read at the latest block (`eth_call`, `eth_getStorageAt`, `eth_getCode`,
`eth_getBalance`, `eth_getTransactionCount`, `eth_blockNumber` and the block's header) is answered at one block: the newest block that a
subscription on the serving endpoint pushed and the light client accepted. Only the serving
endpoint's pushes count; another endpoint's pushes cannot move the block
(`src/evm/p2pRuntime/rpcNodes/lightClient/LightClient.ts`, `newestPushedBlock`). When no
subscription holds a block, the read waits for the first push.

**How the block and its state root are learned.** Each push carries a Substrate header and the
Ethereum header of that block. The light client hashes the Substrate header, takes its state root,
and checks that the Ethereum header hashes to the Ethereum block hash the header's digest names
(`FrontierPushedPartition.take`). The block values a call reads (number, timestamp, base fee) come
from that Ethereum header. The Substrate header itself is taken on the endpoint's word: no validator
signature is checked, so an endpoint that invents a consistent header and the state under it is not
caught. This is the trust the card allows.

**A peer that is behind.** The read must not be answered below a block floor: the highest block that any
endpoint has shown, in its new heads, the logs it delivered, and the receipts, blocks, logs and block
numbers it answered, a pending block excepted (`LightClientRpcProvider`, `highestSeenBlock`,
`seenBlockNumbers`). A read whose newest pushed block is below the floor waits for that push, without a
time limit (`pushedBlockAtFloor`). An event is handed on only once its block is pushed and verified, so its
handler reads the state the event left (`REQ-LC-25-4X9H5A`). Test:
`hands on a log the serving endpoint delivered, and answers a read made meanwhile, only once the log's block was pushed`.

**A newer head during a call.** The block is fixed when the read starts. The whole read runs
at that block, a call in an EVM and state of its own, and every fallback proof is asked for that block's hash. A push that
arrives during the call is accepted into the partition, but the running read keeps its block: one
read sees one block. The next read starts at the newer block. When the block moves, the state held
for the old block is dropped (`moveTo`).

**When proofs are verified.** At three points.

1. On receipt of a push. Every key the partition holds, pushed now or earlier, is read again from the
   held proof nodes under the new state root, and must equal the value the partition holds. A message
   whose proof fails is fatal. A message out of order is refused, the partition holds nothing, and the
   subscription syncs again (`REQ-LC-7-W8WDN3`). So "apply"
   and "verify" are one step: a push is held only once it has verified
   (`FrontierPushedPartition.take`).
2. When a read reaches a value. The partition decides it from the nodes it already holds
   (`FrontierPushedPartition.decide`). This covers keys the push named and keys whose path the held
   nodes happen to cover.
3. When a fallback proof arrives. `state_getReadProof` at the read's block, verified against that
   block's state root (`FrontierProvenStateReader.read`, `FrontierStorageProofVerifier`,
   `FrontierAccountProofVerifier`).

**Verified data, proven absence and missing evidence.** One check tells them apart:
`SubstrateTrieProof.read`. It walks the key's path from the state root through nodes it holds. A
value at the end of the path is verified data. A path that ends at an empty node, a branch with no
child for the next nibble, or a node whose partial key departs from the key is proven absence:
`null`, which the storage verifier turns into a zero slot. A node on the path that the proof does not
hold throws `StorageProofError`. In the partition that means "undecided", and the key goes to a
fallback request. In a fallback proof it is fatal: the read fails, and the endpoint's answer does not
replace the proven one. A read is never answered from a guess.

**When a pushed proof suffices and when a fallback runs.** A call runs once (`LightClient`, `LocalEvm`).
When it reaches state that is not held, it waits (`LightClientState`): the partitions decide what they
can at the read's block, and what is left is proven in a `state_getReadProof` request at that block. The
run then goes on with the proven value. A call that needs a third request for storage slots goes to the node instead. The read counts as served from pushed state
only if nothing it used came from a fallback proof, including one fetched for an earlier read at the
same block.

**Example.** A followed channel's contract reads an ERC-20 balance it holds: `tokenHolding` of the
test contract `LightClientProbe` reads the holder's address from one of its own slots, then asks an
ERC-20 (`LightClientToken`) for that holder's balance and for its supply. The test is
`reads an ERC-20 balance of a holder the push names, proving the token's account and code, then its balance, then its supply, and proves them again at a later block`
(`test/lightClient/LightClientFollowedChannel.test.ts`, `REQ-LC-9-KWXV43.T1.P12`).

At the first block:

- The caller's account, the followed contract's code and the slot naming the holder are held: the
  channel's transaction wrote that slot, so the push carried it. These reads are verified.
- The call reaches the token, whose account and code the partition does not decide. The call waits while
  one request at the read's block proves both: 2 keys.
- The token's code runs. The balance's key, `keccak256(holder, slot)`, is known only now. One request
  proves the balance, and when the call reaches the supply, another proves that: 1 key each.
- The answer (1,000 of 1,000) equals the node's own `eth_call`, and the read counts as one that needed a
  fallback.

At a later block, after a transfer of 300 that no channel transaction logged, so no push carried it:

- What the first read proved belongs to the earlier block, so it is stale. When the newer push moves
  the light client to the new block, everything held for the earlier one is forgotten (`moveTo`). The
  same requests run again, all for the new block's hash, and the answer is the new balance (700),
  equal to the node's. With the forgetting removed, the test fails.

So an account and its code are proven together, and every other value costs one request, asked for when
the call reaches it, whether or not an earlier read revealed its key. This call makes two requests for
slots, the most a call may make. Stale inputs do not
arise inside one read: the partition's held values are re-proven at every accepted block, and a
fallback proof is asked for the read's own block. Altered and missing inputs are refused by the tests
of `test/unit/FrontierPushedPartition.test.ts`, for example
`refuses a pushed value the proof decides otherwise, and holds nothing until the next sync` and
`leaves to the node what the held proof does not reach`. The version of this example with two slots known together, with
a contract that is not a token, is
`reads the followed contract's slots from the push and proves another contract's account, then each of its slots as the call reaches it`
(`REQ-LC-9-KWXV43.T1.P11`).

## Event coverage

A partition holds only what the transactions that logged the channel's id touched. The contracts
were audited for that on 2026-11-21: every state channel manager function that writes a channel's
storage logs the channel's id, in `topics[1]`, on every path that writes. No gap was found and
nothing was changed. The audit, its scope and its notes are in the
[implementation assessment](spec/audit/implementation.md#event-coverage-of-the-state-channel-manager--2026-11-21).
What it leaves to measurement, the slots only calls read, shows in the hit rate the calls driver
measures.

## Not covered

Where the build departs from the card is listed in
[`OQ-SPEC-LC-2-XQ3PR7`](spec/specification/open-questions.md#oq-spec-lc-2-xq3pr7).

- Collator and full-node import costs: capacity runs against one dev node with interval sealing, not
  a relay-chain network. On a relay-chain network only correctness was checked (Network check
  (2026-11-28)), at 10 subscribers at most.
- The 22 Nov synthetic ramps never missed a step, so their limits (about 35,000 distinct, 43,000
  shared) are extrapolated. The ramps with the flows' workload were run to their first miss.
- The node's own limit is bounded, not measured exactly. With every peer verifying, the shared ramps
  stopped at the peer hosts' limit at 1,800 subscribers (Capacity with the flows' workload). With
  receive-only peers on 9 peer hosts the node sustained 6,000 and missed 8,000 with the peers half
  idle; which part of its send path saturates, and the limit between the two steps, were not measured
  (Capacity with receive-only peers).
- Import by execution: a dev node builds each block in its proposer and never executes an imported
  block, and on the node build of 2026-12-03 an executing import traps (Node cost per block).
- A warm run serves one warm-up flow before the measured one. A node that has served many channels
  for hours, with a manager holding their storage, was not measured.
- The 30% gas headroom under local estimates. The one dispute race test (every honest peer disputing
  the same invalid block) sends uploads that replay a transition, and their limit is the estimate plus
  the manager's replay requirement, so the headroom does not apply. A race of uploads that replay
  nothing, which rely on the headroom alone, has no test: the timed-out-writer dispute that would be
  one is skipped for a known reduction race.

## Results

Measured on 2026-11-22. Node: `zero-fee-node` built from peer3-parachain `b47ecb2` (node PR #3), dev
mode with interval sealing, one block every 2 s. SDK: branch `lc-399-benchmarks` (#613). Hosts: farm
workers testing1 to testing5, each 8 cores of an AMD EPYC 9645, 16 GB, Debian 13, taken out of the
test pool for the runs. The raw `results.json` files are not in the repository: see Where the data is,
at the end of this section.

Limits of these numbers:

- **SDK commit.** The 22 Nov tables (Calls, Pushes and reconnects, Capacity) ran on the light client
  code of `eb075a47e`; no later commit changed it before the write-up at `3f56986c1`. The channel flows
  table names `69332517e`, and the capacity ramps with the flows' workload the commits stated with
  them; where a table does not name one, it ran between 22 and 27 Nov. All of these predate
  `8594d659f` and `0e2344e6f` (28 Nov), which prove a pushed partition's reads from one trie per
  accepted block. Their verify-and-apply times, peer heap and read latencies describe the earlier
  code, and were not measured again. The two later runs (Farm validation, Network check) name theirs.
- **Clocks.** The farm hosts' clocks were synchronised by NTP, which reported agreement within 0.6 ms.
  The offset between hosts was not recorded in any run's results, so that bound was not checked per
  run. Transit and end-to-end times subtract a node timestamp from a peer-host one, and the lag
  thirds order pushes by each peer host's own clock; each carries that error. If the bound holds, it
  is under 3% of the smallest median transit (24 ms).
- **Push bytes.** Sizes and outbound rates come from the JSON of each push's `params`, not from the
  frame as received. The frame adds a 58-byte envelope and up to 4 bytes of WebSocket framing
  (0.8% of an 8.3 KB push), and TCP and IP headers add about 3.5% on top, which these figures leave
  out. They are low by under 5%. The drivers now record the frame's length.

### Correctness

One run of all four paths on the same blocks, with every light client read also asked of the node at
the same block hash (`BENCH_COMPARE=1`, 60 rounds): 540 of 540 reads matched on each light client
path, 0 differed, 0 were not compared. Results agreed across the four paths in every round, and no
error was logged.

### Calls: requests, node CPU and latency

Each path ran alone on a fresh node, 5 times, 30 rounds of 10 call sets (2,700 calls per run, 29
blocks, about 90 s), on testing1. Node CPU is the node process's, over the whole run; mean and
standard deviation of the 5 runs. Reconnects (`BENCH_RECONNECT_EVERY`, default every 10 rounds) and
compare mode were off in these runs, so no reconnect fell inside the node CPU window.

| Path                                                   | Node CPU per run | Requests to the node     | Calls answered locally |
| ------------------------------------------------------ | ---------------- | ------------------------ | ---------------------- |
| Current, node without `--light-client`                 | 2.27 ± 0.16 s    | 2,712 (2,100 `eth_call`) | 0                      |
| Current, node with `--light-client`, nobody subscribed | 2.24 ± 0.12 s    | 2,712                    | 0                      |
| Light client, strategy 2 (`batchPerPass`)              | 1.07 ± 0.04 s    | 434 (420 proofs)         | 2,700                  |
| Light client, strategy 1 (`fetchEachMiss`)             | 1.07 ± 0.04 s    | 524 (510 proofs)         | 2,700                  |
| Light client following nothing (`cold`)                | 2.17 ± 0.13 s    | 5,323 (2,610 proofs)     | 2,700                  |

- Following the channel removed 84% of the requests (2,712 to 434) and 53% of the node's CPU on this
  call mix, with 10 call sets per round: 9 of every 10 sets repeat reads the first set fetched.
  Counting the first set of each round alone (270 calls per run, from the recorded `set` field, mean
  of 5 runs), strategy 2 made 422.8 requests and strategy 1 made 511.0, against 271.2 on the current
  path: 56% and 88% more, not fewer. The later sets (2,430 calls) made 2.2 and 2.0 requests against
  2,432.2. The cold path made 995.4 in the first set and 4,322.6 later. The node's CPU is one figure per
  run, so it cannot be cut per set. Recording what transactions touch costs the node nothing measurable while nobody
  subscribes (2.24 against 2.27 s).
- A light client that holds no partition costs the node as much as the current path: its proofs
  replace the calls.
- The share of calls served entirely from pushed state is 44% (240 of 540) on this mix, and the per-key
  hit rate 42%. Both are properties of the synthetic mix, 4 of whose 9 call kinds read only the
  followed channel: every read of the channel's own state came from the push (hit rate 1.0), reads of
  other contracts from proofs (hit rate 0.08 to 0.25). The real share needs S5.0.
- The hit rate counts the environment key (the current Ethereum block key) as a key like the others.
  A following light client holds it once per block, while the cold path proved it on each call: 420
  of the cold path's 1,980 proved keys. Without it the overall rate is 27% (1,560 cold keys), the
  three kinds of reads of other contracts score 0.0 instead of 0.08 to 0.25, and the call without a
  sender 0.5 instead of 0.67. The in-partition kinds stay at 1.0. These are re-cut from the recorded
  keys of the 60-round comparison run.

Latency per call kind, first call set of each round (nothing held yet at that block), 5 runs pooled,
150 calls per cell: median / p95, and requests per call.

| Call                                           | Current (remote, strategy 3) | Strategy 2       | Strategy 1        |
| ---------------------------------------------- | ---------------------------- | ---------------- | ----------------- |
| Slot of the followed channel                   | 3.2 / 4.4 ms, 1              | 2.0 / 3.2 ms, 0  | 1.9 / 3.3 ms, 0   |
| Call reading the followed channel              | 3.6 / 4.6 ms, 1              | 4.4 / 5.9 ms, 0  | 4.3 / 5.6 ms, 0   |
| Simulated write to the followed channel        | 4.1 / 5.7 ms, 1              | 2.6 / 4.1 ms, 0  | 2.3 / 4.1 ms, 0   |
| Another contract, 1 slot                       | 3.8 / 4.8 ms, 1              | 14 / 55 ms, 2    | 13 / 56 ms, 2     |
| Another contract, 4 slots known together       | 3.7 / 4.7 ms, 1              | 9.1 / 11.9 ms, 1 | 18.7 / 23.1 ms, 4 |
| Another contract, 8 slots each naming the next | 3.5 / 4.3 ms, 1              | 101 / 116 ms, 10 | 89 / 97 ms, 10    |
| The same 8-slot call again at the block        | 3.4 / 4.4 ms, 1              | 2.2 / 3.0 ms, 0  | 2.3 / 2.9 ms, 0   |
| Call without a sender                          | 3.2 / 4.1 ms, 1              | 6.8 / 9.0 ms, 1  | 6.2 / 7.8 ms, 1   |
| Balance of the sender                          | 2.8 / 3.5 ms, 1              | 1.3 / 1.5 ms, 0  | 1.3 / 1.5 ms, 0   |

What this says about the strategies, with the node on the same host, where a remote call took about
3.5 ms:

- Reads the push holds are answered locally as fast as or faster than a remote call, with no request.
- Keys known together favour strategy 2 (one request for 4 keys, 9 ms) over strategy 1 (4 requests,
  19 ms). Keys that each name the next cost both one request per step; strategy 1 is 12% faster there
  because it does not run the call again.
- A remote simulation (strategy 3) answers every call in one request of about 3.5 ms, but its answer
  is the node's word, not verified, and it is the node CPU the light client exists to save.
- Over the whole mix, strategies 1 and 2 cost the same node CPU (1.07 s); they differ only in requests
  (524 against 434) and in which call kinds they make slower.

Peer work and bytes per call, from the same calls: the peer's CPU (median / p95) and the bytes the
call's requests and replies carried. The peer's CPU is the driver process's during the call, so it
also holds the proxy forwarding the call's requests and any push that arrived meanwhile.

| Call                                           | Current             | Strategy 2              | Strategy 1              |
| ---------------------------------------------- | ------------------- | ----------------------- | ----------------------- |
| Slot of the followed channel                   | 0.8 / 3.5 ms, 231 B | 1.0 / 4.0 ms, 0 B       | 0.9 / 3.6 ms, 0 B       |
| Call reading the followed channel              | 0.7 / 4.5 ms, 352 B | 3.5 / 7.6 ms, 0 B       | 3.3 / 7.4 ms, 0 B       |
| Simulated write to the followed channel        | 1.5 / 4.7 ms, 480 B | 1.6 / 8.7 ms, 0 B       | 1.3 / 5.8 ms, 0 B       |
| Another contract, 1 slot                       | 1.4 / 4.2 ms, 360 B | 9.9 / 19.1 ms, 14.1 KB  | 9.1 / 16.9 ms, 14.1 KB  |
| Another contract, 4 slots known together       | 0.9 / 2.3 ms, 680 B | 5.9 / 12.5 ms, 4.2 KB   | 8.9 / 18.3 ms, 11.4 KB  |
| Another contract, 8 slots each naming the next | 0.8 / 2.6 ms, 296 B | 38.0 / 56.1 ms, 36.9 KB | 26.3 / 39.7 ms, 36.9 KB |
| The same 8-slot call again at the block        | 0.7 / 2.2 ms, 296 B | 1.2 / 4.2 ms, 0 B       | 1.3 / 2.1 ms, 0 B       |
| Call without a sender                          | 0.6 / 1.7 ms, 300 B | 3.6 / 8.0 ms, 4.1 KB    | 2.8 / 7.5 ms, 4.1 KB    |
| Balance of the sender                          | 0.5 / 1.2 ms, 178 B | 0.3 / 0.5 ms, 0 B       | 0.2 / 0.5 ms, 0 B       |

- The light client moves work from the node to the peer. Over a whole run (2,700 calls, 29 blocks)
  the node saved 1.20 s of CPU (2.27 against 1.07 s: about 41 ms per block, 0.44 ms per call), and the
  peer spent 4.71 s (strategy 2) or 4.23 s (strategy 1) against 2.25 s on the current path.
- Running the call again is strategy 2's cost: on the 8-slot chain it took 38 ms of peer CPU against
  26 ms for strategy 1. Fetching keys known together one by one is strategy 1's: 8.9 against 5.9 ms,
  and 11.4 against 4.2 KB.
- Missing keys per call that needed a fallback, 5 runs (7,500 such calls of 13,500 on each light
  client path): 6,900 proved nothing themselves, because an earlier call at the same block had
  fetched what they read; 150 each proved 1, 3, 4 and 11 keys. Round trips per such call: strategy 2
  0 (6,900), 1 (300), 2 (150), 10 (150); strategy 1 0 (6,900), 1, 2, 4 and 10 (150 each). So 600 of
  13,500 calls (4.4%) fetched a proof of their own; the rest of the 56% needing a fallback read
  proofs fetched earlier at the block.

### Pushes and reconnects

From the comparison run (one followed channel, 4 channels written per round):

- A push carried 2 values and 15 new proof nodes at the median (25 at p95), 8.3 KB. Blocks whose
  partition values stayed unchanged while their proof path moved are not isolated in these runs: the
  drivers counted a push as unchanged only when it carried no value at all, and every push also
  carries the account of whoever sent the block's transactions, whose nonce changes with each one. The
  drivers now count the followed contract's slots instead (`contractValueCount` in
  `scripts/bench/benchUtils.ts`, reported as `unchangedValuesWithNewProofNodes` against
  `changedValues`); the measurement comes with the next farm runs.
- Stages, median: the node built a push in 2 ms, dispatched it in under 1 ms, transit took 1 ms, the
  peer verified and applied it in 2 ms; 5 ms from the end of the block's execution to verified.
- Reconnect, from dropping the socket until the light client held the node's new sync: 302 ms median,
  307 ms max (6 drops per path), the sync carrying the partition's 7 values. The provider waits 250 ms
  (`RECONNECT_INITIAL_DELAY_MS`) before its first reconnect attempt, so without that wait the median
  is 52 ms and the max 57 ms (from the 12 recorded times, 300 to 307 ms). The driver records the net
  time as its own field from now on. Drops come every 10 rounds by default
  (`BENCH_RECONNECT_EVERY=10`), which this run used; they fall inside a run's node CPU window, and
  the cost runs above turned them off.
- One transaction writing 4 channels (`BENCH_CHANNELS_PER_TX=4`, as a multicall over channels does):
  the followed partition held 13 values instead of 7, a push carried 5 values and 17 new proof nodes
  (34 at p95) and 9.4 KB instead of 8.3 KB, and a reconnect took 259 ms (9 ms without the 250 ms
  wait).

### Capacity

The node ran on testing1 with its RPC open on port 9944 only to the peer hosts (a firewall allowlist).
Simulated peers ran on testing2 to testing5, 8 threads per host, each peer with a socket of its own,
verifying and applying every push with the SDK's `FrontierPushedPartition`. The ramp driver ran
elsewhere and started the peers over ssh. Each step ran 60 s after a 10 s warm-up. 10% of peers also
proved one key outside their partition at each block. Node CPU and memory are per-minute samples of
the node process taken during the step, so they are approximate. The driver samples a node only on
its own host, so these samples were taken by hand on testing1 (`farm/cap/samples.txt` and
`samples-push.txt`).

Shared partitions: 20 channels, half written each block, so up to 1,600 peers followed one
partition.

| Subscribers | Peer hosts | Delivered          | End to end median / p95 / max | Out of the node | Node CPU (1 core = 100%) | Node memory | Busiest peer thread |
| ----------- | ---------- | ------------------ | ----------------------------- | --------------- | ------------------------ | ----------- | ------------------- |
| 3,200       | 3          | 96,000 of 96,000   | 122 / 246 / 371 ms            | 13 MB/s         | 20-30%                   | 0.6 GB      | 12%                 |
| 6,400       | 3          | 192,000 of 192,000 | 224 / 430 / 711 ms            | 26 MB/s         | about 40%                | 0.9 GB      | 23%                 |
| 12,800      | 3          | 384,000 of 384,000 | 442 / 833 / 1,265 ms          | 51 MB/s         | about 80%                | 1.0 GB      | 45%                 |
| 19,200      | 3          | 595,200 of 595,200 | 667 / 1,252 / 1,644 ms        | 78 MB/s         | about 110%               | 1.2 GB      | 68%                 |
| 25,600      | 4          | 768,000 of 768,000 | 642 / 1,212 / 1,679 ms        | 101 MB/s        | about 160%               | 1.8 GB      | 66%                 |
| 32,000      | 4          | 960,000 of 960,000 | 790 / 1,482 / 2,036 ms        | 125 MB/s        | about 170%               | 1.9 GB      | 80%                 |

Distinct partitions: one channel per peer (up to 20,000 channels), about 20 written each block, so
almost every partition is idle in a given block.

| Subscribers | Delivered          | End to end median / p95 / max | Node builds the push | Out of the node | Node CPU   | Node memory | Busiest peer thread |
| ----------- | ------------------ | ----------------------------- | -------------------- | --------------- | ---------- | ----------- | ------------------- |
| 1,000       | 30,000 of 30,000   | 97 / 138 / 218 ms             | 59 ms                | 5 MB/s          | about 20%  | 0.6 GB      | 4%                  |
| 2,000       | 60,000 of 60,000   | 180 / 258 / 374 ms            | 112 ms               | 10 MB/s         | 15-25%     | 0.7 GB      | 7%                  |
| 4,000       | 120,000 of 120,000 | 350 / 488 / 656 ms            | 213 ms               | 21 MB/s         | about 35%  | 1.4 GB      | 14%                 |
| 8,000       | 240,000 of 240,000 | 674 / 919 / 1,189 ms          | 418 ms               | 41 MB/s         | about 55%  | 2.1 GB      | 27%                 |
| 12,000      | 360,000 of 360,000 | 1,038 / 1,391 / 1,754 ms      | 654 ms               | 60 MB/s         | about 110% | 2.2 GB      | 40%                 |
| 16,000      | 480,000 of 480,000 | 1,390 / 1,842 / 2,243 ms      | 880 ms               | 81 MB/s         | about 140% | 2.6 GB      | 51%                 |
| 20,000      | 600,000 of 600,000 | 1,761 / 2,331 / 2,746 ms      | 1,133 ms             | 99 MB/s         | about 170% | 3.9 GB      | 67%                 |

Measured, both ramps: every step was sustained. No push was missing, skipped or refused, no
subscription ended, every peer opened, and the lag of a step's last third was within a few ms of its
first third. The largest measured counts are 32,000 subscribers on shared partitions and 20,000 on
distinct ones. At 20,000 distinct partitions the p95 is above the 2 s block time: the slowest 5% of
peers hold a block more than one block late, without falling further behind.

Stages per step, median / p95 in ms. Proofs delivered is pushes per second, one push per peer per
block, each carrying its proof. Verify and apply is the time a peer's thread spent on one push, so it
is the peer's CPU per block for keeping its partition. The slowest peer is the one with the highest
median end to end in the step. Initial sync is from opening the subscription to the first verified
sync, with all of a step's new peers opening at once; Peers opened is how many that was (the
step's subscribers less the previous step's). Fallback is one proof of a key outside the
partition, read by 10% of peers at each block.

Shared partitions:

| Subscribers | Peers opened | Proofs delivered | Build | Dispatch  | Transit   | Verify and apply | Slowest peer end to end | Initial sync  | Fallback  |
| ----------- | ------------ | ---------------- | ----- | --------- | --------- | ---------------- | ----------------------- | ------------- | --------- |
| 3,200       | 3,200        | 1,600/s          | 3 / 6 | 31 / 62   | 84 / 189  | 1.2 / 2.8        | 243 / 282               | 208 / 374     | 49 / 145  |
| 6,400       | 3,200        | 3,200/s          | 3 / 5 | 67 / 134  | 148 / 309 | 1.2 / 2.5        | 460 / 539               | 269 / 807     | 77 / 232  |
| 12,800      | 6,400        | 6,400/s          | 3 / 7 | 135 / 281 | 294 / 587 | 1.2 / 2.6        | 927 / 1,041             | 364 / 1,223   | 142 / 439 |
| 19,200      | 6,400        | 9,600/s          | 3 / 7 | 178 / 412 | 466 / 904 | 1.2 / 2.6        | 1,357 / 1,515           | 645 / 2,024   | 213 / 686 |
| 25,600      | 25,600       | 12,800/s         | 3 / 7 | 235 / 553 | 370 / 769 | 1.2 / 2.5        | 1,316 / 1,486           | 2,220 / 3,755 | 173 / 572 |
| 32,000      | 6,400        | 16,000/s         | 3 / 5 | 305 / 685 | 451 / 888 | 1.1 / 2.5        | 1,598 / 1,970           | 391 / 1,561   | 206 / 659 |

Distinct partitions:

| Subscribers | Peers opened | Proofs delivered | Build         | Dispatch  | Transit   | Verify and apply | Slowest peer end to end | Initial sync  | Fallback  |
| ----------- | ------------ | ---------------- | ------------- | --------- | --------- | ---------------- | ----------------------- | ------------- | --------- |
| 1,000       | 1,000        | 500/s            | 59 / 68       | 10 / 20   | 24 / 59   | 1.6 / 3.5        | 133 / 164               | 91 / 223      | 12 / 43   |
| 2,000       | 1,000        | 1,000/s          | 112 / 127     | 16 / 33   | 50 / 118  | 1.6 / 3.5        | 254 / 323               | 118 / 193     | 28 / 89   |
| 4,000       | 2,000        | 2,000/s          | 213 / 240     | 33 / 67   | 97 / 210  | 1.6 / 3.2        | 499 / 569               | 173 / 335     | 55 / 164  |
| 8,000       | 4,000        | 4,000/s          | 418 / 473     | 73 / 161  | 174 / 352 | 1.6 / 3.0        | 966 / 1,048             | 344 / 644     | 87 / 272  |
| 12,000      | 12,000       | 6,000/s          | 654 / 726     | 110 / 229 | 264 / 520 | 1.5 / 3.0        | 1,455 / 1,615           | 1,211 / 2,344 | 124 / 400 |
| 16,000      | 4,000        | 8,000/s          | 880 / 1,004   | 154 / 327 | 337 / 653 | 1.5 / 3.0        | 1,917 / 2,091           | 498 / 2,163   | 157 / 496 |
| 20,000      | 4,000        | 10,000/s         | 1,133 / 1,253 | 204 / 434 | 415 / 793 | 1.6 / 3.0        | 2,501 / 2,659           | 2,008 / 3,907 | 189 / 601 |

- A peer's cost per block does not grow with the subscribers: 1.1 to 1.6 ms to verify and apply a
  push of about 9 KB (shared) or 11 KB (distinct) carrying 13 to 14 new proof nodes at the median.
  No fallback read failed.
- The slowest peer is late by dispatch and transit, not by its own work: its dispatch and transit
  are about twice the median peer's, its verify and apply time the same.
- A peer's heap, after a full collection, was 26 to 31 KB per subscriber at 8,000 subscribers and
  more. Below that the figure scatters (3 to 74 KB) and is not used.
- Initial sync follows the peers opened at once rather than the subscriber total, so the rows are not
  one peer's readiness: 2,220 ms when 25,600 opened together, 391 ms when 6,400 did at 32,000, and 1,211
  ms for 12,000 against 498 for 4,000. The 20,000 distinct step is the exception: 4,000 opened and
  the median was 2,008 ms, against 498 ms for 4,000 at 16,000; the data does not say why.

Where the time goes: the node's CPU stayed under 2 of 8 cores (about 170% at 32,000). Its outbound
push traffic reached 125 MB/s, 1 Gbit/s of payload before framing. testing1's link speed was not
recorded. A 1 Gbit/s link carries about 118 MB/s of payload at most, so the link was faster than
that, but how close it came to saturating is unknown, and the extrapolated limits below assume the
network was not the limit. End-to-end time grows in proportion to the subscribers, in two places:

- Building a push grows with the number of distinct partitions, about 0.057 ms each, because the node
  measured here proved every subscribed key at each block, idle partitions included. PR #8's node
  pushes each block's writes instead (`OQ-SPEC-LC-1-VKHDPN` item 9, and PR #8's node below).
  With 20 shared partitions it stays at 3 ms.
- Dispatch grows with the number of sockets: the node sends a block's pushes one subscriber after
  another, 0.009 to 0.011 ms each (median dispatch divided by the subscribers). Transit grows too,
  but it is not only the network: `receivedAt` is stamped when the peer thread's event loop reaches
  the push, so transit includes the time a push waited behind others on that thread. With a fourth
  peer host the median transit at 25,600 was 370 ms, against 466 ms at 19,200 on three hosts. Only
  dispatch is charged to the node; transit is network plus harness, and the two are not separated
  here.

Estimated, not measured: on that node, building alone would take the whole 2 s block time at about 35,000 distinct
partitions, and from there the node falls behind whatever the subscribers. On shared partitions the
p95 would pass the block time at about 43,000 subscribers. Both are linear extrapolations of the
tables above; no step at those counts was run, because the peer hosts were the limit: 80% busy at
32,000. Node memory grows by about 190 KB per distinct partition, so 35,000 would need about 7 GB.

What limited the measurement, not the node: one peer host through an ssh tunnel stopped at 3,200
subscribers (the tunnel's file limit, then its single `sshd` process), and three peer hosts were 95%
busy at 25,600, which added a third to the latency (913 against 642 ms median, the four-host run).
The node's own `--rpc-max-connections` (100 by default) was raised to 50,000 for these runs.

The workload is synthetic: a writer contract and one key per partition write. Real channel flows,
whose partitions hold more keys, would make each push larger and each build longer.

### Channel flows

Measured on testing1 (8 cores of an AMD EPYC 9645, 16 GB) on 2026-11-25 to 2026-11-30, and on a
development machine where stated. Driver: `scripts/bench/lightClientFlows.ts`
(`yarn bench:light-client:flows`). Each flow is a test of the SDK's own suite: three participants run
a channel on a peer3 node started for that one flow, so every run is a cold start for the node and
the peers. Requests are everything the proxy forwarded to the node, summed over the flow's peers,
median of 3 runs with min-max. The table is the SDK with the light client stack in one pull request
and the head read from the serving node's push (`a8a1dcd6a`, 2026-11-30), off and on, against node
`cd6e503` for both.

| Flow             | Off           | On            | On against off |
| ---------------- | ------------- | ------------- | -------------- |
| transitions      | 127           | 101 (98-105)  | -20%           |
| steadyState      | 397           | 128 (117-145) | -68%           |
| snapshot         | 104           | 128 (125-128) | +23%           |
| deposit          | 132 (130-134) | 165 (160-166) | +25%           |
| leaveAndWithdraw | 96            | 133 (131-135) | +39%           |
| rejoin           | 133 (131-137) | 153 (151-155) | +15%           |
| dispute          | 499 (493-499) | 395 (391-398) | -21%           |

With the light client off, each received block's ingest checks go to the chain since the mirror was
removed (`REQ-MIRROR-6-0WSB4V`), so the flows with many blocks (transitions, steadyState, dispute)
cost fewer requests with the light client on. The flows that mostly join, deposit or leave cost 15
to 39% more. They are short: a peer lives 3 to 20 s in them, 2 to 10 blocks. In that time the light
client pays its start-up and gains little:

- Each peer's 4 start-up reads (`P2pRuntimeHostRoot`: the protocol times, the gas limit, the replay gas
  and the participant limit) cost 17 to 22 proof requests and 4 header requests, against 4 calls off
  (measured on 2026-11-25).
- A key's first read is proven by a read proof, and it is watched only when read again
  (`REQ-LC-12-VPAAP0`), so a short flow pays a proof for most keys it reads.
- The first push of a new channel's subscription was empty in 5 of the 6 flows measured on 2026-11-23:
  the channel has no transaction yet when the peer subscribes.

**Steady state.** `steadyState` runs the `transitions` flow with 9 more rounds of the channel, so
(steadyState - transitions) / 9 is the cost of one round once the peers follow their channel. Mean of
the 3 repeat pairs, requests per round:

| SDK                                                | Node      | Where               | Cold                        | Warm                    |
| -------------------------------------------------- | --------- | ------------------- | --------------------------- | ----------------------- |
| light client off                                   | `6bf84b6` | testing1            | 6.04                        |                         |
| on, before watched keys (`66daf0585`)              | `6bf84b6` | testing1            | 3.44                        |                         |
| on, watched keys (`69332517e`)                     | `6bf84b6` | testing1            | 1.19 and 0.96               | 1.67                    |
| on, watched keys (`69332517e`)                     | `6bf84b6` | development machine | 0.89                        | 2.33                    |
| on, no commitment read when in time (`9482cd7d3`)  | `827ca0d` | testing1            | 0.07 (0.22, -0.22, 0.22)    | 0 (-0.33, 0, 0)         |
| light client off, mirror removed (`e38c97420`)     | `827ca0d` | testing1            | 30.4 (30.7, 30.4, 30.0)     |                         |
| on, mirror removed (`e38c97420`)                   | `827ca0d` | testing1            | 1.11 (0.89, 1.22, 1.22)     | 2.15 (3.22, 2.44, 0.78) |
| light client off, stack in one PR (`7f8cd31cb`)    | `cd6e503` | testing1            | 36.0 (35.6, 36.2, 36.2)     |                         |
| on, stack in one PR (`7f8cd31cb`)                  | `cd6e503` | testing1            | 9.04 (9.44, 8.56, 9.11)     | 9.41 (9.89, 10.0, 8.33) |
| light client off, head from the push (`a8a1dcd6a`) | `cd6e503` | testing1            | 30.0 (30.0, 30.0, 30.0)     |                         |
| on, head from the push (`a8a1dcd6a`)               | `cd6e503` | testing1            | 3.19 (4.89, 2.11, 2.56)     | 3.00 (2.89, 3.11, 3.00) |
| light client off, rounds 13 to 42 (`9e8799b6d`)    | `cd6e503` | testing1            | 30.34 (30.17, 30.23, 30.63) |                         |
| on, rounds 13 to 42 (`9e8799b6d`)                  | `cd6e503` | testing1            | 1.69 (1.73, 1.63, 1.70)     | 1.56 (1.97, 1.30, 1.40) |

The last two rows compare `longSteadyState`, the 12-round flow with 30 more rounds (42 in all),
with `steadyState`: (longSteadyState - steadyState) / 30. Both flows pay the watch calls a peer
makes once per key, so the difference is a round of a peer that has followed its channel for 12
rounds already. Those 30 rounds made no watch call. A round with the light client on was 1.60 read
proofs and 0.10 `eth_blockNumber` cold (1.38 and 0.11 warm, with 0.08 calls left to the node); off it
was 30.24 chain calls. All 18 runs passed, with no failed read, refused push or restarted
subscription; the light client left 11 reads to the node in 4 of the 6 42-round runs with it on.

Warm runs a warm-up flow on the same node before the measured one, so the node has served other
peers and the state channel manager holds more storage. Warm cost more per round than cold (1.67
against 0.96) because of one read: validating each received block read the block's calldata
commitment on chain, a key that is never written, and with more manager storage that read needed the
node more often (cold 6 to 16 of 72 such reads per run, warm 23 to 29, five runs each). Since
`03b28d3ec` a block received in time does not make that read at all (`REQ-BLOCK-PIPE-8-N529VH`). On
testing1 a round then cost 0.07 cold and nothing warm: the pairs differ by 0 to 3 requests, within the
spread between repeats of one flow (transitions 88 to 93). The 9 extra rounds add no watch call either:
steadyState made 39 in every run, transitions 39 to 42.

Removing the event-built mirror (`e38c97420`, 2026-11-27) moved three checks of each received block
from the local mirror to the chain: whether its fork is disputed, the previous block's calldata
commitment, and the timestamp check (`REQ-MIRROR-6-0WSB4V`). With the light client off they cost 220,
70 and 72 calls per steadyState run, and a round costs 30.4 requests against 6.04. With it on, the
disputed-fork key is held, but the timestamp check reads the previous block's commitment slot (the
chain's `hasInvalidTimestamp` reads it too), a new key at every height. In these runs every first
read was watched, so that was one watch call per block (steadyState made 63 to 65 watch calls against
53 to 56 in transitions, and a round cost 1.11 cold and 2.15 warm), and the watched set grew by one
key per block toward the node's cap of 10,000 keys per subscription. Since the fix for that, a key is
watched only when it is read again at a later block; a first read, such as the per-height commitment
slot, is proven by a plain read proof (`state_getReadProof`), and keys read once are remembered for
the last 64 blocks (`REQ-LC-12-VPAAP0`). Per-height slots then add no watched key and no watch call.

On 2026-11-30 the flows ran again with the light client stack in one pull request (`7f8cd31cb`, node
`cd6e503`). A round cost 36.0 requests off and 9.04 on, more than the 30.4 and 1.11 before, for two
reasons:

- **A head read per received block.** The commitment read and the chain's timestamp check of each
  received block read at one block (`90fd5ad1a`), and that block came from `eth_blockNumber`: 6
  requests per round, off and on (2 received blocks for each of the 3 peers).
- **Read proofs instead of watch calls.** The per-height commitment slot is now proven on its first
  read: 1.52 read proofs per round, where 2026-11-27 made 1.0 watch call. Keys read a second time are
  watched once: steadyState made 21 to 24 watch calls against 8 or 9 in transitions. These are
  manager routes and config slots, the peer's own account and the zero-address account, each watched
  for the first time. They are a one-time cost spread over the 9 rounds, not a cost of every round.

Since `a8a1dcd6a` that block is the head the serving node pushed on its own socket
(`REQ-MIRROR-6-0WSB4V`), and a peer asks the node only when it holds no head from it. A steadyState run
then made 3 or 4 `eth_blockNumber` calls instead of 75, and a round cost 30.0 off, 3.19 cold and 3.00
warm on. Of the 3.19, 1.78 are read proofs and 1.33 the one-time watch calls. The off round is the
30 chain calls of the three ingest checks.

**Correctness.** Every flow ran once more in compare mode, where each read the light client answered
was also asked of the node at the same block: 900 of 900 matched on 2026-11-25, 907 of 907 on
2026-11-26, 895 of 895 warm, 1,576 of 1,576 on 2026-11-27 (778 cold, 798 warm), 2,288 of 2,288 after the mirror removal the
same day (1,156 cold, 1,132 warm), 2,295 of 2,295 with the stack in one pull request (1,140 cold, 1,155
warm) and 2,236 of 2,236 with the head from the push (1,119 cold, 1,117 warm), on 2026-11-30. No read
failed, no push was refused and no subscription restarted in any run. With the head from the push,
the light client left 8 reads to the node over the 77 runs (2 before it), and the node answered them.

**The card's 99%.** Fewer RPC calls by 99% is not reachable in these flows, whatever the light client
does. 13 to 23% of a flow's requests with the light client off must reach a node (measured on
2026-11-23): sending a transaction, its gas estimate and receipt, the nonce at the pending block, and
the subscriptions.
Over a whole cold flow the light client cost more requests before the mirror removal, and still costs
15 to 39% more in the short flows (table above). Steady state is the card's case of repeated calls
once the state is held. On 2026-11-26 the light client removed 98.8% of a round's requests cold and
all of them warm on testing1 (0.07 and 0 left of 6.04 off). 0.07 is the mean of pair differences of
-2 to +2 requests over 9 rounds, so the measurement cannot tell 98.8% from 99% or 100% there. After
the mirror removal a round cost 1.11 cold and 2.15 warm of 30.4 off: 96.3% and 92.9% fewer requests.
With the stack in one pull request and the head from the push it costs 3.19 cold and 3.00 warm of
30.0 off: 89.4% and 90.0% fewer. About 1.3 of those 3 requests are watch calls made once per key and
spread over the flow's 9 rounds. Measured over rounds 13 to 42, after those watch calls, a round
costs 1.69 cold and 1.56 warm of 30.34 off: 94.4% and 94.9% fewer requests. What is left is the read
proof of the commitment slot each new channel height brings (`REQ-LC-12-VPAAP0`).

**Poker hands.** On 2026-12-03 the same question was asked of poker play: poker-contracts' bench
driver (`a93db46`) played 2 tables of 3 bots for 30 hands after 2 warm-up hands, on testing1, against
the published test image of the node (`9b08dff`: PR #3's light client with PRs #9 and #11 and the
poker precompile), SDK `5a8af57c4` with the light client in its own thread. Off and on ran 3 times
each, interleaved. Requests are what the proxy forwarded per hand after the warm-up, counted by a
script kept outside this repository. Median of the 3 runs (min-max):

| Requests per hand    | Off                    | On                  |
| -------------------- | ---------------------- | ------------------- |
| All                  | 255.22 (254.29-255.79) | 17.94 (17.70-20.81) |
| `eth_call`           | 248.98 (248.05-249.70) | 0.41 (0.33-0.54)    |
| `state_getReadProof` | 0                      | 10.87 (10.80-13.56) |
| `eth_blockNumber`    | 6.23 (6.09-6.24)       | 6.67 (6.57-6.72)    |
| Must reach a node    | 0                      | 0                   |

The light client removed 92.97% of a hand's requests, so 99% is not reached on poker hands either.
`eth_blockNumber`, which the light client does not answer and both paths send alike, is 6.67 of the
17.94 left; without it the cut is 95.47%. Most of the rest is read proofs of keys read for the first
time at a block. A hand sends nothing that must reach a node: play is off chain, and the
transactions (opening and joining a table) fall in setup and the warm-up hands. Three more runs in
compare mode asked the node for every light client read at the same block: 15,411, 15,714 and 15,412
reads compared, 0 differed.

### Capacity with the flows' workload

The 22 Nov ramps above wrote one key per partition and watched nothing. On 2026-11-25 to 2026-11-27,
and again on 2026-11-30, the ramps ran with a workload taken from the channel flows on the farm:

| Item                  | Flows (steadyState and transitions, per peer)  | Workload                                   |
| --------------------- | ---------------------------------------------- | ------------------------------------------ |
| Subscriptions         | 2: the channel's and the manager's (no topics) | 2                                          |
| Channel partition     | 110 keys at the push of the channel's open     | 110 keys per channel                       |
| Steady push           | median 0 to 3 keys written, at most 11         | 3 keys per busy channel per block, 20 busy |
| Watched keys at start | 47 to 55                                       | 50, watched after the first message        |
| Peers per channel     | 3                                              | shared ramps 3, distinct ramps 1           |

Node: peer3-parachain `6bf84b6` (2026-11-25 ramps), `827ca0d` (2026-11-26 and 2026-11-27) and
`cd6e503` (2026-11-30), dev mode, one block
every 2 s, on testing1 behind a firewall that admits the peer hosts only. Driver on testing1, peers on
testing2 to testing5. Each step ran 60 s after a 10 s warm-up, and a ramp stopped at its first step
that was not sustained, twice per model. A step is sustained when every push arrived and no watch
failed. The table gives the largest step sustained in both rounds, the largest whose end-to-end p95
stayed within 2 s, and the first step missed.

| Watched set per subscriber                        | Partitions | Sustained | p95 within 2 s | First miss              |
| ------------------------------------------------- | ---------- | --------- | -------------- | ----------------------- |
| 50 keys, and one read proof per block             | distinct   | 1,400     | 1,400          | 1,600 and 1,800         |
| 50 keys, and one read proof per block             | shared     | 1,200     | 1,200          | 1,800 (peer hosts busy) |
| 50 keys, watched again every 65 blocks            | distinct   | 1,000     | 600            | 1,200                   |
| 50 keys, watched again every 65 blocks            | shared     | 1,800     | 1,200          | 2,400 (peer hosts busy) |
| 1,024 keys                                        | distinct   | 150       | 100            | 200                     |
| 1,024 keys                                        | shared     | 100       | 100            | 150                     |
| 50 keys + 96 watched ahead, moved every 16 blocks | distinct   | 400       | 400            | 500 and 600, once each  |
| 50 keys + 96 watched ahead, moved every 16 blocks | shared     | 450       | 450            | 600                     |

**The first two rows are the current model** (2026-11-30: SDK `7f8cd31cb`, the light client stack
merged into one pull request; node `cd6e503`, PR #3's head with PR #8's incremental push). Each
subscriber watches its 50 config keys once and keeps them (the node no longer expires watched keys),
and sends one `state_getReadProof` per block, as a peer proves the per-height commitment slot on its
first read (`REQ-LC-12-VPAAP0`). Both rounds agreed within one step: distinct partitions sustained
1,400 and 1,600 and first missed at 1,600 and 1,800; shared partitions sustained 1,200 and first
missed at 1,800. The peer hosts were the limit: their threads were 82 to 95% busy at 1,400 to 1,600
distinct subscribers and fully busy at every missed step, while building the pushes took a median
95 to 116 ms of the 2 s block. No read proof, watch or push failed in any step. A read proof took a
median 61 to 78 ms at 200 subscribers and 414 to 487 ms at 1,400 to 1,600 (p95 1.13 to 1.36 s).
Against PR #8's ramps without read proofs (below), the read proof costs about one step of 200 on
distinct partitions and nothing measurable on shared ones.

On the node of 2026-11-25 (`6bf84b6`), distinct partitions sustained 1,100 with 50 watched keys, about
18 times lower than the 22 Nov ramp (20,000), because a push then carried a partition of 110 keys
with 3 of them written, and the node built and sent each subscriber's push one after another on a
single thread. At 1,100 distinct subscribers building the pushes took 1.77 s of the 2 s block
(p95 1.97 s); with 1,024 watched keys each subscriber's push re-proved all of them, about 12 ms per
subscriber and a 92 KB watch push.

Before 2026-11-26 every received block made one commitment read, a key never
written, and each such key stayed watched, so a long-running peer filled the 1,024 keys that node allowed per subscription (fifth
and sixth rows). Watching the commitments of the next 32 heights ahead kept them bounded (last two
rows) but cost about 60% of the node's capacity, and was removed when the read itself was removed:
a block received in time no longer reads its commitment (`REQ-BLOCK-PIPE-8-N529VH`), and watched keys
expired 64 blocks after the last watch that named them (`--light-client-watched-key-blocks`, node `827ca0d`).
On 2026-11-28 that expiry was reverted for PR #8's model (`bebaa76`): a watched key stays watched until
its subscription ends, up to 10,000 keys per subscription, and the SDK no longer handles expiry.

The third and fourth rows are the expiry model of 2026-11-27 (SDK `9482cd7d3`, driver `b5f627215`, node `827ca0d`): each
subscriber watches its 50 keys again once the node released them, every 65 blocks. Both rounds of
each model gave the same limits, with no failed watch. On distinct partitions the node is the limit:
building the pushes took a median 1.45 to 1.53 s of the 2 s block at 1,000 subscribers and 2.02 to
3.32 s at 1,200, while the peer threads were at most 66% busy. On shared partitions the peer hosts
are the limit: their threads were 98 to 99% busy at 1,800 and fully busy at 2,400, while building
took 1.33 to 1.36 s at 2,400. The steps were 200 apart (distinct) and 600 apart (shared), so 1,000
against the 1,100 of 2026-11-25 is within one step. In the first distinct round each step first
set up 200 new channels, about 50 blocks, and every watch-again fell in that setup, outside the
measured window; the second round reused the channels and counted 200 to 400 watches per step, at
the same limits.

For 10,000 players in channels of 3 (the shared rows), the current model's 1,200 subscribers per node
gives at most 9 nodes, with the p95 within 2 s. That figure is the four peer hosts' limit, not the
node's: building the pushes took a median 64 to 67 ms at 1,800 shared subscribers, so the node needs more
peer hosts than testing2 to testing5 to find its own.

**PR #8's node.** On 2026-11-27 the same ramps ran against PR #8 (`ace9bb2`, the light client code PR #3 has carried since 2026-11-28, with main merged in at `cd6e503`),
which pushes each block's changes instead of proving every held key again. Building the pushes took
a median 76 ms per block at 1,000 distinct subscribers (1,454 to 1,528 ms on `827ca0d`) and at most
126 ms in any step. Distinct partitions then sustained 1,600 subscribers with the p95 within 2 s and
first missed at 1,800; shared partitions sustained 1,200 and 1,800 in the two rounds and first
missed at 1,800 and 2,400. In every ramp the peer hosts, not the node, were the limit: their threads
were 92% busy at 1,600 and fully busy at every missed step. The node's own limit is above these
numbers and needs more peer hosts than testing2 to testing5 to measure. No push was refused and no
watch failed in a sustained step.

Measured with the farm drained of tests; results, logs and scripts are kept outside the repository
with the bench notes of 2026-11-25 to 2026-11-27 and 2026-11-30.

### Capacity with receive-only peers

In the ramps above every peer verified and applied every push, and the peer hosts were the limit.
To look for the node's own limit, 1 peer in 20 verifies and applies its pushes
(`BENCH_VERIFY_FRACTION=0.05`) and the others only receive them. The workload is otherwise the
current model above on shared partitions: 3 peers per channel, 110 keys per partition, 3 writes on
each of 20 busy channels per block, 50 watched keys and one read proof per peer per block. Node on
testing1, peers on testing2 to testing5 with 8 threads each, steps of 60 s after a 10 s warm-up.

On 2026-11-30 (node `cd6e503`) both shared rounds sustained 6,000 subscribers and missed 9,000, and
distinct partitions sustained 6,000 and missed 8,000. On 2026-12-04 the same workload ran against the
node of the published test image (`9b08dff`), SDK `f7947b023`, with the peers as before against lean
peers (`BENCH_LEAN_PEERS=1`: a receive-only peer reads the fields the report needs from the push's
text instead of parsing its JSON), 3 rounds each, interleaved, on one chain of 5,334 channels. Then
lean peers ramped from 3,000 until the first miss. Delivered is summed over the rounds, max is the
largest of the rounds, and the other figures are the median of the rounds' figures:

| Subscribers | Peers         | Delivered          | End to end median / p95 / max | Peer host CPU mean / max | Busiest peer thread | Node CPU mean / p95 (1 core = 100%) |
| ----------- | ------------- | ------------------ | ----------------------------- | ------------------------ | ------------------- | ----------------------------------- |
| 1,200       | as before     | 108,000 of 108,000 | 218 / 348 / 505 ms            | 7 / 8%                   | 18%                 | 43 / 90%                            |
| 1,200       | lean          | 108,000 of 108,000 | 218 / 347 / 472 ms            | 7 / 7%                   | 17%                 | 45 / 91%                            |
| 3,000       | as before     | 270,000 of 270,000 | 491 / 815 / 1,174 ms          | 16 / 18%                 | 40%                 | 103 / 207%                          |
| 3,000       | lean          | 270,000 of 270,000 | 498 / 804 / 1,116 ms          | 15 / 17%                 | 39%                 | 106 / 224%                          |
| 6,000       | as before     | 540,000 of 540,000 | 991 / 1,659 / 4,087 ms        | 33 / 37%                 | 84%                 | 216 / 403%                          |
| 6,000       | lean          | 546,000 of 546,000 | 953 / 1,566 / 6,489 ms        | 31 / 35%                 | 84%                 | 215 / 405%                          |
| 8,000       | lean, 1 round | 212,093 of 240,000 | 2,971 / 18,775 / 60,340 ms    | 46 / 53%                 | 96%                 | 258 / 376%                          |

- Lean peers changed nothing measurable: the same pushes arrived at the same latency, and the peer
  hosts' CPU fell by 1 to 2 points at 6,000. One lean round at 6,000 spanned 31 blocks instead of 30,
  hence 546,000.
- The ramp sustained 6,000 and missed 8,000, as on 2026-11-30. At 8,000 the busiest peer thread was
  96% busy while the peer hosts averaged 46% and the node 2.6 of its 8 cores, so the measurement
  again points at a peer thread, not the node. The node's own limit needs more peer hosts than
  testing2 to testing5 or peers spread more evenly over the threads.
- The node's memory reached 11.9 GB in the ramp. One node served all 7 runs, and its memory peaked at
  5.1 to 6.6 GB in each of the 6 earlier ones.

The same lean ramp then ran with 9 peer hosts (testing2 to testing10, the same size) on a fresh chain of
6,000 channels, everything else unchanged:

| Subscribers | Delivered          | End to end median / p95 / max | Peer host CPU mean / max | Busiest peer thread | Node CPU mean / p95 | Node outbound |
| ----------- | ------------------ | ----------------------------- | ------------------------ | ------------------- | ------------------- | ------------- |
| 3,000       | 90,000 of 90,000   | 305 / 456 / 613 ms            | 8 / 9%                   | 19%                 | 96 / 202%           | 69 MB/s       |
| 6,000       | 180,000 of 180,000 | 546 / 880 / 5,380 ms          | 15 / 17%                 | 36%                 | 193 / 349%          | 137 MB/s      |
| 8,000       | 215,961 of 240,000 | 1,861 / 16,351 / 58,509 ms    | 21 / 24%                 | 48%                 | 251 / 401%          | 164 MB/s      |

- It sustained 6,000 and missed 8,000 again, delivering about as much at 8,000 as with 4 peer hosts
  (215,961 against 212,093), while the busiest peer thread was 48% busy instead of 96%. The peers are
  no longer the limit.
- At 8,000 the time went into transit (node send to peer receipt): its p95 rose from 249 ms at 6,000 to
  13.9 s, while the node's dispatch p95 rose from 412 to 621 ms. The node's outbound traffic grew with
  the subscribers to 137 MB/s at 6,000 and then reached only 164 MB/s where 183 MB/s was due. A plain
  TCP send from testing1 to the same 9 hosts reached 345 MB/s, so the link was not the cap.
- So the limit now points at the node's sending of the pushes, between 6,000 and 8,000 receive-only
  subscribers (12,000 to 16,000 subscriptions) on this workload. The node used 2.5 of its 8 cores on
  average (4 at p95): which part of the send path saturates was not measured. The node's memory peaked
  at 9.0 GB.
- A first 9-host ramp that opened 6,000 peers at once without the 3,000 step is left out: only 640
  opened within the step.

### Node cost per block

Where the node's time per block goes, by stage, measured on 2026-12-04 with timers added to a debug
build of the node (`6d5d5bb`, the test image's `9b08dff` with debug lines, on a local branch of
peer3-parachain). Three arms ran on fresh chains, interleaved, 3 runs each, with the same writer,
channels and steps:

- A: node without `--light-client`, the writes only, no subscriber.
- B: node with `--light-client`, the same writes, no subscriber.
- C: node with `--light-client`, the same writes, and 1,000 then 3,000 receive-only subscribers (the
  workload above, 2 subscriptions each) on testing2 to testing5.

Per block, 90 blocks per arm and step, median / p95 in ms. The step names arm C's subscribers; A and
B wrote the same channels at that step.

| Stage                                         | A, 1,000 | B, 1,000    | C, 1,000    | A, 3,000 | B, 3,000    | C, 3,000    |
| --------------------------------------------- | -------- | ----------- | ----------- | -------- | ----------- | ----------- |
| Build (block execution)                       | 14 / 17  | 16 / 20     | 14 / 20     | 17 / 21  | 17 / 22     | 16 / 21     |
| Learn the record                              |          | 0.16 / 0.28 | 0.17 / 0.26 |          | 0.23 / 0.32 | 0.21 / 0.32 |
| Push, shared part                             |          |             | 3.6 / 5.2   |          |             | 5.0 / 6.8   |
| Push, select partitions                       |          |             | 30 / 43     |          |             | 89 / 104    |
| Push, build messages                          |          |             | 42 / 71     |          |             | 91 / 211    |
| Push, total                                   |          |             | 78 / 110    |          |             | 189 / 305   |
| Serialise, sum over the block's subscriptions |          |             | 224 / 273   |          |             | 683 / 834   |
| Send, sum over the block's subscriptions      |          |             | 80 / 105    |          |             | 271 / 342   |

Build is the proposer's `Prepared block for proposing` time, in whole ms. Learn is the light client's
work on the execution's record after the block is built. The push runs once per block: the shared
part reads the block's changes and their proof, then each subscription's partitions are chosen and
its message built. Serialise and send run on the node's async workers, so their sums exceed the
push's wall time.

- Recording costs the node nothing measurable while nobody subscribes: build took 14 against 16 ms
  at the first step and 17 against 17 ms at the second, within the whole-ms resolution, and learning
  the record 0.16 to 0.23 ms.
- With subscribers the push and the wire are the cost, and both grow with the subscriptions: about
  0.028 ms of push per added subscription (78 ms at 2,000, 189 ms at 6,000), 0.11 ms to serialise and
  0.04 to 0.05 ms to send each one. At 3,000 subscribers that is about 0.95 s of worker time per 2 s
  block on top of the 189 ms push.
- The node's memory peaked at 1.3 GB in A and B and 2.7 to 2.8 GB in C.
- A first series with a 5,000 step stopped there. In both arm C runs that reached it the node's
  memory went from 3.5 GB to 14.7 GB within about 3 minutes; one run missed 210 of 150,000 pushes and
  the kernel stopped the node in the other (testing1 has 16 GB and no swap). The debug build writes
  one line per subscription and block, 5,000 a second at that step, and the receive-only ramps
  without those lines held 6,000 subscribers (above), so the lines may account for the growth; this
  was not measured apart. The reported runs use the 1,000 and 3,000 steps.

Not measured: import by execution. A dev node builds each block in its proposer and never executes
an imported block, and on this node build an executing import traps where PR #3's recording meets
PR #9's gas change (the 2 failing `recording_test` tests of peer3-parachain).

### One run per call (2026-12-28)

Measured on one Mac with a local dev node, with calls that run once and wait for each proof inside the run
(strategy 1).

**Six-player poker hands.** Times are sums over the peers of one hand; "EVM time" leaves out the waits for
proofs. Every call ran the EVM once. No single run held its thread for 1 s, the limit the tests set; the longest
took 0.5 to 0.7 s.

| Hand                                   | EVM time   | All estimates | Slowest estimate | Before (several passes)                  |
| -------------------------------------- | ---------- | ------------- | ---------------- | ---------------------------------------- |
| A player leaves in the first shuffle   | 6.3 s      | 0.8 s         | 0.19 s           | EVM 9.0 to 9.6 s                         |
| The next writer walks away             | 24 to 26 s | 2.2 to 3.5 s  | 0.40 s           | EVM 49 to 51 s, estimates 17.5 to 26.4 s |
| The next writer misses its first block | 37 to 59 s | 2.5 to 5.5 s  | 0.40 s           | EVM 87 s, estimates 39.9 s               |

The upper value of the last row was measured while other tools used the machine. One of the two hands in each of
the last two rows did not finish, for a reason that lies in the size of state proofs.

The most expensive call checks the balance invariant. Its first run at a table waits for 192 proofs, one after
the other, and takes 0.8 to 1.2 s; later runs need about 20, because the rest is pushed. With at most
two requests for slots per call, such a call goes to the node unless a push holds its slots. The node pushes
the whole storage of the state machine contract for that (`REQ-LC-24-FWD539`). These runs had neither rule. A peer made five of these calls at
once, one per audited dispute; equal calls made at once now share one run.

**Startup.** From making the chain access to its first read answered from proven state: 0.43 to 0.50 s over 11
starts, with the module cache warm. The first call after it took 0.06 s.

**Blocks that change nothing of a channel.** 60 pushed blocks, every second one without a write to the followed
channel:

| Pushed block        | Proof nodes (median) | Bytes (median) | Verification |
| ------------------- | -------------------- | -------------- | ------------ |
| Channel written     | 15                   | 8,346          | 2 ms         |
| Channel not written | 14                   | 7,791          | 2 ms         |

A block without a write costs almost the same, because other writes in the block move the proof paths.

### After following whole contracts (2026-12-29)

Measured on one Mac against a local dev node, one run of each flow with the light client off, on, and on with every
read compared. The node was built from the branch of the whole contract subscription, with the change that a
subscription takes named keys. A peer follows the state machine contract whole, and its first message holds the
manager's fixed slots: the function routes, the config and the facet addresses (`REQ-LC-12-VPAAP0`). A call may ask
for two missing storage slots; with a third the node runs it (`REQ-LC-9-KWXV43`). All 24 runs passed. All 1,717
compared reads equalled the node's answer.

| Flow             | Requests off | Requests on | On against off |
| ---------------- | ------------ | ----------- | -------------- |
| transitions      | 108          | 41          | -62%           |
| steadyState      | 270          | 44          | -84%           |
| longSteadyState  | 813          | 47          | -94%           |
| snapshot         | 99           | 53          | -46%           |
| deposit          | 126          | 67          | -47%           |
| leaveAndWithdraw | 95           | 57          | -40%           |
| dispute          | 486          | 164         | -66%           |
| rejoin           | 121          | 64          | -47%           |
| All              | 2,118        | 537         | -75%           |

**One round in the steady state.** (longSteadyState - steadyState) / 30, rounds 13 to 42: 18.1 requests off and
0.1 on, 99.4% fewer. No read proof was asked in these rounds.

**Requests by method**, summed over the eight flows (26 peers):

| Method                                                                           | Off   | On  |
| -------------------------------------------------------------------------------- | ----- | --- |
| `eth_call`                                                                       | 1,638 | 0   |
| `eth_blockNumber`                                                                | 128   | 7   |
| `eth_getBlockByNumber`                                                           | 70    | 41  |
| `eth_getTransactionCount`                                                        | 38    | 8   |
| `eth_getCode`                                                                    | 26    | 0   |
| `eth_estimateGas`                                                                | 12    | 0   |
| `state_getReadProof`                                                             | 0     | 159 |
| `lightClient_watchStorage`                                                       | 0     | 36  |
| `lightClient_subscribeStorage`, `lightClient_unsubscribeStorage`                 | 0     | 80  |
| receipts, transactions, sends, fee data, `eth_chainId`, methods, `eth_subscribe` | 206   | 206 |
| All                                                                              | 2,118 | 537 |

**How the light client answered its 1,843 reads:** 1,063 (58%) from pushed state alone, 780 (42%) locally with data
it asked the node to prove, and none was left to the node. Reads that wait for the same proof share its request, so
the 780 reads took 195 requests.

**What was missing.** No storage slot of the manager or of the state machine. The missing data is asked at a peer's
start or at the first call of a facet:

| Data proven or watched on request                              | Keys | Why no push held it                                                    |
| -------------------------------------------------------------- | ---- | ---------------------------------------------------------------------- |
| Code and accounts of the manager, its facets and state machine | 147  | read once per peer; a followed whole contract pushes storage, not code |
| The peer's own account                                         | 59   | not contract storage                                                   |
| Code of one other contract                                     | 26   | read once per peer                                                     |
| Other accounts                                                 | 10   | not contract storage                                                   |

**The size of the manager's trie matters.** A commitment slot of a new channel height was never written, so no push
holds its value. Here the trie nodes pushed with the fixed slots already prove that it is empty, because the
manager of a test holds little storage. A manager with many channels has a deeper trie: there a new height can
need a read proof. This was not measured.

**Poker.** One local run of each flow against the same node, from the counts each runtime logs when it ends:

| Flow                                 | Runtimes | Reads | From pushed state | Local after a proof | Left to the node |
| ------------------------------------ | -------- | ----- | ----------------- | ------------------- | ---------------- |
| Two heads-up hands                   | 2        | 136   | 96 (71%)          | 40 (29%)            | 0                |
| Two bots: lobby, one hand, settle    | 6        | 122   | 63 (52%)          | 59 (48%)            | 0                |
| Eviction of a player, hand completed | 4        | 462   | 311 (67%)         | 149 (32%)           | 2 (0.4%)         |

These are short flows: most reads belong to the start and to the dispute, not to play. Requests without the
light client were not counted, so they give no reduction; the poker reduction in this report is the one of
2026-12-03. The 2 reads left to the node were estimates the simulation did not run to its end. No call was left to
the node for missing slots.

The two paragraphs below were measured earlier on the same day, with node `b6a5c63` and without the fixed slots in
the first message.

**Memory in short runs.** In Chromium the light client's worker held 16.3 MB of heap after its start and 17.2 MB
after 61 pushed blocks and 121 reads; it did not grow in the last 80 s. The page's heap grew from 15.5 to 16.5 MB.
With a small partition a followed channel costs a peer 78 to 97 KB of heap (10 to 100 peers in Node). A long run
was not made.

**Push latency with 100 subscribers.** All of the 3,100 pushes arrived; from the block's execution to the verified state the
median was 17 ms and p95 27 ms, with the node at 3% of a core (20 channels, 60 s, one Mac).

### Where the data is

The summaries of the runs from 2026-12-03 on are in `docs/bench/`, one directory per series. The
per-run result files are not kept in the repository: commit `97d11d150` of PR #647 holds them, in a `runs/`
directory of each series. In them the poker results leave out the chain's blocks, and the farm hosts'
addresses are replaced by their names. The gate runs of
2026-12-04 have one summary each in `docs/bench/2026-12-04-farm-gate/`. Their logs, and every file of the earlier runs, are in a bench archive
kept outside the repository (`lc-bench-results/`, one directory per day; the `README.md` of
`2026-11-22/` names each run). Run names are UTC timestamps.

| Table                                         | Files in the archive                                                                                                                                                              |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Correctness (60 rounds, compare mode)         | `2026-11-22/farm/state-channels-plus/logs/bench/light-client-calls-2026-11-22T14-55-03-539Z`                                                                                      |
| Calls: requests, node CPU, latency, peer work | the 25 runs `current-nolc-1` to `cold-5` in `2026-11-22/farm/paths/` (`paths-series.log` maps each to its directory)                                                              |
| Pushes and reconnects                         | the 60-round run above, and `...T15-10-05-542Z` (4 channels per transaction)                                                                                                      |
| Capacity, shared and distinct partitions      | `2026-11-22/driver-runs/light-client-capacity-2026-11-22T17-04-36-271Z`, `...T18-20-11-609Z`, `...T19-06-29-628Z`, `...T19-14-43-360Z`; node samples in `2026-11-22/farm/cap/`    |
| Channel flows and steady state                | `2026-11-25/w4/{before,after,compared}`, `2026-11-25/w6/{farm-onwarm,local-onwarm}`, `2026-11-26/w7/flows`, `2026-11-27/c-farm`, `2026-11-30/{flows,flows-head,flows-long}`       |
| Capacity with the flows' workload             | `2026-11-26/w5/results-w5-*`, `2026-11-27/cap`, PR #8's node in `2026-11-27/pr8`, and the current model in `2026-11-30/cap`                                                       |
| Farm validation, Network check                | `2026-11-28/`                                                                                                                                                                     |
| Farm validation, Run of 2026-12-04            | one summary per run in `docs/bench/2026-12-04-farm-gate/`; the runner logs in the archive                                                                                         |
| Poker hands                                   | summary in `docs/bench/2026-12-03-poker-requests/`                                                                                                                                |
| Capacity with receive-only peers              | summaries in `docs/bench/2026-12-04-receive-only-capacity/` (9 peer hosts: `*-9hosts*`); 2026-11-30 in `2026-11-30/ceiling/`; the left-out 9-host ramp in `2026-12-03/cap9/full/` |
| Node cost per block                           | summary and per-block rows (`blocks-*.csv`) in `docs/bench/2026-12-04-node-cost-split/`; the stopped 5,000 series in `2026-12-03/p65/first-oom/`                                  |
| Event loop (Worker placement, 2026-12-04)     | summary in `docs/bench/2026-12-04-event-loop/`; logs in `2026-12-03/p66/`                                                                                                         |

Each directory holds the driver's `results.json`; the breakdown tools write `breakdown.json` and
`breakdown.md` beside the flow results.

## Farm validation (2026-11-28)

The card's farm validation: farm workers 1 to 5 run the full suite with the light client on.

Setup. testing1 to testing5 were taken out of the shared pool and ran distributed protocol 16, which
then added the `lightClient` requirement to the browser tier's runner set (`c4712e023`);
a later change removed that advertisement, because the checked-in runner image still pins a node without the light client. Their runner images carried
`zero-fee-node` built on testing1 from PR #3 at `cd6e503`, because PR #3 is not merged and no published
image has the light client yet. The five workers used a pool secret of their own for the runs, so no
protocol 15 worker took a task. Command: the canonical gate with `--parachain --test-parallel-script
--test-browser --lc-tests`, with `PEER3_NODE_BIN=zero-fee-node` and `PEER3_NODE_LIGHT_CLIENT=1`
forwarded, so every slot node started with `--light-client` and every SDK peer ran with the light
client on.

| Run | SDK         | Passing        | Failing | Wall   |
| --- | ----------- | -------------- | ------- | ------ |
| 1   | `60823e8da` | 4,385 of 4,413 | 28      | 43 min |
| 2   | `67d5c097f` | 4,419 of 4,419 | 0       | 21 min |

Run 2 had 122 light client tests among its 4,419, the 5 of `LightClientChannelFollow` among them,
which fail at once unless the slot nodes serve the light client endpoints. Neither run printed the
skipped-browser warning.

Run 1's 28 failures were run again on the five quiet workers, with the light client off and then on.
Off, 28 of 28 passed. On, 21 passed and 7 failed, so 21 were load (the workers ran at a load of about 14
on 8 cores, and 72 of the 91 error files were event-loop-delay starvation) and 7 were real. The 7 were
fixed in `8594d659f` and `67d5c097f`:

- `E2E-MultiRpcNodes`: with the light client on, the SDK subscribes to `newHeads` again on a reopened
  socket, so the test counts only its `logs` subscriptions.
- `RuntimeLifecycle` (2 tests): the light client answers the startup reads itself without an
  `eth_call`, so `SetupDisposalFixture` holds `eth_call`, `state_getReadProof` and
  `lightClient_watchStorage`.
- `E2E-Spectate` lag: `stageOutboundAroundAnchor` released the held post before it was parked (about
  160 ms later with the light client on); it now waits for `waitUntilHeld()`.
- `E2E-ReductionManager`: a reduction took 1.1 to 1.6 s with the light client on against the router's
  3 s default; the wait now uses `hostExecTimeoutMs`.
- Event-loop stalls on the SDK thread: `FrontierPushedPartition` built a new `SubstrateTrieProof`, and
  hashed every held node again, for each read. It now builds one proof per accepted block. Peak
  event-loop delay with the light client on fell from 142 to 163 ms to 69 to 79 ms (73 to 103 ms with
  it off).
- `BlockQueueManager`: not reproduced locally; it passed in all 3 farm reruns of the 7 with the fixes.

Logs: `logs/run-145` (run 2) of the orchestrating machine, kept outside the repository with the bench
notes of 2026-11-28. The workers were restored to the shared pool after the runs.

### Run of 2026-12-04

The same setup at SDK `23eca05ff`, with the node of image digest `7c4d7834` (the poker precompile and the
light client) in the five runner images. After 28 Nov the light client had gained its own root and worker
(2 Dec) and answered gas estimates itself (3 Dec). With the light client on, 30 tests failed; on the
five quiet workers 30 of 30 passed with it off and 24 failed with it on. The 24 came from 6 causes:

- Gas estimates (5 tests): the light client simulated at its head's timestamp, while a node estimates
  on its pending block, and returned a local revert as the answer. A local revert now goes to the node
  (`REQ-LC-20-D5P9W5`).
- The light client's host root shared the runtime thread's detached work (3 tests): its quiesce waited
  on the runtime's own disposal for 30 s, and its disposal adopted unrelated work, so a failure never
  reached the runtime's error handling. Only a thread's top root now drains and adopts that work, and
  the client root drains its thread when its host runs inline (`REQ-RUNTIME-3-VQXW59`).
- The light client's worker logged under the zero channel id (2 tests): a context update did not reach
  it. A logger service now relays an update another logger of its family made (`REQ-LOG-4-W5XR7Q`).
- Tests written for the light client off (14 tests) counted roots, threads and calls the light client
  adds or answers. Their peers now run without it, through a proxy that hides the `lightClient_*`
  methods from `rpc_methods`.

Two more appeared on the fixed head. Tests that wait for a whole dispute inside the 3 s request budget
missed it when a send missed the 2 s block (they now wait for what they assert), and a heavy estimate
held the light client's worker for 1.2 to 1.9 s (`E2E-ParticipantLifecycle`). The estimate now runs its
chain-price simulation once and yields between its runs; the repeated discovery runs remained until
2026-12-24, when an estimate came to run once (Choice).

| Run | SDK         | Light client | Passing        | Failing                     |
| --- | ----------- | ------------ | -------------- | --------------------------- |
| 3   | `23eca05ff` | on           | 4,073 of 4,103 | 30                          |
| 4   | `0f6e452ef` | off          | 3,926 of 3,926 | 0                           |
| 5   | `0f6e452ef` | on           | 4,118 of 4,118 | 0                           |
| 6   | `001c0de75` | off          | 3,950 of 3,950 | 0                           |
| 7   | `001c0de75` | on           | 4,143 of 4,144 | 1, passed 3 of 3 when quiet |

The light client test suites ran in the runs with it on. Run 7 had 4 workers, testing1 being taken
for the event-loop runs.

## Network check (2026-11-28)

The recording had been checked only on the dev node. This check ran PR #3's node (`cd6e503`) on the
local relay-chain network of peer3-parachain's `chain.sh`: 6 relay validators (polkadot
`stable2512-3` release binaries), 3 cores for para 4747 and 7 collators. Two nodes had `--light-client`:
collator `ff1`, which builds blocks and imports the other collators' blocks, and a full node, which
only imports. The capacity driver (`scripts/bench/lightClientCapacity.ts`, SDK `67d5c097f`) attached
to each in turn: 5 channels, 4 watched keys per peer, steps of 5 and 10 subscribers for 180 s each.

| Node           | Partition pushes | Watch pushes   | Refused | Skipped blocks |
| -------------- | ---------------- | -------------- | ------- | -------------- |
| Full node      | 1,350 of 1,350   | 1,350 of 1,350 | 0       | 0              |
| Collator `ff1` | 1,350 of 1,350   | 1,350 of 1,350 | 0       | 0              |

Every pushed block was verified with the SDK's own code (`FrontierPushedPartition.accept`), which
refuses a block whose proof does not decide every held key as the partition holds it. `ff1` sealed
110 blocks, 97 of them canonical (13 lost a fork), and 28 of the canonical ones carried the collator
run's writes, so blocks the light client recorded while building were pushed and verified too. No
fallback read and no watch failed, and the three parachain node logs read (`ff1`, the full node, `ff2`)
hold no warning or error.

Not covered: the light client test suite itself, whose tests start their own dev node; costs on the
network; more than 10 subscribers.

## Worker placement (2026-12-03)

The root runs in a worker by default (`LIGHT_CLIENT_DEDICATED_THREAD`, `REQ-LC-13-A4P3HJ`). On the farm
the worker cut the host thread's worst event-loop stall from 176 to 53 ms in the flows and from 491 to
61 ms in poker, at 3 to 5 s more wall time per flow on 2026-12-03. The rerun of 2026-12-04 below
measured 1.8 to 8.6 s more per flow and replaces that range.

Measured again on 2026-12-04 at SDK `0f6e452ef` (node `9b08dff`, testing1 drained): the channel flows
and the poker fleet (2 tables of 3 bots, 20 hands, compare off), each with the light client off, on
inline in the SDK host thread, and on in its worker, 3 interleaved runs per arm. All 18 runs passed. The
SDK host thread of each peer or bot, mean of the per-peer values:

| Workload | Light client | Samples | p99     | Max, mean / worst | Busy (ELU) |
| -------- | ------------ | ------- | ------- | ----------------- | ---------- |
| Flows    | off          | 75      | 19.6 ms | 31.1 / 54.5 ms    | 0.162      |
| Flows    | inline       | 75      | 25.4 ms | 52.9 / 106.8 ms   | 0.217      |
| Flows    | worker       | 75      | 18.9 ms | 31.6 / 48.6 ms    | 0.124      |
| Poker    | off          | 18      | 20.5 ms | 46.2 / 54.5 ms    | 0.141      |
| Poker    | inline       | 18      | 30.9 ms | 128.6 / 237.4 ms  | 0.227      |
| Poker    | worker       | 18      | 20.7 ms | 46.9 / 58.4 ms    | 0.131      |

- In its worker the light client leaves the host thread as it is with the light client off; inline it
  raises the worst stall to 107 ms in the flows and 237 ms in poker.
- The worker's own event loop, in poker: the median of its reported maximum delays was 88 ms and the
  worst 227 ms.
- Poker with the light client on answered about 29,000 reads from pushed state, about 2,050 with a
  proof read and about 60 at the node, with none failed, over 3 runs. Every bot played at least 19 of
  its 20 hands in every arm, the arm without the light client included.
- In the worker each flow took 1.8 s (dispute) to 8.6 s (longSteadyState) more wall time than with
  the light client off, mean of 3 runs. In each arm 3 of the 78 peers left before their loop was read.

The fixes after `0f6e452ef` (the bot review round of 2026-12-04) do not touch the measured paths.
Summary: `docs/bench/2026-12-04-event-loop/summary.txt`; per-run JSON in the archive (Where the data is).
