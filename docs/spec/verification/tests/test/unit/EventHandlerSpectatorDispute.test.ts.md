# EventHandlerSpectatorDispute.test.ts

Test file: [test/unit/EventHandlerSpectatorDispute.test.ts](../../../../../../test/unit/EventHandlerSpectatorDispute.test.ts)

## Overview

A spectator observes a committed dispute. It runs no audit, stores no fraud proof and aborts at once; a participant audits the same dispute. In the final-dispute case the spectator is cut off before the latest block and sees a threshold-final dispute from chain events only: its runtime closes, and the participants reach the dispute's output fork.

## Tests

- `a spectator does not audit a committed dispute: no audit read, no dispute fraud proof, and it aborts at once; a participant audits the same dispute`: REQ-BLOCK-PIPE-3-WW2SB7.T1.P24, UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P12
- `a spectator behind a threshold-final dispute's latest block aborts cleanly, and the participants reach the dispute's output fork`: UNIT-TEST-EVENT-HANDLER-1-RZ2C7W.P26
