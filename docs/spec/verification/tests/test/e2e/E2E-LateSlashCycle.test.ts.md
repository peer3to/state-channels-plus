# E2E-LateSlashCycle.test.ts

Test file: [test/e2e/E2E-LateSlashCycle.test.ts](../../../../../../test/e2e/E2E-LateSlashCycle.test.ts)

## Overview

A slash recorded after the kill period of one window is retained and starts a dispute of the successor fork. In the first case both honest peers upload at once and both uploads land; in the second the first reduction is held after its local install, and only the first peer on the successor uploads. In both cases the chain does not adopt the disputed successor, so nobody is paid yet. The next reduction removes the slashed peer and its adoption pays the exits of both reductions. The end state has no dispute window on the final fork and no dispute of an honest peer there; the second case also checks that the honest peers' proofs are not frozen.

## Tests

- `a slash recorded after the kill period starts a dispute of the successor before its adoption: two honest peers upload at once, the adoption is refused, the next reduction removes the slashed peer, its adoption pays the exits of both reductions, and no further dispute follows`: REQ-DISPUTE-PIPE-16-QBR5E3.T1.P6
- `every reduction of the first window is held after its local install while a slash recorded after the kill period is retained → the first honest peer on the successor uploads one dispute of it before that reduction is on chain, and the other honest peer, which installs the disputed successor, uploads none; released, the reduction lands alone and the chain adopts nothing; the next reduction removes the slashed peer and its adoption pays the exits of both reductions; the delayed reduction's event causes no further upload and no dispute of the final fork`: REQ-DISPUTE-PIPE-16-QBR5E3.T1.P1, REQ-DISPUTE-PIPE-16-QBR5E3.T1.P5
