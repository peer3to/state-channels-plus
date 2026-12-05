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

Four cases hold one anchor's verdict instead (`holdReRootVerdict`: the first anchor of the fork the
node follows, the first of another fork, or the first that does not list the signer). The re-root runs,
the stub records the node's fork and status when the anchor's event reached the handler and its status
when the re-root started, and the verdict waits for the release while the node changes: a spectator
reduces to the snapshot's fork, a spectator follows a dispute's reduction to the next fork, or a
leaving participant turns SYNCED. In one removal case the mirror update of the removing snapshot waits
until the leaver is SYNCED (`holdRemovalSnapshotUntilSynced`), so the leaver turns SYNCED after the
snapshot arrived and before its re-root. The release handles the
verdict before the node answers the status read that follows; the cases read the recorded arrival
state, the node's fork or status before the release, and whether it aborted and its status after.

## Tests

- `a conflict at a participant → its fatal error aborts the runtime, never as an unhandled rejection`: REQ-PROOFSTORE-4-XB8Z9W.T2.P1
- `a conflict at a spectator → it aborts the channel: its status drops from SYNCED to OPENED and its runtime closes`: REQ-PROOFSTORE-4-XB8Z9W.T2.P2
- `a conflict at a spectator for a snapshot of another fork than the one it followed when the snapshot arrived, after it reduced to that fork during the re-root → no abort: it stays SYNCED on the reduced fork`: REQ-PROOFSTORE-4-XB8Z9W.T2.P5
- `a conflict at a spectator for a snapshot of its own fork, after the spectator moved to the next fork during the re-root → no abort: it stays SYNCED on the next fork`: REQ-PROOFSTORE-4-XB8Z9W.T2.P6
- `a conflict for the snapshot that removes a leaving participant, which turned SYNCED during the re-root → handled as the participant it was when the snapshot arrived: its removal ends the handling, no abort`: REQ-PROOFSTORE-4-XB8Z9W.T2.P7
- `a conflict for the snapshot that removes a leaving participant, which turned SYNCED after the snapshot arrived and before its re-root → handled as the participant it was when the snapshot arrived: its removal ends the handling, no abort`: REQ-PROOFSTORE-4-XB8Z9W.T2.P8
- `an undecided re-root at a participant → no action: no abort, still a participant`: REQ-PROOFSTORE-4-XB8Z9W.T2.P3
