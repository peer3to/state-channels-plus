# LightClientFollowedChannel.test.ts

Test file: [test/lightClient/LightClientFollowedChannel.test.ts](../../../../../../test/lightClient/LightClientFollowedChannel.test.ts)
Exercises: [LightClientRpcProvider.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/LightClientRpcProvider.ts.md), [evmErrorHandler.ts](../../../../implementation/source/src/utils/evmErrorHandler.ts.md)

## Overview

The suite has the SDK's chain access follow a channel of a contract on a peer3 node of its own with
`--light-client`, behind one proxy per endpoint that records what the endpoint was asked and can
change what it pushes, end a subscription in the node's place or cut the connection. The oracles are the node's own answers and the requests
the proxy saw: a read the pushed partition answers asks the endpoint nothing. For a push whose proof decides a value otherwise the oracles are the failure of the reads and its one fatal report; for pushes out of order, the counts, the warnings and the subscribes. It runs only with
`--lc-tests`.

## Tests

- `takes a sync pushed before the subscription's id reached it and answers reads from it`: REQ-LC-5-MM0BM9.T1.P18
- `answers reads of a followed channel's partition from the pushed state without a request to the node`: REQ-LC-9-KWXV43.T1.P1
- `runs a call from the channel's sender over the pushed partition without a request to the node`: REQ-LC-9-KWXV43.T1.P2
- `runs a call that reads 300 slots the pushed partition holds without a request to the node`: REQ-LC-9-KWXV43.T1.P21
- `proves a read outside the partition at the pushed block`: REQ-LC-9-KWXV43.T1.P3
- `answers with the value another channel's transaction wrote to a held key`: REQ-LC-9-KWXV43.T1.P4
- `ends the runtime once when the proof of a push decides one of its values otherwise, and fails the reads`: REQ-LC-7-W8WDN3.T1.P8
- `subscribes again on a socket that reopened and answers from its new sync`: REQ-LC-5-MM0BM9.T1.P10
- `has the node prove a read again once the channel is unfollowed`: REQ-LC-5-MM0BM9.T1.P11
- `follows nothing on a node without the light client endpoints`: REQ-LC-5-MM0BM9.T1.P12
- `follows on the serving endpoint alone, and on the next one once that goes, whose pushes then answer the reads`: REQ-LC-5-MM0BM9.T1.P13
- `keeps the other channel's subscription when one of two channels is unfollowed`: REQ-LC-5-MM0BM9.T1.P14
- `tries a subscription that failed on an open connection again`: REQ-LC-5-MM0BM9.T1.P15
- `keeps the stages of each accepted pushed block, in block order`: REQ-LC-10-YCP80W.T1.P1, REQ-LC-10-YCP80W.T1.P2
- `uses nothing a connection pushed once it ended: a read waits for the sync of the new one`: REQ-LC-5-MM0BM9.T1.P16
- `opens a subscription the endpoint ended again, counts it and answers from its new sync`: REQ-LC-7-W8WDN3.T1.P4
- `reads a write right after its receipt from the push of the receipt's block`: REQ-LC-1-JT5PKT.T1.P17
- `reads no earlier than the highest block the new heads of any endpoint name, also one that does not serve the requests`: REQ-LC-1-JT5PKT.T1.P36
- `opens a subscription whose pushes keep coming out of order again at most once per block time`: REQ-LC-7-W8WDN3.T1.P5
- `leaves the reads, one that waits for a push included, to an endpoint without the light client endpoints once it serves the requests, and does not subscribe it`: REQ-LC-4-E29Y46.T1.P7, REQ-LC-4-E29Y46.T1.P9
- `leaves a read to an endpoint without the light client endpoints that serves the requests since the light client began to start`: REQ-LC-4-E29Y46.T1.P10
- `answers a partition read while another read waits for its proof, and the waiting read keeps its block`: REQ-LC-9-KWXV43.T1.P6
- `replays a transaction mined with no revert data at its receipt's block from the state proven there, and sends nothing again`: REQ-LC-23-SBA62Q.T1.P5
- `counts a read of state the endpoint proved for an earlier read at the same block as a fallback read, and asks for no proof again`: REQ-LC-9-KWXV43.T1.P7
- `hands on a log the serving endpoint delivered, and answers a read made meanwhile, only once the log's block was pushed`: REQ-LC-1-JT5PKT.T1.P21, REQ-LC-25-4X9H5A.T1.P5
- `reads at the block of a log the serving endpoint answered a log search with, waiting for its push`: REQ-LC-1-JT5PKT.T1.P24
- `reads at a block the serving endpoint answered by number, waiting for its push`: REQ-LC-1-JT5PKT.T1.P25
- `reads at the block number the serving endpoint answered once its stalled head stream held up a read, waiting for its push`: REQ-LC-1-JT5PKT.T1.P35
- `raises no block floor from the pending block the serving endpoint answered, and reads from the pushed state at once`: REQ-LC-1-JT5PKT.T1.P26
- `asks an endpoint whose connection reopened again whether it serves the light client, and answers from proven state once it does`: REQ-LC-4-E29Y46.T1.P8
- `opens a subscription with a push out of order again when the endpoint fails its unsubscribe, with a warning and no error`: REQ-LC-7-W8WDN3.T1.P7
- `hands on no push of a refused subscription that arrives before the endpoint ends it, and counts the refusal once`: REQ-LC-7-W8WDN3.T1.P6
- `reads the followed contract's slots from the push and proves another contract's account, then each of its slots as the call reaches it`: REQ-LC-9-KWXV43.T1.P11
- `reads an ERC-20 balance of a holder the push names, proving the token's account and code, then its balance, then its supply, and proves them again at a later block`: REQ-LC-9-KWXV43.T1.P12
- `proves a value two reads miss at once at the same block in one request`: REQ-LC-9-KWXV43.T1.P13
- `proves a value no read at the block has asked for in a request of its own, while another read's proof is awaited`: REQ-LC-9-KWXV43.T1.P14
