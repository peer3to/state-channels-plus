# e2eParallelLogDir.test.ts

Test file: [test/scripts/e2eParallelLogDir.test.ts](../../../../../../test/scripts/e2eParallelLogDir.test.ts)

## Overview

Checks the parallel runner's log directory handling and its `--use-slot` option. These runner mechanics do not establish protocol behavior.

## Tests

- `does not count interrupted tasks as passing`: none
- `exports the runner entry point for package consumers`: none
- `reads the stable identity seed only at the distributed runner entry point`: none
- `supports standard help flags and documents every option`: none
- `runs the packed tools with production dependencies only`: none
- `parses distributed options and rejects them in local mode`: none
- `parses --lc-node and refuses it without --parachain`: none
- `parses --use-slot and refuses it with --distributed or --slots`: none
- `runs on the slot --use-slot names, keeps its cache dir and starts nothing to tear down`: none
- `refuses a --use-slot file that misses the node URL, the discovery URL or the cache dir`: none
- `turns distributed capacity flags into an execution profile`: none
- `does not resolve local capacity for a distributed dry run`: none
- `accepts a consumer test filename pattern`: none
- `runs all Mocha tests by default and supports --e2e-only`: none
- `keeps infrastructure logs only when requested`: none
- `rejects an empty --logDir= value (falls back to default, not provided)`: none
- `rejects '--logDir .' (resolves to CWD)`: none
- `does not swallow a following flag as the dir name`: none
- `accepts a normal relative dir under logs/`: none
- `uses the scheduler default when no interval override is provided`: none
- `accepts long, short, separated, and equals interval values`: none
- `rejects zero and negative interval values`: none
- `flags the repo root / CWD as a dangerous purge target`: none
- `safeEmptyDir refuses the repo root even with the allow flag`: none
- `keeps infrastructure logs when any test fails`: none
- `purges successful infrastructure logs when the flag is not set`: none
- `keeps successful infrastructure logs when requested`: none
- `a symlinked dir whose real target is a dangerous root is flagged, not treated as safe`: none
- `nextRunDir refuses a './logs -> repo root' symlink (no run-* scattered at the root)`: none
- `includes every failed task label in the shared final summary`: none
- `uses account partitions only when tests share an infrastructure slot`: none
- `uses light yellow for rescheduling and dark yellow for repeated starvation`: none
- `reports only successful retries as recovered and repeated starvation as yellow`: none
- `deduplicates propagated watchdog errors and includes their real peak`: none
- `counts genuinely different watchdog delays separately`: none
- `emits one encoded failure annotation inside GitHub Actions`: none
- `emits no annotation outside GitHub Actions`: none
- `emits no annotation for a passing task inside GitHub Actions`: none
- `lists every failed task in the GitHub step summary`: none
- `disables remote crash-log uploads because each child has a local run log`: none
- `gives every child the light client thread mode of the run`: none
- `starts the light client endpoints on every distributed worker with --lc-node and no --forward-env`: none
- `leaves the light client endpoints off without --lc-node unless the variable is forwarded`: none
- `starts the light client endpoints on the local slot nodes with --parachain and --lc-node, and leaves the variable as it is without either`: none
