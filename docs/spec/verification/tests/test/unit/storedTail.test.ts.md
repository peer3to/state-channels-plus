# storedTail.test.ts

Test file: [test/unit/storedTail.test.ts](../../../../../../test/unit/storedTail.test.ts)
Exercises: [storedTail.ts](../../../../implementation/source/src/stateProof/storedTail.ts.md)

## Overview

Direct cases on `toStoredProof` and `toProvenHistory` with linked blocks signed by test wallets. Each
case compares the heights and signers of the stored run, the tail and the proven run with
hand-written lists.

## Tests

- `the tail holds the run above the final block → the hop stores the final block alone`: UNIT-TEST-STORED-TAIL-1-G95KCE.P1
- `the run holds a signature that the tail block lacks → the tail block gets it`: UNIT-TEST-STORED-TAIL-1-G95KCE.P2
- `the tail holds part of the run → the hop keeps the rest, and the proven run is whole`: UNIT-TEST-STORED-TAIL-1-G95KCE.P3
- `the tail goes on above the run → the proven run ends where it did`: UNIT-TEST-STORED-TAIL-2-E33S48.P1
- `a tail block of the run has a signature of no signer of the run → the proven run drops it`: UNIT-TEST-STORED-TAIL-2-E33S48.P2
- `the tail is not linked to the final block → the run is stored and proven as it is`: UNIT-TEST-STORED-TAIL-1-G95KCE.P4
- `a history without hops → it is proven unchanged`: UNIT-TEST-STORED-TAIL-2-E33S48.P3
