# storedTail.ts

> **Source:** [src/stateProof/storedTail.ts](../../../../../../src/stateProof/storedTail.ts)

## Requirements

- [`REQ-PROOFSTORE-9-H50Z18` (The tail and the head)](../../../../specification/storage/proof-store.md#req-proofstore-9-h50z18)
- [`REQ-PROOFSTORE-1-V5KEYP` (One stored proof, for the active fork)](../../../../specification/storage/proof-store.md#req-proofstore-1-v5keyp)
- [`REQ-PROOFSTORE-2-DBN7SY` (Advance with own finality)](../../../../specification/storage/proof-store.md#req-proofstore-2-dbn7sy)

## UNIT-TEST-STORED-TAIL-1-G95KCE

The run blocks of the last hop that the tail holds are stored in the tail only.

- Setup: Signed linked blocks as a hop's run, and a tail that holds all of them, some of them or none
- Oracle: The heights and signers of the stored run and of the tail, against hand-written lists

- [x] `UNIT-TEST-STORED-TAIL-1-G95KCE.P1` — the tail holds the run above the final block: the hop stores the final block alone
- [x] `UNIT-TEST-STORED-TAIL-1-G95KCE.P2` — the run holds a signature that the tail block lacks: the tail block gets it
- [x] `UNIT-TEST-STORED-TAIL-1-G95KCE.P3` — the tail holds part of the run: the hop keeps the rest, and the proven run is whole
- [x] `UNIT-TEST-STORED-TAIL-1-G95KCE.P4` — the tail is not linked to the final block: the run is stored and proven as it is

## UNIT-TEST-STORED-TAIL-2-E33S48

The proven run is read from the hop and the tail, cut to the signers it was proven with.

- Setup: A stored proof whose tail goes on above the run, or has a later signature on a run block, or has no hop
- Oracle: The heights and signers of the proven run, against hand-written lists; the given history where it has no hop

- [x] `UNIT-TEST-STORED-TAIL-2-E33S48.P1` — the tail goes on above the run: the proven run ends where it did
- [x] `UNIT-TEST-STORED-TAIL-2-E33S48.P2` — a later signature on a run block: the proven run does not hold it
- [x] `UNIT-TEST-STORED-TAIL-2-E33S48.P3` — a history without hops is proven unchanged
