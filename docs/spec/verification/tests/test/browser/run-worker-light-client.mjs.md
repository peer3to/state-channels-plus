# run-worker-light-client.mjs

Test file: [test/browser/run-worker-light-client.mjs](../../../../../../test/browser/run-worker-light-client.mjs)

## Overview

The gate starts a peer3 node with the light client endpoints (`PEER3_NODE_BIN`, else `zero-fee-node` on `PATH`), a Vite dev server and headless Chromium. A page creates the SDK's chain access over the node with its light client in a worker, reads an account's balance and calls the identity precompile. The oracles are the node's own balance for the same read, the call's returned data, both answers counted as proven with none failed, exactly one worker started from the light client's entry, and no page error. Without a node binary, or with a node that lists no light client endpoints, the gate warns and the test is skipped, with the reason listed.

## Tests

- `browser light client in a worker answers a proven read and a call`: REQ-LC-13-A4P3HJ.T1.P11
