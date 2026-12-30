# LightClientChainGasPrices.test.ts

Test file: [test/unit/LightClientChainGasPrices.test.ts](../../../../../../test/unit/LightClientChainGasPrices.test.ts)
Exercises: [LightClient.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/lightClient/LightClient.ts.md)

## Overview

The suite runs the real light client over a reader with no node that proves the accounts a test records (a contract of hand-written code, a sender, and an empty account) at one block whose gas limit is 30,000,000, and asks it for `estimateGas`. Each declaration pins a group of related prices or terms of the transaction, one labelled assertion for each, as the exact gas, execution, proof size or storage growth of the run at the chain's prices. Each expected number is summed in the test from Ethereum's prices (EIP-2929, EIP-3860, EIP-1108), the chain's constants and the SCALE encoding of the transaction, never read back from the code under test; where the gas test node recorded the same transaction in `chainGasAnswers.ts` the sum equals the gas used it recorded. The cases cover the opcodes the chain prices (a new storage slot, the call family, the cold code reads, SHA3, CREATE2) and those that only count proof size, the precompiles 1 to 9 but modexp at their multiples, the EIP-7623 floor on both sides, the access list, the fee fields, a contract with much code, the sender's balance on both sides of the value, and the price gap. It needs no node, so it runs in the normal CI tier. Related cases are folded into one declaration of labelled assertions that run in turn, each case with its own recorded accounts or light client, so that a failure names its case.

## Tests

- `prices a new storage slot at 12,252, with the cold slot's 2,100 on top, counts the proof size and the storage growth of a new slot once for the slot however often it is written, and counts the proof size of a transaction, its recipient and a slot written`: REQ-LC-19-40H4CC.T1.P16, REQ-LC-19-40H4CC.T1.P17, REQ-LC-19-40H4CC.T1.P18
- `counts no storage growth for a write of zero to a slot that holds nothing, and the proof size of a slot read with no growth`: REQ-LC-19-40H4CC.T1.P19, REQ-LC-19-40H4CC.T1.P20
- `adds 900 and 3 per word of the input to a CALL, a CALLCODE, a DELEGATECALL and a STATICCALL, and counts the account read of the value transfer of the first two`: REQ-LC-19-40H4CC.T1.P21, REQ-LC-19-40H4CC.T1.P22, REQ-LC-19-40H4CC.T1.P23, REQ-LC-19-40H4CC.T1.P24
- `adds 2,600 to a cold EXTCODESIZE, EXTCODEHASH and EXTCODECOPY, and nothing to an EXTCODESIZE of an account the transaction already read, counting its code once`: REQ-LC-19-40H4CC.T1.P25, REQ-LC-19-40H4CC.T1.P26, REQ-LC-19-40H4CC.T1.P27, REQ-LC-19-40H4CC.T1.P28
- `adds 60 and 12 per word of the input to SHA3, rounds the words up, and adds 60 to SHA3 of no input`: REQ-LC-19-40H4CC.T1.P29, REQ-LC-19-40H4CC.T1.P61, REQ-LC-19-40H4CC.T1.P30
- `adds 12 per word of the init code to CREATE2, and counts a write and two account reads for it and for CREATE`: REQ-LC-19-40H4CC.T1.P31, REQ-LC-19-40H4CC.T1.P32
- `counts the account read of a BALANCE and the emptiness check of a SELFDESTRUCT`: REQ-LC-19-40H4CC.T1.P33, REQ-LC-19-40H4CC.T1.P34
- `charges the multiple of Ethereum's price the chain charges for each of the precompiles 1 to 9 but modexp`: REQ-LC-19-40H4CC.T1.P35, REQ-LC-19-40H4CC.T1.P36, REQ-LC-19-40H4CC.T1.P37, REQ-LC-19-40H4CC.T1.P38, REQ-LC-19-40H4CC.T1.P39, REQ-LC-19-40H4CC.T1.P40, REQ-LC-19-40H4CC.T1.P41, REQ-LC-19-40H4CC.T1.P42
- `charges all the gas a sub-call gave a precompile that failed, also the part no whole multiple covers`: REQ-LC-19-40H4CC.T1.P62
- `charges the EIP-7623 floor for a call with much calldata where it is above the gas used, and the gas used where it is above the floor`: REQ-LC-18-STFFP5.T1.P11, REQ-LC-18-STFFP5.T1.P12
- `charges 2,400 for each address of the access list and 1,900 for each of its keys, and counts the proof size of the access list and of 32 bytes for each fee field the request names`: REQ-LC-18-STFFP5.T1.P13, REQ-LC-19-40H4CC.T1.P44, REQ-LC-19-40H4CC.T1.P45
- `charges the proof size's gas, 14 a byte, of a contract with 24,000 bytes of code where that is above the gas used, and 32 bytes more for a call that names a gas price`: REQ-LC-19-40H4CC.T1.P46, REQ-LC-19-40H4CC.T1.P47
- `says the sender's balance is short when the value is one more than it holds or the chain holds nothing of the sender, and simulates a transfer of the whole balance`: REQ-LC-18-STFFP5.T1.P14, REQ-LC-18-STFFP5.T1.P15, REQ-LC-18-STFFP5.T1.P16
