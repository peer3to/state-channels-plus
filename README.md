# Peer3 - State Channels Plus

This is an SDK for creating scalable and resilient client side peer-to-peer (p2p) state channels for arbitrary state machines with shared security inherited from a distributed ledger (blockchain).

The repository currently holds a Minimal Feature Set (MFS) as part of our [grant agreement](https://github.com/w3f/Grants-Program/pull/2350) with the Web3 Foundation.

We recommend waiting for the Full Feature Set before using it in production.

## Table of Contents
- [Peer3 - State Channels Plus](#peer3---state-channels-plus)
  - [Table of Contents](#table-of-contents)
  - [Videos](#videos)
  - [Installation](#installation)
  - [Getting Started](#getting-started)
    - [Upgrade notes](#upgrade-notes)
  - [Examples](#examples)
  - [Configuration](#configuration)
  - [Run Tests](#run-tests)
  - [Code Formatting](#code-formatting)
    - [Available Commands](#available-commands)
    - [Automatic Formatting](#automatic-formatting)
  - [Contact](#contact)
- [License](#license)

## Videos
- Demo - https://www.youtube.com/watch?v=W_CWPOezjU8
- Tech Explanation - https://www.youtube.com/watch?v=RtjiyDDhvWA
- Peer3 Intro - https://www.youtube.com/watch?v=GnRPe6ziKpI

## Installation

For usage in other projects, install from npm:
```shell
yarn add @peer3/state-channels-plus
```

For usage in this repository, install the Foundry version in `.forge-version`,
initialize the pinned Solidity dependencies, install local dependencies, and
build the SDK:
```shell
foundryup --install "$(cat .forge-version)"
git submodule update --init --recursive
yarn && yarn build
```


## Getting Started
The SDK currently supports running EVM smart contracts (state machines).
We recommend watching our [tech explanation video](https://www.youtube.com/watch?v=RtjiyDDhvWA) to have a rough estimate how things work.

While you can do general (arbitrary) execution, the SDK requires the state machines to implement a base contract [AStateMachine](./contracts/V1/AStateMachine.sol).
The implemented contract executes p2p with shared security enforced by a blockchain, concretely by a StateChannelManager contract that extends [AStateChannelManager](./contracts/V1/StateChannelDiamondProxy/AStateChannelManagerProxy.sol).

The TypeScript part of the SDK currently builds on top of [ethers](https://github.com/ethers-io/ethers.js).

The SDK abstracts away most of the complexities of the system and is designed to have the same development experience as if the contracts were executing on-chain. It takes an ethers contract instance and enshrines it during [setup](./src/evm/EvmStateMachine.ts#L205). The enshrined contract has the same type and functionality as the original contract, but it executes p2p. The setup also wraps the ethers signer by giving it more functionality that's used within the system.

### Upgrade notes

- Opening a channel no longer runs the consumer facet's genesis hook on chain. The peers agree its hash off-chain and sign it in `OpenChannel.genesisStateHash`, which replaces `isAtomic`; deposits are always all-or-nothing. The opening data goes on chain: never put the state in it, only a value that the hook cannot take from the joins or from its own code. `openChannelGenesis` returns only the encoded state, which must seat exactly the participants of the given joins, in their order: the chain records the participants of the signed terms and no contract compares the two. It is `view`, not `pure`, so it can read immutables, and it must call no other contract, an external library included: each runtime reads the deployed consumer facet's code once at start and runs the hook on a local copy, where every storage read gives zero. Its result must not depend on the block, the caller or the gas left. `ChannelOpened` carries the snapshot and the opening data instead of the genesis state, and the `onChannelOpened` hook's third argument is that opening data. `depositAssetsComposable` loses `isAtomic` and returns no join list. `createStandaloneFromLocalStateMachineWithExecutor` takes the consumer facet's code after the diamond state machine address, and `deployLocalDisputeExecutorWithStateMachineAddress` after the signer; it returns the local copy's address as `consumerFacetAddress`. Rebuild any bundled ABI, and upgrade every SDK together with the manager address: a new manager refuses the opening terms of an SDK from before this change. The hook runs under the gas limit of a local call, no longer under the block gas limit. If the hook rejects a match's stakes, `joinLobby` keeps searching, and one of the two peers suspends the other until its runtime is disposed, also after a new join with another stake. A corrected stake does not lift that suspension, and it can be in the other peer's runtime, so check the stake against your hook's own limits before `joinLobby`. The error `ErrorNoSuccessfulJoinChannel` is gone.
- The manager now refuses outside calls to the consumer facet's custody hooks (`deposit`, `withdraw`) with `Only self (facet) can call this (diamond) function`; only the manager itself reaches them. Stop calling them on the manager address, including as `staticCall` previews. `openChannelGenesis` stays callable. An already deployed manager keeps the old routing: deploy a new `StateChannelManagerProxy` to get the refusal. A consumer-defined operation still routes to the consumer facet, so one that moves funds must authorize its own caller.
- A channel that closes with no participants now pays the money it still holds and owes to nobody as one last exit: the manager calls the consumer facet's `withdraw` with `participant == address(0)`. The facet MUST send it to a destination it owns, for example a treasury. A facet that pays the participant address burns the money, and one that refuses the call reverts the whole close, including the last leaver's exit. Such a close emits `WithdrawalsUpdated` twice: the last one holds the final total.
- The manager now calls `deposit` and `withdraw` last, after it stored the state and emitted its events, so the asset's code sees the new state.
- `OpenChannel` has a new field, `salt`, after `channelId`, so the signed encoding changed: rebuild any bundled ABI and upgrade every SDK together with the manager address. Set `salt` to `ethers.ZeroHash` when you choose the channel ID yourself. The ID of a lobby match is now a negotiated ID: it is computed from its two participants and the salt, and the manager checks it, so no other pair can open it. Such an ID starts with a fixed 8-byte prefix: `connectToChannel` with `autoOpen` returns `false` for one that is not open. `open` now accepts only a participant of the terms as its sender (`ErrorOpenChannelInvalidSubmitter`): a relayer or an admin account can no longer send it.
- `ErrorJoinChannelAtomicFailure` has a third argument, the hook's revert data, so its selector changed. `ErrorZeroAddressParticipant` (open, join and top-up) and `ErrorResidualWithdrawalFailed` (close) are new.
- After a sent `open` fails on chain, or after your own deposit fails it, `joinLobby` closes the peer and searches again only after the opening deadline (60 s, or up to 120 s with another client). `leaveLobby` waits for the same deadline.
- The SDK calls new functions of `LocalDisputeExecutor`: rebuild any bundled ABI and bytecode.
- A state machine MUST let an inner out-of-gas fail the transition. One that catches it can give a different state on the author's node than in the chain's replay, and an honest author could be slashed.
- `inboundMessageBlockMap` now stores a `StoredInboundBlock` (link, height, timestamp, deposit total, JOIN participants) instead of the full `MessageBlock`. Read message data from `InboundMessagesProcessed`. The storage layout changes: deploy a new proxy and redeploy every facet with it. Do not reuse facet addresses from an earlier deployment; the constructor does not detect a facet built for another layout (`FIND-DEPLOY-1-T2XFRK`).
- The final close now deletes the channel's balance tracker: `getChannelBalance` reads zero afterwards, so read final totals from `WithdrawalsUpdated` and `InboundMessagesProcessed`. The balance tracker now also holds the channel's position in the open-channel list, and the consumer facet's address is no longer stored, so the storage layout changes: deploy a new proxy and redeploy every facet with it.
- A new event, `DisputeWindowUpdated(channelId, forkId, evidenceEnd, killEnd)`, reports each dispute window's ends (0, 0 when cleared). The peer3 parachain's free lane reads it with `ChannelOpened` and `StateSnapshotUpdated` instead of the manager's storage, so its `set_target` takes no slot numbers.
- `GAS_USAGE_SETTLE_MS` is replaced by `GAS_USAGE_SETTLE_BLOCKS` (default 3): a gas-usage read waits that many blocks at the measured block time, at most half its request timeout. An old `GAS_USAGE_SETTLE_MS` override is ignored.
- State-machine diamonds MUST route `getNextToWriteOf(bytes)` from `AStateMachine` to the state-machine facet. It sets the given state, so call it only as a simulated call (`eth_call`). The SDK uses it to read the next writer of a given state. An unrouted selector makes every timeout audit throw.
- The `requestJoinSignature` peer RPC no longer carries the joiner's snapshot and fork pins. A countersigner signs for the snapshot it reads on the chain and answers with that snapshot's hash next to its signature. A join or top-up countersignature now covers the encoded `JoinChannelCountersignData` struct (`encodedJoinChannel`, `expectedSnapshotHash`) instead of the encoded join alone, and `JoinChannelFacet` checks it for the submitted snapshot hash; the joiner's own signature is unchanged. Use `SignatureUtils.countersignJoin` where a confirmation is built by hand. Redeploy `JoinChannelFacet` together with the SDK upgrade: mixed SDK versions cannot sign joins, and an old confirmation is refused by the new facet.
- `ContractExecutorInitialization` no longer has a `config` field. A worker root gets its creator's config from the worker bootstrap; a consumer that builds executor roots directly must drop the field.
- `LocalDiamond.onInboundMessagesProcessed` now takes `(channelId, messageBlock)` only. Rebuild any bundled local-diamond ABI.
- `LocalDiamond`, `connectLocalDiamond` and `LocalDiamondContract` are removed. The local dispute computations and verifications run on `LocalDisputeExecutor`, and the pure checks on the local `UtilityFacet`. The `LocalDiamondSigner` export is renamed to `LocalContractExecutorSigner`. Rebuild any bundled local ABI.
- `P2pInstance.leaveChannel()` now returns `void`: it only starts the departure. Returning does not mean the runtime has left. Subscribe to the `onLeftChannel` hook to learn when the membership has ended. After that hook fires, the instance disposes itself; a separate `dispose()` call is not needed. The internal signer's `leaveChannel()` still returns a promise, but that promise only confirms that the leave request was accepted, not that the departure is settled.
- `getOwnJoinState` is removed from the instance and the signer. To follow your own join, read the status changes (`onStatusChanged`) and `onLeftChannel`. `onLeftChannel` fires once for every membership or pending join that ends, including a join that is refused or expires.
- The SDK needs Node 22.17 or later (`engines.node` is `>=22.17`, from `>=20`). udx-native 1.22.3, which hyperswarm and hyperdht pull in, segfaults when Node 20 or Node 22.12 to 22.13 loads it, and an install without this repository's lockfile resolves that release.
- Every RPC endpoint must keep archive state (`--state-pruning archive` on a peer3 node). A channel whose events lie below the state an endpoint keeps now fails with a chain-read error that names archive state, where it used to catch up on no events. See "Configuration" below.
- The light client runs in a worker thread by default (`LIGHT_CLIENT_DEDICATED_THREAD` is `true`). The browser build imports its worker entry as `LightClientRootEntry.js?worker&url`, as it does for the runtime host and contract executor roots, so a browser bundle must emit that entry as a worker asset (Vite does). `LIGHT_CLIENT_DEDICATED_THREAD=false` runs the light client in the runtime's thread instead.
- A failure of the light client is fatal for the runtime: a proof that does not decide a read, or a light client worker that dies, does not start or hangs. The endpoint's own answer does not replace the proven one. `lightClientCounters` has no `failed` count.
- An application precompile must handle calls that overlap: the light client runs several calls at once, each in an EVM of its own over the same precompile function, so a second call can start before an asynchronous one settled. Keep no state between calls in the function that `EvmCustomPrecompileFactory` returns, or key it by call.
- With the light client on, chain reads and channel events wait until the endpoint has pushed the newest block that any endpoint showed, and the light client has verified it. The endpoint must serve the peer3 node's `wholeContracts` subscription field.
- The chain signers' gas headroom over an estimate is 30% (`GAS_ESTIMATE_HEADROOM_PERCENT`), down from 50%. A transaction whose real cost runs more than 30% over its estimate now runs out of gas where it used to land.

## Examples

[Tic-Tac-Toe](./examples/TicTacToe) - the code used in the [demo video](https://www.youtube.com/watch?v=W_CWPOezjU8)

<b style="color: yellow;">Note: The examples within this repository use the current version of the SDK(this repository) and not the remote package available on npm. This requires to install dependencies and build the SDK locally, before proceeding. </b>

## Configuration

Create a `peer3.config.json` file in the root of your project (next to `package.json`) with the following structure and set the values per your configuration:

```json
{
  "PROVIDER_URL": "http://localhost:8545",
  "PROVIDER_URLS": [],
  "LOG_QUERY_MAX_BLOCKS": 1000,
  "DEBUG_STATE_MANAGER": false,
  "DEBUG_DISPUTE_HANDLER": false,
  "DEBUG_P2P_MANAGER": false,
  "DEBUG_RPC": false,
  "DEBUG_CHANNEL_CONTRACT": false,
  "DEBUG_LOCAL_TRANSPORT": false
}
```

```shell
yarn && yarn build
```

`PROVIDER_URLS` lists several RPC endpoints of the same chain in priority order, for example `["wss://primary.example", "wss://backup.example"]`. Requests go to the first connected endpoint and fail over to the next; events are observed on every endpoint. When the list is empty, `PROVIDER_URL` is the only endpoint. Every listed endpoint is trusted. `LOG_QUERY_MAX_BLOCKS` is the most blocks one `eth_getLogs` read may span; set it at or below the smallest range limit of your endpoints (default 1000).

Every RPC endpoint the SDK reads from must keep archive state (`--state-pruning archive` on a peer3 node; see "RPC nodes" in the peer3-parachain `docs/deploy.md`). A node that pruned the state of a block answers a log query over it with no logs and no error, so before it trusts a log window the SDK reads one state value at the window's first block. A channel whose events lie below the state the endpoints keep fails with a chain-read error that names archive state, instead of catching up on no events.

When the RPC endpoint serves the light client endpoints, which a peer3 node does with `--light-client`, the SDK answers chain reads at the latest block (`eth_call`, `eth_estimateGas`, storage, code, balance, transaction count, the block's header and its number) from state the endpoint proves, instead of trusting the endpoint's answer. A contract call then runs in a local EVM over the proven state. The endpoint's block header is still taken on its word: the light client catches answers that do not match that header, not an endpoint that makes up a consistent header and the state under it. With an endpoint that does not serve the light client endpoints, the reads go to it as before. A read or an event waits until the light client has verified the newest block that any endpoint showed. When a proof fails, the runtime stops with a fatal error: no unproven answer replaces the proven one. The endpoint runs a few calls itself, for example one that needs more than two storage slots that no push holds, or one that runs modexp; `leftToNodesFor` counts them by reason. The light client runs in a worker thread of its own by default; `LIGHT_CLIENT_DEDICATED_THREAD=false` runs it in the runtime's thread.

For the channel the runtime has selected, the endpoint pushes the channel's partition with its proof at every block: every state key the transactions that logged the channel's id touched, reads included. It also pushes the whole storage of the state machine contract. The SDK reads that state without a request and has the endpoint prove only what no push holds. `LightClientRpcProvider` (exported from the package) counts how reads were answered in `lightClientCounters`, the pushed blocks it accepted, those that came out of order and the subscriptions it opened again in `pushedStateCounters`, and keeps the stages of the last pushed blocks in `pushedBlockTimings`; a runtime logs its counts once when it is disposed.

## Run Tests
Install local dependencies
```shell
yarn
```
Compile the contracts and run tests
```shell
yarn testc
```

### Foundry tests

Foundry test contracts are discovered alongside the Mocha tests and scheduled as
ordinary tasks, one task per test contract. A contract counts as a test contract
when it declares a `test`, `invariant`, or `statefulFuzz` function, so harness
and helper contracts sharing a file are left out.

Without filename overrides, the runner discovers `test/**/*.ts` for Mocha,
`test/**/*.sol` for Foundry and `test/browser/run-*.mjs` for the browser gates.
A repository may contain any of the tiers. Each tier filters candidates by file
type before parsing, including when a shared `--test-pattern` is supplied.

```shell
yarn test:parallel --forge-only     # only the forge tier
yarn test:parallel --no-forge       # Mocha tier
yarn test:parallel --browser-only   # only the browser gates
yarn test:parallel --no-browser     # Mocha and forge tiers
yarn test:parallel --forge-threads 2
yarn test:parallel --test-pattern 'V1/**' # filter every tier
```

Mocha tests are discovered from their TypeScript sources but run from the
compiled tree under `dist/` by default, so no test child or worker thread
transpiles anything, while `--enable-source-maps` keeps every stack trace on
the `.ts` lines. The runner builds that tree before scheduling, locally and
for distributed runs alike; a distributed run ships it to the workers. The
runner keeps it current
from a stamp the build writes: when only file contents changed it re-emits in
place without deleting anything, because a runner can itself be a task of an
outer run that is loading from the same tree; when a source was added, removed
or renamed it runs the clean build, so no compiled twin of a deleted file can
linger and run. Outside a project with that build script the runner falls back
to the sources. Compiled children load `hardhat.compiled.config.js` from the
project root, which re-exports `dist/hardhat.config.js`, so hardhat skips
ts-node for its config too; without that file they load `hardhat.config.ts`
under ts-node. With the shim nothing registers `tsconfig-paths`, so `dist`
must hold no path aliases: the build mirrors non-TypeScript files into `dist`
before `tsc-alias` runs, and code that resolves module paths itself
(`require.resolve`) uses relative paths, which `tsc-alias` does not rewrite.
Every child also gets `NODE_COMPILE_CACHE` at
`node_modules/.cache/node-compile-cache` (node 22.1+, an exported value wins;
under `node_modules` because `yarn pack` walks every other directory), so its main
and worker threads reuse compiled code across tasks; a worker host picks this
up only after it updates its runner checkout and restarts
`yarn test:parallel:server`. Two flags change the default:

```shell
yarn test:parallel --skip-build     # never refresh, use the dist tree as is
yarn test:parallel --source-tests   # run the .ts sources under ts-node instead
```

Each forge task uses one thread by default. `forge test` otherwise sizes its
thread pool from the logical core count, which inside a CPU-limited container is
still the host's count, so unpinned tasks oversubscribe the host. The runner
already parallelizes across tasks. Use `--forge-threads` to override the
default. `--e2e-only` selects the Mocha end-to-end tier and drops the forge and
browser tiers with it. Use `--mocha-test-pattern`, `--forge-test-pattern` or
`--browser-test-pattern` when only one tier needs a filename filter.

Local and distributed test slots default to the Peer3 parachain with light-client
endpoints enabled. The explicit `--parachain` flag still works. For local slots set
`PEER3_NODE_BIN` or put `zero-fee-node` on `PATH`. Distributed slots use protocol
17 workers. Set `PEER3_NODE_LIGHT_CLIENT=0` for a comparison without those
endpoints. Use `--hardhat` only for legacy slot tests. This does not change
contract compilation or separate test harnesses that launch their own nodes. The
runner image copies the node from the image peer3-parachain publishes
(`docker/zero-fee-node.Dockerfile` there), pinned by digest. A PR that changes
that pin also runs the chosen node-sensitive cases (pending-block gas estimates
in `RpcNodes.test.ts`, block-authoring timeouts in `E2E-Timeouts`) in CI's
`browser` job, on the image it builds; the distributed suite keeps running on
the workers' own images until they restart on the merged checkout.

Forge tasks need no Hardhat node, so they take neither a warm slot nor a funded
account partition. Local and distributed runs build the contracts and the
scheduled forge test files once before scheduling; unselected test files are
not compiled.

Forge tasks run through the Hardhat CLI like every other task. A forge task's
arguments invoke the `forge-test` Hardhat task in `tasks/forgeTest.ts`, which
shells out to `forge test --match-contract <contract> --threads <count>`,
streams its output through, and passes its exit code on. It does not depend on
the compile task, so no task recompiles.

Before discovery, projects defining `generate-enums` and `generate-artifacts`
run `yarn hardhat compile` and those two generators before building the TypeScript
test tree. Hardhat updates TypeChain for changed contracts; a missing TypeChain
index triggers `yarn hardhat typechain`. Unchanged generated output keeps its
modification time so an unchanged run reuses `dist`. Hardhat's existing cache decides which
contracts need recompiling. `--skip-build` and `--dry-run` skip this preflight.
The standalone `yarn compile` command still performs its full clean rebuild.

Worker preparation also lets Hardhat reuse its compile cache. Successful dependency
installation is checkpointed separately from compilation, so an interrupted build
can reuse it. When a run finishes normally while a worker is still preparing, cleanup
waits for preparation to finish and retain its caches. This can extend a cold run;
explicit cancellation and disconnected leases still stop without waiting for the build.
Hardhat supplies TypeScript-test artifacts and TypeChain bindings; Forge builds the
Solidity test contracts into its separate cache.

The indirection is what makes the tier work on a distributed worker: a worker
executes tasks with its own copy of the runner, taken from the checkout that
started `yarn test:parallel:server`, while only the project sources are synced
to it. `hardhat.config.ts` is a synced project source, so a task registered
there reaches every worker without any worker-side update.

```shell
yarn hardhat forge-test --match-contract '^UtilityFacetTest$'
```

### Browser tests

Each `test/browser/run-*.mjs` gate is one task. A gate boots a Vite server, its
own Hardhat node and one headless Chromium, then drives every scenario in that
browser; a scenario may use several isolated pages (the transport gates open one
browser context per peer). Splitting a gate per case would relaunch that stack
per case.
Like forge tasks, gates need neither a warm slot nor a funded account partition,
and they reach the worker through a Hardhat task — `browser-test` in
`tasks/browserTest.ts`, which runs the gate with Node and passes its exit code
on.

The gates load `src` through Vite, so the tier needs only a typecheck of
`tsconfig.browser.json` (`yarn typecheck:browser`), not a build. Local runs
and distributed runs both perform it once before scheduling, and only when the
run holds a gate.

```shell
yarn test:parallel --browser-only
yarn hardhat browser-test --script test/browser/run-p2p-webrtc-e2e.mjs
yarn test:browser:transport:local
yarn test:browser:transport:holepunch
```

A gate needs the Chromium that Playwright ships with the version `yarn.lock`
resolves. Install it locally with `yarn playwright install chromium`; the
distributed runner image installs it during the image build. Playwright
launches Chromium without its own sandbox by default, so the container is the
isolation boundary. The container's `/dev/shm` is the default 64MB, so the image
declares `SCP_BROWSER_CONTAINED=1` and the gates keep Chromium's shared memory
in `/tmp` there.

An environment hands its worker a fresh `HOME`, and `pnpm install` never
downloads browsers, so a gate finds Chromium only through
`PLAYWRIGHT_BROWSERS_PATH`. The runner image sets it; a worker started with
`--execution-backend unsafe-host` points it at the host's own Playwright cache
unless the operator exported another path. A gate that cannot find the browser
says so and names the variable.

A worker runs tasks with the runner from its own checkout, so the browser tier
reaches it only after **the worker host updates that checkout and restarts
`yarn test:parallel:server`** (a docker server rebuilds a stale runner image at
startup, and on restart discards cached environments whose containers were
created from another image). The browser tier
arrived with distributed protocol 14. The orchestrator still leases protocol 13
hosts and hands them only hardhat and forge tasks, so a pool can upgrade one
host at a time. A Mocha test file that launches Chromium carries
`// @distributed-requires: browser` in its leading comments, and its tests go
only to hosts that run the browser tier as well. When they are all that is left
and no connected worker has supported the browser runner for the discovery
window (`--discovery-timeout`), the run skips the browser tasks and those marked
Mocha tests with a warning that lists them (also written to the GitHub job
summary) instead of failing; CI's `browser` job runs the same gates inside the
runner image either way (and, for a node pin PR, the node-sensitive cases). A task whose attempt was lost with the only host that
could run it fails instead of being skipped.

A worker that leaves before it is given a task, whether its lease or workspace
setup fails, it refuses the requested resources, or its connection closes, is
retried, but not indefinitely: after three consecutive failures with the same
error the orchestrator retires that host for the rest of the run and logs the
error. Being given a task resets the count, and a different error starts a new
one. When every discovered host has been retired this way the run fails at once
with `All distributed workers failed the same way 3 times: <error>` instead of
redialing until the job times out; when some were instead quarantined before
running a task (for example after repeated workspace preparation errors), it
fails with `All distributed workers were quarantined before running a task`.

### Cost-aware scheduling

Both runners measure every test while it runs: peak memory of its process tree,
average CPU cores and duration. At the end of a run the orchestrator (or the
local runner) stores each test's latest measurement in the ignored
`.cache/test-costs.json`, updates the committed `test-costs.json` at the project
root (see below), and writes `logs/run-N/run-metrics.json` with how busy each
worker was, why it held tests back and when each test was first assigned.
Distributed `[startup]` logs show per-worker phase durations and elapsed time
from orchestrator startup: connection, lease wait, workspace negotiation,
transfer/preparation, worker boot/infrastructure provisioning, and first assignment.
Workspace negotiation reports changed/deleted file counts and transfer size.
Phase timings are also saved under each worker's `startup` in `run-metrics.json`;
local compilation and bundling before orchestrator startup are outside that clock.

Cost scheduling is the default. With `--schedule fifo`, measurements are only
recorded. On Linux,
fifo's memory admission now reads running tests' memory from `/proc`, where it
used to fall back to whole-host memory and a fixed 2 GB per test, so containers
may admit more tests than before.

With `--schedule cost` the runner uses them: browser-only and longest tests
start first, and a busy worker is handed only a test whose predicted CPU and
memory still fit beside everything it runs. Every test start waits the configured
scheduler interval before another test can start, including known-cost tests and
tests that finish within the interval.
After the interval has elapsed, a completion can trigger immediate admission.
Failed attempts cannot lower the CPU estimate used for subsequent scheduling;
a successful measurement can lower it again.
`--cpu-limit 6` sets a distributed worker’s predicted CPU budget to six cores,
including values above its detected available cores. It does not impose a container CPU quota.
For example, twelve tests predicted to use 0.5 cores each fit this CPU budget,
provided the worker’s `--workers` cap permits twelve and memory/live load allow it.
The server’s CPU limit is a default; an orchestrator can request a higher value.
An idle worker still accepts one oversized test so it can make progress.
The `--workers` cap still applies, and so does `--target-load`: machine CPU at
or above `min(--target-load, 0.95)` holds new tests. Hold counts in
`run-metrics.json` include tests a worker was refused because they did not fit
its budget; a distributed run also logs each refusal in that worker's
infrastructure log and totals them in its summary line.

```shell
yarn test:parallel --schedule cost --workers 30
yarn test:parallel:distributed --schedule cost
yarn test:parallel --cost-cache /tmp/costs.json  # another cache file
yarn test:parallel:distributed --schedule cost --cost-cache-read-only  # CI
```

Memory admission leaves 20% of the effective RAM limit as headroom. It adds
predicted growth of running tests to current process-tree usage, including shared
infrastructure. On bounded cgroup v2 workers it also checks container-wide usage
and uses the smaller of the configured and container limits. Busy admission
subtracts only inactive file cache. With no tests running, the memory hold also
excludes active file cache so reclaimable pages cannot prevent idle progress;
process-tree RSS, anonymous/shared memory and kernel memory remain counted.
Raising `--cpu-limit`
does not raise this RAM budget. Predictions remain estimates, not a guarantee
against an individual test exceeding its recorded peak.

Each of a test's duration, cores and memory comes from, first match wins: an
override, this run's measurement, the committed `test-costs.json`, the average
of finished tests from the same file, then one default (30 s, 1 core, 2 GB).
The committed costs and overrides are orchestrator-only metadata and are excluded
from worker source bundles, so updating them does not trigger worker preparation.
`.cache/test-costs.json` is only a record of the latest run; scheduling never
reads it. A measurement without cores or memory (from an older worker) leaves
those to the later sources. Every attempt whose result the run keeps is measured
(a speculative copy that finishes after its test settled only when it fails the
test; a redundant copy never); an attempt that starved is recorded with 30% more
cores and memory, so its retry is admitted as more expensive, and the run keeps
its last attempt's measurement.

`test-costs.json` and `test-costs.overrides.json` live at the project root, so
another project using this runner keeps its own. A run that writes the cache
adds a test's entry to `test-costs.json` only when it is new. Existing entries
stay unchanged on ordinary runs, regardless of CPU or memory drift. A test that
starved and then passed in the same run overrides its entry with the passing
attempt's CPU and memory plus 30%; later ordinary runs keep that raised cost. A
final starvation sample (no passing retry) updates the entry with the same 30%
inflation and a `starved: true` marker. The next successful, non-starved run
with complete measurements replaces that temporary baseline and clears the marker.
`.cache/test-costs.json` is atomically replaced with only the latest completed
run's measurements; tests absent from that run and older measurements are not merged in.
The committed `test-costs.json` still preserves existing baselines as described above.
At the end of a completed run, deleted tests are removed from both files by
checking their source definitions, independently of grep, tier, and optional-group
filters. Inactive tests and definitions that cannot be safely inspected are retained.
Interrupted and read-only runs do not prune costs.
Disable both writes
with `--cost-cache-read-only`: it schedules by the committed costs and writes
neither file. `yarn test:costs:snapshot` copies every test's latest measurement
from the cache into `test-costs.json` even for existing entries; it stops
without writing if the cache is missing or either file cannot be read.

To correct a test's cost by hand, add it to the optional
`test-costs.overrides.json`, keyed by
`runner|file|full title`, e.g.
`{ "hardhat|test/e2e/foo.test.ts|Foo does bar": { "rssGb": 4, "comment": "why" } }`;
the fields are `durationMs`, `cores` and `rssGb`, plus an optional string
`comment` that records why the cost is set by hand. An invalid overrides file fails the run
before anything is built, in either schedule. The defaults are placeholders in
`scripts/e2e-parallel/shared/constants.js`, to be tuned from
`run-metrics.json`. Workers on protocol 13/14 keep the old admission.

### Light client tests

A light client test needs an RPC node that serves the light client endpoints,
which the Hardhat node does not. Such a test file carries
`// @distributed-requires: lightClient` in its leading comments and is
discovered only with `--lc-tests`; the legacy `yarn test` leaves
`test/lightClient` out.

```shell
PEER3_NODE_BIN=/path/to/zero-fee-node yarn test:parallel --lc-tests --no-forge --mocha-test-pattern "lightClient/*.ts"
```

The node binary is the one `PEER3_NODE_BIN` names, else `zero-fee-node` on
`PATH`, the same rule as `--parachain` (`zero-fee-node` of `peer3-parachain`,
built with the light client endpoints). Each test starts a dev node of its own
from it with `--light-client` (`startPeer3Node` in `test/utils/nodeInfra.js`,
which also starts the `--parachain` slot nodes), so the tests share no chain
state. When no node binary can be found, or against a node that does not list
the endpoints, a test fails at once with `RPC node doesn't support LC endpoints`.

`LightClientPrecompileStub.test.ts` also needs the node to store the revert
stub at each chain precompile address, which `peer3-parachain` does since its
PR #11. On a node without the stub at `0x…0101` its `getCode` asserts fail.

Three suites, `LightClientChannelFollow.test.ts`,
`LightClientReplicatedReads.test.ts` and `test/harness/ComparedReadFailure.test.ts`,
run their peers on the `--parachain` slot nodes. Keep the default light-client
setting for these tests; with `PEER3_NODE_LIGHT_CLIENT=0` or `--hardhat` they
fail at once:

```shell
yarn test:parallel --lc-tests --no-forge --mocha-test-pattern "**/@(LightClientChannelFollow|LightClientReplicatedReads|ComparedReadFailure).test.ts"
```

A harness session with `LIGHT_CLIENT_COMPARE_READS` on fails a test whose body
passed when a peer's light client answered a compared read otherwise than its
node. The failure names each such peer and its count of differing reads; each
read is also logged as an error on its peer.

A distributed run hands these tests only to worker hosts on distributed
protocol 17 or newer, whose runner image carries a node with the light client
endpoints (`PEER3_NODE_IMAGE` in
`scripts/e2e-parallel/distributed/runner-image.Dockerfile`), and skips them with
a warning that lists them when no such host connects. The image puts
`zero-fee-node` on `PATH`, where the tests find it without `PEER3_NODE_BIN`.
The runner forwards the light-client setting to the workers automatically.

```shell
yarn test:parallel:distributed --lc-tests --no-forge --mocha-test-pattern "**/@(LightClient*|ComparedReadFailure).test.ts"
```

Such a run starts every slot node with `--light-client`, so the orchestrator
refuses worker hosts below protocol 17 for the whole run, with a warning naming
each one. CI's distributed gate passes `--lc-tests`. A PR that moves the runner image
runs `LightClientEndpoints.test.ts` and `LightClientPrecompileStub.test.ts` in
that image on the local runner.

### Distributed parallel tests

The worker and orchestrator can run on different devices. They do not need a
direct IP address for each other when the default Hyperswarm DHT is reachable.
The orchestrator sends source files and the build outputs each repository
declares in `peer3TestDistribution.buildOutputs`, never `node_modules`. It
builds those repositories locally before the run, linked ones included. Only
files whose content changed since a worker's last run are transferred. Workers
then install dependencies and run; they build only the repositories that
declare no build outputs.

Put the same long, randomly generated secret in the ignored `.env` file on
every device:

```dotenv
SCP_TEST_POOL_SECRET=<the-same-random-secret-on-every-device>
```

Both runner entry points load `.env` automatically. On a manually provisioned
worker, log docker in to GHCR with a token that has `read:packages` (the runner
image copies the parachain dev node from the private
`ghcr.io/peer3to/zero-fee-node` package, on every host, also for runs without
`--parachain`), install dependencies and build the runner image from
`scripts/e2e-parallel/distributed/runner-image.Dockerfile` with
`yarn test:parallel:image`, which labels the image with the Dockerfile's
revision and prints its immutable local image ID. Configure that ID or a
published repository digest of such an image:

```shell
docker login ghcr.io
yarn
yarn test:parallel:image
export SCP_TEST_RUNNER_IMAGE='sha256:<local-image-id>'
yarn test:parallel:server --name worker-one
```

When the configured image was built from another revision of the Dockerfile
than its checkout carries, carries no label, is not on this host (pull a
published digest before starting), or is not set, the docker server
builds the image at startup, after its docker host checks, and runs on the new
ID: the distributed protocol
version covers the runner code, not the image, so a host that updated its
checkout without rebuilding would otherwise accept tasks its image cannot run.
It prints the new ID; set `SCP_TEST_RUNNER_IMAGE` to it so the next restart
does not build again. If the build fails, the server does not start. The docker
self-check, integration and benchmark tools stay strict: they refuse such an
image and name the restart or `yarn test:parallel:image` as the fix.

The Docker volume driver must enforce the `size` option. The Linux service
account also needs permission to create Docker bridge networks and install the
per-environment `DOCKER-USER` firewall chain. The container runs as UID 10001
with a read-only base filesystem, all capabilities dropped, no new privileges,
no host networking, no Docker socket, and one quota-backed identity volume.
When user-namespace remapping is active, a fixed trusted initializer gives the
mapped runner user ownership of only that new volume. The initializer has no
network, a read-only root, and only `CHOWN`; it exits before any orchestrator
payload is accepted. Trusted runner files are then streamed into the volume as
the non-root runner user.
Linux blocks the worker host, link-local ranges, RFC1918 ranges, and each
`--deny-private-cidr` while allowing public egress. Docker Desktop retains the
filesystem/process/resource boundary but reports a reduced network guarantee;
do not use it as a shared hardened worker.

Each server's startup values provide per-run defaults. The orchestrator may
request higher or lower CPU budgets and worker counts. Memory, disk, process,
slot, load and interval settings retain their server ceilings: an oversized
request for one of those settings is rejected before creating a container;
it is never silently clamped. A retained container updates
its CPU, memory, and process limits before reuse. Its volume quota is fixed:
smaller disk requests are valid upper bounds, while a request above the volume's
original quota is rejected.
The worker uses `--execution-backend docker` by default and fails closed when
Docker is unavailable. Trusted local development can explicitly select the old
host behavior with `--execution-backend unsafe-host`; it is reported as having
no isolation. Unsafe-host workspaces remain identity-keyed under the selected
work root so restart recovery can reuse clean state and remove dirty state.

On the orchestrator device, start with a small smoke run from the project being
tested:

```shell
yarn test:parallel:distributed \
  --test-pattern 'scripts/e2eParallelDistributedE2E.test.ts' \
  --discovery-timeout 60000
```

`-w N` / `--workers N` requests at most `N` concurrent test processes from
each leased worker. The final summary prints that active limit in the existing
capacity block and labels the worker's advertised default.
Both `-w` and `--cpu-limit` may exceed worker defaults. CPU budgets may also
exceed detected cores. Memory and live-load admission still apply; chain tests
wait when all 40 funded account partitions are occupied. Workers need this
runner update once; subsequent experiments need only orchestrator flags.

```shell
yarn test:parallel:distributed --schedule cost -w 16 --cpu-limit 12 --cost-cache-read-only
yarn test:parallel:distributed --schedule fifo -w 16 --cost-cache-read-only
```

The source archive contains tracked and non-ignored files from the test
repository and every recursive `link:` or `file:` dependency. Their relative
filesystem layout is preserved, so links such as
`poker -> ../state-channels-plus` resolve after extraction. The host forwards
archive chunks as data and never extracts them. The trusted guest runner
verifies and extracts source, installs each repository with pnpm, provisions test
infrastructure, and executes every task inside the same isolated environment.

#### Open security findings

These findings come from Codex Security scan
`b16b8056-1a2e-47ad-b510-34ef96ce1d0b`, reassessed statically on 2026-09-30.
They are confirmed from source but not reproduced at runtime, and not fixed.

- **Docker workload filtering omits worker-host services** (low; Codex
  `csf_6eed22aa96514ee57ddf2190`). The Linux backend installs its host-CIDR
  deny rules only in `DOCKER-USER`
  ([egressPolicy.js:88-112](scripts/e2e-parallel/distributed/egressPolicy.js#L88-L112),
  [isolatedEnvironment.js:498-507](scripts/e2e-parallel/distributed/isolatedEnvironment.js#L498-L507)).
  Container-to-host traffic uses `INPUT`, so a guest can reach a listening
  worker-host service unless a separate `INPUT` policy blocks it. This breaks
  the worker-host blocking promised above. Forwarded private traffic is still
  filtered, and Docker Desktop is weaker by design.
  - Fix: filter the container-to-host `INPUT` path as well as forwarded egress.
  - Regression: with a listening sentinel on the bridge host, guest TCP is
    denied; policy setup, container reuse and cleanup cover both paths.
- **Guest log output can exhaust the worker supervisor** (medium; Codex
  `csf_a62e0fe543a39012e6a874cf`). Guest preparation output reaches
  independently scheduled handlers, and each outbound send allocates its
  buffer before it joins an unbounded write chain
  ([server.js:372-375](scripts/e2e-parallel/distributed/server.js#L372-L375),
  [server.js:1287-1293](scripts/e2e-parallel/distributed/server.js#L1287-L1293),
  [protocol.js:265-289](scripts/e2e-parallel/distributed/protocol.js#L265-L289)).
  An admitted orchestrator that stops reading while it keeps heartbeats alive
  grows supervisor memory outside the guest limits. Authentication, frame
  limits and guest memory limits remain.
  - Fix: bound queued bytes per connection and apply backpressure to guest
    output, or stop an over-budget producer; bound stalled output separately
    from the inbound heartbeat.
  - Regression: a slow-reading orchestrator with continuous preparation output
    stays within the queue budget, and other worker leases are unaffected.

#### Distributed storage and cleanup

`distributed-worker` is the default directory for worker-managed data, not a
separate process. When the server starts from this repository without an
explicit work root, its layout is:

```text
temp/distributed-worker/
├── environments/
│   └── <orchestrator-and-workspace-key>/
│       ├── workspace.lock
│       └── cache-allocation.json
└── host-state/
    ├── server.lock
    ├── authorization.json
    ├── audit/worker-audit.jsonl
    └── environments/<environment-key>.json
```

- The per-user runtime directory under the OS temporary directory contains the
  ordinary-mode host lock outside the worker root. Every server also owns
  `<work-root>/host-state/server.lock`. Shared-host mode skips only the global
  lock, so every concurrently running server must use a distinct resolved
  `--work-root`. Lock records contain a live PID and ownership token; a paused
  process never loses ownership, and stale-owner recovery cannot release a
  successor's lock.
- The host derives an environment key from the authenticated orchestrator
  transport key and workspace identity. Two identities with identical source
  never share a volume, package store, workspace, runner glue, logs, or locks.
- The Docker volume contains the trusted runner copy, source manifest,
  prepared workspace, package store, build output, infrastructure data, and
  attempt spool. The worker refreshes and verifies only the trusted runner on
  every start. Source, dependencies, and build artifacts persist between
  leases; transient logs and spools are pruned after selected evidence is
  acknowledged.
- Containers stop at lease end, so idle identities reserve disk only. The same
  identity restarts its stopped container and volume. Count and disk budgets
  evict only least-recently-used idle identities.
- A connection owns its allocation and workspace lock from reservation through
  cleanup. If the orchestrator disconnects during setup or transfer, the worker
  finishes stopping or destroying that environment before granting the next
  lease. A closed guest control pipe fails that environment, not the persistent
  worker server.
- Host metadata marks an environment dirty before preparation or execution and
  clears it only after Docker confirms stop/detach. Restart recovery stops
  orphans, retains clean idle caches, and destroys only a dirty identity.
- The host audit and authorization files are mode 0600 and are never mounted
  into a guest.

The orchestrator manifests the source once, then creates an isolated delta
archive only when a worker requests changed files. Each delta is removed after
that transfer. The temporary `distributed-transfer/` directory is deleted when
the distributed command finishes or fails. Canonical summaries and test logs
stay under `logs/run-N/`.

Use `--work-root <path>` to replace the default root completely:

```shell
yarn test:parallel:server \
  --name worker-one \
  --work-root /your/chosen/directory
```

Add `--review-codex [model]` (default `gpt-6-astra`) or `--review-claude [model]`
(default `claude-opus-5-5`) to the same worker command to also offer PR reviews;
`--review-effort <effort>` sets the reasoning effort (default `low`). These are
worker-side, so changing them needs a worker restart, not a push. The worker reuses its identity, pool secret and authorization policy, announces the
review discovery topics, and stores review state under `<work-root>/review/`.
The selected CLI (`codex` or `claude`) must be on PATH and logged in as the
worker user. No separate
review-server command or configuration file is needed. See
[PR review setup](docs/pr-review-bot.md).

All worker-managed files then live under `/your/chosen/directory`; nothing is
written to `temp/distributed-worker/`. Use an empty, writable directory on fast
local storage. `--allow-shared-host` requires an explicit `--work-root`; startup
locks that resolved root and rejects a second server with the exact conflicting
path. Give every worker on the shared host a distinct root. A defense-in-depth
workspace-lock error repeats this remedy if an older server bypasses startup
ownership. Real
distributed runs do not store package data in random OS temporary directories.
Unit tests may use OS temporary directories and remove them during teardown.

Workers continue to require the shared worker-set secret for discovery and
mutual authentication. They additionally authorize the authenticated Noise
transport public key. Start migration with unlisted orchestrators allowed (the
default). Print the persistent orchestrator public key with
`yarn distributed:identity`, then bootstrap it on a new worker by passing
that key to the worker server's repeatable `--admin-key` option. Admin
list/add/remove and policy operations apply to every worker discovered before
the deadline unless `--worker` selects one verified worker identity. Changes
apply only to future connection admission. A removed identity keeps its current
lease but cannot reconnect. Migration admissions record the full unlisted public
transport key in the host audit log so an operator can copy it into the
allowlist; ordinary allowlisted admissions record only the fingerprint.

The orchestrator normally stores its seed under
`temp/distributed-orchestrator`. Stateless CI machines must instead provide a
dedicated `SCP_TEST_ORCHESTRATOR_SEED` secret containing 64 lowercase hex
characters. The same seed produces the same transport identity on every run,
so each worker reuses one CI environment for the same workspace. Do not reuse
`SCP_TEST_POOL_SECRET` as this seed. Distributed test jobs that share this identity
are serialized across the repository with `queue: max`; unrelated spec/browser
jobs and the independent review workflow do not wait for that queue. Reviews
finish their active run and retain only the newest pending run per PR; superseded
reviews stay on the server without publication. Host-lock process coverage runs as
part of the canonical distributed suite; CI does not start a separate local
host-lock job.

Use that persistent admin identity to discover workers and manage their
authorization stores over the authenticated distributed transport:

```shell
yarn distributed:identity
yarn distributed:admin workers --discovery-timeout 10000
yarn distributed:admin authorization-list --discovery-timeout 10000
yarn distributed:admin authorization-add --discovery-timeout 10000 \
  --public-key <orchestrator-public-key> --role orchestrator --note "CI runner"
yarn distributed:admin authorization-add --discovery-timeout 10000 \
  --public-key <admin-public-key> --role admin --note "backup operator"
yarn distributed:admin authorization-remove --discovery-timeout 10000 \
  --public-key <public-key>
yarn distributed:admin authorization-policy-set --discovery-timeout 10000 \
  --require-public-key on
yarn distributed:admin authorization-policy-set --discovery-timeout 10000 \
  --require-public-key off
```

Omitting `--worker` is the pool-wide form: the command waits for the discovery
deadline and reports one result per discovered worker. To target one worker,
pass `--worker <worker-public-key>`, using the full verified identity returned
by `workers`, not its short log fingerprint. These commands use
`SCP_TEST_POOL_SECRET` from the local `.env` and the same
`temp/distributed-orchestrator` identity as normal distributed runs.
The `workers` result includes `authorizationPolicy.publicKeyAuthorizationRequired`
for every discovered worker.

The shared secret is always required for discovery and mutual authentication.
On a new worker, any identity that proves knowledge of that secret is admitted
through migration mode. `authorization-policy-set --require-public-key on`
requires the authenticated orchestrator public key to be in the authorization
store; `off` restores migration admission. The setting is persisted under the
worker's host state and survives restarts. The startup flags
`--deny-unlisted-orchestrators` and `--allow-unlisted-orchestrators` explicitly
override the persisted setting. Bootstrap an admin and add every expected
orchestrator before enabling strict admission.

Inspect host-only audit state without entering a guest:

```shell
yarn test:parallel:server:admin audit-show --work-root /worker/root
yarn test:parallel:server:admin audit-export --work-root /worker/root --output ./audit.jsonl
yarn test:parallel:server:admin authorization-list --work-root /worker/root
```

The Docker boundary checks are explicit operator commands, outside normal test
discovery. Use a unique disposable work root. The full integration command is
Linux-only and additionally requires `SCP_DISPOSABLE_DOCKER_HOST=1`:

```shell
yarn test:parallel:docker:self-check --work-root /tmp/peer3-self-check
SCP_DISPOSABLE_DOCKER_HOST=1 yarn test:parallel:docker:integration --work-root /tmp/peer3-integration
yarn test:parallel:docker:benchmark --work-root /tmp/peer3-benchmark
```

After the smoke run, remove `--test-pattern` to run the whole suite. The worker
reports ready, busy, and queued states and remains announced for later runs.

Discovery always uses the public Hyperswarm network. There is no bootstrap
server or port to configure. Workers and orchestrators announce on separate
role-specific topics and look up the opposite role, so either side can establish
the authenticated connection without workers connecting to other workers.
While a run is active, both commands print their current stage: discovery,
connection, lease, source upload, pnpm progress, build output, test execution,
and cleanup. Use repeatable `--forward-env
<NAME>` flags for required test settings. The pool secret and the rest of the
orchestrator environment are never forwarded. Stop a server with SIGINT or
SIGTERM. Canonical task and failure logs remain on the orchestrator under
`logs/run-N/`, including `error_*.ansi` files and worker infrastructure
diagnostics. If a discovery server, Hardhat node, or isolated worker fails,
`logs/run-N/infra/` is retained with the process diagnostic and the affected
worker's streamed output. Infrastructure output is collected and retained when
any test fails. A fully successful run skips collection unless
`--keep-infra-logs` is set.

The orchestrator leases worker hosts on any distributed protocol from the
minimum it still supports up to its own (`MIN_COMPATIBLE_DISTRIBUTED_PROTOCOL`
and `DISTRIBUTED_PROTOCOL_VERSION` in `protocol.js`), and schedules on each host
only the tasks whose runner, and every runner their test file requires, its
protocol knows. A host outside that range is rejected
before test execution with an update or rebase instruction. A worker host and
its isolated guest must still match exactly, since both run the host's own
checkout.

Dial diagnostics include the Noise handshake hash for each stream. Close lines
state whether this application closed the stream, Hyperswarm reported duplicate
deduplication, the transport failed, or no local application close was recorded.
Application duplicate handling runs only after authentication and keeps the
stream with the lower handshake hash.

## Code Formatting

This repository uses [Prettier](https://prettier.io/) for code formatting with configuration in `.prettierrc`. Formatting is automatically enforced using [Husky](https://typicode.github.io/husky/) and [lint-staged](https://github.com/lint-staged/lint-staged) to ensure consistent code style across all contributions.

### Available Commands

- Format all files: `yarn format`
- Check formatting without modifying files: `yarn format:check`

### Automatic Formatting

Files are automatically formatted when you commit changes. The pre-commit hook will run Prettier on staged files before they are committed, ensuring that all code in the repository follows the same formatting standards.

## Contact
- contact@peer3.to
- [Peer3 X](https://x.com/peer3_to)

# License
MIT

## Automated PR review

See the [persistent PR review service guide](docs/pr-review-bot.md) for setup, account and host prerequisites, CI ownership, recovery and acceptance.

### Optional test groups

Normal parallel runs omit `e2eParallel*.test.*` runner self-tests, browser
checks (both browser gates and Mocha files marked `@distributed-requires: browser`)
and light client tests (Mocha files marked `@distributed-requires: lightClient`).
Enable them explicitly, including when using `--grep`:

```shell
yarn test:parallel:distributed --test-parallel-script
yarn test:parallel:distributed --test-browser
yarn test:parallel:distributed --test-parallel-script --test-browser --lc-tests
PEER3_NODE_BIN=/path/to/zero-fee-node yarn test:parallel --lc-tests --no-forge --mocha-test-pattern "lightClient/*.ts"
```

CI passes all three flags, and `--parachain`, for the full test gate; see
[Light client tests](#light-client-tests) for what `--lc-tests` needs. `--browser-only` still selects only
browser gates. `--e2e-only` retains its existing tier restrictions.
