# LightClientHungWorkerExit.test.ts

Test file: [test/unit/LightClientHungWorkerExit.test.ts](../../../../../../test/unit/LightClientHungWorkerExit.test.ts)
Exercises: [RootWorkerRuntime.ts](../../../../implementation/source/src/rpc/internal/node/RootWorkerRuntime.ts.md), [createRoot.ts](../../../../implementation/source/src/rpc/internal/createRoot.ts.md)

## Overview

The suite runs a child process that builds the SDK's `LightClientRpcProvider` with its light client root in a real worker, under an owner root, over a test-owned scripted JSON-RPC endpoint. A registered precompile keeps the worker busy for good in a call. The process then closes the provider, the owner and the endpoint, writes how the call ended and its number of live workers, and never calls `process.exit`. The oracles are the failure of the call, the one worker still running, and the exit code and signal of the process: an abort shows as a signal. No peer3 node runs.

## Tests

- `ends by itself with code 0 once its runtime is disposed, with the hung worker still running`: REQ-LC-13-A4P3HJ.T1.P21
