# DetachedPromises.test.ts

Test file: [test/utils/DetachedPromises.test.ts](../../../../../../test/utils/DetachedPromises.test.ts)
Exercises: [DetachedPromises.ts](../../../../implementation/source/src/utils/DetachedPromises.ts.md)

## Overview

A fulfilled operation is collected without calling its error route. A rejected operation calls the route once with the same error object and retains that rejection in the drain. Fatal work that fails is an unhandled rejection, unless a disposing root adopted it before.

## Tests

- `collects fulfilled work without calling the error route`: UNIT-TEST-DETACHED-OBSERVE-1-VS9S55.P1
- `routes the original rejection once and preserves it in the drain`: UNIT-TEST-DETACHED-OBSERVE-1-VS9S55.P2
- `a failure of the work is an unhandled rejection`: UNIT-TEST-DETACHED-OBSERVE-1-VS9S55.P3
- `work a disposing root adopted before it failed → its failure goes to the disposal only`: UNIT-TEST-DETACHED-OBSERVE-1-VS9S55.P4
