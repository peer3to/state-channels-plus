# LocalReadParser.ts

> **Source:** [src/evm/p2pRuntime/rpcNodes/lightClient/LocalReadParser.ts](../../../../../../../../../src/evm/p2pRuntime/rpcNodes/lightClient/LocalReadParser.ts)

## Requirements

- [`REQ-LC-1-JT5PKT` (Reads at the latest block, or at the number of the block they would read, are…)](../../../../../../../specification/runtime/light-client.md#req-lc-1-jt5pkt)
- [`REQ-LC-23-SBA62Q` (What the chain access answers from proven state and what goes to the endpoint…)](../../../../../../../specification/runtime/light-client.md#req-lc-23-sba62q)
- [`REQ-LC-11-MTCBF9` (With the reads compared, each answer is checked against the endpoint's at its…)](../../../../../../../specification/runtime/light-client.md#req-lc-11-mtcbf9)
- [`REQ-LC-18-STFFP5` (With the reads compared, each gas estimate is simulated from proven state and…)](../../../../../../../specification/runtime/light-client.md#req-lc-18-stffp5)
- [`REQ-LC-19-40H4CC` (A simulated gas estimate runs with the chain's own prices)](../../../../../../../specification/runtime/light-client.md#req-lc-19-40h4cc)
- [`REQ-LC-20-D5P9W5` (A gas estimate is answered from the simulation at the chain's prices)](../../../../../../../specification/runtime/light-client.md#req-lc-20-d5p9w5)
- [`REQ-LC-21-6C48MG` (A call with a gas limit, with value, or that fails without reverting is…)](../../../../../../../specification/runtime/light-client.md#req-lc-21-6c48mg)

## UNIT-TEST-LC-1-CNNW3S

Deciding which JSON-RPC reads the light client answers itself

- Setup: JSON-RPC payloads as a provider sends them, for the reads the light client may answer and for other methods, with each tag, call field and parameter shape the parser decides on.
- Oracle: `parseLocalRead` gives a read to run for a read of the latest block, or of a block named by a hex quantity, whose every part the local run honours, and `undefined`, so that the node answers, for everything else; `parseCall` decodes the call the local run makes, and `callAnswer` turns its outcome into the node's answer.

- [x] `UNIT-TEST-LC-1-CNNW3S.P1` — a call at the latest block, tag absent or `latest`, with and without `from`, `value`, `type` and `chainId`, and with no data: `from`, `to`, the data and the value reach the local call, the value as a number
- [x] `UNIT-TEST-LC-1-CNNW3S.P2` — a call that carries its data as `input`: the local call runs with that data
- [x] `UNIT-TEST-LC-1-CNNW3S.P3` — storage (shortest and longest slot), balance, code and transaction count at the latest block
- [x] `UNIT-TEST-LC-1-CNNW3S.P4` — a call, storage, balance, code and transaction count tagged `pending`
- [x] `UNIT-TEST-LC-1-CNNW3S.P5` — a call, storage and balance at `earliest`, `safe`, `finalized`, and an EIP-1898 block number or hash
- [x] `UNIT-TEST-LC-1-CNNW3S.P6` — a call with `gas`: run locally with that limit; a limit that is no quantity, or that does not fit in 256 bits, is left to the node
- [x] `UNIT-TEST-LC-1-CNNW3S.P7` — a call with `gasPrice`, `maxFeePerGas` or `maxPriorityFeePerGas`: run locally at zero, left to the node above zero
- [x] `UNIT-TEST-LC-1-CNNW3S.P8` — a call with `nonce`, `accessList`, `blobVersionedHashes` or `authorizationList`
- [x] `UNIT-TEST-LC-1-CNNW3S.P9` — a call with a third parameter, state overrides
- [x] `UNIT-TEST-LC-1-CNNW3S.P10` — a call without `to`
- [x] `UNIT-TEST-LC-1-CNNW3S.P11` — a call whose target or sender is no 20-byte hex, whose data is no whole-byte hex, whose value is no hex quantity, or that is no object
- [x] `UNIT-TEST-LC-1-CNNW3S.P12` — a storage read with a slot of no or 65 hex digits or a number, and account reads with an address that is no 20-byte hex
- [x] `UNIT-TEST-LC-1-CNNW3S.P13` — storage, balance, code and transaction count reads with one parameter too many
- [x] `UNIT-TEST-LC-1-CNNW3S.P14` — `eth_getLogs`, `eth_estimateGas`, `eth_getProof` and `chain_getHeader`
- [x] `UNIT-TEST-LC-1-CNNW3S.P15` — a returned call answers its data; a reverted call answers the node's revert error, code 3 with the revert data
- [x] `UNIT-TEST-LC-1-CNNW3S.P16` — a call that failed locally without reverting is answered with the node's error for it, or throws `NotLocalError` when the node's name for the error is not known here; of the invalid opcodes only `0xfe` is named, any other one (an undefined opcode, or one only the chain's newer hardfork defines) throws `NotLocalError`
- [x] `UNIT-TEST-LC-1-CNNW3S.P17` — a call, storage, balance, code and transaction count read at a block named by a hex quantity, and a balance read at a quantity that is empty, has a leading zero, is no hex, is no string or exceeds the safe integers
- [x] `UNIT-TEST-LC-1-CNNW3S.P18` — the latest block without its transactions answers the proven header; the latest block with its transactions, the pending block and a block named by number are left to the node
- [x] `UNIT-TEST-LC-1-CNNW3S.P19` — a sender, a target and an access list address with a wrong checksum: taken in lower case
- [x] `UNIT-TEST-LC-1-CNNW3S.P20` — the number of the latest block: answered with the block's number
- [x] `UNIT-TEST-LC-1-CNNW3S.P21` — a call and an estimate whose `value` is the largest 256-bit number: run locally; one above it is left to the node
