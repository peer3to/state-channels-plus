# RpcNodes.test.ts

Test file: [test/evm/RpcNodes.test.ts](../../../../../../test/evm/RpcNodes.test.ts)
Exercises: [RpcNodeProvider.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/RpcNodeProvider.ts.md), [MultiRpcProvider.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/MultiRpcProvider.ts.md)

## Overview

Every case except the pure backoff check runs a private node per test (Hardhat, or the parachain
dev node under `--parachain`) with one or two WebSocket proxies in front of it ([fixture](../../../../../../test/fixtures/node/RpcNodesFixture.ts)).
A proxy stands in for a separate endpoint of the same chain: a test cuts its sockets, refuses new
ones, restores it, or holds one method's requests, and the proxy records which methods reached it.
Oracles compare answers with the node's own HTTP answers and check which proxy saw
`eth_getBalance`, `eth_sendRawTransaction` or `eth_subscribe`. Absence checks use a one-second
window as the test input. Transaction receipts are read from the node directly; ethers' receipt
wait is tested with two confirmations after both sockets reconnected, and once more where the provider closes under it. Further cases blackhole a proxy (socket open, nothing forwarded) to prove the heartbeat ends a silent socket, swallow a forwarded transaction's reply before cutting the node, start a second private chain to prove a node on another chain is refused, and destroy or stop the provider with requests in flight or waiting. One case closes the provider while the head read of an ethers receipt wait on a manual-seal node is held at the proxy: the read is answered, the wait resolves and no rejection is left unhandled. Further close cases hold a transaction wait's receipt read and release it once close started, so the head read it then sends is answered too, start a read in the same turn as the close, close with nothing in flight, close while both proxies are cut and a read waits for a node, and close while a proxy swallows a read, timing the close against its 5 s bound.

Three cases seal one contract that stores its creation timestamp on a manual-seal node and wait
until the wall clock is past that second, so the pending block is later than the latest. A call
that runs only after the creation second reverts at the latest block, and the provider's estimate
succeeds through the forwarded `pending` block. A call that runs only within the creation second
reverts at the pending block only, and the provider estimates it at the latest block (the proxy
sees `pending`, then `latest`). A call that reverts at both blocks with different data rejects as
`CALL_EXCEPTION` carrying the pending block's revert. The fallback case is repeated with the
estimate carrying the sender's pending nonce while its own transfer is still unsealed.

