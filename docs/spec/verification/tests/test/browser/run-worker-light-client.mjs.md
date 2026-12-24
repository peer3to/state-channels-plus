# run-worker-light-client.mjs

Test file: [test/browser/run-worker-light-client.mjs](../../../../../../test/browser/run-worker-light-client.mjs)

## Overview

The gate starts a peer3 node with the light client endpoints (`PEER3_NODE_BIN`, else `zero-fee-node` on `PATH`), a Vite dev server and headless Chromium. A page creates the SDK's chain access over the node with its light client in a worker, reads an account's balance, calls the identity precompile and calls a worker precompile the page registered. The oracles are the node's own balance for the same read, the call's returned data, the precompile call's value and its report that it ran in a worker, all three answers counted as proven with none failed, exactly one worker started from the light client's entry, and no page error. A second page run registers a precompile that never returns: the oracles are the node's answer to the call, that the first worker was terminated by then, and a second worker that proves the next read. Without a node binary, or with a node that lists no light client endpoints, the gate warns and the test is skipped, with the reason listed.

## Tests

- `browser light client in a worker answers a proven read, a call and a call to a registered worker precompile`: REQ-LC-13-A4P3HJ.T1.P11, REQ-LC-17-A7Y32V.T1.P12
- `browser light client whose worker hangs in a call has the node answer it, terminates that worker and starts another for the next read`: REQ-LC-15-X13XBD.T1.P19
