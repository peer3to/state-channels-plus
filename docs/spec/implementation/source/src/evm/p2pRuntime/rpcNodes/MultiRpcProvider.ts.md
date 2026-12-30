# MultiRpcProvider.ts

> **Source:** [src/evm/p2pRuntime/rpcNodes/MultiRpcProvider.ts](../../../../../../../../src/evm/p2pRuntime/rpcNodes/MultiRpcProvider.ts)

## Requirements

- [`REQ-CHAINOBS-2-2NCSQ3` (One endpoint per request, with failover)](../../../../../../specification/runtime/chain-observation.md#req-chainobs-2-2ncsq3)
- [`REQ-CHAINOBS-5-CKK3ZN` (A read pinned to a block number goes to an endpoint whose head reached it)](../../../../../../specification/runtime/chain-observation.md#req-chainobs-5-ckk3zn)
- [`REQ-CHAINOBS-6-ZFK0BR` (A log window's answer counts only when its first block's state is readable)](../../../../../../specification/runtime/chain-observation.md#req-chainobs-6-zfk0br)
- [`REQ-LC-11-MTCBF9` (With the reads compared, each answer is checked against the endpoint's at its…)](../../../../../../specification/runtime/light-client.md#req-lc-11-mtcbf9)
- [`REQ-CHAINOBS-4-JA3YF8` (Application chain access over the same endpoint set)](../../../../../../specification/runtime/chain-observation.md#req-chainobs-4-ja3yf8)
- [`REQ-RUNTIME-3-VQXW59` (Lifecycle convergence)](../../../../../../specification/runtime/execution.md#req-runtime-3-vqxw59)
- [`REQ-LC-1-JT5PKT` (Reads at the latest block, or at the number of the block they would read, are…)](../../../../../../specification/runtime/light-client.md#req-lc-1-jt5pkt)
- [`REQ-LC-8-BBYC51` (A participant follows the channel it has selected and its state machine contract)](../../../../../../specification/runtime/light-client.md#req-lc-8-bbyc51)
- [`REQ-MIRROR-6-0WSB4V` (Replicated channel state is read from the chain, proven when the light client…)](../../../../../../specification/enforcement/local-mirror.md#req-mirror-6-0wsb4v)
- [`REQ-LC-12-VPAAP0` (Named slots and keys a read had proven are kept current on the subscription of…)](../../../../../../specification/runtime/light-client.md#req-lc-12-vpaap0)
- [`REQ-CHAINOBS-8-RD871G` (Exhausted chain read is fatal)](../../../../../../specification/runtime/chain-observation.md#req-chainobs-8-rd871g)
- [`REQ-MIRROR-7-W4ADP7` (Only an answer decides a chain read)](../../../../../../specification/enforcement/local-mirror.md#req-mirror-7-w4adp7)
- [`REQ-LC-25-4X9H5A` (An event is handed on only after its block is pushed and verified)](../../../../../../specification/runtime/light-client.md#req-lc-25-4x9h5a)
- [`REQ-LC-15-X13XBD` (A root that ends, does not start, reports an error or does not answer a ping in…)](../../../../../../specification/runtime/light-client.md#req-lc-15-x13xbd)
- [`REQ-LC-24-FWD539` (The whole storage of the state machine contract comes with the pushes)](../../../../../../specification/runtime/light-client.md#req-lc-24-fwd539)

## UNIT-TEST-MULTI-RPC-1-SVGGZ5

Request routing and failover

- Setup: Two real nodes behind cuttable proxies of one private chain; reads, transactions, block subscriptions and contract-log subscriptions on a log-emitting contract; a proxy can answer a request, unforwarded, with the JSON-RPC internal error, without revert data or carrying revert data `0x` as Hardhat answers a revert, with the pruned-state, unknown-block and out-of-gas answers of the peer3 node (the out-of-gas message listed to the provider or not), or with a fixed result once or every time; a proxy can hold the head notifications of its node, so its pushed head stays behind a mined block; a proxy can be cut while the other answers; the provider takes its pause between passes as a constructor input; a manual-seal node holding a sealed contract that stores its creation timestamp, with the wall clock past that second; close started in the same turn as a read, with nothing in flight, with both proxies cut and a sent read waiting for a node, with a proxy swallowing a forwarded read, and with a proxy holding the replies of one method of an ethers transaction wait on a manual-seal node, released once close has started.
- Oracle: The proxies record which node received each method and how often; answers equal the node's own; no transaction reaches a second node while the first is connected, also when the first answers it with its internal error; a read a node cannot answer now (internal error without revert data, pruned state, unknown block, the latest block or a block at or below its pushed head answered with no block) goes to the next connected node, is made again over the nodes in three passes when every node cannot answer, and then rejects with a `ChainReadFailedError` whose cause is the last answer, also with the one other node cut and without waiting for it; a gas estimate at the pending block makes one pass; an internal error carrying revert data and an out-of-gas answer the provider lists are final, with no second pass and no other node; a block read by an unmined number answered with no block is the answer while no node's head is known, and a node that pushed no head answering no block at or below another node's pushed head goes to the next node; a read pinned to a block number (hex or EIP-1898) is not sent to a node whose pushed head is below it, waits with one warning while no node's head reached it, is answered once one does, ends in a `ChainReadFailedError` after four block times counted from its first wait, and is rejected by destroy; a log read past every node's head sends nothing and ends in the typed error; a read at the latest block is not waited for; a log read goes to a node only after the state read of its first block succeeded there, and goes to the next node when it did not; block events and logs come from the node sockets without polling, each once, as logs bound to this provider; removing the last log listener sends one `eth_unsubscribe` to every node; a gas estimate names the pending block, so a call valid only after the latest block's second estimates; a call only the pending block reverts is estimated at the latest block, and one both blocks revert rejects with the pending block's revert, unless the pending estimate was the node's internal error without revert data: then the latest block's revert; a latest read with no answer ends in the `ChainReadFailedError`; the fallback holds for an estimate carrying the sender's pending nonce; close answers the requests already queued or in flight before it destroys, so a transaction wait's head read held at the proxy resolves the wait, a read queued in the same turn resolves, and a read sent once an earlier one is answered is answered too, with no unhandled rejection; close destroys at once with nothing in flight and rejects a read waiting for a node at once; a read a node never answers holds close for its 5 s bound, after which close destroys and the read is rejected.

- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P1` — transaction to the first node only
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P2` — transaction fails over while the first is cut
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P3` — transaction waits while no node is connected
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P4` — read fails over while the first is cut
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P5` — read in flight when the first node drops
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P6` — each block relayed once, with its timestamp, without polling
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P7` — transaction in flight when the first node drops after forwarding it
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P8` — transaction wait resolves from a reopened socket
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P9` — destroy rejects a request in flight
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P10` — destroy rejects a waiting request
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P11` — stopReconnecting rejects a waiting request
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P12` — silent node marked dead and the read failed over
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P80` — first node's error answer to a read that no rule names fails the read over: the next node answers
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P14` — one warning per outage of every node, again after a reconnect
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P15` — each matching log relayed once from both node sockets, bound to the provider, with no `eth_newFilter`
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P16` — logs keep coming through the second node socket after the first node drops, each once
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P17` — removing the last log listener unsubscribes every node socket with no unhandled rejection and leaves no listener
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P18` — a log 128 or more blocks below the highest delivered log is not relayed, and a log 127 blocks below it is
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P19` — a call answered with the first node's internal error fails over to the second node
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P21` — a transaction answered with the first node's internal error rejects with it, and the second node never receives it
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P22` — a call answered with the first node's internal error carrying revert data rejects as a `CALL_EXCEPTION`, and the second node is not asked
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P24` — the latest block read answered with no block by the first node fails over to the second node
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P25` — the latest block read answered with no block by both nodes once is answered on a second pass
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P29` — a gas estimate names the pending block and succeeds for a call valid only after the latest block's second
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P30` — a call only the pending block reverts is estimated at the latest block
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P31` — a call both blocks revert rejects as `CALL_EXCEPTION` with the pending block's revert
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P33` — a node that answers the pending estimate with its internal error and no revert data gives no verdict: the estimate rejects with the latest block's revert and its data
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P32` — an estimate carrying the sender's managed nonce while its own transaction is unsealed falls back to the latest block
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P34` — the network is the serving node's: no node is asked for the chain id beyond its socket's own detection
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P35` — the serving node's head is known only once its own socket pushed one
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P36` — the serving node's head is forgotten when its socket ends and stays unknown until the reopened socket pushes
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P37` — a head another node pushed is not the serving node's head
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P38` — the old serving node's head is not kept once the next node serves
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P39` — a call answered with every node's internal error makes three passes over the nodes and rejects with a `ChainReadFailedError` whose cause is a `CALL_EXCEPTION`
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P40` — a call answered with the first node's internal error while the second node is cut makes three passes on the first and rejects with a `ChainReadFailedError` within the absence window, without waiting for a reconnect
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P41` — the latest block read answered with no block by both nodes in three passes rejects with a `ChainReadFailedError` whose cause is `UNKNOWN_ERROR`
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P42` — a block read by an unmined number answered with no block is returned, and the second node is not asked, while no node's head is known
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P68` — a block read answered with no block by a node that pushed no head, at or below the head another node pushed, fails over to that node
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P69` — a block read answered with no block by a node that pushed no head, above every head any node pushed, is returned, and the other node is not asked
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P43` — a latest block read answered with no block by the first node and with the internal error by the second ends after three passes in a `ChainReadFailedError` that carries the internal error
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P44` — a call answered with the internal error by both nodes on the first pass is answered on the second pass
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P45` — a read at a block whose state both nodes discarded makes three passes over the nodes and rejects with a `ChainReadFailedError`
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P46` — an out-of-gas answer the provider lists rejects as a `CALL_EXCEPTION`, not as a `ChainReadFailedError`, with one request to the first node and none to the second
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P47` — an out-of-gas answer no node lists fails over to the second node
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P48` — a read answered with an unknown block (code 4003) by the first node fails over to the second node
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P49` — a block read by number answered with null by the first node at or below the head it pushed fails over to the second node
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P50` — a read pinned by a hex block number is not sent to a node whose pushed head is below the block
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P51` — a read pinned by an EIP-1898 block number is not sent to a node whose pushed head is below the block
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P52` — a read pinned to a block no node's head reached sends nothing, logs one warning, and is answered once a head reaches the block
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P53` — a head below the block wakes the waiting read, which waits again and logs no second warning
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P54` — the four block times of a waiting read count from its first wait, not from a head below the block
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P55` — a read pinned to a block no node reaches within four block times rejects with a `ChainReadFailedError` and sent nothing
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P56` — destroy rejects a read that waits for a node to reach its block
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P57` — a log read past every node's head is not answered with no logs: nothing is sent and it rejects with a `ChainReadFailedError`
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P58` — a read at the latest block is sent to a node without waiting for a head
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P59` — a log read goes to the second node when the first cannot read the state of the window's first block, and the first is sent no log query
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P60` — a log read over a block whose state no node holds makes three state reads per node, sends no log query, and rejects with a `ChainReadFailedError` that names archive state; the provider warns once per node and pass
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P61` — a node that connects while a read waits for a node to reach its block wakes the read, which is sent to that node and answered before the wait's cap
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P62` — a log query by block hash, or from the `latest` tag, is sent to a node that cannot serve a state read, with no state read
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P63` — a read answered with -32000 "header not found" by the first node is asked of the second node, and the first node is asked once
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P81` — a read answered with any other -32000 message by every node asks each node again on each of the three passes, then rejects with that answer, not a `ChainReadFailedError`
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P70` — a read's passes wait the block time given when they wait, not the one the provider was made with
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P71` — a read pinned to a block no node reaches ends after four of the block times given when its wait starts
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P72` — a read pinned past every node's stalled head stream is answered once its wait ends, from the block number each node answers once
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P73` — a head raised by a node's block number wakes the other reads waiting for that block
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P82` — a first node that refuses its block number does not keep a read from the second node, whose block number reached the block
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P83` — a first node silent on its block number is not waited for once the second node reached the block
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P84` — two reads sent together: a head the first read's question raised also ends the second read's wait for a silent node
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P67` — a transaction answered with a -32000 message by the first node rejects after one request, and the second node is not sent it
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P65` — a read answered with -32005 "limit exceeded" by the first node is asked of the second node, and the first node is asked once
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P66` — a read answered with -32002 "resource unavailable" by the first node is asked of the second node, and the first node is asked once
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P74` — close answers a transaction wait's head read in flight, then destroys, with no unhandled rejection
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P75` — close answers a read ethers queued in the same turn, then destroys, with no unhandled rejection
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P76` — close with nothing in flight destroys at once
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P77` — close cancels a read waiting for a node at once, with no fatal report
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P78` — close destroys after its bound when a node never answers a read, which is rejected
- [x] `UNIT-TEST-MULTI-RPC-1-SVGGZ5.P79` — close answers the head read a transaction wait sends once its held receipt read is answered, and the wait resolves

## UNIT-TEST-CHAIN-READ-1-62SBGC

A chain read through the provider rejects with a revert that carries data, a node's error answer that the provider does not mark as "cannot answer now" (an execution failure the chain lists, such as out of gas, or an error no rule names that the provider still got after its passes) and a refusal of the chain access, and with a `ChainReadFailedError` that keeps the failure as its cause for any other failure. The provider reports that error to the fatal handler itself.

- Setup: Read through a private node's provider whose node answers with a revert that carries data, with -32000 header not found, with another -32000 error, with -32005 limit exceeded, with -32002 resource unavailable, with 4003 unknown block, with -32603 and no data, with an out-of-gas message the provider lists, or has no node left to serve; or whose provider was destroyed before the read.
- Oracle: The revert, the listed execution failure and the other -32000 error reach the caller as the contract exception they are, and the destroyed provider's refusal unchanged; every other failure reaches it as a `ChainReadFailedError` whose cause is the failure.

- [x] `UNIT-TEST-CHAIN-READ-1-62SBGC.P1` — a revert that carries data passes through unchanged
- [x] `UNIT-TEST-CHAIN-READ-1-62SBGC.P2` — a transport failure with no node left to serve becomes a `ChainReadFailedError`
- [x] `UNIT-TEST-CHAIN-READ-1-62SBGC.P3` — a -32000 header not found answer becomes a `ChainReadFailedError`
- [x] `UNIT-TEST-CHAIN-READ-1-62SBGC.P4` — a -32603 answer with no revert data becomes a `ChainReadFailedError`
- [x] `UNIT-TEST-CHAIN-READ-1-62SBGC.P5` — a read on a destroyed chain access passes through unchanged
- [x] `UNIT-TEST-CHAIN-READ-1-62SBGC.P6` — an out-of-gas answer the provider lists passes through as the chain's answer: a `CALL_EXCEPTION`, not a `ChainReadFailedError`, with no second pass
- [x] `UNIT-TEST-CHAIN-READ-1-62SBGC.P7` — a -32000 answer other than header not found passes through unchanged as the node's answer, not as a `ChainReadFailedError`
- [x] `UNIT-TEST-CHAIN-READ-1-62SBGC.P8` — a -32005 limit exceeded answer becomes a `ChainReadFailedError`
- [x] `UNIT-TEST-CHAIN-READ-1-62SBGC.P9` — a -32002 resource unavailable answer becomes a `ChainReadFailedError`
- [x] `UNIT-TEST-CHAIN-READ-1-62SBGC.P10` — a 4003 unknown block answer becomes a `ChainReadFailedError`
