# LightClientChainGasPrices.test.ts

Test file: [test/unit/LightClientChainGasPrices.test.ts](../../../../../../test/unit/LightClientChainGasPrices.test.ts)
Exercises: [LightClient.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/lightClient/LightClient.ts.md)

## Overview

The suite runs the real light client over a reader with no node that proves the accounts a test records (a contract of hand-written code, a sender, and an empty account) at one block whose gas limit is 30,000,000, and asks it for `estimateGas`. Each declaration pins one price the chain charges beyond Ethereum's, or one term of the transaction, as the exact gas, execution, proof size or storage growth of the run at the chain's prices. Each expected number is summed in the test from Ethereum's prices (EIP-2929, EIP-3860, EIP-2565, EIP-1108), the chain's constants and the SCALE encoding of the transaction, never read back from the code under test; where the gas test node recorded the same transaction in `chainGasAnswers.ts` the sum equals the gas used it recorded. The cases cover the opcodes the chain prices (a new storage slot, the call family, the cold code reads, SHA3, CREATE2) and those that only count proof size, the precompiles 1 to 9 at their multiples, the EIP-7623 floor on both sides, the access list, the fee fields, a contract with much code, the sender's balance on both sides of the value, and the price gap. It needs no node, so it runs in the normal CI tier.

## Tests

- `prices a new storage slot at 12,252, with the cold slot's 2,100 on top`: REQ-LC-19-40H4CC.T1.P16
- `counts the proof size and the storage growth of a new slot once for the slot, however often it is written`: REQ-LC-19-40H4CC.T1.P17
- `counts the proof size of a transaction, its recipient and a slot written, and the storage a new slot grows`: REQ-LC-19-40H4CC.T1.P18
- `counts no storage growth for a write of zero to a slot that holds nothing`: REQ-LC-19-40H4CC.T1.P19
- `counts the proof size of a slot read, and no growth`: REQ-LC-19-40H4CC.T1.P20
- `adds 900 and 3 per word of the input to a CALL, and counts the account read of its value transfer`: REQ-LC-19-40H4CC.T1.P21
- `adds 900 and 3 per word of the input to a CALLCODE, and counts the account read of its value transfer`: REQ-LC-19-40H4CC.T1.P22
- `adds 900 and 3 per word of the input to a DELEGATECALL, which transfers no value`: REQ-LC-19-40H4CC.T1.P23
- `adds 900 and 3 per word of the input to a STATICCALL, which transfers no value`: REQ-LC-19-40H4CC.T1.P24
- `adds 2,600 to a cold EXTCODESIZE`: REQ-LC-19-40H4CC.T1.P25
- `adds 2,600 to a cold EXTCODEHASH`: REQ-LC-19-40H4CC.T1.P26
- `adds 2,600 to a cold EXTCODECOPY`: REQ-LC-19-40H4CC.T1.P27
- `adds nothing to an EXTCODESIZE of an account the transaction already read, and counts its code once`: REQ-LC-19-40H4CC.T1.P28
- `adds 60 and 12 per word of the input to SHA3`: REQ-LC-19-40H4CC.T1.P29
- `rounds the words of the input of SHA3 up`: REQ-LC-19-40H4CC.T1.P61
- `adds 60 to SHA3 of no input`: REQ-LC-19-40H4CC.T1.P30
- `adds 12 per word of the init code to CREATE2, and counts a write and two account reads`: REQ-LC-19-40H4CC.T1.P31
- `counts a write and two account reads for CREATE`: REQ-LC-19-40H4CC.T1.P32
- `counts the account read of a BALANCE`: REQ-LC-19-40H4CC.T1.P33
- `counts the emptiness check of a SELFDESTRUCT`: REQ-LC-19-40H4CC.T1.P34
- `charges twice Ethereum's 3,000 for ecrecover`: REQ-LC-19-40H4CC.T1.P35
- `charges Ethereum's price for sha256`: REQ-LC-19-40H4CC.T1.P36
- `charges Ethereum's price for ripemd160`: REQ-LC-19-40H4CC.T1.P37
- `charges twice Ethereum's price for identity`: REQ-LC-19-40H4CC.T1.P38
- `charges 5 times Ethereum's 150 for bn128 addition, and sees no price gap`: REQ-LC-19-40H4CC.T1.P39
- `charges 11 times Ethereum's 6,000 for bn128 multiplication`: REQ-LC-19-40H4CC.T1.P40
- `charges 12 times Ethereum's 45,000 for a bn128 pairing of no pair`: REQ-LC-19-40H4CC.T1.P41
- `charges twice Ethereum's 1 per round for blake2f`: REQ-LC-19-40H4CC.T1.P42
- `charges 26 times the 200 that Prague's modexp costs at least, and says the chain's price is higher`: REQ-LC-19-40H4CC.T1.P43, REQ-LC-20-D5P9W5.T1.P18
- `charges the EIP-7623 floor for a call with much calldata, where it is above the gas used`: REQ-LC-18-STFFP5.T1.P11
- `charges the gas used where it is above the EIP-7623 floor`: REQ-LC-18-STFFP5.T1.P12
- `charges 2,400 for each address of the access list and 1,900 for each of its keys`: REQ-LC-18-STFFP5.T1.P13, REQ-LC-19-40H4CC.T1.P44
- `adds 32 bytes of proof size for each fee field the request names`: REQ-LC-19-40H4CC.T1.P45
- `charges the proof size's gas, 14 a byte, of a contract with 24,000 bytes of code, where that is above the gas used`: REQ-LC-19-40H4CC.T1.P46
- `charges, for a call that names a gas price, the 32 bytes more as the gas test node recorded for its transaction`: REQ-LC-19-40H4CC.T1.P47
- `says the sender's balance is short when the value is one more than it holds`: REQ-LC-18-STFFP5.T1.P14
- `simulates a transfer of the whole balance of the sender`: REQ-LC-18-STFFP5.T1.P15
- `says the sender's balance is short for a sender the chain holds nothing of`: REQ-LC-18-STFFP5.T1.P16
