# LightClientBoundary.test.ts

Test file: [test/unit/LightClientBoundary.test.ts](../../../../../test/unit/LightClientBoundary.test.ts)
Exercises: [LightClientBoundary.ts](../../../implementation/source/src/evm/p2pRuntime/rpcNodes/lightClient/LightClientBoundary.ts.md)

## Overview

The encoding of a call, an estimate and a quantity as they cross between the chain access and the light client
root. The oracle is the value before encoding: each decoded value must equal it, with an absent field still absent.

## Tests

- `carries a call with no optional field across as one with none: no sender, value, gas, fee fields or access list`: REQ-LC-13-A4P3HJ.T1.P15
- `carries a call whose optional fields are present at zero or empty across as present, not as absent`: REQ-LC-13-A4P3HJ.T1.P16
- `carries an estimate with every field set across unchanged, its access list keys in order`: REQ-LC-13-A4P3HJ.T1.P17
- `carries a quantity across as the same bigint, from zero to the largest uint256`: REQ-LC-13-A4P3HJ.T1.P18
- `carries a call across as a hex string, which a structured clone keeps unchanged`: REQ-LC-13-A4P3HJ.T1.P19
