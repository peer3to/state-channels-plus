# LightClientChainGas.test.ts

Test file: [test/lightClient/LightClientChainGas.test.ts](../../../../../../test/lightClient/LightClientChainGas.test.ts)
Exercises: [LightClientRpcProvider.ts](../../../../implementation/source/src/evm/p2pRuntime/rpcNodes/LightClientRpcProvider.ts.md)

## Overview

Every declaration starts a peer3 dev node of its own, with the light client endpoints, and builds the
SDK's chain access over a proxy to it with `LIGHT_CLIENT_COMPARE_READS` set. It sends one probe
transaction through `eth_estimateGas`: a contract of hand-written code that exercises one price the chain
charges beyond Ethereum's, a contract with 24,000 bytes of code, or a transaction to a precompile. The
oracle is the gas of the simulation with the chain's prices, which must equal the gas used that the
gas test node (peer3-parachain with its PR #9) recorded for the same probe, in
`test/fixtures/lightClient/chainGasAnswers.json` with the node's commit. The modexp probe differs by
exactly the difference between Osaka's minimum price, which the node runs, and Prague's, which the local
hardfork has.

## Tests

- `prices a new storage slot as the chain does, as the gas used the gas test node recorded`: REQ-LC-19-40H4CC.T1.P1
- `adds the chain's price of a CALL and of its input, as the gas used the gas test node recorded`: REQ-LC-19-40H4CC.T1.P2
- `adds the chain's price of a CALLCODE and of its input, as the gas used the gas test node recorded`: REQ-LC-19-40H4CC.T1.P3
- `adds the chain's price of a DELEGATECALL and of its input, as the gas used the gas test node recorded`: REQ-LC-19-40H4CC.T1.P4
- `adds the chain's price of a STATICCALL and of its input, as the gas used the gas test node recorded`: REQ-LC-19-40H4CC.T1.P5
- `adds the chain's price of a cold EXTCODESIZE, as the gas used the gas test node recorded`: REQ-LC-19-40H4CC.T1.P6
- `adds the chain's price of SHA3 and of its input, as the gas used the gas test node recorded`: REQ-LC-19-40H4CC.T1.P7
- `adds the chain's price of the words of CREATE2's init code, as the gas used the gas test node recorded`: REQ-LC-19-40H4CC.T1.P8
- `charges the proof size of a transaction to a contract with much code when that is more than its execution, as the gas used the gas test node recorded`: REQ-LC-19-40H4CC.T1.P9
- `charges twice Ethereum's price for ecrecover, as the gas used the gas test node recorded`: REQ-LC-19-40H4CC.T1.P10
- `charges 26 times the price of modexp that the local hardfork has, short of the gas used the gas test node recorded by Osaka's higher minimum`: REQ-LC-19-40H4CC.T1.P11
- `charges 5 times Ethereum's price for bn128 addition, as the gas used the gas test node recorded`: REQ-LC-19-40H4CC.T1.P12
- `charges 11 times Ethereum's price for bn128 multiplication, as the gas used the gas test node recorded`: REQ-LC-19-40H4CC.T1.P13
- `charges 12 times Ethereum's price for a bn128 pairing, as the gas used the gas test node recorded`: REQ-LC-19-40H4CC.T1.P14
- `charges twice Ethereum's price for blake2f, as the gas used the gas test node recorded`: REQ-LC-19-40H4CC.T1.P15
