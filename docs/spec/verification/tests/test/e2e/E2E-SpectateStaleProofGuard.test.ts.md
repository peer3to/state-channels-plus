# E2E-SpectateStaleProofGuard.test.ts

Test file: [test/e2e/E2E-SpectateStaleProofGuard.test.ts](../../../../../../test/e2e/E2E-SpectateStaleProofGuard.test.ts)

## Overview

Responders serve a real proof that was captured before chain progress, or bytes that do not decode. A joining spectator never reaches `SYNCED`, and it ends with no open connection. A participant keeps its view. It gives no verdict on a proof below the chain snapshot for the height it asked, and it blacklists the responder when the proof is also below a higher explicit target.

## Tests

- `aborts sync when on-chain snapshot is more advanced than what participant proved`: INV-SYNC-3-A7A2ED.T1.P2, INV-SYNC-3-A7A2ED.T1.P13, UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P3, REQ-MSG-9-BFN9P5.T1.P3
- `aborts sync when a peer answers with undecodable junk bytes`: INV-SYNC-3-A7A2ED.T1.P1, REQ-MSG-9-BFN9P5.T1.P2
- `a participant served a valid proof behind the on-chain snapshot for the height it asked → no verdict: the responder is not blacklisted and the participant keeps its view`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P12
- `a participant served a valid proof behind the on-chain snapshot for a higher explicit target → proved height is below request: the responder is blacklisted and the participant keeps its view`: UNIT-TEST-SPECTATE-SERVICE-1-SJBYCT.P137
