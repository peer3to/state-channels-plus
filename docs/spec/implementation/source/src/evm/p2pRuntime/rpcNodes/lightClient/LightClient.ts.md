# LightClient.ts

> **Source:** [src/evm/p2pRuntime/rpcNodes/lightClient/LightClient.ts](../../../../../../../../../src/evm/p2pRuntime/rpcNodes/lightClient/LightClient.ts)

## Requirements

- [`REQ-LC-9-KWXV43` (A read takes from the pushed partitions what they prove at its block, and asks…)](../../../../../../../specification/runtime/light-client.md#req-lc-9-kwxv43)
- [`REQ-LC-10-YCP80W` (The stages of each accepted pushed block are kept)](../../../../../../../specification/runtime/light-client.md#req-lc-10-ycp80w)
- [`REQ-LC-1-JT5PKT` (Reads at the latest block, or at the number of the block they would read, are…)](../../../../../../../specification/runtime/light-client.md#req-lc-1-jt5pkt)
- [`REQ-LC-23-SBA62Q` (What the chain access answers from proven state and what goes to the endpoint…)](../../../../../../../specification/runtime/light-client.md#req-lc-23-sba62q)
- [`REQ-LC-5-MM0BM9` (A followed channel is subscribed on the connection of the serving endpoint)](../../../../../../../specification/runtime/light-client.md#req-lc-5-mm0bm9)
- [`REQ-LC-7-W8WDN3` (A push out of order or an ended subscription syncs again)](../../../../../../../specification/runtime/light-client.md#req-lc-7-w8wdn3)
- [`REQ-LC-11-MTCBF9` (With the reads compared, each answer is checked against the endpoint's at its…)](../../../../../../../specification/runtime/light-client.md#req-lc-11-mtcbf9)
- [`REQ-LC-3-W7RRHM` (A failure of the light client is fatal, and no unproven answer takes its place)](../../../../../../../specification/runtime/light-client.md#req-lc-3-w7rrhm)
- [`REQ-LC-14-A1TXP1` (What the chain access tells the root is taken in the order it was told)](../../../../../../../specification/runtime/light-client.md#req-lc-14-a1txp1)
- [`REQ-LC-16-SH35JZ` (Plain reads do not wait for a call, and do not move its block)](../../../../../../../specification/runtime/light-client.md#req-lc-16-sh35jz)
- [`REQ-LC-17-A7Y32V` (The application's precompiles run locally)](../../../../../../../specification/runtime/light-client.md#req-lc-17-a7y32v)
- [`REQ-LC-18-STFFP5` (With the reads compared, each gas estimate is simulated from proven state and…)](../../../../../../../specification/runtime/light-client.md#req-lc-18-stffp5)
- [`REQ-LC-19-40H4CC` (A simulated gas estimate runs with the chain's own prices)](../../../../../../../specification/runtime/light-client.md#req-lc-19-40h4cc)
- [`REQ-LC-20-D5P9W5` (A gas estimate is answered from the simulation at the chain's prices)](../../../../../../../specification/runtime/light-client.md#req-lc-20-d5p9w5)
- [`REQ-LC-21-6C48MG` (A call with a gas limit, with value, or that fails without reverting is…)](../../../../../../../specification/runtime/light-client.md#req-lc-21-6c48mg)
- [`REQ-LC-22-794TN8` (BLOCKHASH answers as the chain does, from the hashes its state proves)](../../../../../../../specification/runtime/light-client.md#req-lc-22-794tn8)

## UNIT-TEST-LC-13-CMGH9D

Reads that share the proofs other reads asked for

- Setup: A `LightClient` over a reader whose requests the test holds and settles one at a time, with no node; the caller's account is proven first, then one read asks for a contract's code, one for its account, and a call asks for both and reuses both in-flight proofs.
- Oracle: A proof the node's endpoint refuses reaches every read that shares it as its own `StorageProofError`, also a read still waiting for another proof when the refusal comes; no read fails as a proof that is not kept.

- [x] `UNIT-TEST-LC-13-CMGH9D.P1` — a request for the account is refused while a call waits for the code request it shares

## UNIT-TEST-LC-16-1FGQ6W

What idle EVMs hold of an older block

- Setup: A `LightClient` over a reader with no node and the recorded pushes of a followed channel; calls at one pushed block leave several idle EVMs.
- Oracle: Once a call ran at a newer block, nothing proven at the older one is kept: a call back at it asks the node again for the same state.

- [x] `UNIT-TEST-LC-16-1FGQ6W.P1` — three different calls at once at a block, one at the next block, then one at the first block again
