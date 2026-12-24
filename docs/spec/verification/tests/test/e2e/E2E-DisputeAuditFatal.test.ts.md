# E2E-DisputeAuditFatal.test.ts

Test file: [test/e2e/E2E-DisputeAuditFatal.test.ts](../../../../../../test/e2e/E2E-DisputeAuditFatal.test.ts)

## Overview

The suite injects failures into real dispute audits: a chain verification read that throws, a missing full finalized state at the replay start, and a maintained proof that lost a snapshot it must hold. Each failure surfaces as a fatal error. The auditor stores no fraud proof, sends no kill and submits no dispute. Required state and snapshots are deleted through the stub control service.

## Tests

- `E21: a chain verification read that throws during a live audit is fatal: no fraud proof, no kill, no dispute`: REQ-SP-9-V7XH7J.T5.P7, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P58, REQ-MIRROR-6-0WSB4V.T2.P8
- `E21: an auditor missing the full finalized state its replay starts from is fatal: no fallback to a weaker check, no fraud proof, no kill, no dispute`: REQ-SP-9-V7XH7J.T5.P8, UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P59
- `E21: an auditor whose maintained proof lost a snapshot it must hold (an inconsistent store) fails fatally when its audit reads that proof: no counter, no kill, no dispute`: UNIT-TEST-DISPUTE-VALIDATION-SERVICE-1-XBCA09.P60
