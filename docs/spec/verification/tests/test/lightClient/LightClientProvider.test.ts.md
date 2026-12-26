# LightClientProvider.test.ts

Test file: [test/lightClient/LightClientProvider.test.ts](../../../../../../test/lightClient/LightClientProvider.test.ts)
Exercises: [LightClientRpcProvider.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/LightClientRpcProvider.ts.md)

## Overview

Every declaration starts a peer3 dev node of its own, with the light client endpoints (`PEER3_NODE_BIN`,
else `zero-fee-node` on `PATH`), and a test-owned proxy in front of it. The runner discovers the file only with
`--lc-tests`. The provider under test is the one the SDK builds with `createRpcNodesProvider`, given the
proxy's address; it is on because the node lists the endpoints. The contracts are the repository's
`SimpleNumberStorage` and hand-assembled ones that return the block values a call reads, forward a
static call, return the previous block's hash, return CALLER and ORIGIN, return the blob base fee, run
out of gas, and hit an invalid opcode. Transactions go to the node directly, so the provider only reads.
The oracles are the node's own answers to the same reads, the provider's counters, the requests the
proxy saw, and the entries the provider logged. For the failures the proxy answers one request in the
node's place. Two endpoints and pushed partitions are the subject of
[LightClientFollowedChannel.test.ts](LightClientFollowedChannel.test.ts.md). The suite does not cover a node that lies about its
best block.

The read made 1,000 blocks ahead of the best block is not sent to the node: no node's pushed head reaches it, so the provider
waits the four block times and rejects it with a `ChainReadFailedError`, and the counters still count it as left to the node.

## Tests

- `answers a contract call from proven state with the node's own answer`: REQ-LC-1-JT5PKT.T1.P1
- `answers a reverting call with the node's revert reason`: REQ-LC-1-JT5PKT.T1.P2
- `answers a call that reaches a second contract`: REQ-LC-1-JT5PKT.T1.P3
- `runs a call into one of Ethereum's precompiles without proving the precompile's account`: REQ-LC-1-JT5PKT.T1.P9
- `answers the block values a call reads as the node's block has them`: REQ-LC-1-JT5PKT.T1.P32
- `answers storage, code, balance and nonce reads with the node's own answers`: REQ-LC-1-JT5PKT.T1.P5
- `answers the latest block with its proven header as the node has it, without asking the node, and refuses its transactions`: REQ-LC-1-JT5PKT.T1.P34
- `asks the node for the latest block with its transactions and for an earlier block`: REQ-LC-23-SBA62Q.T1.P9
- `answers from the block a mined transaction is in`: REQ-LC-1-JT5PKT.T1.P6
- `keeps nothing a call wrote`: REQ-LC-1-JT5PKT.T1.P7
- `keeps the answers of reads made at once apart`: REQ-LC-1-JT5PKT.T1.P8
- `proves the block values and the state two calls made at once at one block both need in one request each`: REQ-LC-9-KWXV43.T2.P1
- `asks the endpoint once for its best block for two reads made while its answer is awaited`: REQ-LC-1-JT5PKT.T1.P27
- `asks the endpoint for its best block again for a read made after the block floor rose above a lookup still awaited`: REQ-LC-1-JT5PKT.T1.P28
- `sends the node a read at an earlier block and a pending nonce`: REQ-LC-23-SBA62Q.T1.P1
- `answers a read at the number of the block it proves at from proven state, as it answers the latest`: REQ-LC-1-JT5PKT.T1.P29
- `sends the node a read at a number other than the block it proves at, an older one or one ahead of it`: REQ-LC-23-SBA62Q.T1.P7
- `sends the node a read below the block floor without asking the endpoint for its best block`: REQ-LC-23-SBA62Q.T1.P8
- `leaves to the node a call that reaches the chain's own precompile, one that runs an opcode only Osaka has, and one that reads the blob base fee, and answers with the node's answer`: REQ-LC-23-SBA62Q.T1.P2, REQ-LC-21-6C48MG.T1.P14, REQ-LC-23-SBA62Q.T1.P6
- `asks the node, logs an error and counts the failure when a proof is refused`: REQ-LC-3-W7RRHM.T1.P1
- `asks the node, logs an error and counts the failure when the node gives no block header`: REQ-LC-3-W7RRHM.T1.P2
- `asks the node for every read and says once that the node lists no light client endpoints`: REQ-LC-4-E29Y46.T1.P1
- `asks the node once which methods it serves, at the first read the light client may answer`: REQ-LC-4-E29Y46.T1.P6
- `answers a call that runs out of gas or hits an invalid opcode with the node's error`: REQ-LC-21-6C48MG.T1.P9
- `gives a chain read a call it runs out of gas as the chain's execution failure and one that hits an invalid opcode as a revert`: REQ-MIRROR-7-W4ADP7.T1.P61
- `asks the node for every read when the node answers that it does not know rpc_methods`: REQ-LC-4-E29Y46.T1.P3
- `asks the node for every read when the node answers, as Hardhat does, that it does not support rpc_methods`: REQ-LC-4-E29Y46.T1.P4
- `asks the node again which methods it serves when the question failed`: REQ-LC-4-E29Y46.T1.P5
- `fails reads still running at destroy as a plain provider would, without counting or logging them`: REQ-LC-3-W7RRHM.T1.P3
- `sends the node a pending read and a call with a gas price`: REQ-LC-23-SBA62Q.T1.P3
- `answers a call with the caller and origin the node gives it`: REQ-LC-1-JT5PKT.T1.P10
