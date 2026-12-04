# ReRootVerdictHandling.test.ts

Test file: [test/unit/ReRootVerdictHandling.test.ts](../../../../../../test/unit/ReRootVerdictHandling.test.ts)
Exercises: [EventHandler.ts](../../../../implementation/source/src/eventHandlers/EventHandler.ts.md)

## Overview

Harness-session cases on what a node does with the verdict of its re-root to a new chain anchor.
The harness stub `stubReRootVerdict` lets the real re-root run and sets the verdict it reports; peers
0..2 then post a new chain anchor (`test/fixtures/ReRootVerdictStaging.ts`). The cases read whether
the runtime aborted and, when it did not, its status after the re-root and one more block; for the
aborted spectator they read its last status change and wait for its runtime to close. The
session hooks fail a case on any unhandled rejection on the host.

## Tests

- `a conflict at a participant → its fatal error aborts the runtime, never as an unhandled rejection`: REQ-PROOFSTORE-4-XB8Z9W.T2.P1
- `a conflict at a spectator → it aborts the channel: its status drops from SYNCED to OPENED and its runtime closes`: REQ-PROOFSTORE-4-XB8Z9W.T2.P2
- `an undecided re-root at a participant → no action: no abort, still a participant`: REQ-PROOFSTORE-4-XB8Z9W.T2.P3
