# ChainGasModel.test.ts

Test file: [test/unit/ChainGasModel.test.ts](../../../../../../test/unit/ChainGasModel.test.ts)
Exercises: [ChainGasModel.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/lightClient/ChainGasModel.ts.md)

## Overview

The suite calls the exported functions of the chain's gas model with the peer3 pricing and a `ChainGasMeter` filled through its public methods. `effectiveGas` is asked for the largest of the three charges, each case with the others below it and one with a tie; `transactionProofSize` is asked for a call with no data, with data at both sides of the one-byte and two-byte length boundaries and at 16,384 bytes, with each fee field, and with access lists at the key-count and entry-count boundaries. The oracle is the number of bytes and gas written out in each test from the runner's encoding and the block's limits over 5 MiB and 600 KiB. It needs no node, so it runs in the normal CI tier.

## Tests

- `is the execution's gas when that is the most`: REQ-LC-19-40H4CC.T1.P48
- `is the proof size's gas when that is the most`: REQ-LC-19-40H4CC.T1.P49
- `is the storage growth's gas when that is the most`: REQ-LC-19-40H4CC.T1.P50
- `is the execution's gas where it equals the proof size's`: REQ-LC-19-40H4CC.T1.P51
- `is 199 bytes for a call with no data, no fee fields and no access list`: REQ-LC-19-40H4CC.T1.P52
- `adds each byte of data, with a one byte length up to 63 bytes`: REQ-LC-19-40H4CC.T1.P53
- `adds a second byte of length for 64 bytes of data`: REQ-LC-19-40H4CC.T1.P54
- `adds four bytes of length for 16,384 bytes of data`: REQ-LC-19-40H4CC.T1.P55
- `adds 32 bytes for a gas price the request names`: REQ-LC-19-40H4CC.T1.P56
- `adds 32 bytes for each of a max fee and a max priority fee the request names`: REQ-LC-19-40H4CC.T1.P57
- `adds an access list entry's address, key count and 32 bytes a key`: REQ-LC-19-40H4CC.T1.P58
- `adds a second byte of length for 64 keys of an access list entry`: REQ-LC-19-40H4CC.T1.P59
- `adds a second byte of length for 64 entries of the access list`: REQ-LC-19-40H4CC.T1.P60
