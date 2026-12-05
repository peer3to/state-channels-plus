# hopSigners.test.ts

Test file: [test/unit/hopSigners.test.ts](../../../../../../test/unit/hopSigners.test.ts)
Exercises: [hopSigners.ts](../../../../implementation/source/src/stateProof/hopSigners.ts.md)

## Overview

Calls `getJoiners` with factory-built message blocks and compares the result with the participants
of their JOIN messages.

## Tests

- `JOIN messages over several blocks → each joiner in order`: UNIT-TEST-HOP-SIGNERS-1-A5BQAM.P1
- `a message of another type with the same payload → not a joiner`: UNIT-TEST-HOP-SIGNERS-1-A5BQAM.P2
