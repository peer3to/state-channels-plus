# AgreementManagerVerificationTiers.test.ts

Test file: [test/unit/AgreementManagerVerificationTiers.test.ts](../../../../../../test/unit/AgreementManagerVerificationTiers.test.ts)

## Overview

Verifies proofs from local final state and the canonical chain. Cases distinguish false verification results from thrown failures and check the selected trusted start.

## Tests

- `RR1: a chain anchor advance during verification returns the checked start and skips malformed old history in persistence`: UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P60
- `U26: the latest local finalized state verifies the proof → accepted there, the chain walk never runs`: REQ-SP-9-V7XH7J.T3.P1, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P37
- `U27: no local finalized state above the genesis anchor → the chain's walk alone accepts the proof, the local diamond is never read`: REQ-SP-9-V7XH7J.T3.P2, REQ-SP-9-V7XH7J.T3.P4, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P38, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P40, REQ-MIRROR-6-0WSB4V.T1.P16
- `U27: the local finalized walk returns false (a conflicting block at its height) → the chain's walk accepts the proof`: REQ-SP-9-V7XH7J.T3.P3, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P39
- `U29: a proof every tier rejects (an unlinked block after the anchor) → verification returns the chain's invalid walk`: REQ-SP-9-V7XH7J.T3.P6, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P42
- `U30: the local finalized tier's walk fails on the node RPC connection → verification throws, no later tier runs`: UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P81
- `U30: the chain walk fails on the node RPC connection → verification throws instead of returning an invalid verdict`: REQ-SP-9-V7XH7J.T3.P9, UNIT-TEST-AGREEMENT-MANAGER-1-KJ6Q9D.P45
