# e2eParallelMixedProtocolPool.test.ts

Test file: [test/scripts/e2eParallelMixedProtocolPool.test.ts](../../../../../../test/scripts/e2eParallelMixedProtocolPool.test.ts)

## Overview

Checks how the distributed runner routes tasks across a pool of workers on different protocol versions, including `lightClient` tasks that only a protocol 17 worker runs, and a `--parachain` light client run that leases only protocol 17 workers. These runner mechanics do not establish protocol behavior.

## Tests

- `a pool of protocol 13 and 14 hosts runs browser tasks only on the 14 host and the rest on both`: none
- `a pool of only protocol 13 hosts runs hardhat and forge and skips browser tasks with a notice, without failing`: none
- `a pool of only protocol 14 hosts runs every tier and skips nothing`: none
- `a pool of protocol 13 and 14 hosts hands Mocha tasks marked for the browser runner only to the 14 host`: none
- `a pool of only protocol 13 hosts skips Mocha tasks marked for the browser runner with a notice, without failing`: none
- `fails a marked Mocha task, rather than skipping it, when the only 14 host leaves mid-attempt`: none
- `waits out the discovery window for a 14 host that connects after the 13 host has finished its tasks`: none
- `lets a worker run a task only when its protocol lists the task's runner and every runner the task requires`: none
- `lets only a protocol 17 worker run a task that requires lightClient`: none
- `a --parachain run that forwards PEER3_NODE_LIGHT_CLIENT=1 refuses a protocol 16 host and runs every task on the 17 host`: none
- `refuses a host below protocol 17 only when the run forwards PEER3_NODE_LIGHT_CLIENT=1 with --parachain`: none
- `a pool of protocol 15, 16 and 17 hosts hands Mocha tasks marked for lightClient only to the 17 host`: none
- `a pool of protocol 15 and 16 hosts skips Mocha tasks marked for lightClient with a notice, without failing`: none
- `rejects a worker host older than the minimum or newer than the orchestrator`: none