Later cases check that a node destroyed during a pending attempt logs nothing and raises no
unhandled rejection (a logger whose entries the test reads), that a heartbeat answered with an
error keeps the socket, that an error answer is returned without failover, that a call answered with a node's internal error (code -32603) goes to the next node, is made again over the nodes in
three passes (the pause between passes is a constructor input of the provider) and rejects with a `ChainReadFailedError`
when every node answers it so or when the only other node is cut (within the one-second window), that a
transaction answered with that error rejects with the node's own answer and never reaches the second
proxy, that the same error carrying revert data `0x` (Hardhat's revert answer) rejects the call as a
`CALL_EXCEPTION` without asking the second proxy, that the peer3 node's pruned-state answer ends a read after three passes
and its out-of-gas answer is final only when the provider is given its message, that an unknown block fails a read over,
that the latest block read answered with no block
(a proxy answers `eth_getBlockByNumber` with `null`, once or every time) goes to the next node, is made again when both answer
so and then rejects, and ends after three passes with the internal error as its cause when the other node answers with that
error, while a block read by an unmined number answered with no block is returned without asking the second proxy when no
node's head is known, and fails over when the node's pushed head is at or above the number, or when the node pushed no head
and another node's pushed head is, and answers no block from a node that pushed none above every pushed head, that the provider warns
once per outage of every node, that malformed endpoints, an invalid signer secret and a `LOG_QUERY_MAX_BLOCKS` of zero or a fraction open no node,
and that `readLogPages` reads a private chain longer than three windows through a proxy that rejects
wider reads, window by window, and answers the failed window for a retry.

The routing cases mine blocks on the private node while a proxy holds the head notifications of its node, so that node's
pushed head stays behind the block a read is pinned to (by a hex number or an EIP-1898 `{ blockNumber }`). A read pinned
there is not sent to the node behind, or to any node while every head is held; it waits with one warning (a logger whose
entries the test reads) and is answered once the notifications are released; a head below the block wakes the wait without
a second warning or a restart of its four block times; no node reaching the block within them rejects the read with a
`ChainReadFailedError` having sent nothing; destroy rejects a waiting read; a log query past every head sends nothing; a
read at the latest block is sent at once. The log window cases make a proxy reject the zero address's balance at a window's
first block with the node's pruned-state answer: a window is then answered as failed with no log query sent, for the first
and for a later window, a log read goes to the next node, and with no node holding the state it ends after three state reads
per node in a `ChainReadFailedError` whose message names archive state.

The unsubscribe case removes the last block listener with the proxy holding the node's answer to
the socket's `eth_unsubscribe`, then releases the answer and destroys the provider in the same turn;
no unhandled rejection may surface. A second unsubscribe case has the proxy answer the
`eth_unsubscribe` with an error on a live socket; no unhandled rejection may surface and the
provider keeps answering reads.

The log cases deploy a contract whose every call emits one topicless log and subscribe its address
filter on a provider over two proxied nodes. A record-only listener on each node socket shows when a
log reached every socket. The once case emits a warm-up log and two more, waits until both sockets delivered the
last one, and expects every one of the three logs exactly once from the provider, every log a `Log`
bound to the provider, and no `eth_newFilter` at either proxy. The failover case makes the second proxy fail `eth_getFilterChanges`
(so a filter poll there would fail), cuts the first node and expects the next log once. The destroy
case awaits the subscription and then destroys the provider at once, while the node sockets'
`eth_subscribe` requests can still be in flight, and expects no unhandled rejection. The
unsubscribe case removes the last listener, waits for one `eth_unsubscribe` at every proxy, and expects
no unhandled rejection and no listener left.

The reconnect case cuts the first proxy, restores it, waits for the second `eth_subscribe` at that
proxy and for one more read answered on the reopened socket, then cuts the second node, so only the
reopened socket can deliver; the next log must arrive exactly once. The bound case runs one proxied
node: the proxy withholds the notifications of two logs at blocks `b` and `b + 1`, the test mines
blocks with `hardhat_mine` so the next log lands at `b + 128` and is delivered, then releases the two
withheld notifications in order. The provider must deliver the log at `b + 1` (127 below) and not the
one at `b` (128 below). The exported startup case calls `createRpcNodesProvider` from the SDK index
with every proxy cut and endpoint URLs that carry a secret path and query; it expects a rejection
starting with "Chain access requires a reachable WebSocket provider at ", naming every proxy by
scheme and host and without the secret, and, after every proxy is restored, no request at any proxy
within the one-second window (every node was destroyed).

Two cases count `eth_chainId` at the proxies: one node asks once per connection, again after a cut
and restore, and answers its network while cut; a provider over two nodes adds no request to each
socket's own detection.

## Tests

- `doubles the reconnect delay from 250 ms up to a 5 s bound`: UNIT-TEST-RPC-NODE-1-VTXH1M.P1, REQ-CHAINOBS-3-N137ZP.T1.P1
- `answers a request held while its node is cut once the node is back`: UNIT-TEST-RPC-NODE-1-VTXH1M.P2
- `hands every reopened socket to its watchers as reopened`: UNIT-TEST-RPC-NODE-1-VTXH1M.P3
- `fails requests at once while its node has never connected`: UNIT-TEST-RPC-NODE-1-VTXH1M.P4
- `keeps reconnecting a node that refused its first connection`: UNIT-TEST-RPC-NODE-1-VTXH1M.P5, REQ-CHAINOBS-3-N137ZP.T1.P3
- `never reconnects after stopReconnecting`: UNIT-TEST-RPC-NODE-1-VTXH1M.P6
- `fails a request held for a reconnect when destroyed`: UNIT-TEST-RPC-NODE-1-VTXH1M.P7
- `sends a transaction to the first node only while it is connected`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P1, REQ-CHAINOBS-2-2NCSQ3.T1.P1
- `fails a transaction over to the next node while the first is cut`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P2, REQ-CHAINOBS-2-2NCSQ3.T1.P2
- `holds a transaction while no node is connected and sends it once one reconnects`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P3, REQ-CHAINOBS-2-2NCSQ3.T1.P5
- `answers reads through the next node while the first is cut`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P4, REQ-CHAINOBS-2-2NCSQ3.T1.P3
- `estimates gas at the pending block, for a call valid only after the latest block's second`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P29
- `estimates at the latest block when only the pending block reverts the call`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P30
- `estimates at the latest block with the sender's managed nonce while its own transaction is unsealed`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P32
- `rejects an estimate the latest block also reverts, with the pending block's revert`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P31
- `rejects with the latest block's revert when the node cannot build its pending block for the estimate`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P33, REQ-CHAINOBS-2-2NCSQ3.T1.P32
- `fails a read over to the next node when the first drops mid-request`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P5, REQ-CHAINOBS-2-2NCSQ3.T1.P4
- `relays each new block once, with its timestamp, from the node sockets without polling`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P6
- `relays each matching log once from the node sockets`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P15, REQ-CHAINOBS-4-JA3YF8.T1.P1
- `keeps relaying logs through the next node socket after the first drops`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P16, REQ-CHAINOBS-4-JA3YF8.T1.P2
- `subscribes a reconnected node socket again and relays its logs once`: REQ-CHAINOBS-4-JA3YF8.T1.P5
- `does not relay a log 128 or more blocks below the highest relayed log`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P18, REQ-CHAINOBS-4-JA3YF8.T1.P6
- `leaves no unhandled rejection when destroyed right after a log subscription`: UNIT-TEST-RPC-NODE-1-VTXH1M.P13, REQ-CHAINOBS-4-JA3YF8.T1.P3
- `unsubscribes every node socket when the last log listener goes`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P17, REQ-CHAINOBS-4-JA3YF8.T1.P4
- `leaves no unhandled rejection when a node socket's unsubscribe is answered after destroy`: UNIT-TEST-RPC-NODE-1-VTXH1M.P11
- `leaves no unhandled rejection and keeps reading when a node answers an unsubscribe with an error`: UNIT-TEST-RPC-NODE-1-VTXH1M.P12
- `starts the runtime chain context while one of its nodes is unreachable`: UNIT-TEST-RUNTIME-CHAIN-URLS-1-VRHEVW.P5, REQ-CHAINOBS-1-5JTHY8.T1.P5
- `fails runtime startup when no node is reachable and names every node`: UNIT-TEST-RUNTIME-CHAIN-URLS-1-VRHEVW.P6, REQ-CHAINOBS-1-5JTHY8.T1.P6
- `refuses a node that serves another chain than the first connected node`: UNIT-TEST-RPC-NODE-1-VTXH1M.P8, REQ-CHAINOBS-1-5JTHY8.T1.P8
- `asks its node for the chain id once per connection and knows it while the node is down`: UNIT-TEST-RPC-NODE-1-VTXH1M.P14
- `marks a node whose socket stops answering as dead and fails the read over`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P12, REQ-CHAINOBS-3-N137ZP.T1.P6
- `fails a transaction over to the next node when the first drops after forwarding it`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P7, REQ-CHAINOBS-2-2NCSQ3.T1.P7
- `resolves a transaction wait from a node socket's block event after a reconnect`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P8, REQ-CHAINOBS-3-N137ZP.T1.P9
- `rejects a read in flight when destroyed`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P9, REQ-CHAINOBS-2-2NCSQ3.T1.P8
- `rejects a read waiting for a node when destroyed`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P10, REQ-CHAINOBS-2-2NCSQ3.T1.P9
- `rejects a read waiting for a node when reconnects stop`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P11, REQ-CHAINOBS-2-2NCSQ3.T1.P10
- `answers a transaction wait's head read in flight before closing, with no unhandled rejection`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P74
- `answers a read ethers queued in the same turn before closing, with no unhandled rejection`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P75
- `answers a read sent after an earlier answer before closing`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P79
- `closes at once when no request is in flight`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P76
- `closes at once when a read waits for a node, rejecting it`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P77
- `closes after its bound when a node never answers a read, rejecting it`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P78
- `rejects the exported chain access startup when no node is reachable and destroys every node`: UNIT-TEST-RUNTIME-CHAIN-URLS-1-VRHEVW.P13, REQ-CHAINOBS-4-JA3YF8.T1.P7
- `starts the runtime chain context without waiting for a silent node`: UNIT-TEST-RUNTIME-CHAIN-URLS-1-VRHEVW.P7, REQ-CHAINOBS-1-5JTHY8.T1.P7
- `asks no node for the chain id beyond each node socket's own detection`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P34
- `logs nothing and leaves no unhandled rejection when destroyed during a connection attempt`: UNIT-TEST-RPC-NODE-1-VTXH1M.P9
- `keeps a node whose heartbeat is answered with an error`: UNIT-TEST-RPC-NODE-1-VTXH1M.P10, REQ-CHAINOBS-3-N137ZP.T1.P16
- `asks the next node when the first node answers a read with an error no rule names`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P80, REQ-CHAINOBS-2-2NCSQ3.T1.P41
- `fails a call over to the next node when the first answers with its internal error`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P19, REQ-CHAINOBS-2-2NCSQ3.T1.P13
- `rejects a call with a ChainReadFailedError after three passes when every node answers with its internal error`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P39, REQ-CHAINOBS-2-2NCSQ3.T1.P22
- `passes a transaction's internal error to the caller without sending it to the next node`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P21, REQ-CHAINOBS-2-2NCSQ3.T1.P15
- `passes an internal error carrying revert data to the caller without failing over`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P22, REQ-CHAINOBS-2-2NCSQ3.T1.P16
- `rejects a call with a ChainReadFailedError after three passes over the one connected node`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P40, REQ-CHAINOBS-2-2NCSQ3.T1.P24
- `fails a latest block read over to the next node when the first answers with no block`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P24, REQ-CHAINOBS-2-2NCSQ3.T1.P18
- `answers a latest block read on a second pass when every node first answers with no block`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P25, REQ-CHAINOBS-2-2NCSQ3.T1.P19
- `rejects a latest block read with a ChainReadFailedError when every node answers with no block in three passes`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P41, REQ-CHAINOBS-2-2NCSQ3.T1.P29
- `rejects a latest block read with the internal error as the cause when the other node answers with no block`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P43
- `answers a block read by an unmined number with no block when no node's head is known`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P42, REQ-CHAINOBS-2-2NCSQ3.T1.P31, REQ-CHAINOBS-5-CKK3ZN.T1.P10
- `fails a block read over to the next node when the first, with no head known, answers no block at or below another node's pushed head`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P68, REQ-CHAINOBS-2-2NCSQ3.T1.P38
- `answers a block read with no block from a node with no head known when the number is above every node's pushed head`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P69, REQ-CHAINOBS-2-2NCSQ3.T1.P39
- `warns once per outage of every node and again after a reconnect`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P14, REQ-CHAINOBS-2-2NCSQ3.T1.P12
- `rejects startup over a malformed endpoint before any node opens and without its secret`: UNIT-TEST-RUNTIME-CHAIN-URLS-1-VRHEVW.P10, REQ-CHAINOBS-1-5JTHY8.T1.P9
- `rejects startup over an invalid signer secret without opening a node`: UNIT-TEST-RUNTIME-CHAIN-URLS-1-VRHEVW.P11, REQ-CHAINOBS-1-5JTHY8.T1.P10
- `reads logs in ascending windows and hands each window over before reading the next`: UNIT-TEST-LOG-PAGES-1-39HC9S.P1, REQ-CHAINOBS-3-N137ZP.T1.P14
- `answers the failed window so a retry reads only from there`: UNIT-TEST-LOG-PAGES-1-39HC9S.P2, REQ-CHAINOBS-3-N137ZP.T1.P15
- `rejects startup over a log window that is not a positive integer without opening a node`: UNIT-TEST-RUNTIME-CHAIN-URLS-1-VRHEVW.P12, REQ-CHAINOBS-1-5JTHY8.T1.P11
- `knows the serving node's head only once its own socket pushed one`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P35
- `forgets the serving node's head when its socket ends and until the reopened one pushes`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P36
- `does not take a head another node pushed for the serving node's`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P37
- `does not keep the old serving node's head after the next node serves`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P38
- `answers a call on the second pass when every node first answers with its internal error`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P44, REQ-CHAINOBS-2-2NCSQ3.T1.P23
- `rejects a read at a block whose state every node discarded with a ChainReadFailedError after three passes`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P45, REQ-CHAINOBS-2-2NCSQ3.T1.P25
- `passes out of gas, which the chain lists, to the caller as the chain's answer without a second pass or node`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P46, UNIT-TEST-CHAIN-READ-1-62SBGC.P6, REQ-CHAINOBS-2-2NCSQ3.T1.P26
- `fails a call that runs out of gas over to the next node while no node lists that message`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P47, REQ-CHAINOBS-2-2NCSQ3.T1.P27
- `fails a read over to the next node when the first answers -32000 header not found`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P63, REQ-CHAINOBS-2-2NCSQ3.T1.P33
- `fails a read over to the next node when the first answers -32005 limit exceeded`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P65, REQ-CHAINOBS-2-2NCSQ3.T1.P35
- `fails a read over to the next node when the first answers -32002 resource unavailable`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P66, REQ-CHAINOBS-2-2NCSQ3.T1.P36
- `asks every node again for three passes when each answers a read with another -32000 answer, then passes that answer to the caller`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P81, REQ-CHAINOBS-2-2NCSQ3.T1.P42
- `passes a node's -32000 answer to a transaction to the caller without asking the next node`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P67, REQ-CHAINOBS-2-2NCSQ3.T1.P37
- `fails a read over to the next node when the first answers with an unknown block`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P48, REQ-CHAINOBS-2-2NCSQ3.T1.P28
- `fails a block read by number over to the next node when the first answers null at or below its pushed head`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P49, REQ-CHAINOBS-2-2NCSQ3.T1.P30
- `skips a node whose pushed head has not reached the block a read is pinned to`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P50, REQ-CHAINOBS-5-CKK3ZN.T1.P1
- `skips a node behind the block of a read pinned by an EIP-1898 block number`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P51, REQ-CHAINOBS-5-CKK3ZN.T1.P2
- `holds a read pinned to a block no node reached with one warning, and answers it once a head reaches the block`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P52, REQ-CHAINOBS-5-CKK3ZN.T1.P3
- `waits again with the one warning when a head below its block wakes it, and answers once a head reaches the block`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P53, REQ-CHAINOBS-5-CKK3ZN.T1.P4
- `counts the cap of a waiting read from its first wait, not from a head below its block`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P54, REQ-CHAINOBS-5-CKK3ZN.T1.P5
- `ends a read pinned to a block no node reaches with a ChainReadFailedError after four block times`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P55, REQ-CHAINOBS-5-CKK3ZN.T1.P6
- `waits between a read's passes the block time given when it waits, not the one the provider was made with`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P70, REQ-CHAINOBS-2-2NCSQ3.T1.P40
- `answers a read pinned past every node's stalled head stream once its wait ends, asking each node its block number once`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P72, REQ-CHAINOBS-5-CKK3ZN.T1.P14
- `ends a read pinned to a block no node reaches after four of the block times given when its wait starts`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P71, REQ-CHAINOBS-5-CKK3ZN.T1.P13
- `rejects a read waiting for a node to reach its block when destroyed`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P56, REQ-CHAINOBS-5-CKK3ZN.T1.P7
- `wakes a read waiting for a node to reach its block when a node connects, and asks that node`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P61, REQ-CHAINOBS-5-CKK3ZN.T1.P12
- `never answers a log read past every node's head with no logs`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P57, REQ-CHAINOBS-5-CKK3ZN.T1.P8
- `reads logs from the next node when the first holds no state for the window's first block`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P59, REQ-CHAINOBS-6-ZFK0BR.T1.P3
- `ends a log read over state no node holds in the typed error that names archive state`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P60, REQ-CHAINOBS-6-ZFK0BR.T1.P4
- `sends a log query by block hash or by tag to a node without a state read`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P62, REQ-CHAINOBS-6-ZFK0BR.T1.P8
- `sends a read at the latest block to a node without waiting for a head`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P58, REQ-CHAINOBS-5-CKK3ZN.T1.P9
- `answers a window as failed, not as empty, when the node holds no state for its first block`: UNIT-TEST-LOG-PAGES-1-39HC9S.P3, REQ-CHAINOBS-6-ZFK0BR.T1.P1
- `checks the state of every window's first block, not only the first window's`: UNIT-TEST-LOG-PAGES-1-39HC9S.P4, REQ-CHAINOBS-6-ZFK0BR.T1.P2
- `hands over no page of logs from a node that holds no state for the window's first block`: UNIT-TEST-LOG-PAGES-1-39HC9S.P5, REQ-CHAINOBS-6-ZFK0BR.T1.P7
- `answers a later read pinned to the same block with the first one's answer over stalled head streams, before its own wait ends`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P73, REQ-CHAINOBS-5-CKK3ZN.T1.P15
- `answers a read over stalled head streams from the second node when the first refuses its block number`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P82, REQ-CHAINOBS-5-CKK3ZN.T1.P16
- `answers a read over stalled head streams from the second node without waiting for a first that is silent on its block number`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P83, REQ-CHAINOBS-5-CKK3ZN.T1.P17
- `answers two reads sent together over stalled head streams from the second node, neither waiting for a first that is silent on its block number`: UNIT-TEST-MULTI-RPC-1-SVGGZ5.P84, REQ-CHAINOBS-5-CKK3ZN.T1.P18
