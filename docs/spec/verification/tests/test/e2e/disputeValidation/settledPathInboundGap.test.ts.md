# settledPathInboundGap.test.ts

Test file: [settledPathInboundGap.test.ts](../../../../../../../test/e2e/disputeValidation/settledPathInboundGap.test.ts)
Exercises: [DisputeValidationService.ts.md](../../../../../implementation/source/src/stateManager/dispute/DisputeValidationService.ts.md)

## Overview

Real peers stage a lost delivery apart from held event handling. A lagging auditor recovers an available inbound log, audits for real and converges. When the inbound run cannot be recovered, the reduction of a final dispute fails fatally on the lagging participant, and the others settle on the exact fork of that dispute. Posted auditing data with an emptied inbound run does not replace the local rebuild, and nobody is slashed. The checks for no false fraud proof read the honest auditors only, because the offender can already be disposed.

## Tests

- `recoverable inbound log → the auditor recovers it, audits for real and converges`: UNIT-TEST-DISPUTE-INBOUND-RECOVERY-32-6PBRKZ.P1
- `final dispute over an unrecoverable gap → the lagging participant's reduction lacks the inbound run and fails fatally; the others settle on the final dispute's fork`: UNIT-TEST-DISPUTE-INBOUND-RECOVERY-32-6PBRKZ.P3
- `posted auditing data with an emptied inbound run → the auditor still rebuilds locally, nobody is slashed`: UNIT-TEST-DISPUTE-INBOUND-RECOVERY-32-6PBRKZ.P4
